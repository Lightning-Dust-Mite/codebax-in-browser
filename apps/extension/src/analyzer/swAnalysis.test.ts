import { describe, expect, it, vi } from "vitest";
import { makeSnapshotIdentity, type SnapshotIdentity } from "../snapshot/identity";
import { PY_ANALYZER, TS_ANALYZER } from "./analysisKey";
import type { AnalyzeInput, AnalyzerClient, ClientVerdict } from "./client";
import { LIMITS } from "./protocol";
import { type AnalysisDeps, type AnalysisJob, createAnalysis, payloadOf, SW_MAX_PAYLOAD_BYTES } from "./swAnalysis";

const identity = makeSnapshotIdentity({ repoId: 5, sha: "d".repeat(40), owner: "o", repo: "r" }) as SnapshotIdentity;
const bytes = (n: number): Uint8Array => new Uint8Array(n).fill(7);
const job = (over: Partial<AnalysisJob> = {}): AnalysisJob => ({
  identity,
  language: "typescript",
  files: new Map([
    ["src/a.ts", bytes(4)],
    ["tsconfig.json", bytes(2)],
  ]),
  coverage: { complete: true },
  ...over,
});
const shard = { path: "src/a.ts", bytes: Uint8Array.of(9) };
const complete: ClientVerdict = { status: "complete", shards: [shard], coverage: { indexed: 1, skipped: 0 } };
const busy: ClientVerdict = { status: "unavailable", reason: "busy" };

function harness(script: ClientVerdict[], over: Partial<AnalysisDeps> = {}, realSleep = false) {
  const calls: AnalyzeInput[] = [];
  const cancels: unknown[] = [];
  const put = vi.fn(async () => ({ ok: true as const, deduped: false, evicted: 0 }));
  const close = vi.fn();
  const openStore = vi.fn(async () => ({ putSnapshot: put, close }));
  const sleeps: number[] = [];
  const client: AnalyzerClient = {
    async analyze(input) {
      calls.push(input);
      return script[Math.min(calls.length - 1, script.length - 1)] as ClientVerdict;
    },
    async cancel(k) {
      cancels.push(k);
      return "acked";
    },
    dispose: () => undefined,
  };
  const clientFactory = vi.fn(() => client);
  const base: AnalysisDeps = { client: clientFactory, openStore };
  if (!realSleep) base.sleep = async (ms) => void sleeps.push(ms);
  const run = createAnalysis({ ...base, ...over });
  return { run, calls, cancels, put, close, openStore, sleeps, clientFactory };
}

