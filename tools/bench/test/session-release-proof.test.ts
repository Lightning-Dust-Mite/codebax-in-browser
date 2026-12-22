import { describe, expect, it } from "vitest";
import { summariseRelease } from "../src/session-growth.js";
import { navOf, sessionOf } from "./helpers-session.js";

// CIB-42 acceptance 3, completion path: the terminal status is stamped when a 500 ms poll RETURNS, after the job really finished, so
// destroyed - terminal.tMs (the legacy releaseMs) understates the true release time. The proof uses the earliest moment the job can have
// finished (terminal.earliestMs: send time of the last job-correlated non-terminal poll, or the index request send time):
//   upper = destroyed - earliestMs >= true release >= lower = destroyed - terminal.tMs.
// Only upper <= limit proves "within"; lower > limit proves "late"; anything between, or any unusable bound, is never a proven PASS.

const nav = (
  n: number,
  o: {
    earliest?: number | null;
    seen: number;
    destroyed: number | null;
    released?: boolean;
    createdMs?: number | null;
  },
) =>
  navOf(n, {
    terminal: {
      phase: "complete",
      tMs: o.seen,
      ...(o.earliest === undefined || o.earliest === null ? {} : { earliestMs: o.earliest }),
    },
    offscreen: {
      createdMs: o.createdMs === undefined ? 100 : o.createdMs,
      destroyedMs: o.destroyed,
      releaseMs: o.destroyed === null ? null : o.destroyed - o.seen,
      lifetimeMs: o.destroyed === null ? null : o.destroyed - 100,
      released: o.released ?? o.destroyed !== null,
    },
  });
const sum = (...navs: ReturnType<typeof nav>[]) => summariseRelease({ ...sessionOf(navs.length, () => 50), navs });

describe("completion-path release proof", () => {
  it("REPRODUCTION: finish 1000, poll seen 1500, destroyed 31200 is counted within by the legacy figure but is not proven", () => {
    const s = sum(nav(1, { earliest: 1000, seen: 1500, destroyed: 31_200 }));
    expect(s.releasedWithinLimit).toBe(1); // legacy observed count, unchanged
    expect(s.proven.withinLimit).toBe(0);
    expect(s.proven.straddling).toBe(1);
  });
  it("exact boundary: upper exactly 30000 is proven, 30001 is not", () => {
    expect(sum(nav(1, { earliest: 1000, seen: 1500, destroyed: 31_000 })).proven.withinLimit).toBe(1);
    expect(sum(nav(1, { earliest: 1000, seen: 1500, destroyed: 31_001 })).proven).toMatchObject({
      withinLimit: 0,
      straddling: 1,
    });
  });
  it("late poll: observed lower bound above the limit is proven late; exactly at the limit is not", () => {
    expect(sum(nav(1, { earliest: 1000, seen: 1500, destroyed: 31_501 })).proven).toMatchObject({ late: 1 });
    expect(sum(nav(1, { earliest: 1000, seen: 1500, destroyed: 31_500 })).proven).toMatchObject({
      late: 0,
      straddling: 1,
    });
  });
  it("missing or invalid bounds are never proven (legacy data keeps its observed counts)", () => {
    const legacy = nav(1, { seen: 1500, destroyed: 5000 });
    const s = sum(
      legacy,
      nav(2, { earliest: 2000, seen: 1500, destroyed: 5000 }), // bound after the observation
      nav(3, { earliest: -1, seen: 1500, destroyed: 5000 }),
      nav(4, { earliest: Number.NaN, seen: 1500, destroyed: 5000 }),
    );
    expect(s.proven).toMatchObject({ withinLimit: 0, unprovable: 4 });
    expect(s.releasedWithinLimit).toBe(4);
  });
  it("a releaseMs that does not match destroyed minus the observation is unprovable", () => {
    const n = nav(1, { earliest: 1000, seen: 1500, destroyed: 5000 });
    const bad = { ...n, offscreen: { ...n.offscreen, releaseMs: 10 } };
    expect(sum(bad).proven).toMatchObject({ withinLimit: 0, unprovable: 1 });
  });
  it("never released stays notReleased; no offscreen document stays unobserved", () => {
    const s = sum(
      nav(1, { earliest: 1000, seen: 1500, destroyed: null }),
      nav(2, { earliest: 1000, seen: 1500, destroyed: null, createdMs: null }),
    );
    expect(s.proven).toMatchObject({ withinLimit: 0, notReleased: 1 });
    expect(s.offscreenObserved).toBe(1);
  });
  it("100 records: 100/100 proven; one straddle, one late and one unbounded make 97 proven while observed stays 100/100 within", () => {
    const mk = (n: number) => nav(n, { earliest: n * 1000, seen: n * 1000 + 500, destroyed: n * 1000 + 6000 });
    const all = Array.from({ length: 100 }, (_, i) => mk(i + 1));
    expect(sum(...all).proven).toMatchObject({ withinLimit: 100, late: 0, straddling: 0, unprovable: 0 });
    const mixed = all.map((n) =>
      n.nav === 10
        ? nav(10, { earliest: 10_000, seen: 10_500, destroyed: 40_400 })
        : n.nav === 20
          ? nav(20, { earliest: 20_000, seen: 20_500, destroyed: 60_000 })
          : n.nav === 30
            ? nav(30, { seen: 30_500, destroyed: 36_000 })
            : n,
    );
    const s = sum(...mixed);
    expect(s.proven).toMatchObject({ withinLimit: 97, late: 1, straddling: 1, unprovable: 1 });
    expect(s.releasedWithinLimit).toBe(99);
    expect(s.releasedLate).toBe(1);
  });

  it("impossible data is unprovable: destroyed before created, non-finite releaseMs or times, never a PASS", () => {
    const base = nav(1, { earliest: 1000, seen: 1500, destroyed: 5000 });
    const withOff = (o: Partial<(typeof base)["offscreen"]>) => ({ ...base, offscreen: { ...base.offscreen, ...o } });
    const impossible = nav(1, { earliest: 1000, seen: 1500, destroyed: 80, createdMs: 100 });
    expect(impossible.offscreen.releaseMs).toBe(-1420);
    expect(sum(impossible).proven).toMatchObject({ withinLimit: 0, unprovable: 1 });
    for (const bad of [
      withOff({ releaseMs: Number.NaN }),
      withOff({ releaseMs: Number.POSITIVE_INFINITY }),
      withOff({ createdMs: Number.NaN }),
      withOff({ destroyedMs: Number.NaN, releaseMs: Number.NaN }),
    ]) {
      const s = sum(bad);
      expect(s.proven.withinLimit, JSON.stringify(bad.offscreen)).toBe(0);
      expect(s.proven.unprovable).toBe(1);
      expect(s.releasedLate).toBe(0); // a non-measurement is not late either
    }
  });
  it("legitimate destruction before the poll observation stays valid and provable", () => {
    const s = sum(nav(1, { earliest: 1000, seen: 1500, destroyed: 1200, createdMs: 100 }));
    expect(s.proven).toMatchObject({ withinLimit: 1, unprovable: 0 });
    expect(s.releasedWithinLimit).toBe(1);
  });
});
