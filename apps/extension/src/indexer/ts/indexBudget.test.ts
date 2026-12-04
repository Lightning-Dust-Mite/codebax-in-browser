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
