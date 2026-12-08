// Per-route memo and in-flight join for the store-only shard query (CIB-27 S1b). It lives in the trusted receiving side (the service
// worker). It decides WHEN a commit resolution is run at all; HOW MANY API calls the worker may spend, and whether GitHub is cooling
// down after a rate-limit answer, is decided per call by sw/callBudget.ts (CIB-25, call units; this module no longer counts starts).
// One commit resolution costs 3 calls for a COLD branch URL (repository id, branch list, tag list), 1 call for a WARM one (the branch
// list, always read fresh; the id and tag names come from sw/refMemo.ts for one window) and 4 for a SHA URL (3 when the repository id of owner/repo is remembered for one window, CIB-143); it costs them even when
// the answer is `unindexed`.
//
// What is bounded here: the commit RESOLUTION, the only step that touches the network. The store lookup after it is local.
//  - Memo of resolution outcomes per (tab id, route key); a few scalars or a typed failure, never shard bytes.
//      * a BRANCH resolution that succeeded is NEVER remembered (CIB-25): a branch tip is read fresh for every request, because a
//        remembered tip is a window in which a moved branch is answered with its old commit. Only a typed failure of a branch route is
//        remembered. The facts that rarely change (repository id, tag names) are remembered elsewhere (sw/refMemo.ts).
//      * a commit-SHA success, `missing` and every typed failure of a SHA route are remembered for one window, EXCEPT a refusal by the
//        budget (`too-many-requests`) or the cool-down (`rate-limited`): those cost no API call to repeat, and remembering one would
//        outlive the budget window or a short `retry-after`. A transient `unavailable` is remembered for a window (so a failing API is
//        not hammered); the client may retry after it.
//      * the age of a memo entry starts when the request ARRIVED (before the resolution began), never when it finished, so a slow
//        resolution cannot make its outcome look younger than it is.
//  - Identical in-flight requests for a SHA route share one promise. Branch routes never join: a request that arrived after a read
//    started must not take that read's tip, so each branch request runs its own resolution (the tip reads themselves are coalesced
//    only under the arrival rule of sw/tipReads.ts; a memo of failures still answers).
//
// Time is read with the injected `now()` at request time; there are no timers, alarms or polling. A clock step is tolerated: a negative
// age counts as expired.

import type { Resolved, ResolveFailure } from "../refResolver";
import type { BlobRoute } from "../route";

/** A call refused by the call budget (sw/callBudget.ts); the cool-down surfaces as `rate-limited`. */
export type BudgetRefusal = { ok: false; reason: "too-many-requests" };

export type BoundedResolution = Resolved | ResolveFailure | BudgetRefusal;

export type RouteBoundOptions = {
  /** Clock; injected so tests can move time without timers. Defaults to `Date.now`. */
  now?: () => number;
  /** Length of the window in which one (tab, route) outcome is remembered (SHA routes and failures; never a branch success). */
  windowMs?: number;
  /** Most memo entries kept in total (oldest evicted first). */
  maxEntries?: number;
  /** Most memo entries one tab may hold; a tab over it evicts its own oldest, never another tab's. */
  maxEntriesPerTab?: number;
};

export const DEFAULT_WINDOW_MS = 60_000;
export const DEFAULT_MAX_ENTRIES = 48;
export const DEFAULT_MAX_ENTRIES_PER_TAB = 6;

export interface RouteBound {
  /** Run `resolve` for this (tab, route) unless the memo or an in-flight request answers instead. */
  resolve(
    tabId: number | undefined,
    route: BlobRoute,
    resolve: () => Promise<BoundedResolution>,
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

type Entry = { tab: string; at: number; value: BoundedResolution };

export function createRouteBound(options: RouteBoundOptions = {}): RouteBound {
  const now = options.now ?? Date.now;
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxEntriesPerTab = options.maxEntriesPerTab ?? DEFAULT_MAX_ENTRIES_PER_TAB;

  const memo = new Map<string, Entry>();
  const inFlight = new Map<string, Promise<BoundedResolution>>();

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
      let run: Promise<BoundedResolution> | undefined;
      run = (async (): Promise<BoundedResolution> => {
        await null; // `run` is assigned before anything below reads it
        let value: BoundedResolution;
        try {
          value = await resolve();
        } catch {
          value = { ok: false, reason: "unavailable" };
        }
        // The tab was forgotten while this ran: answer this caller, remember nothing.
        if (inFlight.get(key) !== run) return value;
        inFlight.delete(key);
        // A branch route's success carries a tip: it answers this caller only and is never remembered.
        if (branchRoute && value.ok) return value;
        // A refusal by the budget or the cool-down is not an outcome of the route: repeating it costs no API call.
        if (!value.ok && (value.reason === "too-many-requests" || value.reason === "rate-limited")) return value;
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
    },
  };
}
