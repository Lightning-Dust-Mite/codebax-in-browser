import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type FakeWorker, fakeKeepAlive, fakeWorker } from "../../tests/support/fakeWorker";
import { startOffscreenHandler } from "../indexer/ts/offscreenHandler";
import { makeSnapshotIdentity, type SnapshotIdentity } from "../snapshot/identity";
import { openShardStore } from "../store/shardStore";
import { createWorkerScopePort, PARENT_SENDER } from "./workerScopePort";
import { createWorkerSwAnalyzer } from "./workerWiring";

// CIB-152 follow-up: the keep-alive lease for the whole analyzer job on the Firefox Worker host. The event page is unloaded about 30 s
// after the last extension API call (spike E1), so while a job runs the lease must keep the timer alive, and when it ends in any way
// nothing may keep running. A job that dies with the event page must leave no visible snapshot. Fake timers, no real browser.

type Analyze = NonNullable<Parameters<typeof startOffscreenHandler>[0]["analyze"]>;

const runtime = { id: "codebax@codebax.invalid", getURL: (p: string) => `moz-extension://uuid/${p}` };
const identity = makeSnapshotIdentity({ repoId: 7, sha: "a".repeat(40), owner: "o", repo: "r" }) as SnapshotIdentity;
const files = new Map([
  ["src/a.ts", Uint8Array.of(1, 2, 3)],
  ["tsconfig.json", new TextEncoder().encode("{}")],
]);
const job = { identity, language: "typescript", files, coverage: { complete: true } } as const;
const complete: Analyze = (req) =>
  ({
    status: "complete",
    cacheable: true,
    shards: new Map(req.files),
    coverage: { files: { indexed: req.files.size, skipped: 0 } },
  }) as never;

afterEach(() => vi.useRealTimers());

function setup(analyze: Analyze, factory: IDBFactory = new IDBFactory()) {
  const workers: FakeWorker[] = [];
  const stops: (() => void)[] = [];
  const ka = fakeKeepAlive();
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
    openStore: () => openShardStore({ factory }),
    clientOptions: { timeoutMs: 600_000, cancelAckMs: 50, releaseMs: 200 },
  });
  return { sw, workers, ka, factory, stopAll: () => stops.forEach((s) => void s()) };
}

describe("worker host keep-alive lease for a whole job", () => {
  it("holds the Worker and the timer for the full duration of a long index, pinging every interval", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    let finish: (() => void) | undefined;
    const slow: Analyze = (req) =>
      new Promise((resolve) => {
        finish = () => resolve(complete(req) as never);
      }) as never;
    const { sw, workers, ka, stopAll } = setup(slow);
    const running = sw.analyze(job);
    await vi.waitFor(() => expect(finish).toBeDefined());
    const pingsAtStart = ka.state.pings;
    expect(pingsAtStart).toBe(1);
    // 90 s of job time, three times the unload threshold: the lease stays, one timer, one ping per 10 s tick.
    for (let i = 0; i < 9; i++) {
      await vi.advanceTimersByTimeAsync(10_000);
      ka.tick();
      expect(workers[0]?.terminated).toBe(false);
      expect(ka.state.timers.size).toBe(1);
    }
    expect(ka.state.pings).toBe(pingsAtStart + 9);
    expect(ka.state.started).toBe(1);
    finish?.();
    expect((await running).status).toBe("complete");
    stopAll();
  });

  it("releases on completion: Worker terminated and timer cleared", async () => {
    const { sw, workers, ka, stopAll } = setup(complete);
    expect(await sw.analyze(job)).toMatchObject({ status: "complete", cached: true });
    stopAll();
    expect(workers[0]?.terminated).toBe(true);
    expect(ka.state.timers.size).toBe(0);
    expect(ka.state.cleared).toBe(ka.state.started);
  });

  it("releases on an analyzer error verdict", async () => {
    const failing: Analyze = () => ({ status: "unavailable", reason: "analyzer-error" }) as never;
    const { sw, workers, ka, stopAll } = setup(failing);
    expect(await sw.analyze(job)).toEqual({ status: "unavailable", reason: "analyzer-error" });
    stopAll();
    expect(workers[0]?.terminated).toBe(true);
    expect(ka.state.timers.size).toBe(0);
  });

  it("releases on a thrown analyzer", async () => {
    const throwing: Analyze = () => {
      throw new Error("boom");
    };
    const { sw, workers, ka, stopAll } = setup(throwing);
    expect((await sw.analyze(job)).status).toBe("unavailable");
    stopAll();
    expect(workers[0]?.terminated).toBe(true);
    expect(ka.state.timers.size).toBe(0);
  });

  it("releases on cancel, even when the analyzer never frees its resources", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const hang: Analyze = () => new Promise(() => undefined) as never;
    const { sw, workers, ka } = setup(hang);
    const ctl = new AbortController();
    const running = sw.analyze({ ...job, signal: ctl.signal });
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    expect(ka.state.timers.size).toBe(1);
    ctl.abort();
    expect(await running).toEqual({ status: "unavailable", reason: "cancelled" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(workers[0]?.terminated).toBe(true);
    expect(ka.state.timers.size).toBe(0);
  });

  it("releases on a client timeout", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const hang: Analyze = () => new Promise(() => undefined) as never;
    const { sw, workers, ka } = setup(hang);
    const running = sw.analyze(job);
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(700_000);
    expect(await running).toEqual({ status: "unavailable", reason: "timeout" });
    expect(workers[0]?.terminated).toBe(true);
    expect(ka.state.timers.size).toBe(0);
  });

  it("an event page unloaded mid-build leaves no visible snapshot", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const hang: Analyze = () => new Promise(() => undefined) as never;
    const first = setup(hang);
    void first.sw.analyze(job);
    await vi.waitFor(() => expect(first.workers).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(40_000);
    // Unload: the page and its Worker die with no reply and no store write. Nothing of the first page runs again.
    first.workers[0]?.terminate();
    first.stopAll();
    // The next event page, same database: the interrupted snapshot is not there, complete or partial.
    const store = await openShardStore({ factory: first.factory });
    try {
      expect(await store.list({ includePartial: true })).toEqual([]);
      const key = {
        host: "github.com",
        repoId: 7,
        sha: "a".repeat(40),
        configFingerprint: "x",
        analyzer: { id: "ts", version: "1" },
        schemaVersion: 1,
      } as const;
      expect((await store.getShard(key, "src/a.ts", { acceptPartial: true })).ok).toBe(false);
    } finally {
      store.close();
    }
    // And a fresh page indexes the same snapshot cleanly.
    const second = setup(complete, first.factory);
    expect(await second.sw.analyze(job)).toMatchObject({ status: "complete", cached: true });
    second.stopAll();
    const after = await openShardStore({ factory: first.factory });
    expect(await after.list()).toHaveLength(1);
    after.close();
  });
});