describe("createAnalysis", () => {
  it("publishes a complete verdict under the verified key and replies with counts only", async () => {
    const h = harness([complete]);
    const reply = await h.run(job());
    expect(reply).toEqual({ status: "complete", indexed: 1, skipped: 0, cached: true });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.key).toMatchObject({ repoId: 5, sha: "d".repeat(40) });
    expect(h.calls[0]?.key.configFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(h.calls[0]).toMatchObject({ language: "typescript", inputComplete: true });
    expect(h.put).toHaveBeenCalledTimes(1);
    expect(h.put).toHaveBeenCalledWith(h.calls[0]?.key, new Map([["src/a.ts", shard.bytes]]));
    expect(h.close).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(reply)).not.toContain("src/a.ts");
  });

  it("hands the job's onProgress to the client on every attempt and adds none when absent", async () => {
    const onProgress = vi.fn();
    const h = harness([busy, complete]);
    await h.run(job({ onProgress }));
    expect(h.calls).toHaveLength(2);
    expect(h.calls.every((c) => c.onProgress === onProgress)).toBe(true);
    const bare = harness([complete]);
    await bare.run(job());
    expect(bare.calls[0]).not.toHaveProperty("onProgress");
  });

  it("passes inputComplete=false through and publishes a partial verdict flagged partial, replying with cached (ADR-0007 A5)", async () => {
    const partial: ClientVerdict = {
      status: "partial",
      reasons: ["input-incomplete"],
      shards: [shard],
      coverage: { indexed: 1, skipped: 0 },
    };
    const h = harness([partial]);
    const reply = await h.run(job({ coverage: { complete: false } }));
    expect(h.calls[0]?.inputComplete).toBe(false);
    expect(reply).toEqual({ status: "partial", reasons: ["input-incomplete"], indexed: 1, skipped: 0, cached: true });
    expect(h.put).toHaveBeenCalledTimes(1);
    expect(h.put).toHaveBeenCalledWith(h.calls[0]?.key, new Map([["src/a.ts", shard.bytes]]), {
      completeness: "partial",
    });
    expect(h.close).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(reply)).not.toContain("src/a.ts"); // counts and reason codes only
  });

  it("a partial verdict whose store cannot be opened or written still replies partial, with cached false", async () => {
    const partial: ClientVerdict = {
      status: "partial",
      reasons: ["index-partial"],
      shards: [shard],
      coverage: { indexed: 1, skipped: 0 },
    };
    const down = harness([partial], {
      openStore: async () => {
        throw new Error("idb closed");
      },
    });
    expect(await down.run(job())).toEqual({
      status: "partial",
      reasons: ["index-partial"],
      indexed: 1,
      skipped: 0,
      cached: false,
    });
  });

  it("never publishes a Python partial verdict", async () => {
    const partial: ClientVerdict = {
      status: "partial",
      reasons: ["index-partial"],
      shards: [shard],
      coverage: { indexed: 1, skipped: 0 },
    };
    const h = harness([partial]);
    const reply = await h.run(job({ language: "python" }));
    expect(reply).toMatchObject({ status: "partial", cached: false });
    expect(h.put).not.toHaveBeenCalled();
  });

  it("maps an unavailable verdict to an unavailable reply and never opens the store", async () => {
    const h = harness([{ status: "unavailable", reason: "libs-unavailable" }]);
    expect(await h.run(job())).toEqual({ status: "unavailable", reason: "libs-unavailable" });
    expect(h.openStore).not.toHaveBeenCalled();
  });

  it("still answers complete (cached: false) when the store cannot be opened or written", async () => {
    const down = harness([complete], {
      openStore: async () => {
        throw new Error("idb closed");
      },
    });
    expect(await down.run(job())).toEqual({ status: "complete", indexed: 1, skipped: 0, cached: false });
    const full = harness([complete]);
    full.put.mockResolvedValueOnce({ ok: false, reason: "quota" } as never);
    expect(await full.run(job())).toEqual({ status: "complete", indexed: 1, skipped: 0, cached: false });
    expect(full.close).toHaveBeenCalledTimes(1);
  });

  it("retries busy with growing, capped backoff and the SAME payload object, then succeeds", async () => {
    const h = harness([busy, busy, complete], { backoff: { attempts: 4, baseMs: 100, maxMs: 150 } });
    expect(await h.run(job())).toMatchObject({ status: "complete" });
    expect(h.calls).toHaveLength(3);
    expect(h.sleeps).toEqual([100, 150]);
    expect(h.calls[1]?.files).toBe(h.calls[0]?.files);
    expect(h.calls[2]?.files).toBe(h.calls[0]?.files);
  });

  it("gives up after the attempt budget and reports busy; it does not sleep after the last attempt", async () => {
    const h = harness([busy], { backoff: { attempts: 3, baseMs: 10, maxMs: 1000 } });
    expect(await h.run(job())).toEqual({ status: "unavailable", reason: "busy" });
    expect(h.calls).toHaveLength(3);
    expect(h.sleeps).toEqual([10, 20]);
  });

  it("retries send-failed but treats every other unavailable reason as final", async () => {
    const h = harness([{ status: "unavailable", reason: "send-failed" }, complete]);
    expect(await h.run(job())).toMatchObject({ status: "complete" });
    for (const reason of ["timeout", "offscreen-error", "protocol-error", "conflicting-request"] as const) {
      const f = harness([{ status: "unavailable", reason }, complete]);
      expect(await f.run(job())).toEqual({ status: "unavailable", reason });
      expect(f.calls).toHaveLength(1);
    }
  });

  it("builds no client for a payload that is too large and replies unavailable", async () => {
    const tooMany = new Map<string, Uint8Array>();
    for (let i = 0; i <= LIMITS.maxFiles; i++) tooMany.set(`f${String(i)}.ts`, new Uint8Array(0));
    const h = harness([complete]);
    expect(await h.run(job({ files: tooMany }))).toEqual({ status: "unavailable", reason: "payload-too-large" });
    expect(h.clientFactory).not.toHaveBeenCalled();
  });

  it("caps the SW payload below the protocol limit: exactly the cap is accepted, one byte more is refused without a client", async () => {
    expect(SW_MAX_PAYLOAD_BYTES).toBeLessThan(LIMITS.maxTotalBytes);
    const sized = (n: number): Map<string, Uint8Array> =>
      new Map([["src/a.ts", { byteLength: n } as unknown as Uint8Array]]);
    expect(payloadOf(sized(SW_MAX_PAYLOAD_BYTES))).not.toBeNull();
    expect(payloadOf(sized(SW_MAX_PAYLOAD_BYTES + 1))).toBeNull();
    const h = harness([complete]);
    expect(await h.run(job({ files: sized(SW_MAX_PAYLOAD_BYTES + 1) }))).toEqual({
      status: "unavailable",
      reason: "payload-too-large",
    });
    expect(h.clientFactory).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(0);
  });

  it("stops retrying when the request is aborted between attempts", async () => {
    const ac = new AbortController();
    const h = harness([busy], { signal: ac.signal, sleep: async () => ac.abort() });
    expect(await h.run(job())).toEqual({ status: "unavailable", reason: "cancelled" });
    expect(h.calls).toHaveLength(1);
  });

  it("cancels the running job when the request is aborted while it is in flight", async () => {
    const ac = new AbortController();
    const cancels: unknown[] = [];
    let settle: (v: ClientVerdict) => void = () => undefined;
    let started = false;
    const run = createAnalysis({
      signal: ac.signal,
      client: () => ({
        analyze: () =>
          new Promise<ClientVerdict>((r) => {
            started = true;
            settle = r;
          }),
        cancel: async (k) => {
          cancels.push(k);
          settle({ status: "unavailable", reason: "cancelled" });
          return "acked";
        },
        dispose: () => undefined,
      }),
      openStore: async () => {
        throw new Error("not expected");
      },
    });
    const pending = run(job());
    await vi.waitFor(() => expect(started).toBe(true));
    ac.abort();
    expect(await pending).toEqual({ status: "unavailable", reason: "cancelled" });
    expect(cancels).toHaveLength(1);
  });

  it("hands the client's cancel outcome to onCancel when an abort cancels the running job", async () => {
    const ac = new AbortController();
    const seen: Promise<string>[] = [];
    let settle: (v: ClientVerdict) => void = () => undefined;
    let started = false;
    const run = createAnalysis({
      client: () => ({
        analyze: () =>
          new Promise<ClientVerdict>((r) => {
            started = true;
            settle = r;
          }),
        cancel: async () => {
          settle({ status: "unavailable", reason: "cancelled" });
          return "ack-timeout";
        },
        dispose: () => undefined,
      }),
      openStore: async () => {
        throw new Error("not expected");
      },
    });
    const pending = run(job({ signal: ac.signal, onCancel: (o) => void seen.push(o) }));
    await vi.waitFor(() => expect(started).toBe(true));
    ac.abort();
    expect(await pending).toEqual({ status: "unavailable", reason: "cancelled" });
    expect(seen).toHaveLength(1);
    expect(await seen[0]).toBe("ack-timeout");
  });

  it("a throwing onCancel does not change the cancelled verdict", async () => {
    const ac = new AbortController();
    let settle: (v: ClientVerdict) => void = () => undefined;
    let started = false;
    const run = createAnalysis({
      client: () => ({
        analyze: () =>
          new Promise<ClientVerdict>((r) => {
            started = true;
            settle = r;
          }),
        cancel: async () => {
          settle({ status: "unavailable", reason: "cancelled" });
          return "acked";
        },
        dispose: () => undefined,
      }),
      openStore: async () => {
        throw new Error("not expected");
      },
    });
    const pending = run(
      job({
        signal: ac.signal,
        onCancel: () => {
          throw new Error("observer");
        },
      }),
    );
    await vi.waitFor(() => expect(started).toBe(true));
    ac.abort();
    expect(await pending).toEqual({ status: "unavailable", reason: "cancelled" });
  });

  it("does not call onCancel when the job finishes without an abort", async () => {
    const h = harness([complete]);
    const onCancel = vi.fn();
    expect((await h.run(job({ signal: new AbortController().signal, onCancel }))).status).toBe("complete");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("never rejects: a throwing client becomes unavailable", async () => {
    const h = harness([complete], {
      client: () => {
        throw new Error("boom");
      },
    });
    expect(await h.run(job())).toEqual({ status: "unavailable", reason: "internal-error" });
  });

  it("a client verdict of protocol-error keeps its own label (only a module failure is internal-error)", async () => {
    const h = harness([{ status: "unavailable", reason: "protocol-error" }]);
    expect(await h.run(job())).toEqual({ status: "unavailable", reason: "protocol-error" });
  });

  it("uses the per-request signal of the job: abort ends the retry sleep and cancels", async () => {
    const ac = new AbortController();
    const h = harness([busy], { sleep: async () => ac.abort() });
    expect(await h.run(job({ signal: ac.signal }))).toEqual({ status: "unavailable", reason: "cancelled" });
    expect(h.calls).toHaveLength(1);
    const pre = new AbortController();
    pre.abort();
    const g = harness([complete]);
    expect(await g.run(job({ signal: pre.signal }))).toEqual({ status: "unavailable", reason: "cancelled" });
    expect(g.calls).toHaveLength(0);
  });

  it("does not poll: the default sleep arms one timer per pending retry and none otherwise", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout");
    try {
      const once = harness([complete], {}, true);
      await once.run(job());
      expect(timers).not.toHaveBeenCalled();
      const retried = harness([busy, busy, complete], { backoff: { attempts: 3, baseMs: 1, maxMs: 2 } }, true);
      expect(await retried.run(job())).toMatchObject({ status: "complete" });
      expect(timers).toHaveBeenCalledTimes(2);
    } finally {
      timers.mockRestore();
    }
  });
});

