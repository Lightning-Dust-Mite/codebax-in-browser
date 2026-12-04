// Per-route request bound for the store-only shard query (CIB-27 S1b). It lives in the trusted receiving side (the service worker) and
// protects the unauthenticated GitHub API budget (about 60 requests an hour; one commit resolution costs 3 calls for a branch URL and 4
// for a SHA URL, and costs them even when the answer is `unindexed`). A content script that loops, or a bug, must not be able to spend it.
//
// What is bounded: the commit RESOLUTION, the only step that touches the network. The store lookup that follows is local and is not
// bounded here. Per (tab id, route key) one resolution is made per window; repeats inside the window are answered from a small
// memo of the previous resolution outcome (a few scalars, or a typed failure; never shard bytes, which are not passed through here).
// Identical requests that arrive while one is in flight share that one promise.
//
// Time is read with the injected `now()` at request time. There are no timers, alarms or polling.
//
// HONEST LIMIT: all state is in memory of one service worker lifetime. When Chrome terminates the worker the state is lost, which only
// LOOSENS the bound (the next request resolves again); it never denies a legitimate request. The bound is therefore best-effort per
// worker lifetime, not a guarantee against the hourly budget. `GithubApi` exposes no rate-limit reset hint, so after a `rate-limited`
// resolution the cool-down is a fixed duration, not derived from the API's reset time.

import type { Resolved, ResolveFailure } from "../refResolver";
import type { BlobRoute } from "../route";

export type BoundedResolution = Resolved | ResolveFailure | { ok: false; reason: "too-many-requests" };

export type RouteBoundOptions = {
  /** Clock; injected so tests can move time without timers. Defaults to `Date.now`. */
  now?: () => number;
  /** Length of the window in which one (tab, route) is resolved at most once. */
  windowMs?: number;
  /** Most memo entries kept (oldest evicted first). */
  maxEntries?: number;
  /** Most distinct routes one tab may resolve per window. */
  maxRoutesPerTab?: number;
  /** Most resolutions the whole worker starts per window. */
  maxResolutionsPerWindow?: number;
  /** How long after an API `rate-limited` answer no new resolution is started. */
  cooldownMs?: number;
};

export const DEFAULT_WINDOW_MS = 60_000;
export const DEFAULT_MAX_ENTRIES = 32;
export const DEFAULT_MAX_ROUTES_PER_TAB = 6;
export const DEFAULT_MAX_RESOLUTIONS_PER_WINDOW = 12;
export const DEFAULT_COOLDOWN_MS = 5 * 60_000;
/** Bound on the per-tab bookkeeping so a flood of tab ids cannot grow it. */
const MAX_TABS = 64;

export interface RouteBound {
  /** Run `resolve` for this (tab, route) unless the memo, an in-flight request, the budget or the cool-down answers instead. */
  resolve(
    tabId: number | undefined,
    route: BlobRoute,
    resolve: () => Promise<Resolved | ResolveFailure>,
  ): Promise<BoundedResolution>;
  /** Drop everything remembered for a closed tab. */
  forgetTab(tabId: number): void;
}

/** Key of the commit route, independent of the file path when the URL names a SHA; a branch URL keeps its raw ref-and-path. */
export function routeKey(route: BlobRoute): string {
  return `github.com/${route.owner}/${route.repo}/${route.sha ?? route.refAndPath}`.toLowerCase();
}

type Entry = { at: number; value: Resolved | ResolveFailure };

export function createRouteBound(options: RouteBoundOptions = {}): RouteBound {
  const now = options.now ?? Date.now;
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxRoutesPerTab = options.maxRoutesPerTab ?? DEFAULT_MAX_ROUTES_PER_TAB;
  const maxPerWindow = options.maxResolutionsPerWindow ?? DEFAULT_MAX_RESOLUTIONS_PER_WINDOW;
  const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;

  const memo = new Map<string, Entry>();
  const inFlight = new Map<string, Promise<BoundedResolution>>();
  const tabStarts = new Map<string, number[]>();
  let globalStarts: number[] = [];
  let coolUntil = 0;

  const fresh = (t: number, at: number): boolean => t - at < windowMs;
  const tabName = (tabId: number | undefined): string => (tabId === undefined ? "no-tab" : String(tabId));

  function remember(key: string, entry: Entry): void {
    memo.delete(key);
    memo.set(key, entry);
    for (const [k, e] of memo) if (!fresh(entry.at, e.at)) memo.delete(k);
    while (memo.size > maxEntries) {
      const oldest = memo.keys().next();
      if (oldest.done === true) break;
      memo.delete(oldest.value);
    }
  }

  function startsOf(tab: string, t: number): number[] {
    const recent = (tabStarts.get(tab) ?? []).filter((s) => fresh(t, s));
    tabStarts.delete(tab);
    tabStarts.set(tab, recent);
    while (tabStarts.size > MAX_TABS) {
      const oldest = tabStarts.keys().next();
      if (oldest.done === true) break;
      tabStarts.delete(oldest.value);
    }
    return recent;
  }

  return {
    resolve(tabId, route, resolve) {
      const t = now();
      const tab = tabName(tabId);
      const key = `${tab}|${routeKey(route)}`;
      const known = memo.get(key);
      if (known !== undefined && fresh(t, known.at)) return Promise.resolve(known.value);
      const pending = inFlight.get(key);
      if (pending !== undefined) return pending;
      const tooMany: BoundedResolution = { ok: false, reason: "too-many-requests" };
      if (t < coolUntil) return Promise.resolve({ ok: false, reason: "rate-limited" });
      const mine = startsOf(tab, t);
      globalStarts = globalStarts.filter((s) => fresh(t, s));
      if (mine.length >= maxRoutesPerTab || globalStarts.length >= maxPerWindow) return Promise.resolve(tooMany);
      mine.push(t);
      globalStarts.push(t);
      const run = (async (): Promise<BoundedResolution> => {
        try {
          const value = await resolve();
          const done = now();
          if (!value.ok && value.reason === "rate-limited") coolUntil = Math.max(coolUntil, done + cooldownMs);
          remember(key, { at: done, value });
          return value;
        } catch {
          const value: ResolveFailure = { ok: false, reason: "unavailable" };
          remember(key, { at: now(), value });
          return value;
        } finally {
          inFlight.delete(key);
        }
      })();
      inFlight.set(key, run);
      return run;
    },
    forgetTab(tabId) {
      const prefix = `${tabName(tabId)}|`;
      for (const k of [...memo.keys()]) if (k.startsWith(prefix)) memo.delete(k);
      tabStarts.delete(tabName(tabId));
    },
  };
}
