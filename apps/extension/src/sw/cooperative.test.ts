import { describe, expect, it } from "vitest";
import { createCooperative, HANDOFF_BUDGET_MS } from "./cooperative";

/** A clock that only moves when the test says so, and a yield that records when it was called. */
function rig(opts: { budgetMs?: number; stop?: () => boolean } = {}) {
  const state = { t: 0, yields: [] as number[] };
  const co = createCooperative({
    now: () => state.t,
    yieldFn: async () => {
      state.yields.push(state.t);
      await Promise.resolve();
    },
    stop: opts.stop ?? (() => false),
    ...(opts.budgetMs === undefined ? {} : { budgetMs: opts.budgetMs }),
  });
  return { state, co };
}

describe("cooperative checkpoint (CIB-26)", () => {
  it("yields only after the budget is spent, then starts a new slice", async () => {
    const { state, co } = rig({ budgetMs: 15 });
    state.t = 14.9;
    expect(await co.checkpoint()).toBe(true);
    expect(state.yields).toEqual([]);
    state.t = 15;
    expect(await co.checkpoint()).toBe(true);
    expect(state.yields).toEqual([15]);
    state.t = 29.9; // 14.9 ms into the new slice
    await co.checkpoint();
    expect(state.yields).toEqual([15]);
  });

  it("defaults to a 15 ms budget", () => {
    expect(HANDOFF_BUDGET_MS).toBe(15);
  });

  it("reports stop at the next checkpoint without yielding, and again after a yield that lets the stop land", async () => {
    let stopped = false;
    const { state, co } = rig({ stop: () => stopped });
    expect(await co.checkpoint()).toBe(true);
    stopped = true;
    expect(await co.checkpoint()).toBe(false);
    expect(state.yields).toEqual([]);

    stopped = false;
    const late = createCooperative({
      now: () => state.t,
      yieldFn: async () => {
        stopped = true; // the queued cancel message runs during the yield
      },
      stop: () => stopped,
    });
    state.t = 100;
    expect(await late.checkpoint()).toBe(false);
  });

  it("eachSliced visits every item in order, can end early, and aborts on stop", async () => {
    const { co } = rig();
    const seen: number[] = [];
    expect(await co.eachSliced([1, 2, 3], (x) => void seen.push(x))).toBe("done");
    expect(seen).toEqual([1, 2, 3]);
    expect(await co.eachSliced([1, 2, 3], (x) => x === 2)).toBe("stopped");

    let n = 0;
    const aborting = rig({ stop: () => n >= 2 }).co;
    expect(await aborting.eachSliced([1, 2, 3, 4], () => void n++)).toBe("aborted");
    expect(n).toBe(2);
  });

  it("sorted equals the synchronous sort for sorted, reversed and shuffled input, and is stable", async () => {
    const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
    const base = Array.from({ length: 5000 }, (_, i) => `src/d${i % 37}/f${String(i).padStart(5, "0")}.ts`);
    const scramble = (s: string): number => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7);
    const shuffled = [...base].sort((a, b) => scramble(a) - scramble(b));
    for (const input of [base, [...base].reverse(), shuffled, [], ["b"], ["b", "a"]]) {
      const before = [...input];
      expect(await rig().co.sorted(input, cmp)).toEqual([...input].sort(cmp));
      expect(input).toEqual(before); // the input is not modified
    }
    const pairs = Array.from({ length: 3000 }, (_, i) => ({ k: i % 5, i }));
    const out = (await rig().co.sorted(pairs, (a, b) => a.k - b.k)) ?? [];
    expect(out).toEqual([...pairs].sort((a, b) => a.k - b.k)); // equal keys keep their input order
  });

  it("sorted gives up (null) when stop fires", async () => {
    let n = 0;
    const { co } = rig({ stop: () => ++n > 3 });
    expect(
      await co.sorted(
        Array.from({ length: 5000 }, (_, i) => 5000 - i),
        (a, b) => a - b,
      ),
    ).toBeNull();
  });
});
