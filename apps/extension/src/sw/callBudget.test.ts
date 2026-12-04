import { describe, expect, it } from "vitest";
import {
  BUDGET_WINDOW_MS,
  createCallBudget,
  DEFAULT_MAX_CALLS_PER_HOUR,
  DEFAULT_MAX_CALLS_PER_TAB,
  DEFAULT_MAX_CALLS_PER_WINDOW,
  FALLBACK_COOLDOWN_MS,
  HOUR_MS,
  tabBucket,
} from "./callBudget";

function clock(): { now: () => number; advance: (ms: number) => void } {
  let t = 10_000_000;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
  };
}

const BIG = 1_000_000;
const refused = { too: "too-many-requests", cool: "rate-limited" } as const;

describe("createCallBudget: call units", () => {
  it("pins the defaults: 12 per tab and 24 per worker per 60 s, 55 per hour, 5 minutes fallback", () => {
    expect([DEFAULT_MAX_CALLS_PER_TAB, DEFAULT_MAX_CALLS_PER_WINDOW, DEFAULT_MAX_CALLS_PER_HOUR]).toEqual([12, 24, 55]);
    expect([BUDGET_WINDOW_MS, HOUR_MS, FALLBACK_COOLDOWN_MS]).toEqual([60_000, 3_600_000, 300_000]);
  });

  it("allows exactly the per-tab cap and refuses the next unit; the unit comes back exactly one window later", () => {
    const c = clock();
    const b = createCallBudget({ now: c.now, maxCallsPerTab: 3, maxCallsPerWindow: BIG, maxCallsPerHour: BIG });
    for (let i = 0; i < 3; i++) expect(b.charge("a", 1)).toBeUndefined();
    expect(b.charge("a", 1)).toBe(refused.too);
    c.advance(BUDGET_WINDOW_MS - 1);
    expect(b.charge("a", 1)).toBe(refused.too); // the first spend is 59 999 ms old: still inside the window
    c.advance(1);
    expect(b.charge("a", 1)).toBeUndefined(); // exactly one window old: expired
  });

  it("charges all or nothing: a refused multi-unit charge spends nothing", () => {
    const b = createCallBudget({ now: clock().now, maxCallsPerTab: 3, maxCallsPerWindow: BIG, maxCallsPerHour: BIG });
    expect(b.charge("a", 2)).toBeUndefined();
    expect(b.charge("a", 2)).toBe(refused.too); // 2 + 2 > 3
    expect(b.charge("a", 1)).toBeUndefined(); // the refused 2 were not kept: 2 + 1 fits
    expect(b.charge("a", 1)).toBe(refused.too);
  });

  it("keeps the per-tab cap per tab and the aggregate cap across tabs (asymmetric limits, so neither can stand in for the other)", () => {
    const b = createCallBudget({ now: clock().now, maxCallsPerTab: 3, maxCallsPerWindow: 5, maxCallsPerHour: BIG });
    for (let i = 0; i < 3; i++) expect(b.charge("a", 1)).toBeUndefined();
    expect(b.charge("a", 1)).toBe(refused.too); // tab a is at ITS cap although the worker has room (3 of 5)
    expect(b.charge("b", 1)).toBeUndefined(); // another tab is unaffected by a's spending
    expect(b.charge("b", 1)).toBeUndefined(); // worker total is now 5
    expect(b.charge("c", 1)).toBe(refused.too); // tab c spent nothing, yet the worker is at ITS cap
  });

  it("enforces the hourly cap across windows and recovers after the hour", () => {
    const c = clock();
    const b = createCallBudget({ now: c.now, maxCallsPerTab: BIG, maxCallsPerWindow: BIG, maxCallsPerHour: 4 });
    for (let i = 0; i < 4; i++) {
      expect(b.charge("a", 1)).toBeUndefined();
      c.advance(BUDGET_WINDOW_MS); // each spend leaves its own window but stays inside the hour
    }
    expect(b.charge("a", 1)).toBe(refused.too);
    c.advance(HOUR_MS - 4 * BUDGET_WINDOW_MS); // the first spend is exactly one hour old
    expect(b.charge("a", 1)).toBeUndefined();
  });

  it("forgetTab frees that tab's own budget and nobody else's", () => {
    const b = createCallBudget({ now: clock().now, maxCallsPerTab: 1, maxCallsPerWindow: BIG, maxCallsPerHour: BIG });
    expect(b.charge("a", 1)).toBeUndefined();
    expect(b.charge("b", 1)).toBeUndefined();
    b.forgetTab("a");
    expect(b.charge("a", 1)).toBeUndefined();
    expect(b.charge("b", 1)).toBe(refused.too);
  });

  it("treats a clock stepped backwards as expiry, never as an endless budget", () => {
    const c = clock();
    const b = createCallBudget({ now: c.now, maxCallsPerTab: 1, maxCallsPerWindow: BIG, maxCallsPerHour: BIG });
    expect(b.charge("a", 1)).toBeUndefined();
    c.advance(-5_000);
    expect(b.charge("a", 1)).toBeUndefined(); // loosens (documented), and does not throw or go negative
    expect(b.charge("a", 1)).toBe(refused.too);
  });

  it("names the bucket of a sender: a numeric tab id, or one shared bucket without it", () => {
    expect([tabBucket(7), tabBucket(undefined)]).toEqual(["7", "no-tab"]);
  });
});

