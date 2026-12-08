import { afterEach, describe, expect, it, vi } from "vitest";
import { key } from "../../tests/support/analyzerPort";
import { type FakeWorker, fakeKeepAlive, fakeWorker } from "../../tests/support/fakeWorker";
import { startOffscreenHandler } from "../indexer/ts/offscreenHandler";
import { makeSnapshotIdentity, type SnapshotIdentity } from "../snapshot/identity";
import { wrap } from "./protocol";
import type { SwAnalyzerEnv } from "./swWiring";
import { createWorkerScopePort, PARENT_SENDER } from "./workerScopePort";
import { createWorkerSwAnalyzer } from "./workerWiring";

type Analyze = NonNullable<Parameters<typeof startOffscreenHandler>[0]["analyze"]>;

const runtime = { id: "codebax@codebax.invalid", getURL: (p: string) => `moz-extension://uuid/${p}` };
const identity = makeSnapshotIdentity({ repoId: 7, sha: "a".repeat(40), owner: "o", repo: "r" }) as SnapshotIdentity;
const files = new Map([
  ["src/a.ts", Uint8Array.of(1, 2, 3)],
  ["tsconfig.json", new TextEncoder().encode("{}")],
]);
const complete: Analyze = (req) =>
  ({
    status: "complete",
    cacheable: true,
    shards: new Map(req.files),
    coverage: { files: { indexed: req.files.size, skipped: 0 } },
  }) as never;

afterEach(() => vi.useRealTimers());

/** The event page side composed for real, against Workers whose scope runs the real offscreen handler (the analyzer is a stub). */
function setup(analyze: Analyze, clientOptions?: SwAnalyzerEnv["clientOptions"]) {
  const workers: FakeWorker[] = [];
  const stops: (() => void)[] = [];
  const ka = fakeKeepAlive();
  const stored: unknown[] = [];
  const sw = createWorkerSwAnalyzer({
    runtime,
    spawn: () => {
      const w = fakeWorker();
      workers.push(w);
      stops.push(
        startOffscreenHandler({
          port: createWorkerScopePort({ scope: w.scope }),
          runtimeId: PARENT_SENDER.id,
          swUrl: PARENT_SENDER.url,
          getLibFiles: () => new Map(),
          resolveRef: () => null,
          schedule: (run) => void queueMicrotask(run),
          analyze,
        }),
      );
      return w;
    },
    keepAlive: ka.keepAlive,
    openStore: async () => ({
      putSnapshot: async (k, shards) => {
        stored.push([k, [...shards.keys()]]);
        return { ok: true, deduped: false, evicted: 0 };
      },
      close: () => undefined,
    }),
    ...(clientOptions === undefined ? {} : { clientOptions }),
  });
  return {
    sw,
    workers,
    ka,
    stored,
    stopAll: () => {
      for (const s of stops) s();
    },
  };
}

