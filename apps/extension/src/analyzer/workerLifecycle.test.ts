import { afterEach, describe, expect, it, vi } from "vitest";
import { type FakeWorker, fakeKeepAlive, fakeWorker } from "../../tests/support/fakeWorker";
import {
  createWorkerLifecycle,
  KEEP_ALIVE_INTERVAL_MS,
  keepAliveIntervalMs,
  MIN_KEEP_ALIVE_INTERVAL_MS,
  type WorkerLifecycle,
} from "./workerLifecycle";

function setup() {
  const workers: FakeWorker[] = [];
  const ka = fakeKeepAlive();
  const lifecycle = createWorkerLifecycle({
    spawn: () => {
      const w = fakeWorker();
      workers.push(w);
      return w;
    },
    keepAlive: ka.keepAlive,
  });
  return { lifecycle, workers, ka };
}

afterEach(() => vi.useRealTimers());

describe("createWorkerLifecycle: spawn and terminate", () => {
  it("does nothing until the first acquire: no Worker, no timer, no ping", () => {
    const { lifecycle, workers, ka } = setup();
    expect(workers).toHaveLength(0);
    expect(lifecycle.active).toBe(0);
    expect(lifecycle.keepingAlive).toBe(false);
    expect(ka.state).toMatchObject({ pings: 0, started: 0 });
  });

  it("spawns one Worker on the first acquire and reuses it for concurrent leases", async () => {
    const { lifecycle, workers } = setup();
    const [a, b] = await Promise.all([lifecycle.acquire(), lifecycle.acquire()]);
    expect(workers).toHaveLength(1);
    expect(lifecycle.active).toBe(2);
    a.release();
    expect(workers[0]?.terminated).toBe(false);
    b.release();
    expect(workers[0]?.terminated).toBe(true);
    expect(lifecycle.active).toBe(0);
  });

  it("terminates on the last release and spawns a fresh Worker on the next acquire", async () => {
    const { lifecycle, workers } = setup();
    (await lifecycle.acquire()).release();
    (await lifecycle.acquire()).release();
    expect(workers.map((w) => w.terminated)).toEqual([true, true]);
  });

  it("a double release counts once", async () => {
    const { lifecycle, workers } = setup();
    const a = await lifecycle.acquire();
    const b = await lifecycle.acquire();
    a.release();
    a.release();
    expect(lifecycle.active).toBe(1);
    expect(workers[0]?.terminated).toBe(false);
    b.release();
  });

  it("recycle terminates now and invalidates every lease (a stale release changes nothing)", async () => {
    const { lifecycle, workers } = setup();
    const stale = await lifecycle.acquire();
    await lifecycle.recycle();
    expect(workers[0]?.terminated).toBe(true);
    expect(lifecycle.active).toBe(0);
    const fresh = await lifecycle.acquire();
    stale.release();
    expect(lifecycle.active).toBe(1);
    expect(workers[1]?.terminated).toBe(false);
    fresh.release();
    expect(workers[1]?.terminated).toBe(true);
  });

  it.each(["error", "messageerror"] as const)(
    "a Worker %s event terminates it and invalidates its leases",
    async (type) => {
      const { lifecycle, workers } = setup();
      const lease = await lifecycle.acquire();
      workers[0]?.fail(type);
      expect(workers[0]?.terminated).toBe(true);
      expect(lifecycle.active).toBe(0);
      expect(lifecycle.keepingAlive).toBe(false);
      lease.release();
      expect(lifecycle.active).toBe(0);
    },
  );

  it("post goes to the live Worker and throws when none is running", async () => {
    const { lifecycle, workers } = setup();
    expect(() => lifecycle.post({ x: 1 })).toThrow(/no analyzer worker/);
    const lease = await lifecycle.acquire();
    lifecycle.post({ x: 1 });
    expect(workers[0]?.posted).toEqual([{ x: 1 }]);
    lease.release();
    expect(() => lifecycle.post({ x: 2 })).toThrow(/no analyzer worker/);
  });

  it("forwards messages from the current Worker only; a terminated Worker's late messages are dropped", async () => {
    const { lifecycle, workers } = setup();
    const seen: unknown[] = [];
    lifecycle.subscribe((m) => seen.push(m));
    (await lifecycle.acquire()).release(); // workers[0] terminated
    const lease = await lifecycle.acquire();
    workers[0]?.emit("old");
    workers[1]?.emit("new");
    expect(seen).toEqual(["new"]);
    lease.release();
  });

  it("one failing subscriber does not starve the others", async () => {
    const { lifecycle, workers } = setup();
    const seen: unknown[] = [];
    lifecycle.subscribe(() => {
      throw new Error("boom");
    });
    const off = lifecycle.subscribe((m) => seen.push(m));
    const lease = await lifecycle.acquire();
    workers[0]?.emit(1);
    off();
    workers[0]?.emit(2);
    expect(seen).toEqual([1]);
    lease.release();
  });
});

