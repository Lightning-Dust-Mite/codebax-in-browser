// Per-route request bound for the store-only shard query (CIB-27 S1b). It lives in the trusted receiving side (the service worker) and
// limits how fast one worker can spend the unauthenticated GitHub API budget (about 60 requests an hour). One commit resolution costs
// 3 calls for a COLD branch URL (repository id, branch list, tag list), 1 call for a WARM one (the branch list, always read fresh; the
// id and tag names come from sw/refMemo.ts for one window) and 4 for a SHA URL; it costs them even when the answer is `unindexed`.
//
// WHAT THIS IS: a BURST bound plus a coarse hourly cap on resolution starts, best-effort within ONE service-worker lifetime. It is not a guarantee that the
// hourly API budget survives: the budget is shared with every other use of the same IP and with other worker lifetimes, and all state
// here is lost when Chrome terminates the worker (which only loosens the bound, never denies a legitimate request). The hourly cap counts resolution STARTS, not API calls: 40 starts an hour is
// 40 to 160 API calls (1 per warm branch request up to 4 per SHA request), which can exceed the ~60/h unauthenticated budget, so it does
// not keep the worker inside that budget; it only limits runaway use. Every branch request is a start (a branch tip is never remembered).
//
// What is bounded: the commit RESOLUTION, the only step that touches the network. The store lookup after it is local and not bounded here.
//  - Memo of resolution outcomes per (tab id, route key); a few scalars or a typed failure, never shard bytes.
//      * a BRANCH resolution that succeeded is NEVER remembered (CIB-25): a branch tip is read fresh for every request, because a
//        remembered tip is a window in which a moved branch is answered with its old commit. Only a typed failure of a branch route is
//        remembered. The facts that rarely change (repository id, tag names) are remembered elsewhere (sw/refMemo.ts).
//      * a commit-SHA success, `missing` and every typed failure of a SHA route are remembered for one window. A transient
//        `unavailable` is therefore remembered for a window too (so a failing API is not hammered); the client may retry after it.
//      * the age of a memo entry starts when the request ARRIVED (before the resolution began), never when it finished, so a slow
//        resolution cannot make its outcome look younger than it is.
//  - Identical in-flight requests for a SHA route share one promise. Branch routes never join: a request that arrived after a read
//    started must not take that read's tip, so each branch request runs its own resolution (a memo of failures still answers).
//  - Budgets (a request answered by the memo or an in-flight promise spends none): per tab, DISTINCT routes per window (re-resolving a
//    route already counted in the window does not count again, so reloading one branch page does not starve the tab); per worker, all
//    resolution starts per window; per worker, all starts per hour. Past a budget the reason is `too-many-requests`.
//    One tab may use half of the worker slots, and two looping tabs can exhaust them and starve a third tab's NEW routes; this is the
//    designed behaviour (no per-tab reservation), memoized routes still answer.
//  - After the API answers `rate-limited` no new resolution starts for a cool-down. `GithubApi` exposes no reset hint, so the cool-down is
//    a fixed duration, not the API reset time.
//
// Time is read with the injected `now()` at request time; there are no timers, alarms or polling. A clock step is tolerated: a negative
// age counts as expired, and the cool-down never exceeds its configured length from the current reading.

import type { Resolved, ResolveFailure } from "../refResolver";
import type { BlobRoute } from "../route";

export type BoundedResolution = Resolved | ResolveFailure | { ok: false; reason: "too-many-requests" };

export type RouteBoundOptions = {
  /** Clock; injected so tests can move time without timers. Defaults to `Date.now`. */
  now?: () => number;
  /** Length of the window in which one (tab, route) outcome is remembered (SHA routes and failures; never a branch success). */
  windowMs?: number;
  /** Most memo entries kept in total (oldest evicted first). */
  maxEntries?: number;
  /** Most memo entries one tab may hold; a tab over it evicts its own oldest, never another tab's. */
  maxEntriesPerTab?: number;
  /** Most distinct routes one tab may resolve per window. */
  maxRoutesPerTab?: number;
  /** Most resolutions the whole worker starts per window. */
  maxResolutionsPerWindow?: number;
  /** Most resolutions the whole worker starts per hour. */
  maxResolutionsPerHour?: number;
  /** How long after an API `rate-limited` answer no new resolution is started. */
  cooldownMs?: number;
};

export const DEFAULT_WINDOW_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DEFAULT_MAX_ENTRIES = 48;
export const DEFAULT_MAX_ENTRIES_PER_TAB = 6;
export const DEFAULT_MAX_ROUTES_PER_TAB = 6;
export const DEFAULT_MAX_RESOLUTIONS_PER_WINDOW = 12;
export const DEFAULT_MAX_RESOLUTIONS_PER_HOUR = 40;
export const DEFAULT_COOLDOWN_MS = 5 * 60_000;
/** Bound on the per-tab bookkeeping so a flood of tab ids cannot grow it. */
const MAX_TABS = 64;

export interface RouteBound {
  /** Run `resolve` for this (tab, route) unless the memo, an in-flight request, a budget or the cool-down answers instead. */
  resolve(
    tabId: number | undefined,
    route: BlobRoute,
    resolve: () => Promise<Resolved | ResolveFailure>,
  ): Promise<BoundedResolution>;
  /** Drop everything remembered for a closed tab, including its in-flight requests (their late results are discarded). */
  forgetTab(tabId: number): void;
}

