// Call-unit budgets and the rate-limit cool-down for the store-only shard query (CIB-25, ADR-0013 section 9). It lives in the trusted
// receiving side (the service worker). Unit of account: ONE API CALL (one fetch to api.github.com), not one request: a warm branch
// request spends 1 call, a cold one 3, a SHA URL 4, and a request answered from a memo or from a read it joined spends 0.
//
// Three call budgets, checked together and charged all-or-nothing:
//  - per tab: at most `maxCallsPerTab` calls in one window (default 12 per 60 s), so one looping tab cannot take the whole worker;
//  - per worker, aggregate: at most `maxCallsPerWindow` in one window (default 24 per 60 s) and `maxCallsPerHour` per hour (default 55,
//    five below the unauthenticated 60/h so the worker does not spend the last calls of the IP's quota on its own).
// At exhaustion the answer is `too-many-requests`; there is never an `indexed` answer without a successful resolution.
//
// Cool-down. The unauthenticated quota is shared with everything else on the same IP, so the budgets above are not a guarantee that
// GitHub will answer. The adapter reports what each response says (`observe`): a 429, a 403 that names the limit, or
// `x-ratelimit-remaining` of 2 or less starts a cool-down in which no call is made at all and every request is refused as
// `rate-limited`. Its end is read from the response: the LARGER of `retry-after` and `x-ratelimit-reset` when both are present, never beyond one hour from now. When the
// response gives no usable time the cool-down is a fixed fallback (5 minutes), and a fallback never shortens or replaces a cool-down
// that is already running. A response that succeeds with remaining <= 2 is still served; the NEXT calls are refused. The worker never
// polls GitHub to learn the reset.
//
// WHAT THIS IS NOT: a guarantee. State is in memory for ONE worker lifetime and is lost when Chrome stops the worker (which only
// loosens the bound), the quota is shared with every other use of the IP and with other worker lifetimes, and a wall-clock step
// (either direction) distorts the accounting: a step back makes old spends look expired and ends a running cool-down, a step
// forward expires spends early (both loosen). Calls of the legacy `defShard` path are not charged here
// (see ADR-0013 section 9), though its responses feed the cool-down. Time is read only when a call is charged or a response is
// observed; there are no timers, alarms or polling.

import type { RateSignal } from "../githubApi";

export type CallRefusal = "too-many-requests" | "rate-limited";

export type CallBudgetOptions = {
  /** Clock; injected so tests can move time without timers. Defaults to `Date.now`. */
  now?: () => number;
  windowMs?: number;
  maxCallsPerTab?: number;
  maxCallsPerWindow?: number;
  maxCallsPerHour?: number;
  /** Cool-down when a rate-limit answer carries no usable time. */
  fallbackCooldownMs?: number;
  /** A cool-down never lasts longer than this from the moment it starts. */
  maxCooldownMs?: number;
};

export const BUDGET_WINDOW_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DEFAULT_MAX_CALLS_PER_TAB = 12;
export const DEFAULT_MAX_CALLS_PER_WINDOW = 24;
export const DEFAULT_MAX_CALLS_PER_HOUR = 55;
export const FALLBACK_COOLDOWN_MS = 5 * 60_000;
/** `x-ratelimit-remaining` at or below this starts a cool-down. */
export const LOW_REMAINING = 2;
/** Bound on the per-tab bookkeeping so a flood of tab ids cannot grow it. */
const MAX_TABS = 64;

export interface CallBudget {
  /** Reserve `units` calls for `tab`, or say why not. All or nothing; a refusal spends nothing. */
  charge(tab: string, units: number): CallRefusal | undefined;
  /** Whether a cool-down is running now. Spends nothing. */
  cooling(): boolean;
  /** Feed what a response said about the rate limit. */
  observe(signal: RateSignal): void;
  /** A call was answered rate-limited without a usable time: start the fallback cool-down unless one is running. */
  limited(): void;
  /** Drop what is kept for a closed tab. */
  forgetTab(tab: string): void;
}

/** The bucket name of a sender tab; a sender without a numeric tab id shares one bucket. */
export const tabBucket = (tabId: number | undefined): string => (tabId === undefined ? "no-tab" : String(tabId));

type Spend = { at: number; units: number };
type Cool = { from: number; until: number };

/** A negative age (clock stepped back) is expired. */
const within = (t: number, at: number, span: number): boolean => t - at >= 0 && t - at < span;
const total = (spends: readonly Spend[]): number => spends.reduce((n, s) => n + s.units, 0);

export function createCallBudget(options: CallBudgetOptions = {}): CallBudget {
  const now = options.now ?? Date.now;
  const windowMs = options.windowMs ?? BUDGET_WINDOW_MS;
  const perTab = options.maxCallsPerTab ?? DEFAULT_MAX_CALLS_PER_TAB;
  const perWindow = options.maxCallsPerWindow ?? DEFAULT_MAX_CALLS_PER_WINDOW;
  const perHour = options.maxCallsPerHour ?? DEFAULT_MAX_CALLS_PER_HOUR;
  const fallbackMs = options.fallbackCooldownMs ?? FALLBACK_COOLDOWN_MS;
  const maxCoolMs = options.maxCooldownMs ?? HOUR_MS;

  let spends: Spend[] = [];
  const tabs = new Map<string, Spend[]>();
  let cool: Cool | undefined;

  /** Whether a cool-down runs at `t`; an ended one, or one that starts in the future (clock stepped back), is dropped. */
  function coolingAt(t: number): boolean {
    if (cool === undefined) return false;
    if (t >= cool.from && t < cool.until) return true;
    cool = undefined;
    return false;
  }

  function fallbackCool(t: number): void {
    if (!coolingAt(t)) startCool(t, t + fallbackMs);
  }

  function startCool(t: number, until: number): void {
    const running = coolingAt(t) ? cool : undefined;
    if (running !== undefined && running.until >= until) return; // never shorten a running cool-down
    cool = { from: running?.from ?? t, until };
  }

  return {
    charge(tab, units) {
      const t = now();
      if (coolingAt(t)) return "rate-limited";
      spends = spends.filter((s) => within(t, s.at, HOUR_MS));
      const mine = (tabs.get(tab) ?? []).filter((s) => within(t, s.at, windowMs));
      const recent = spends.filter((s) => within(t, s.at, windowMs));
      if (total(mine) + units > perTab || total(recent) + units > perWindow || total(spends) + units > perHour)
        return "too-many-requests";
      const spend: Spend = { at: t, units };
      spends.push(spend);
      mine.push(spend);
      tabs.delete(tab);
      tabs.set(tab, mine);
      while (tabs.size > MAX_TABS) {
        const oldest = tabs.keys().next();
        if (oldest.done === true) break;
        tabs.delete(oldest.value);
      }
      return undefined;
    },
    cooling: () => coolingAt(now()),
    observe(signal) {
      const low = signal.remaining !== undefined && signal.remaining <= LOW_REMAINING;
      if (!signal.limited && !low) return;
      const t = now();
      const waits = [signal.retryAfterMs, signal.resetAtMs === undefined ? undefined : signal.resetAtMs - t].filter(
        (w): w is number => w !== undefined && w > 0,
      );
      if (waits.length === 0) fallbackCool(t);
      else startCool(t, t + Math.min(Math.max(...waits), maxCoolMs));
    },
    limited: () => fallbackCool(now()),
    forgetTab(tab) {
      tabs.delete(tab);
    },
  };
}