describe("createWorkerLifecycle: keep-alive only while a lease is held (ADR-0008 section 13)", () => {
  it("starts exactly one timer at the first lease, pings at once, and every interval after", async () => {
    const { lifecycle, ka } = setup();
    const a = await lifecycle.acquire();
    const b = await lifecycle.acquire();
    expect(lifecycle.keepingAlive).toBe(true);
    expect(ka.state.started).toBe(1);
    expect([...ka.state.timers.values()].map((t) => t.ms)).toEqual([KEEP_ALIVE_INTERVAL_MS]);
    expect(ka.state.pings).toBe(1);
    ka.tick();
    ka.tick();
    expect(ka.state.pings).toBe(3);
    a.release();
    expect(lifecycle.keepingAlive).toBe(true);
    b.release();
    expect(lifecycle.keepingAlive).toBe(false);
    expect(ka.state.timers.size).toBe(0);
    expect(ka.state.cleared).toBe(1);
  });

  it("the interval is at most 10 s, the only value spike E1 tested", () => {
    expect(KEEP_ALIVE_INTERVAL_MS).toBeLessThanOrEqual(10_000);
  });

  it("clamps a configured interval above 10 s down to 10 s", async () => {
    const ka = fakeKeepAlive();
    const lifecycle = createWorkerLifecycle({
      spawn: fakeWorker,
      keepAlive: { ...ka.keepAlive, intervalMs: 60_000 },
    });
    const lease = await lifecycle.acquire();
    expect([...ka.state.timers.values()].map((t) => t.ms)).toEqual([10_000]);
    lease.release();
  });

  it.each([
    ["absent", undefined, 10_000],
    ["NaN", Number.NaN, 10_000],
    ["Infinity", Number.POSITIVE_INFINITY, 10_000],
    ["-Infinity", Number.NEGATIVE_INFINITY, 10_000],
    ["zero", 0, 10_000],
    ["negative", -5, 10_000],
    ["below 1 ms", 0.5, 10_000],
    ["1 ms", 1, 1_000],
    ["below the 1 s minimum", 500, 1_000],
    ["inside the range", 5_000, 5_000],
    ["exactly 10 s", 10_000, 10_000],
    ["above 10 s", 60_000, 10_000],
  ])("normalises a configured interval that is %s to a value in [1 s, 10 s]", async (_n, configured, expected) => {
    expect(keepAliveIntervalMs(configured)).toBe(expected);
    expect(expected).toBeGreaterThanOrEqual(MIN_KEEP_ALIVE_INTERVAL_MS);
    const ka = fakeKeepAlive();
    const lifecycle = createWorkerLifecycle({
      spawn: fakeWorker,
      keepAlive: configured === undefined ? ka.keepAlive : { ...ka.keepAlive, intervalMs: configured },
    });
    const lease = await lifecycle.acquire();
    expect([...ka.state.timers.values()].map((t) => t.ms)).toEqual([expected]);
    lease.release();
  });

  it("regression: a first ping that ends the lifecycle leaves no timer, no negative lease count, and a clean next acquire", async () => {
    vi.useFakeTimers();
    const workers: FakeWorker[] = [];
    let lifecycle: WorkerLifecycle | undefined;
    let pings = 0;
    lifecycle = createWorkerLifecycle({
      spawn: () => {
        const w = fakeWorker();
        workers.push(w);
        return w;
      },
      keepAlive: {
        ping: () => {
          pings++;
          if (pings === 1) void lifecycle?.recycle(); // the very first ping recycles (synchronously ends the epoch)
          return Promise.resolve();
        },
      },
    });
    const stale = await lifecycle.acquire();
    expect(vi.getTimerCount()).toBe(0);
    expect(lifecycle.keepingAlive).toBe(false);
    expect(lifecycle.active).toBe(0);
    expect(workers[0]?.terminated).toBe(true);
    stale.release();
    expect(lifecycle.active).toBe(0);
    const fresh = await lifecycle.acquire();
    expect(workers).toHaveLength(2);
    expect(lifecycle.active).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    stale.release();
    expect(lifecycle.active).toBe(1);
    fresh.release();
    expect(lifecycle.active).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(workers[1]?.terminated).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pings).toBe(2);
  });

  it("stops on recycle and on a Worker crash, and restarts with the next lease", async () => {
    const { lifecycle, ka, workers } = setup();
    await lifecycle.acquire();
    await lifecycle.recycle();
    expect(ka.state.timers.size).toBe(0);
    const lease = await lifecycle.acquire();
    expect(ka.state.timers.size).toBe(1);
    workers[1]?.fail("error");
    expect(ka.state.timers.size).toBe(0);
    lease.release();
    expect(ka.state.started).toBe(2);
    expect(ka.state.cleared).toBe(2);
  });

  it("no timer survives a recycle racing an acquire", async () => {
    const { lifecycle, ka } = setup();
    const acquiring = lifecycle.acquire();
    const recycling = lifecycle.recycle();
    const lease = await acquiring;
    await recycling;
    lease.release();
    expect(ka.state.timers.size).toBe(0);
    expect(lifecycle.keepingAlive).toBe(false);
    expect(lifecycle.active).toBe(0);
  });

  it("a rejecting or throwing ping does not fail the lease", async () => {
    for (const ping of [
      () => Promise.reject(new Error("no")),
      () => {
        throw new Error("no");
      },
    ]) {
      const lifecycle = createWorkerLifecycle({ spawn: fakeWorker, keepAlive: { ...fakeKeepAlive().keepAlive, ping } });
      const lease = await lifecycle.acquire();
      expect(lifecycle.active).toBe(1);
      lease.release();
    }
  });

  it("uses the global timer functions by default, and clears them when idle", async () => {
    vi.useFakeTimers();
    const ping = vi.fn(async () => undefined);
    const lifecycle = createWorkerLifecycle({ spawn: fakeWorker, keepAlive: { ping } });
    const lease = await lifecycle.acquire();
    expect(ping).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ping).toHaveBeenCalledTimes(4);
    lease.release();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ping).toHaveBeenCalledTimes(4);
  });
});
