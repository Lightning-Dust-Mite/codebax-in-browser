import { describe, expect, it } from "vitest";
import type { Resolved, ResolveFailure } from "../refResolver";
import type { BlobRoute } from "../route";
import { createRouteBound, DEFAULT_WINDOW_MS, routeKey } from "./routeBound";

const SHA = "a".repeat(40);
const SHA2 = "b".repeat(40);
const route = (over: Partial<BlobRoute> = {}): BlobRoute => ({
  owner: "o",
  repo: "r",
  refAndPath: "main/x.ts",
  ...over,
});
/** A SHA route: the URL claims commit SHA; `dir` is the first path segment below it. */
const shaRoute = (dir = "src"): BlobRoute => route({ sha: SHA, path: `${dir}/x.ts`, refAndPath: `${SHA}/${dir}/x.ts` });
const tip = (sha: string): Resolved => ({ ok: true, repoId: 1, resolution: { kind: "branch", name: "main", sha } });
const OK = tip(SHA);
const COMMIT: Resolved = { ok: true, repoId: 1, resolution: { kind: "commit", sha: SHA } };
const LIMITED: ResolveFailure = { ok: false, reason: "rate-limited" };
const MISSING: ResolveFailure = { ok: false, reason: "missing" };

function clock(): { now: () => number; advance: (ms: number) => void } {
  let t = 1_000_000;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
  };
}
function counted(value: Resolved | ResolveFailure = OK): {
  fn: () => Promise<Resolved | ResolveFailure>;
  calls: () => number;
} {
  let n = 0;
  return {
    fn: async () => {
      n++;
      return value;
    },
    calls: () => n,
  };
}
/** A resolver the test settles by hand; `started` settles once the bound has actually called it. */
function gate(): {
  fn: () => Promise<Resolved | ResolveFailure>;
  started: Promise<void>;
  release: (v: Resolved | ResolveFailure) => void;
  calls: () => number;
} {
  let n = 0;
  let release: (v: Resolved | ResolveFailure) => void = () => undefined;
  let signal: () => void = () => undefined;
  const started = new Promise<void>((res) => {
    signal = res;
  });
  return {
    fn: () => {
      n++;
      signal();
      return new Promise<Resolved | ResolveFailure>((res) => {
        release = res;
      });
    },
    started,
    release: (v) => release(v),
    calls: () => n,
  };
}

describe("routeKey", () => {
  it("ignores the file below the first path segment for a SHA route and keeps the raw ref-and-path for a branch route", () => {
    expect(routeKey(route({ sha: SHA, refAndPath: `${SHA}/a/x.ts`, path: "a/x.ts" }))).toBe(
      routeKey(route({ sha: SHA, refAndPath: `${SHA}/a/b/c.ts`, path: "a/b/c.ts" })),
    );
    expect(routeKey(route({ refAndPath: "main/a.ts" }))).not.toBe(routeKey(route({ refAndPath: "main/b.ts" })));
  });
});

describe("createRouteBound: SHA routes are remembered for one window", () => {
  it("resolves one SHA route once per window however many times it is asked", async () => {
    const b = createRouteBound({ now: clock().now });
    const r = counted(COMMIT);
    for (let i = 0; i < 20; i++) expect(await b.resolve(1, shaRoute(), r.fn)).toEqual(COMMIT);
    expect(r.calls()).toBe(1);
  });

  it("resolves again once the window has passed", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now, windowMs: 1000 });
    const r = counted(COMMIT);
    await b.resolve(1, shaRoute(), r.fn);
    c.advance(1001);
    await b.resolve(1, shaRoute(), r.fn);
    expect(r.calls()).toBe(2);
  });

  it("keeps different routes and different tabs independent", async () => {
    const b = createRouteBound({ now: clock().now });
    const r = counted(COMMIT);
    await b.resolve(1, shaRoute("a"), r.fn);
    await b.resolve(1, shaRoute("b"), r.fn);
    await b.resolve(2, shaRoute("a"), r.fn);
    expect(r.calls()).toBe(3);
  });

  it("shares one promise between concurrent identical SHA requests", async () => {
    const b = createRouteBound({ now: clock().now });
    const g = gate();
    const all = Promise.all([
      b.resolve(1, shaRoute(), g.fn),
      b.resolve(1, shaRoute(), g.fn),
      b.resolve(1, shaRoute(), g.fn),
    ]);
    await g.started;
    g.release(COMMIT);
    expect(await all).toEqual([COMMIT, COMMIT, COMMIT]);
    expect(g.calls()).toBe(1);
  });

  it("keeps a commit success for the whole window and not a millisecond longer", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now });
    const r = counted(COMMIT);
    await b.resolve(1, shaRoute(), r.fn);
    c.advance(59_999);
    await b.resolve(1, shaRoute(), r.fn);
    expect(r.calls()).toBe(1);
    c.advance(1);
    await b.resolve(1, shaRoute(), r.fn);
    expect(r.calls()).toBe(2);
  });

  it("dates the memo from the request, not from the end of a slow resolution", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now });
    let n = 0;
    const slow = async (): Promise<Resolved> => {
      n++;
      c.advance(50_000); // the resolution itself takes 50 s
      return COMMIT;
    };
    await b.resolve(1, shaRoute(), slow); // arrived at t0, finished at t0 + 50 s
    c.advance(9_999); // t0 + 59.999 s
    await b.resolve(1, shaRoute(), slow);
    expect(n).toBe(1);
    c.advance(1); // t0 + 60 s: 10 s after the resolution finished, but a full window after the request
    await b.resolve(1, shaRoute(), slow);
    expect(n).toBe(2);
  });
});

