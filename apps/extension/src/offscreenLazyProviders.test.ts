// Lazy provider loading at the offscreen entry (CIB-121). The real entry (entrypoints/offscreen/main.ts) is booted with chrome.runtime
// faked and two loaders replaced by spies: the TypeScript lib decoder and the TypeScript analyzer. No compiler runs and no network exists.
//  - ADR-0018 gap G5 (CIB-121 finding, fixed): the entry used to decode the TypeScript lib blob at start-up, whatever the language.
//    The decode now happens on the first TypeScript request, once; a Python request or an idle document never triggers it.
//  - The TypeScript analyzer itself is NOT run for a Python request (the other tests, with their TypeScript controls).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { key, OFFSCREEN_URL, RUNTIME_ID } from "../tests/support/analyzerPort";
import { runtimePair } from "../tests/support/fakeRuntime";
import { type AnalyzerClient, createAnalyzerClient } from "./analyzer/client";
import type { Lease } from "./analyzer/offscreenLifecycle";
import { createSwPort } from "./analyzer/swPort";

const enc = new TextEncoder();
const lease: Lease = { release: () => undefined };

class FakeWorker {
  static made: unknown[][] = [];
  onmessage: unknown = null;
  onerror: unknown = null;
  onmessageerror: unknown = null;
  constructor(...args: unknown[]) {
    FakeWorker.made.push(args);
  }
  postMessage(): void {}
  terminate(): void {}
}

const decodeLibs = vi.fn(() => Promise.resolve(new Map<string, string>()));
const analyzeYielding = vi.fn(() => Promise.resolve({ status: "unavailable", reason: "analyzer-error" } as const));

async function boot(): Promise<AnalyzerClient> {
  const pair = runtimePair();
  vi.doMock("wxt/browser", () => ({ browser: { runtime: pair.off } }));
  vi.doMock("./indexer/ts/libBlob", () => ({ LIB_BLOB: "spy-blob" }));
  vi.doMock("./indexer/ts/libCodec", () => ({ decodeLibs }));
  vi.doMock("./indexer/ts/analyzerHost", async (orig) => ({
    ...(await orig<typeof import("./indexer/ts/analyzerHost")>()),
    analyzeYielding,
  }));
  await import("../entrypoints/offscreen/main");
  return createAnalyzerClient({
    port: createSwPort({ runtime: pair.sw, offscreen: { acquire: async () => lease } }),
    runtimeId: RUNTIME_ID,
    offscreenUrl: OFFSCREEN_URL,
    forceRelease: () => undefined,
  });
}

const request = (language: string, files: Record<string, string>) => ({
  key: key(),
  language,
  files: {
    kind: "bytes" as const,
    entries: Object.entries(files).map(([p, t]) => ({ path: p, bytes: enc.encode(t) })),
  },
  inputComplete: true,
});

beforeEach(() => {
  FakeWorker.made = [];
  decodeLibs.mockClear();
  analyzeYielding.mockClear();
  vi.stubGlobal("Worker", FakeWorker);
});
afterEach(() => {
  vi.resetModules();
  vi.doUnmock("wxt/browser");
  vi.doUnmock("./indexer/ts/libBlob");
  vi.doUnmock("./indexer/ts/libCodec");
  vi.doUnmock("./indexer/ts/analyzerHost");
  vi.unstubAllGlobals();
});

describe("offscreen entry: lazy provider loading", { timeout: 30_000 }, () => {
  it("G5: boot alone decodes nothing; the TypeScript libs are not touched until a TypeScript request", async () => {
    await boot();
    expect(decodeLibs).not.toHaveBeenCalled();
  });

  it("G5: a Python request never decodes the TypeScript libs", async () => {
    const client = await boot();
    const req = request("python", { "a.py": "x = 1\n" });
    const pending = client.analyze(req);
    await vi.waitFor(() => expect(FakeWorker.made).toHaveLength(1));
    await client.cancel(req.key);
    await pending;
    expect(decodeLibs).not.toHaveBeenCalled();
  });

  it("G5 (control): the first TypeScript request decodes the libs, and later ones reuse that decode", async () => {
    const client = await boot();
    await client.analyze(request("typescript", { "src/a.ts": "export const x = 1;\n" }));
    await client.analyze(request("typescript", { "src/b.ts": "export const y = 2;\n" }));
    expect(decodeLibs).toHaveBeenCalledTimes(1);
    expect(decodeLibs).toHaveBeenCalledWith("spy-blob");
    expect(analyzeYielding).toHaveBeenCalledTimes(2);
  });

  it("Python request: spawns the one pinned worker and never runs the TypeScript analyzer", async () => {
    const client = await boot();
    const req = request("python", { "a.py": "x = 1\n" });
    const pending = client.analyze(req);
    await vi.waitFor(() => expect(FakeWorker.made).toHaveLength(1));
    expect(FakeWorker.made[0]).toEqual(["/pyWorker.js"]);
    expect(analyzeYielding).not.toHaveBeenCalled();
    await client.cancel(req.key);
    await pending;
    expect(analyzeYielding).not.toHaveBeenCalled();
  });

  it("TypeScript request (control): runs the TypeScript analyzer and spawns no worker", async () => {
    const client = await boot();
    await client.analyze(request("typescript", { "src/a.ts": "export const x = 1;\n" }));
    expect(analyzeYielding).toHaveBeenCalledTimes(1);
    expect(FakeWorker.made).toHaveLength(0);
  });
});
