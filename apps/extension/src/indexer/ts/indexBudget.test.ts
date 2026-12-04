// CIB-26 index-build time budget: `indexSnapshot` stops at its next cooperative check once the budget has elapsed on the injected
// clock, and says so (`partial`, `coverage.limits.timedOut`). Boundary at cap-1, cap and cap+1 on a fake clock; no real sleeps.
//
// Mutation check (derived by hand, not run): deleting the `now() - startedAt > budgetMillis` test in `indexSnapshot` makes the
// cap+1 case return `complete` and fail here; dropping `timedOut` from `incomplete` makes it return `complete` with
// `timedOut: true` and fail the status assertion.
//
// NOT_VERIFIED: that the 300,000 ms default suits real repositories; a single `createProgram` is not interruptible, so the budget
// is checked between programs and files only.
import { describe, expect, it } from "vitest";
import { shardOf } from "../../../tests/support/shardQuery";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { type Clock, DEFAULT_PHASE_BUDGETS } from "../../phaseBudgets";
import { indexSnapshot } from "./indexSnapshot";

const libFiles = loadLibFiles();
const BUDGET = 1000;
const files = { "a.ts": "export const a = 1;\n", "b.ts": "export const b = 2;\n" };

/** 0 on the first read (the build start), `reading` afterwards. */
function elapsedClock(reading: number): Clock {
  let calls = 0;
  return () => (calls++ === 0 ? 0 : reading);
}

const run = (reading: number, extra: { maxMillis?: number } = {}) =>
  indexSnapshot(snapshotOf(files), {
    libFiles,
    inferredLib: ["lib.es5.d.ts"],
    maxMillis: BUDGET,
    now: elapsedClock(reading),
    ...extra,
  });

describe("index-build budget", () => {
  for (const delta of [-1, 0, 1] as const) {
    it(`elapsed = budget ${delta >= 0 ? "+" : ""}${delta} ms: ${delta > 0 ? "partial with timedOut" : "complete"}`, () => {
      const out = run(BUDGET + delta);
      if (delta > 0) {
        expect(out.status).toBe("partial");
        expect(out.coverage.limits.timedOut).toBe(true);
        expect(out.coverage.cancelled).toBe(false);
        expect(out.coverage.files.indexed).toBeLessThan(2);
      } else {
        expect(out.status).toBe("complete");
        expect(out.coverage.limits.timedOut).toBeUndefined();
        expect(out.coverage.files.indexed).toBe(2);
      }
    });
  }

  it("a cancel request still wins over a spent budget", () => {
    const out = indexSnapshot(snapshotOf(files), {
      libFiles,
      inferredLib: ["lib.es5.d.ts"],
      maxMillis: BUDGET,
      now: elapsedClock(BUDGET + 1),
      cancel: { isCancellationRequested: () => true },
    });
    expect(out.status).toBe("cancelled");
  });

  it("an unusable maxMillis falls back to the default budget instead of disabling the cap", () => {
    for (const bad of [0, -5, Number.NaN]) {
      const out = indexSnapshot(snapshotOf(files), {
        libFiles,
        inferredLib: ["lib.es5.d.ts"],
        maxMillis: bad,
        now: elapsedClock(DEFAULT_PHASE_BUDGETS.indexBuildMillis + 1),
      });
      expect(out.status, String(bad)).toBe("partial");
    }
  });
});

describe("index-build budget that expires AFTER some shards were built", () => {
  // The cancel token is polled once per cooperative check (before the program, then before each file), immediately before the clock
  // is read, so flipping the clock inside the Nth poll makes exactly that check see an exhausted budget: a clock that advances
  // between files, with no sleeping. Same accounting as the "checks the token between files" case in indexSnapshot.test.ts.
  const four = {
    "a.ts": "export const a = 1;\n",
    "b.ts": "export const b = 2;\n",
    "c.ts": "export const c = 3;\n",
    "d.ts": "export const d = 4;\n",
  };
  const FLIP = 3; // poll 1: before the program, poll 2: before the first file, poll 3: before the second file

  function midBuild(flipAt: number) {
    let t = 0;
    let polls = 0;
    return indexSnapshot(snapshotOf(four), {
      libFiles,
      inferredLib: ["lib.es5.d.ts"],
      maxMillis: BUDGET,
      now: () => t,
      cancel: {
        isCancellationRequested: () => {
          polls += 1;
          if (polls === flipAt) t = BUDGET + 1;
          return false;
        },
      },
    });
  }

  it("keeps what was built: partial, timedOut, indexed equals the shards that exist, each shard decodes", () => {
    const out = midBuild(FLIP);
    if (out.status !== "partial") throw new Error(`expected partial, got ${out.status}`);
    expect(out.coverage.limits.timedOut).toBe(true);
    expect(out.coverage.cancelled).toBe(false);
    const built = out.coverage.files.indexed;
    expect(built).toBeGreaterThan(0);
    expect(built).toBeLessThan(Object.keys(four).length);
    expect(out.shards.size).toBe(built);
    for (const file of out.shards.keys()) {
      expect(Object.keys(four)).toContain(file);
      expect(() => shardOf(out.shards, file)).not.toThrow(); // decodes: no half-written shard
    }
  });

  it("a later flip keeps more shards than an earlier one (the stop point follows the clock, not a constant)", () => {
    const early = midBuild(FLIP);
    const late = midBuild(FLIP + 1);
    if (early.status !== "partial" || late.status !== "partial") throw new Error("expected partial");
    expect(late.coverage.files.indexed).toBe(early.coverage.files.indexed + 1);
    expect(late.shards.size).toBe(late.coverage.files.indexed);
  });

  it("a clock that never flips completes with every shard (control)", () => {
    const out = midBuild(Number.POSITIVE_INFINITY);
    expect(out.status).toBe("complete");
    if (out.status === "complete") expect(out.shards.size).toBe(Object.keys(four).length);
  });

  // Mutation checks, derived by hand and NOT run. (a) Checking the budget only once, at the start (or only when the build starts):
  // the clock flips after poll 3, no later check reads it, the build finishes `complete` and the first case fails on the status.
  // (b) Checking only once per program (the `if (cancel()) break` before each program, not the one before each file): there is a
  // single inferred program, its check is poll 1 before the flip, so the build finishes `complete` and the first two cases fail.
});