describe("createWorkerSwAnalyzer", () => {
  it("does nothing until the first use: no Worker, no timer", () => {
    const { workers, ka } = setup(complete);
    expect(workers).toHaveLength(0);
    expect(ka.state.started).toBe(0);
  });

  it("analyzes through the Worker, caches a complete verdict, then terminates the Worker and stops the keep-alive", async () => {
    const { sw, workers, ka, stored, stopAll } = setup(complete);
    const reply = await sw.analyze({ identity, language: "typescript", files, coverage: { complete: true } });
    stopAll();
    expect(reply).toEqual({ status: "complete", indexed: 2, skipped: 0, cached: true });
    expect(stored).toHaveLength(1);
    expect(workers).toHaveLength(1);
    expect(workers[0]?.terminated).toBe(true);
    expect(ka.state.started).toBe(1);
    expect(ka.state.pings).toBeGreaterThanOrEqual(1);
    expect(ka.state.timers.size).toBe(0);
  });

  it("keeps the timer running for exactly the duration of the job", async () => {
    let finish: (() => void) | undefined;
    const slow: Analyze = (req) =>
      new Promise((resolve) => {
        finish = () => resolve(complete(req) as never);
      }) as never;
    const { sw, ka, stopAll } = setup(slow);
    const running = sw.analyze({ identity, language: "typescript", files, coverage: { complete: true } });
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect(ka.state.timers.size).toBe(1);
    ka.tick();
    ka.tick();
    finish?.();
    expect((await running).status).toBe("complete");
    stopAll();
    expect(ka.state.timers.size).toBe(0);
    expect(ka.state.pings).toBe(3);
  });

  it("keeps the single job slot: a second key while one runs is refused busy, not queued", async () => {
    let finish: (() => void) | undefined;
    const slow: Analyze = (req) =>
      new Promise((resolve) => {
        finish = () => resolve(complete(req) as never);
      }) as never;
    const { sw, workers, stopAll } = setup(slow);
    const entries = [{ path: "src/a.ts", bytes: Uint8Array.of(1) }];
    const first = sw
      .client()
      .analyze({ key: key(), language: "typescript", files: { kind: "bytes", entries }, inputComplete: true });
    await vi.waitFor(() => expect(finish).toBeDefined());
    const second = await sw.client().analyze({
      key: key("b".repeat(40)),
      language: "typescript",
      files: { kind: "bytes", entries },
      inputComplete: true,
    });
    expect(second).toEqual({ status: "unavailable", reason: "busy" });
    finish?.();
    await first;
    stopAll();
    expect(workers).toHaveLength(1);
  });

  it("a Worker crash mid-job fails the job closed (timeout) and the next job spawns a fresh Worker", async () => {
    vi.useFakeTimers();
    const hang: Analyze = () => new Promise(() => undefined) as never;
    const { sw, workers, ka } = setup(hang, { timeoutMs: 1_000, cancelAckMs: 10, releaseMs: 100 });
    const running = sw.analyze({ identity, language: "typescript", files, coverage: { complete: true } });
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0]?.fail("error");
    expect(workers[0]?.terminated).toBe(true);
    expect(ka.state.timers.size).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await running).toEqual({ status: "unavailable", reason: "timeout" });
    void sw.analyze({ identity, language: "typescript", files, coverage: { complete: true } });
    await vi.waitFor(() => expect(workers).toHaveLength(2));
  });

  it("drops a reply for the live request when it comes from an old, terminated Worker (sender check, not an unknown id)", async () => {
    vi.useFakeTimers();
    const hang: Analyze = () => new Promise(() => undefined) as never;
    const { sw, workers } = setup(hang, { timeoutMs: 1_000, cancelAckMs: 10, releaseMs: 100 });
    // Job A on workers[0]: the Worker crashes, the job times out, workers[0] is terminated and no longer owned.
    const a = sw.analyze({ identity, language: "typescript", files, coverage: { complete: true } });
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0]?.fail("error");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await a).toEqual({ status: "unavailable", reason: "timeout" });
    // Job B on workers[1]: its request id is real and pending.
    let settled: unknown;
    const b = sw.analyze({ identity, language: "typescript", files, coverage: { complete: true } }).then((r) => {
      settled = r;
      return r;
    });
    await vi.waitFor(() => expect(workers[1]?.posted).toHaveLength(1));
    const pendingId = (workers[1]?.posted[0] as { id?: string } | undefined)?.id ?? "";
    expect(pendingId).not.toBe("");
    // A well-formed terminal reply for B's id, delivered by the OLD Worker: it must not settle B.
    workers[0]?.emit(
      wrap({ type: "result", id: pendingId, verdict: { status: "unavailable", reason: "analyzer-error" } }),
    );
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).toBeUndefined();
    // The same reply from the owned Worker does settle it, so the id and the message were valid.
    workers[1]?.emit(
      wrap({ type: "result", id: pendingId, verdict: { status: "unavailable", reason: "analyzer-error" } }),
    );
    expect(await b).toEqual({ status: "unavailable", reason: "analyzer-error" });
  });
});
