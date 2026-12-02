import { describe, expect, it } from "vitest";
import { DEFAULT_SETTLE, isSettled, type SettleDeps, waitSettled } from "../src/settle.js";

describe("isSettled", () => {
  const o = DEFAULT_SETTLE;
  it("needs the minimum observation time and a full window", () => {
    expect(isSettled([200, 200, 200], 10_000, o)).toBe(false);
    expect(isSettled([200, 200], 40_000, o)).toBe(false);
    expect(isSettled([200, 200, 200], 40_000, o)).toBe(true);
  });
  it("uses relative spread over the trailing window only", () => {
    expect(isSettled([100, 250, 200, 201, 200], 40_000, o)).toBe(true);
    expect(isSettled([200, 210, 200], 40_000, o)).toBe(false);
  });
  it("never treats an all-zero history as settled", () => {
    expect(isSettled([0, 0, 0], 40_000, o)).toBe(false);
  });
});

function fakeDeps(values: Array<number | null>): SettleDeps & { clock: number } {
  const d = {
    clock: 0,
    sample: () => (values.length > 0 ? (values.shift() as number | null) : 200), // explicit: null must stay null
    sleep: (ms: number) => {
      d.clock += ms;
      return Promise.resolve();
    },
    now: () => d.clock,
  };
  return d;
}

describe("waitSettled", () => {
  it("settles after the minimum time once readings agree", async () => {
    const r = await waitSettled(fakeDeps([230, 215, 200, 200, 200, 200]), DEFAULT_SETTLE, 10_000);
    expect(r.settled).toBe(true);
    expect(r.readings.length).toBeGreaterThanOrEqual(4);
  });
  it("excludes unreliable samples and counts them", async () => {
    const r = await waitSettled(fakeDeps([null, 200, null, 200, 200, 200, 200]), DEFAULT_SETTLE, 10_000);
    expect(r.unreliableSamples).toBe(2);
    expect(r.readings).not.toContain(0);
  });
  it("an unreliable sample breaks the agreement window", async () => {
    const r = await waitSettled(fakeDeps([200, 200, null, 200, 200, 200]), { ...DEFAULT_SETTLE, minMs: 0 }, 1000);
    expect(r.unreliableSamples).toBe(1);
    expect(r.readings).toEqual([200, 200, 200]);
  });
  it("gives up at the cap and reports not settled", async () => {
    let i = 0;
    const deps: SettleDeps & { clock: number } = {
      clock: 0,
      sample: () => 100 + (i++ % 2) * 100,
      sleep: (ms) => {
        deps.clock += ms;
        return Promise.resolve();
      },
      now: () => deps.clock,
    };
    const r = await waitSettled(deps, DEFAULT_SETTLE, 10_000);
    expect(r.settled).toBe(false);
  });
});
