import { afterEach, describe, expect, it, vi } from "vitest";
import { key } from "../../tests/support/analyzerPort";
import { fakeRuntime, runtimePair } from "../../tests/support/fakeRuntime";
import { startOffscreenHandler } from "../indexer/ts/offscreenHandler";
import { makeSnapshotIdentity, type SnapshotIdentity } from "../snapshot/identity";
import { createOffscreenPort } from "./offscreenPort";
import { createSwAnalyzer, type SwAnalyzerEnv } from "./swWiring";

function fakeApi() {
  const api = {
    exists: false,
    creates: 0,
    closes: 0,
    hasDocument: async () => api.exists,
    createDocument: async () => {
      api.creates++;
      api.exists = true;
    },
    closeDocument: async () => {
      api.closes++;
      api.exists = false;
    },
  };
  return api;
}
const openStore: SwAnalyzerEnv["openStore"] = async () => ({
  putSnapshot: async () => ({ ok: true, deduped: false, evicted: 0 }),
  close: () => undefined,
});
const input = {
  key: key(),
  language: "typescript",
  files: { kind: "bytes" as const, entries: [{ path: "src/a.ts", bytes: Uint8Array.of(1, 2) }] },
  inputComplete: true,
};

afterEach(() => vi.useRealTimers());

describe("createSwAnalyzer", () => {
  it("does nothing until the first use: no listener, no message, no offscreen document", () => {
    const rt = fakeRuntime();
    const api = fakeApi();
    createSwAnalyzer({ runtime: rt, host: { kind: "offscreen", api }, openStore });
    expect(rt.listeners.size).toBe(0);
    expect(rt.sent).toEqual([]);
    expect(api.creates + api.closes).toBe(0);
  });

  it("builds the client on the first use and reuses it after", () => {
    const rt = fakeRuntime();
    const sw = createSwAnalyzer({ runtime: rt, host: { kind: "offscreen", api: fakeApi() }, openStore });
    const first = sw.client();
    expect(rt.listeners.size).toBe(1);
    expect(sw.client()).toBe(first);
    expect(rt.listeners.size).toBe(1);
  });

  it("forceRelease recycles the offscreen document: a cancelled job that never releases closes it", async () => {
    vi.useFakeTimers();
    const rt = fakeRuntime();
    const api = fakeApi();
    const sw = createSwAnalyzer({
      runtime: rt,
      host: { kind: "offscreen", api },
      openStore,
      clientOptions: { timeoutMs: 600_000, cancelAckMs: 10, releaseMs: 100 },
    });
    const analyzing = sw.client().analyze(input);
    await vi.advanceTimersByTimeAsync(1);
    expect(api.creates).toBe(1);
    const cancelling = sw.client().cancel(input.key);
    expect(await analyzing).toEqual({ status: "unavailable", reason: "cancelled" });
    await vi.advanceTimersByTimeAsync(50);
    expect(api.closes).toBe(0); // the release window is still open
    await vi.advanceTimersByTimeAsync(100);
    expect(await cancelling).toBe("ack-timeout");
    expect(api.closes).toBe(1);
    expect(api.exists).toBe(false);
  });
});

type Analyze = NonNullable<Parameters<typeof startOffscreenHandler>[0]["analyze"]>;

describe("the whole service-worker path against a fake offscreen side", () => {
  const identity = makeSnapshotIdentity({ repoId: 7, sha: "a".repeat(40), owner: "o", repo: "r" }) as SnapshotIdentity;

  function setup(analyze: Analyze) {
    const pair = runtimePair();
    const api = fakeApi();
    const stop = startOffscreenHandler({
      port: createOffscreenPort({ runtime: pair.off }),
      runtimeId: pair.off.id,
      swUrl: pair.off.getURL("background.js"),
      getLibFiles: () => new Map(),
      resolveRef: () => null,
      schedule: (run) => void queueMicrotask(run),
      analyze,
    });
    const stored: unknown[] = [];
    const sw = createSwAnalyzer({
      runtime: pair.sw,
      host: { kind: "offscreen", api },
      openStore: async () => ({
        putSnapshot: async (k, shards, options) => {
          stored.push(options === undefined ? [k, [...shards.keys()]] : [k, [...shards.keys()], options]);
          return { ok: true, deduped: false, evicted: 0 };
        },
        close: () => undefined,
      }),
    });
    return { sw, api, stored, stop };
  }

  it("accepts the key it builds (protocol limits), analyzes, caches a complete verdict and closes the document", async () => {
    const seen: { language: string; inputComplete: boolean }[] = [];
    const analyze: Analyze = (req) => {
      seen.push({ language: req.language, inputComplete: req.inputComplete });
      return {
        status: "complete",
        cacheable: true,
        shards: new Map(req.files),
        coverage: { files: { indexed: req.files.size, skipped: 0 } },
      } as never;
    };
    const { sw, api, stored, stop } = setup(analyze);
    const files = new Map([
      ["src/a.ts", Uint8Array.of(1, 2, 3)],
      ["tsconfig.json", new TextEncoder().encode("{}")],
    ]);
    const reply = await sw.analyze({ identity, language: "typescript", files, coverage: { complete: true } });
    stop();
    expect(reply).toEqual({ status: "complete", indexed: 2, skipped: 0, cached: true });
    expect(seen).toEqual([{ language: "typescript", inputComplete: true }]);
    expect(stored).toHaveLength(1);
    expect(api.creates).toBe(1);
    await vi.waitFor(() => expect(api.closes).toBe(1));
  });

  it("reports an incomplete input as partial and stores it flagged partial, never as complete (ADR-0007 A5)", async () => {
    const analyze: Analyze = () =>
      ({
        status: "partial",
        cacheable: false,
        reasons: ["input-incomplete"],
        shards: new Map([["src/a.ts", Uint8Array.of(1)]]),
        coverage: { files: { indexed: 1, skipped: 0 } },
      }) as never;
    const { sw, stored, stop } = setup(analyze);
    const files = new Map([["src/a.ts", Uint8Array.of(1)]]);
    const reply = await sw.analyze({ identity, language: "typescript", files, coverage: { complete: false } });
    stop();
    expect(reply).toEqual({ status: "partial", reasons: ["input-incomplete"], indexed: 1, skipped: 0, cached: true });
    expect(stored).toEqual([[expect.anything(), ["src/a.ts"], { completeness: "partial" }]]);
  });

  it("with no host, analyze answers unavailable/no-host and builds no client, port, listener, message or document", async () => {
    const rt = fakeRuntime();
    const sw = createSwAnalyzer({ runtime: rt, host: { kind: "none" }, openStore });
    const job = {
      identity: {} as SnapshotIdentity,
      language: "typescript" as const,
      files: new Map([["src/a.ts", Uint8Array.of(1)]]),
      coverage: { complete: true },
    };
    expect(await sw.analyze(job)).toEqual({ status: "unavailable", reason: "no-host" });
    expect(await sw.analyze(job)).toEqual({ status: "unavailable", reason: "no-host" });
    expect(rt.listeners.size).toBe(0);
    expect(rt.sent).toEqual([]);
  });
});