describe("createRouteBound: a branch tip is never remembered", () => {
  it("resolves a branch route again on every request and returns the tip the resolver reports each time", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now });
    let current = tip(SHA);
    let n = 0;
    const fn = async (): Promise<Resolved> => {
      n++;
      return current;
    };
    expect(await b.resolve(1, route(), fn)).toEqual(tip(SHA));
    current = tip(SHA2); // a push
    c.advance(1); // one millisecond later: the old 10 s branch memo would still have answered the previous tip
    expect(await b.resolve(1, route(), fn)).toEqual(tip(SHA2));
    expect(n).toBe(2);
    expect(await b.resolve(1, route(), fn)).toEqual(tip(SHA2)); // same instant: still a new resolution, never a memo
    expect(n).toBe(3);
  });

  it("never lends a branch success to a later request, whatever the time since the first", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now });
    const r = counted();
    for (const step of [0, 1, 9_999, 1, 50_000]) {
      c.advance(step);
      await b.resolve(1, route(), r.fn);
    }
    expect(r.calls()).toBe(5);
  });

  it("does not join an in-flight branch resolution: each concurrent request runs its own and keeps its own answer", async () => {
    const b = createRouteBound({ now: clock().now });
    const slow = gate();
    const fast = gate();
    const first = b.resolve(1, route(), slow.fn);
    const second = b.resolve(1, route(), fast.fn);
    await Promise.all([slow.started, fast.started]);
    fast.release(tip(SHA2)); // the later request finishes first
    expect(await second).toEqual(tip(SHA2));
    slow.release(tip(SHA));
    expect(await first).toEqual(tip(SHA));
    expect([slow.calls(), fast.calls()]).toEqual([1, 1]);
    // and nothing from either was kept for a third request
    const third = counted(tip(SHA2));
    expect(await b.resolve(1, route(), third.fn)).toEqual(tip(SHA2));
    expect(third.calls()).toBe(1);
  });

  it("still remembers a branch route's typed failure for the window, dated from the request", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now, cooldownMs: 0 });
    let n = 0;
    const failing = async (): Promise<ResolveFailure> => {
      n++;
      c.advance(50_000);
      return MISSING;
    };
    expect(await b.resolve(1, route(), failing)).toEqual(MISSING);
    c.advance(9_999);
    expect(await b.resolve(1, route(), failing)).toEqual(MISSING);
    expect(n).toBe(1);
    c.advance(1);
    await b.resolve(1, route(), failing);
    expect(n).toBe(2);
  });

  it("charges one resolution start per branch request against the worker budget (characterisation)", async () => {
    // Without the branch memo every branch request is a start; metering by API calls instead is a later change.
    const b = createRouteBound({ now: clock().now, maxResolutionsPerWindow: 3 });
    const r = counted();
    for (let i = 0; i < 3; i++) expect((await b.resolve(1, route(), r.fn)).ok).toBe(true);
    expect(await b.resolve(1, route(), r.fn)).toEqual({ ok: false, reason: "too-many-requests" });
    expect(r.calls()).toBe(3);
  });

  it("forgetTab discards a late branch failure instead of remembering it for the closed tab", async () => {
    const b = createRouteBound({ now: clock().now, cooldownMs: 0 });
    const g = gate();
    const first = b.resolve(1, route(), g.fn);
    await g.started;
    b.forgetTab(1);
    g.release(MISSING);
    expect(await first).toEqual(MISSING);
    const r = counted(OK);
    expect(await b.resolve(1, route(), r.fn)).toEqual(OK);
    expect(r.calls()).toBe(1);
  });
});