/**
 * Key of the commit route. A SHA URL keys on owner/repo/sha plus the FIRST path segment: a tag named `<sha>/dir` yields the same
 * claimed sha as a commit but a different first segment than a file in the commit's root, so they rarely share a key; the residual
 * collision (a tag `<sha>` and a commit URL with the same first segment) cannot be separated before resolution and resolves to the same
 * outcome kind only for the memo window. A branch URL keeps its raw, case-sensitive ref-and-path (the ref cannot be split before
 * resolution). Owner and repository names are case-insensitive on GitHub and are lowercased.
 */
export function routeKey(route: BlobRoute): string {
  const head = `github.com/${route.owner}/${route.repo}`.toLowerCase();
  if (route.sha !== undefined) return `${head}/${route.sha.toLowerCase()}/${(route.path ?? "").split("/")[0]}`;
  return `${head}/${route.refAndPath}`;
}

type Entry = { tab: string; at: number; value: Resolved | ResolveFailure };

export function createRouteBound(options: RouteBoundOptions = {}): RouteBound {
  const now = options.now ?? Date.now;
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxEntriesPerTab = options.maxEntriesPerTab ?? DEFAULT_MAX_ENTRIES_PER_TAB;
  const maxRoutesPerTab = options.maxRoutesPerTab ?? DEFAULT_MAX_ROUTES_PER_TAB;
  const maxPerWindow = options.maxResolutionsPerWindow ?? DEFAULT_MAX_RESOLUTIONS_PER_WINDOW;
  const maxPerHour = options.maxResolutionsPerHour ?? DEFAULT_MAX_RESOLUTIONS_PER_HOUR;
  const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;

  const memo = new Map<string, Entry>();
  const inFlight = new Map<string, Promise<BoundedResolution>>();
  const tabRoutes = new Map<string, Map<string, number>>();
  let windowStarts: number[] = [];
  let hourStarts: number[] = [];
  let coolUntil = 0;

  /** A negative age (clock stepped back) is expired. */
  const within = (t: number, at: number, span: number): boolean => t - at >= 0 && t - at < span;
  const tabName = (tabId: number | undefined): string => (tabId === undefined ? "no-tab" : String(tabId));

  function evictOldest(tab?: string): void {
    for (const [k, e] of memo) {
      if (tab === undefined || e.tab === tab) {
        memo.delete(k);
        return;
      }
    }
  }

  function remember(key: string, entry: Entry): void {
    memo.delete(key);
    memo.set(key, entry);
    for (const [k, e] of memo) if (entry.at - e.at >= windowMs) memo.delete(k); // clearly expired; a newer entry is kept
    let own = 0;
    for (const e of memo.values()) if (e.tab === entry.tab) own++;
    for (; own > maxEntriesPerTab; own--) evictOldest(entry.tab);
    while (memo.size > maxEntries) evictOldest();
  }

  function routesOf(tab: string, t: number): Map<string, number> {
    const live = new Map<string, number>();
    for (const [k, at] of tabRoutes.get(tab) ?? []) if (within(t, at, windowMs)) live.set(k, at);
    tabRoutes.delete(tab);
    tabRoutes.set(tab, live);
    while (tabRoutes.size > MAX_TABS) {
      const oldest = tabRoutes.keys().next();
      if (oldest.done === true) break;
      tabRoutes.delete(oldest.value);
    }
    return live;
  }

  return {
    resolve(tabId, route, resolve) {
      const t = now();
      const tab = tabName(tabId);
      const rk = routeKey(route);
      const key = `${tab}|${rk}`;
      const branchRoute = route.sha === undefined;
      const known = memo.get(key);
      if (known !== undefined && within(t, known.at, windowMs)) return Promise.resolve(known.value);
      const pending = branchRoute ? undefined : inFlight.get(key);
      if (pending !== undefined) return pending;
      // A cool-down further away than its configured length means the clock stepped back: treat it as over.
      if (t < coolUntil && coolUntil - t <= cooldownMs) return Promise.resolve({ ok: false, reason: "rate-limited" });
      const mine = routesOf(tab, t);
      windowStarts = windowStarts.filter((s) => within(t, s, windowMs));
      hourStarts = hourStarts.filter((s) => within(t, s, HOUR_MS));
      const newRoute = !mine.has(rk);
      if (
        (newRoute && mine.size >= maxRoutesPerTab) ||
        windowStarts.length >= maxPerWindow ||
        hourStarts.length >= maxPerHour
      )
        return Promise.resolve({ ok: false, reason: "too-many-requests" });
      mine.set(rk, t);
      windowStarts.push(t);
      hourStarts.push(t);
      let run: Promise<BoundedResolution> | undefined;
      run = (async (): Promise<BoundedResolution> => {
        await null; // `run` is assigned before anything below reads it
        let value: Resolved | ResolveFailure;
        try {
          value = await resolve();
        } catch {
          value = { ok: false, reason: "unavailable" };
        }
        const done = now();
        if (!value.ok && value.reason === "rate-limited") coolUntil = done + cooldownMs;
        // The tab was forgotten while this ran: answer this caller, remember nothing.
        if (inFlight.get(key) !== run) return value;
        inFlight.delete(key);
        // A branch route's success carries a tip: it answers this caller only and is never remembered.
        if (branchRoute && value.ok) return value;
        remember(key, { tab, at: t, value });
        return value;
      })();
      inFlight.set(key, run);
      return run;
    },
    forgetTab(tabId) {
      const name = tabName(tabId);
      const prefix = `${name}|`;
      for (const k of [...memo.keys()]) if (k.startsWith(prefix)) memo.delete(k);
      for (const k of [...inFlight.keys()]) if (k.startsWith(prefix)) inFlight.delete(k);
      tabRoutes.delete(name);
    },
  };
}