describe("payloadOf", () => {
  it("returns one bytes payload holding the loader's own buffers", () => {
    const b = bytes(3);
    const p = payloadOf(new Map([["a.ts", b]]));
    expect(p).toEqual({ kind: "bytes", entries: [{ path: "a.ts", bytes: b }] });
    expect(p?.kind === "bytes" && p.entries[0]?.bytes).toBe(b);
  });

  it("refuses rather than truncates beyond the total byte limit", () => {
    const big = { byteLength: LIMITS.maxTotalBytes + 1 } as unknown as Uint8Array;
    expect(payloadOf(new Map([["a.ts", big]]))).toBeNull();
  });
});

describe("createAnalysis chooses the analyzer by the job's language", () => {
  const pyFiles = (extra: Record<string, number> = {}) =>
    new Map<string, Uint8Array>([
      ["src/a.py", bytes(4)],
      ...Object.entries(extra).map(([k, n]): [string, Uint8Array] => [k, bytes(n)]),
    ]);

  it("keys a Python job with PY_ANALYZER and sends language python to the client and the store", async () => {
    const h = harness([complete]);
    expect(await h.run(job({ language: "python", files: pyFiles() }))).toMatchObject({
      status: "complete",
      cached: true,
    });
    expect(h.calls[0]).toMatchObject({ language: "python" });
    expect(h.calls[0]?.key.analyzer).toEqual(PY_ANALYZER);
    expect(h.put).toHaveBeenCalledWith(h.calls[0]?.key, expect.any(Map));
  });

  it("keys a TypeScript job with TS_ANALYZER, different from the Python key for the same snapshot", async () => {
    const ts = harness([complete]);
    const py = harness([complete]);
    await ts.run(job({ files: pyFiles() }));
    await py.run(job({ language: "python", files: pyFiles() }));
    expect(ts.calls[0]?.key.analyzer).toEqual(TS_ANALYZER);
    expect(ts.calls[0]?.key).not.toEqual(py.calls[0]?.key);
  });

  it("does not let a TypeScript config file change a Python key", async () => {
    const a = harness([complete]);
    const b = harness([complete]);
    await a.run(job({ language: "python", files: pyFiles() }));
    await b.run(job({ language: "python", files: pyFiles({ "tsconfig.json": 3, "pyproject.toml": 5 }) }));
    expect(a.calls[0]?.key).toEqual(b.calls[0]?.key);
  });
});
