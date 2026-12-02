import { afterEach, describe, expect, it, vi } from "vitest";
import type { BlobRoute } from "./route";
import { type NavigationLike, routeKey, watchRoute } from "./routeWatch";

const FILE = "https://github.com/o/r/blob/main/src/a.ts";
const OTHER = "https://github.com/o/r/blob/main/src/b.ts";
const HOME = "https://github.com/o/r";

function fakeNav() {
  const listeners = new Set<() => void>();
  const nav: NavigationLike = {
    addEventListener: (_t, l) => void listeners.add(l),
    removeEventListener: (_t, l) => void listeners.delete(l),
  };
  return {
    nav,
    fire: () => {
      for (const l of [...listeners]) l();
    },
    listeners,
  };
}

afterEach(() => vi.useRealTimers());

describe("watchRoute", () => {
  it("reports the current route once, then only real route changes (soft navigation to and from a file view)", () => {
    const { nav, fire } = fakeNav();
    let href = HOME;
    const seen: (BlobRoute | null)[] = [];
    watchRoute(
      nav,
      () => href,
      (r) => seen.push(r),
    );
    expect(seen).toEqual([null]);
    href = FILE;
    fire();
    expect(seen.map(routeKey)).toEqual([null, "o/r/main/src/a.ts"]);
    href = `${FILE}#L12`; // same file, new fragment: not a new route
    fire();
    href = OTHER;
    fire();
    href = HOME;
    fire();
    expect(seen.map(routeKey)).toEqual([null, "o/r/main/src/a.ts", "o/r/main/src/b.ts", null]);
  });

  it("stops listening when asked", () => {
    const { nav, fire, listeners } = fakeNav();
    let href = HOME;
    const seen: unknown[] = [];
    const stop = watchRoute(
      nav,
      () => href,
      (r) => seen.push(r),
    );
    expect(listeners.size).toBe(1);
    stop();
    expect(listeners.size).toBe(0);
    href = FILE;
    fire();
    expect(seen).toHaveLength(1);
  });

  it("stays dormant without the Navigation API: no listeners and no timers, only the initial report", () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const seen: unknown[] = [];
    const stop = watchRoute(
      undefined,
      () => FILE,
      (r) => seen.push(r),
    );
    vi.advanceTimersByTime(60_000);
    expect(seen).toHaveLength(1);
    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    stop();
    setIntervalSpy.mockRestore();
    setTimeoutSpy.mockRestore();
  });

  it("never schedules anything while idle on an unsupported route or after activation", () => {
    vi.useFakeTimers();
    const { nav, fire } = fakeNav();
    let href = "https://github.com/o/r/issues/1";
    watchRoute(
      nav,
      () => href,
      () => undefined,
    );
    fire();
    href = FILE;
    fire();
    vi.advanceTimersByTime(3_600_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("treats an unparseable or foreign URL as no route", () => {
    const { nav, fire } = fakeNav();
    let href = FILE;
    const seen: (BlobRoute | null)[] = [];
    watchRoute(
      nav,
      () => href,
      (r) => seen.push(r),
    );
    href = "https://evil.example/o/r/blob/main/src/a.ts";
    fire();
    expect(seen.map(routeKey)).toEqual(["o/r/main/src/a.ts", null]);
  });
});
