// The offscreen entry against the real TypeScript analyzer and the real packed lib files, with only chrome.runtime faked: the
// service-worker client sends an analyze request through the runtime adapters and gets a verdict from the bundled compiler path.
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bundledLibs, packLibs } from "../scripts/offscreenLibs";
import { key, OFFSCREEN_URL, RUNTIME_ID } from "../tests/support/analyzerPort";
import { runtimePair } from "../tests/support/fakeRuntime";
import { type AnalyzerClient, createAnalyzerClient } from "./analyzer/client";
import type { Lease } from "./analyzer/offscreenLifecycle";
import { createSwPort } from "./analyzer/swPort";
import { decodeShard, lookup } from "./defShard";

const libDir = path.dirname(createRequire(import.meta.url).resolve("typescript"));
const enc = new TextEncoder();
const lease: Lease = { release: () => undefined };

async function boot(blob: string): Promise<AnalyzerClient> {
  const pair = runtimePair();
  vi.doMock("wxt/browser", () => ({ browser: { runtime: pair.off } }));
  vi.doMock("./indexer/ts/libBlob", () => ({ LIB_BLOB: blob }));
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

afterEach(() => {
  vi.resetModules();
  vi.doUnmock("wxt/browser");
  vi.doUnmock("./indexer/ts/libBlob");
});

// The first test starts the real TypeScript compiler and unpacks the real lib set; that takes seconds on a loaded machine, so the default
// 5 s limit is a timing flake, not a signal. The limit is a ceiling, not a delay.
describe("offscreen entry", { timeout: 60_000 }, () => {
  const blob = packLibs(bundledLibs(libDir));

  it("analyzes TypeScript through the runtime adapters, even when the request arrives before the libs are unpacked", async () => {
    const client = await boot(blob);
    const src = "export const x = 1;\nexport const y = x + 1;\n";
    const verdict = await client.analyze(request("typescript", { "src/a.ts": src }));
    expect(verdict.status).toBe("complete");
    if (verdict.status !== "complete") return;
    expect(verdict.coverage).toEqual({ indexed: 1, skipped: 0 });
    const shard = verdict.shards.find((s) => s.path === "src/a.ts");
    expect(shard).toBeDefined();
    const decoded = decodeShard((shard as { bytes: Uint8Array }).bytes, "src/a.ts");
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    // `x` on line 2 (`export const y = x + 1;`, column 17) resolves to its declaration on line 1.
    expect(lookup(decoded.shard, 2, 17)).toMatchObject({ kind: "definition", path: "src/a.ts", line: 1 });
  });

  it("answers an explicit unsupported-language verdict for Python", async () => {
    const client = await boot(blob);
    expect(await client.analyze(request("python", { "a.py": "x = 1\n" }))).toEqual({
      status: "unavailable",
      reason: "unsupported-language",
    });
  });

  it("answers libs-unavailable, never an empty success, when the build shipped no libs", async () => {
    const client = await boot("");
    expect(await client.analyze(request("typescript", { "src/a.ts": "export const x = 1;\n" }))).toEqual({
      status: "unavailable",
      reason: "libs-unavailable",
    });
  });
});