describe("createRouteBound", () => {
  it("memoizes failures too, so an unresolvable route cannot be retried at will", async () => {
    const b = createRouteBound({ now: clock().now, cooldownMs: 0 });
    const r = counted(MISSING);
    await b.resolve(1, route(), r.fn);
    expect(await b.resolve(1, route(), r.fn)).toEqual(MISSING);
    expect(r.calls()).toBe(1);
  });

  it("turns a rejecting resolver into unavailable without throwing", async () => {
    const b = createRouteBound({ now: clock().now });
    expect(
      await b.resolve(1, route(), async () => {
        throw new Error("boom");
      }),
    ).toEqual({ ok: false, reason: "unavailable" });
  });

  it("refuses with too-many-requests past the per-tab route budget, and other tabs are unaffected", async () => {
    const b = createRouteBound({ now: clock().now, maxRoutesPerTab: 3 });
    const r = counted();
    for (let i = 0; i < 3; i++) await b.resolve(1, route({ refAndPath: `b${i}/x.ts` }), r.fn);
    expect(await b.resolve(1, route({ refAndPath: "b9/x.ts" }), r.fn)).toEqual({
      ok: false,
      reason: "too-many-requests",
    });
    expect(r.calls()).toBe(3);
    expect((await b.resolve(2, route({ refAndPath: "b9/x.ts" }), r.fn)).ok).toBe(true);
  });

  it("refuses with too-many-requests past the worker-wide budget", async () => {
    const b = createRouteBound({ now: clock().now, maxResolutionsPerWindow: 2 });
    const r = counted();
    await b.resolve(1, route(), r.fn);
    await b.resolve(2, route(), r.fn);
    expect(await b.resolve(3, route(), r.fn)).toEqual({ ok: false, reason: "too-many-requests" });
    expect(r.calls()).toBe(2);
  });

  it("memo answers still work after the budget is spent", async () => {
    const b = createRouteBound({ now: clock().now, maxRoutesPerTab: 1, maxResolutionsPerWindow: 1 });
    const r = counted(COMMIT);
    await b.resolve(1, shaRoute(), r.fn);
    expect(await b.resolve(1, shaRoute(), r.fn)).toEqual(COMMIT);
    expect(r.calls()).toBe(1);
  });

  it("bounds the memo: the oldest entry is evicted past maxEntries", async () => {
    const b = createRouteBound({ now: clock().now, maxEntries: 2, maxRoutesPerTab: 99, maxResolutionsPerWindow: 99 });
    const r = counted(COMMIT);
    for (const dir of ["a", "b", "c"]) await b.resolve(1, shaRoute(dir), r.fn);
    expect(r.calls()).toBe(3);
    await b.resolve(1, shaRoute("c"), r.fn);
    expect(r.calls()).toBe(3);
    await b.resolve(1, shaRoute("a"), r.fn);
    expect(r.calls()).toBe(4);
  });

  it("starts a cool-down after rate-limited: new routes fail fast without resolving, until it ends", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now, cooldownMs: 5000 });
    expect(await b.resolve(1, route(), counted(LIMITED).fn)).toEqual(LIMITED);
    const other = counted();
    expect(await b.resolve(2, route({ refAndPath: "dev/x.ts" }), other.fn)).toEqual(LIMITED);
    expect(other.calls()).toBe(0);
    c.advance(5001);
    expect((await b.resolve(2, route({ refAndPath: "dev/x.ts" }), other.fn)).ok).toBe(true);
    expect(other.calls()).toBe(1);
  });

  it("forgetTab drops that tab's memo and counters only", async () => {
    const b = createRouteBound({ now: clock().now });
    const r = counted(COMMIT);
    await b.resolve(1, shaRoute(), r.fn);
    await b.resolve(2, shaRoute(), r.fn);
    b.forgetTab(1);
    await b.resolve(1, shaRoute(), r.fn); // resolved again
    await b.resolve(2, shaRoute(), r.fn); // still memoized
    expect(r.calls()).toBe(3);
  });
});

