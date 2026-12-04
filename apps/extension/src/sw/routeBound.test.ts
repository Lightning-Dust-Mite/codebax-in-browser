import { describe, expect, it } from "vitest";
import type { Resolved, ResolveFailure } from "../refResolver";
import type { BlobRoute } from "../route";
import { createRouteBound, routeKey } from "./routeBound";

const SHA = "a".repeat(40);
const route = (over: Partial<BlobRoute> = {}): BlobRoute => ({
  owner: "o",
  repo: "r",
  refAndPath: "main/x.ts",
  ...over,
});
const OK: Resolved = { ok: true, repoId: 1, resolution: { kind: "branch", name: "main", sha: SHA } };
const COMMIT: Resolved = { ok: true, repoId: 1, resolution: { kind: "commit", sha: SHA } };
const LIMITED: ResolveFailure = { ok: false, reason: "rate-limited" };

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

describe("routeKey", () => {
  it("ignores the file below the first path segment for a SHA route and keeps the raw ref-and-path for a branch route", () => {
    expect(routeKey(route({ sha: SHA, refAndPath: `${SHA}/a/x.ts`, path: "a/x.ts" }))).toBe(
      routeKey(route({ sha: SHA, refAndPath: `${SHA}/a/b/c.ts`, path: "a/b/c.ts" })),
    );
    expect(routeKey(route({ refAndPath: "main/a.ts" }))).not.toBe(routeKey(route({ refAndPath: "main/b.ts" })));
  });
});

describe("createRouteBound", () => {
  it("resolves one route once per window however many times it is asked", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now });
    const r = counted();
    for (let i = 0; i < 20; i++) expect(await b.resolve(1, route(), r.fn)).toEqual(OK);
    expect(r.calls()).toBe(1);
  });

  it("resolves again once the window has passed", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now, windowMs: 1000 });
    const r = counted();
    await b.resolve(1, route(), r.fn);
    c.advance(1001);
    await b.resolve(1, route(), r.fn);
    expect(r.calls()).toBe(2);
  });

  it("keeps different routes and different tabs independent", async () => {
    const b = createRouteBound({ now: clock().now });
    const r = counted();
    await b.resolve(1, route(), r.fn);
    await b.resolve(1, route({ refAndPath: "dev/x.ts" }), r.fn);
    await b.resolve(2, route(), r.fn);
    expect(r.calls()).toBe(3);
  });

  it("shares one promise between concurrent identical requests", async () => {
    const b = createRouteBound({ now: clock().now });
    let release: (v: Resolved) => void = () => undefined;
    let n = 0;
    const slow = (): Promise<Resolved> => {
      n++;
      return new Promise((res) => {
        release = res;
      });
    };
    const all = Promise.all([b.resolve(1, route(), slow), b.resolve(1, route(), slow), b.resolve(1, route(), slow)]);
    await Promise.resolve();
    await Promise.resolve();
    release(OK);
    expect(await all).toEqual([OK, OK, OK]);
    expect(n).toBe(1);
  });

  it("memoizes failures too, so an unresolvable route cannot be retried at will", async () => {
    const b = createRouteBound({ now: clock().now, cooldownMs: 0 });
    const r = counted({ ok: false, reason: "missing" });
    await b.resolve(1, route(), r.fn);
    expect(await b.resolve(1, route(), r.fn)).toEqual({ ok: false, reason: "missing" });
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
    const b = createRouteBound({ now: clock().now, maxRoutesPerTab: 1 });
    const r = counted();
    await b.resolve(1, route(), r.fn);
    expect(await b.resolve(1, route(), r.fn)).toEqual(OK);
  });

  it("bounds the memo: the oldest entry is evicted past maxEntries", async () => {
    const b = createRouteBound({ now: clock().now, maxEntries: 2, maxRoutesPerTab: 99, maxResolutionsPerWindow: 99 });
    const r = counted();
    for (const ref of ["a", "b", "c"]) await b.resolve(1, route({ refAndPath: `${ref}/x.ts` }), r.fn);
    expect(r.calls()).toBe(3);
    await b.resolve(1, route({ refAndPath: "c/x.ts" }), r.fn);
    expect(r.calls()).toBe(3);
    await b.resolve(1, route({ refAndPath: "a/x.ts" }), r.fn);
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
    const r = counted();
    await b.resolve(1, route(), r.fn);
    await b.resolve(2, route(), r.fn);
    b.forgetTab(1);
    await b.resolve(1, route(), r.fn);
    await b.resolve(2, route(), r.fn);
    expect(r.calls()).toBe(3);
  });
});

