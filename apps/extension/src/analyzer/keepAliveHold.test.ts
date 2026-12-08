import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeKeepAlive } from "../../tests/support/fakeWorker";
import { createKeepAliveHold } from "./keepAliveHold";

// CIB-152 follow-up: the keep-alive around the snapshot download and the analysis step, before and beside the Worker lease.

afterEach(() => vi.useRealTimers());

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe("createKeepAliveHold", () => {
  it("does nothing until a wrapped call starts", () => {
    const ka = fakeKeepAlive();
    const hold = createKeepAliveHold(ka.keepAlive);
    hold.wrap(async () => 1);
    expect(ka.state.started).toBe(0);
    expect(ka.state.pings).toBe(0);
    expect(hold.active).toBe(0);
  });

  it("pings at once, then once per tick for the whole of a slow call, then stops", async () => {
    const ka = fakeKeepAlive();
    const hold = createKeepAliveHold(ka.keepAlive);
    const d = deferred<string>();
    const slow = hold.wrap((_x: number) => d.promise);
    const running = slow(1);
    expect(ka.state.pings).toBe(1);
    expect(ka.state.timers.size).toBe(1);
    expect([...ka.state.timers.values()][0]?.ms).toBe(10_000);
    for (let i = 0; i < 6; i++) ka.tick(); // 60 s of download
    expect(ka.state.pings).toBe(7);
    expect(ka.state.timers.size).toBe(1);
    d.resolve("done");
    expect(await running).toBe("done");
    expect(ka.state.timers.size).toBe(0);
    expect(hold.active).toBe(0);
  });

  it("stops when the call rejects, and the rejection reaches the caller", async () => {
    const ka = fakeKeepAlive();
    const hold = createKeepAliveHold(ka.keepAlive);
    const d = deferred<void>();
    const running = hold.wrap(() => d.promise)();
    d.reject(new Error("network"));
    await expect(running).rejects.toThrow("network");
    expect(ka.state.timers.size).toBe(0);
  });

  it("stops when the wrapped function throws synchronously", async () => {
    const ka = fakeKeepAlive();
    const hold = createKeepAliveHold(ka.keepAlive);
    await expect(
      hold.wrap((): Promise<void> => {
        throw new Error("sync");
      })(),
    ).rejects.toThrow("sync");
    expect(ka.state.timers.size).toBe(0);
    expect(hold.active).toBe(0);
  });

  it("stops when a cancelled call settles early", async () => {
    const ka = fakeKeepAlive();
    const hold = createKeepAliveHold(ka.keepAlive);
    const ctl = new AbortController();
    const run = hold.wrap(
      (signal: AbortSignal) =>
        new Promise<string>((resolve) => signal.addEventListener("abort", () => resolve("aborted"), { once: true })),
    );
    const running = run(ctl.signal);
    expect(ka.state.timers.size).toBe(1);
    ctl.abort();
    expect(await running).toBe("aborted");
    expect(ka.state.timers.size).toBe(0);
  });

  it("keeps one timer while calls overlap and stops after the last one", async () => {
    const ka = fakeKeepAlive();
    const hold = createKeepAliveHold(ka.keepAlive);
    const a = deferred<void>();
    const b = deferred<void>();
    const ra = hold.wrap(() => a.promise)();
    const rb = hold.wrap(() => b.promise)();
    expect(ka.state.started).toBe(1);
    expect(hold.active).toBe(2);
    a.resolve();
    await ra;
    expect(ka.state.timers.size).toBe(1);
    b.resolve();
    await rb;
    expect(ka.state.timers.size).toBe(0);
  });

  it("a rejecting or throwing ping does not fail the call", async () => {
    const ka = fakeKeepAlive();
    let n = 0;
    const hold = createKeepAliveHold({
      ...ka.keepAlive,
      ping: () => {
        n++;
        if (n === 1) throw new Error("sync ping");
        return Promise.reject(new Error("async ping"));
      },
    });
    const d = deferred<number>();
    const running = hold.wrap(() => d.promise)();
    ka.tick();
    d.resolve(5);
    expect(await running).toBe(5);
    expect(n).toBe(2);
  });

  it("clamps the interval to the 10 s E1 bound and uses the real timers by default", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    let pings = 0;
    const hold = createKeepAliveHold({
      ping: () => {
        pings++;
      },
      intervalMs: 60_000,
    });
    const d = deferred<void>();
    const running = hold.wrap(() => d.promise)();
    expect(pings).toBe(1);
    await vi.advanceTimersByTimeAsync(35_000); // a 35 s download: pings at 0, 10, 20, 30 s
    expect(pings).toBe(4);
    d.resolve();
    await running;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pings).toBe(4);
    expect(vi.getTimerCount()).toBe(0);
  });
});