describe("createRouteBound: clock skew and isolation", () => {
  it("pins the default window at 60 s", () => {
    expect(DEFAULT_WINDOW_MS).toBe(60_000);
  });

  it("does not starve a tab that reloads one branch route: only distinct routes count against the tab", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now, maxRoutesPerTab: 2, maxResolutionsPerWindow: 99 });
    const r = counted();
    for (let i = 0; i < 5; i++) {
      expect((await b.resolve(1, route(), r.fn)).ok).toBe(true);
      c.advance(1);
    }
    expect(r.calls()).toBe(5);
  });

  it("enforces the hourly cap and recovers after the hour", async () => {
    const c = clock();
    const b = createRouteBound({
      now: c.now,
      maxResolutionsPerHour: 3,
      maxRoutesPerTab: 99,
      maxResolutionsPerWindow: 99,
    });
    const r = counted();
    for (let i = 0; i < 3; i++) await b.resolve(1, route({ refAndPath: `b${i}/x.ts` }), r.fn);
    expect(await b.resolve(1, route({ refAndPath: "b9/x.ts" }), r.fn)).toEqual({
      ok: false,
      reason: "too-many-requests",
    });
    c.advance(3_600_001);
    expect((await b.resolve(1, route({ refAndPath: "b9/x.ts" }), r.fn)).ok).toBe(true);
  });

  it("treats a clock stepped backwards as expiry, not as a fresh memo or an endless budget", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now });
    const r = counted(COMMIT);
    await b.resolve(1, shaRoute(), r.fn);
    c.advance(-5_000);
    await b.resolve(1, shaRoute(), r.fn);
    expect(r.calls()).toBe(2);
  });

  it("does not extend the cool-down when the clock steps back after rate-limited", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now, cooldownMs: 5000 });
    await b.resolve(1, route(), counted(LIMITED).fn);
    c.advance(-3_600_000);
    const other = counted();
    expect((await b.resolve(2, route({ refAndPath: "dev/x.ts" }), other.fn)).ok).toBe(true);
    expect(other.calls()).toBe(1);
  });

  it("starves a third tab's new routes when two tabs have used the worker budget (designed), memo still answers", async () => {
    const b = createRouteBound({ now: clock().now, maxRoutesPerTab: 3, maxResolutionsPerWindow: 6 });
    const r = counted(COMMIT);
    for (let i = 0; i < 3; i++) {
      await b.resolve(1, shaRoute(`a${i}`), r.fn);
      await b.resolve(2, shaRoute(`a${i}`), r.fn);
    }
    expect(await b.resolve(3, shaRoute("n"), r.fn)).toEqual({ ok: false, reason: "too-many-requests" });
    expect((await b.resolve(1, shaRoute("a0"), r.fn)).ok).toBe(true);
    expect(r.calls()).toBe(6);
  });

  it("one tab cannot evict another tab's memo entries", async () => {
    const b = createRouteBound({
      now: clock().now,
      maxEntriesPerTab: 2,
      maxRoutesPerTab: 99,
      maxResolutionsPerWindow: 99,
    });
    const r = counted(COMMIT);
    await b.resolve(2, shaRoute("keep"), r.fn);
    for (let i = 0; i < 10; i++) await b.resolve(1, shaRoute(`f${i}`), r.fn);
    const before = r.calls();
    await b.resolve(2, shaRoute("keep"), r.fn);
    expect(r.calls()).toBe(before);
  });

  it("forgetTab discards an in-flight SHA result for that tab instead of memoizing it", async () => {
    const b = createRouteBound({ now: clock().now });
    const g = gate();
    const first = b.resolve(1, shaRoute(), g.fn);
    await g.started;
    b.forgetTab(1);
    g.release(COMMIT);
    await first;
    const r = counted(COMMIT);
    await b.resolve(1, shaRoute(), r.fn);
    expect(r.calls()).toBe(1);
  });

  it("keeps branch keys case-sensitive and separates SHA routes by first path segment", () => {
    expect(routeKey(route({ refAndPath: "Main/x.ts" }))).not.toBe(routeKey(route({ refAndPath: "main/x.ts" })));
    const a = route({ sha: SHA, path: "src/a.ts", refAndPath: `${SHA}/src/a.ts` });
    const b = route({ sha: SHA, path: "lib/a.ts", refAndPath: `${SHA}/lib/a.ts` });
    expect(routeKey(a)).not.toBe(routeKey(b));
    expect(routeKey(a)).toBe(routeKey(route({ sha: SHA, path: "src/z/q.ts", refAndPath: `${SHA}/src/z/q.ts` })));
  });
});
