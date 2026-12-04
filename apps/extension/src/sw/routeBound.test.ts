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
const OK: Resolved = { ok: true, repoId: 1, resolution: { kind: "branch", name: "main", sha: SHA } as never };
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
  it("ignores the file path for a SHA route and keeps the raw ref-and-path for a branch route", () => {
    expect(routeKey(route({ sha: SHA, refAndPath: `${SHA}/a.ts`, path: "a.ts" }))).toBe(
      routeKey(route({ sha: SHA, refAndPath: `${SHA}/b/c.ts`, path: "b/c.ts" })),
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