describe("createCallBudget: cool-down", () => {
  const spendable = (b: ReturnType<typeof createCallBudget>): boolean => b.charge("t", 1) === undefined;

  it("refuses every charge as rate-limited, from any tab, until a retry-after has passed (not the 5 minute fallback)", () => {
    const c = clock();
    const b = createCallBudget({ now: c.now, maxCallsPerTab: BIG, maxCallsPerWindow: BIG, maxCallsPerHour: BIG });
    b.observe({ limited: true, retryAfterMs: 10_000 });
    expect(b.cooling()).toBe(true);
    expect([b.charge("a", 1), b.charge("b", 1)]).toEqual([refused.cool, refused.cool]);
    c.advance(9_999);
    expect(b.charge("a", 1)).toBe(refused.cool);
    c.advance(1);
    expect(b.cooling()).toBe(false);
    expect(spendable(b)).toBe(true); // the 10 s retry-after, not 5 minutes: ignoring the header would still refuse here
  });

  it("ends at x-ratelimit-reset when there is no retry-after, and never later than an hour from now", () => {
    const c = clock();
    const b = createCallBudget({ now: c.now, maxCallsPerTab: BIG, maxCallsPerWindow: BIG, maxCallsPerHour: BIG });
    b.observe({ limited: true, resetAtMs: c.now() + 20_000 });
    c.advance(19_999);
    expect(b.cooling()).toBe(true);
    c.advance(1);
    expect(b.cooling()).toBe(false);
    b.observe({ limited: true, resetAtMs: c.now() + 5 * HOUR_MS }); // a reset far in the future is capped at one hour
    c.advance(HOUR_MS - 1);
    expect(b.cooling()).toBe(true);
    c.advance(1);
    expect(b.cooling()).toBe(false);
  });

  it("starts a cool-down when the response succeeded but remaining is 2 or less, and not at 3", () => {
    const c = clock();
    const b = createCallBudget({ now: c.now, maxCallsPerTab: BIG, maxCallsPerWindow: BIG, maxCallsPerHour: BIG });
    b.observe({ limited: false, remaining: 3, resetAtMs: c.now() + 30_000 });
    expect(b.cooling()).toBe(false);
    b.observe({ limited: false, remaining: 2, resetAtMs: c.now() + 30_000 });
    expect(b.cooling()).toBe(true);
    c.advance(30_000);
    expect(b.cooling()).toBe(false);
  });

  it("ignores an ordinary response", () => {
    const b = createCallBudget({ now: clock().now });
    b.observe({ limited: false });
    b.observe({ limited: false, remaining: 4000, resetAtMs: 1, retryAfterMs: 1 });
    expect(b.cooling()).toBe(false);
  });

  it("falls back to 5 minutes when the answer gives no usable time, including a reset that is already past", () => {
    const c = clock();
    const b = createCallBudget({ now: c.now });
    b.observe({ limited: true });
    c.advance(FALLBACK_COOLDOWN_MS - 1);
    expect(b.cooling()).toBe(true);
    c.advance(1);
    expect(b.cooling()).toBe(false);
    b.observe({ limited: true, resetAtMs: c.now() - 1_000 }); // a skewed clock: not a reason to ask GitHub again at once
    c.advance(FALLBACK_COOLDOWN_MS - 1);
    expect(b.cooling()).toBe(true);
  });

  it("never shortens a running cool-down: a fallback does not replace a timed one, and a shorter time does not either", () => {
    const c = clock();
    const b = createCallBudget({ now: c.now });
    b.observe({ limited: true, retryAfterMs: 10_000 });
    b.limited(); // the resolver saw `rate-limited` without a time: must not stretch 10 s to 5 minutes
    c.advance(10_000);
    expect(b.cooling()).toBe(false);
    b.observe({ limited: true, retryAfterMs: 60_000 });
    b.observe({ limited: true, retryAfterMs: 5_000 });
    c.advance(59_999);
    expect(b.cooling()).toBe(true);
  });

  it("ends a running cool-down when the clock steps back instead of lengthening it", () => {
    const c = clock();
    const b = createCallBudget({ now: c.now });
    b.observe({ limited: true, retryAfterMs: 10_000 });
    c.advance(-3_600_000);
    expect(b.cooling()).toBe(false);
  });
});