describe("createRouteBound: staleness, clock skew and isolation", () => {
  it("re-resolves a moved branch after the 10 s branch TTL, but answers from the memo before it", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now });
    const SHA2 = "b".repeat(40);
    let current: Resolved = OK;
    const fn = async (): Promise<Resolved> => current;
    expect(await b.resolve(1, route(), fn)).toEqual(OK);
    current = { ok: true, repoId: 1, resolution: { kind: "branch", name: "main", sha: SHA2 } };
    c.advance(9_000);
    expect(await b.resolve(1, route(), fn)).toEqual(OK);
    c.advance(1_001);
    expect(await b.resolve(1, route(), fn)).toEqual(current);
  });

  it("keeps a commit success for the whole window", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now });
    const r = counted(COMMIT);
    const sha = route({ sha: SHA, path: "a/b.ts", refAndPath: `${SHA}/a/b.ts` });
    await b.resolve(1, sha, r.fn);
    c.advance(50_000);
    await b.resolve(1, sha, r.fn);
    expect(r.calls()).toBe(1);
  });

  it("does not starve a tab that reloads one branch route: only distinct routes count against the tab", async () => {
    const c = clock();
    const b = createRouteBound({ now: c.now, maxRoutesPerTab: 2, maxResolutionsPerWindow: 99 });
    const r = counted();
    for (let i = 0; i < 5; i++) {
      expect((await b.resolve(1, route(), r.fn)).ok).toBe(true);
      c.advance(11_000);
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
    const r = counted();
    await b.resolve(1, route(), r.fn);
    c.advance(-5_000);
    await b.resolve(1, route(), r.fn);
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
    const r = counted();
    for (let i = 0; i < 3; i++) {
      await b.resolve(1, route({ refAndPath: `a${i}/x.ts` }), r.fn);
      await b.resolve(2, route({ refAndPath: `a${i}/x.ts` }), r.fn);
    }
    expect(await b.resolve(3, route({ refAndPath: "n/x.ts" }), r.fn)).toEqual({
      ok: false,
      reason: "too-many-requests",
    });
    expect((await b.resolve(1, route({ refAndPath: "a0/x.ts" }), r.fn)).ok).toBe(true);
  });

  it("one tab cannot evict another tab's memo entries", async () => {
    const b = createRouteBound({
      now: clock().now,
      maxEntriesPerTab: 2,
      maxRoutesPerTab: 99,
      maxResolutionsPerWindow: 99,
    });
    const r = counted();
    await b.resolve(2, route({ refAndPath: "keep/x.ts" }), r.fn);
    for (let i = 0; i < 10; i++) await b.resolve(1, route({ refAndPath: `f${i}/x.ts` }), r.fn);
    const before = r.calls();
    await b.resolve(2, route({ refAndPath: "keep/x.ts" }), r.fn);
    expect(r.calls()).toBe(before);
  });

  it("forgetTab discards an in-flight result for that tab instead of memoizing it", async () => {
    const b = createRouteBound({ now: clock().now });
    let release: (v: Resolved) => void = () => undefined;
    const slow = (): Promise<Resolved> =>
      new Promise((res) => {
        release = res;
      });
    const first = b.resolve(1, route(), slow);
    await Promise.resolve();
    await Promise.resolve();
    b.forgetTab(1);
    release(OK);
    await first;
    const r = counted();
    await b.resolve(1, route(), r.fn);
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
