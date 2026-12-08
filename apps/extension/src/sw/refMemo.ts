// Window memo of the repository facts a branch resolution needs besides the tip (CIB-25): the numeric repository id and the names of
// the tags that start with the route's first path segment. Keyed by owner/repo (lowercased, GitHub names are case-insensitive) plus
// that first segment, so one entry serves every file of a branch.
//
// WHAT IS NEVER HERE: a branch TIP. The tip is read fresh from the API on every branch request (see shardQuery.ts); a remembered tip
// is exactly the stale-commit window this design removes. Remembering the id and the tag names loosens one thing: a tag created
// inside the window is noticed one window later. An answer still needs the displayed SHA to equal a fresh tip, but a missed tag is not
// only a missed ambiguity refusal: a tag `<branch>/<dir>` at the same commit as the tip can also shift the path split while the
// displayed SHA still equals the tip. Only the content side's exact comparison of `reply.path` with the page's own path closes that.
//
// The age of an entry is taken when its read STARTED, not when it finished: a slow read must not make its facts look younger than they
// are. A negative age (clock stepped back) is expired. Time is read only when a request begins; there are no timers.

import type { RefFacts, RepoIdRead } from "../refResolver";
import type { BlobRoute } from "../route";

export const REF_MEMO_WINDOW_MS = 60_000;
export const REF_MEMO_MAX_ENTRIES = 64;

export type RefMemoOptions = {
  /** Clock; injected so tests can move time without timers. Defaults to `Date.now`. */
  now?: () => number;
  windowMs?: number;
  maxEntries?: number;
};

/** One read of the facts. `known` is what the memo holds right now; `save` stores facts under this read's START time. */
export type RefRead = { readonly known: RefFacts | undefined; save(facts: RefFacts): void };

export interface RefMemo {
  /**
   * SHA routes only: the numeric repository id, keyed by owner/repo (lowercased), same window and start-time age as the branch facts. It holds
   * NOTHING else: heads, tags and the commit check of a SHA route are always read fresh. Accepted residual, identical in class to the branch
   * facts: a rename or transfer inside the window keeps the old id, so the pinned calls and the stored-snapshot key use that id (a different
   * repository would then have to hold the same commit and the displayed commit to equal what the old id's refs say).
   */
  beginRepoId(route: BlobRoute): RepoIdRead;
  /** Start a read for the route's owner/repo and first path segment: reads the clock once and looks the facts up. */
  begin(route: BlobRoute): RefRead;
}

type Entry = { at: number; facts: RefFacts };

/** Owner and repository lowercased, the first segment exact (a branch name is case-sensitive). */
function memoKey(route: BlobRoute): string {
  const first = route.sha ?? route.refAndPath.split("/")[0] ?? "";
  return `${route.owner.toLowerCase()}/${route.repo.toLowerCase()}/${first}`;
}

export function createRefMemo(options: RefMemoOptions = {}): RefMemo {
  const now = options.now ?? Date.now;
  const windowMs = options.windowMs ?? REF_MEMO_WINDOW_MS;
  const maxEntries = options.maxEntries ?? REF_MEMO_MAX_ENTRIES;
  const entries = new Map<string, Entry>();
  const ids = new Map<string, { at: number; id: number }>();
  const live = (t: number, at: number): boolean => t - at >= 0 && t - at < windowMs;

  return {
    beginRepoId(route) {
      const t = now();
      const key = `${route.owner.toLowerCase()}/${route.repo.toLowerCase()}`;
      const hit = ids.get(key);
      return {
        known: hit !== undefined && live(t, hit.at) ? hit.id : undefined,
        save(id) {
          const current = ids.get(key);
          if (current !== undefined && current.at > t) return;
          ids.delete(key);
          ids.set(key, { at: t, id });
          for (const [k, e] of ids) if (t - e.at >= windowMs) ids.delete(k);
          while (ids.size > maxEntries) {
            const oldest = ids.keys().next();
            if (oldest.done === true) break;
            ids.delete(oldest.value);
          }
        },
      };
    },
    begin(route) {
      const t = now();
      const key = memoKey(route);
      const hit = entries.get(key);
      return {
        known: hit !== undefined && live(t, hit.at) ? hit.facts : undefined,
        save(facts) {
          const current = entries.get(key);
          // A slower, older read finishing after a newer one must not replace the newer facts.
          if (current !== undefined && current.at > t) return;
          entries.delete(key);
          entries.set(key, { at: t, facts });
          for (const [k, e] of entries) if (t - e.at >= windowMs) entries.delete(k);
          while (entries.size > maxEntries) {
            const oldest = entries.keys().next();
            if (oldest.done === true) break;
            entries.delete(oldest.value);
          }
        },
      };
    },
  };
}
