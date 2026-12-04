// Trailing-coalescing single flight for branch-tip reads (CIB-25, ADR-0013 section 8). Several tabs asking for the same repository's
// branch list at once should not each spend an API call, but a tip read may NEVER answer a request that arrived before the read was
// issued: the branch may have moved in between, and the page-observed SHA is only checked against a tip read that began after the
// request arrived (docs/discovery/adr/0013-displayed-snapshot-identity.md, section 3).
//
// How: one counter, no clock. A request takes `ticket = arrive()` the moment it reaches the worker (before its first await). A read
// records `issued` from the same counter just before it calls the network. A caller may join a read only if `read.issued > ticket`
// (the read began after the caller arrived). Otherwise the read in flight is too old for this caller: the caller waits for ONE
// follow-up read, which every other too-old caller shares and which is issued only after the old read has settled (so it began after
// all of them arrived). Any number of concurrent callers therefore cost at most 2 reads. A settled read is dropped at once and never
// reused: this is a single flight, not a tip memo, so a later request always triggers a read of its own.
//
// What it does NOT do: time out or abort. A read that never settles holds back the follow-up read of its key until it settles (the
// network stack bounds that, this module keeps no timer). The wait of a trailing caller is one in-flight read plus its own follow-up
// read; no latency figure is claimed.

import type { GithubApi } from "../refResolver";

export interface TipCoalescer {
  /** Take a ticket when a request ARRIVES (synchronously, before its first await). */
  arrive(): number;
  /**
   * Answer `key` with a read that was issued after `ticket` was taken: join the one in flight if it qualifies, else share the one
   * follow-up read. `run` starts a read; it is called at most once per call, synchronously at the moment the read is issued.
   */
  read<R>(key: string, ticket: number, run: () => Promise<R>): Promise<R>;
}

type Flight = { readonly issued: number; readonly promise: Promise<unknown> };

export function createTipCoalescer(): TipCoalescer {
  let seq = 0;
  const flying = new Map<string, Flight>();
  const waiting = new Map<string, Promise<unknown>>();

  function issue<R>(key: string, run: () => Promise<R>): Promise<R> {
    const issued = ++seq;
    let promise: Promise<R>;
    try {
      promise = run();
    } catch (e) {
      promise = Promise.reject(e);
    }
    const flight: Flight = { issued, promise };
    flying.set(key, flight);
    const done = (): void => {
      if (flying.get(key) === flight) flying.delete(key);
    };
    promise.then(done, done);
    return promise;
  }

  return {
    arrive: () => ++seq,
    read<R>(key: string, ticket: number, run: () => Promise<R>): Promise<R> {
      const cur = flying.get(key);
      if (cur !== undefined && cur.issued > ticket) return cur.promise as Promise<R>;
      const next = waiting.get(key);
      if (next !== undefined) return next as Promise<R>;
      if (cur === undefined) return issue(key, run);
      const go = (): Promise<R> => {
        waiting.delete(key);
        return issue(key, run);
      };
      const trailing = cur.promise.then(go, go);
      waiting.set(key, trailing);
      return trailing;
    },
  };
}

/**
 * `inner` with its branch-list reads (`matchingHeads`) going through `tips` under this request's `ticket`. The key is the repository's
 * numeric id (learned from this wrapper's own `repoId` answer or `pin`) plus the exact prefix, which is the request path of the
 * pinned read: owner and repository names can be renamed between requests, ids cannot. Without a known id the read passes through.
 * Every other call passes through untouched. One wrapper per request: the ticket belongs to it.
 */
export function coalescedApi(inner: GithubApi, tips: TipCoalescer, ticket: number): GithubApi {
  const ids = new Map<string, number>();
  const nameOf = (owner: string, repo: string): string => `${owner}/${repo}`.toLowerCase();
  return {
    async repoId(owner, repo) {
      const res = await inner.repoId(owner, repo);
      if (res.ok) ids.set(nameOf(owner, repo), res.value);
      return res;
    },
    isCommit: (owner, repo, sha) => inner.isCommit(owner, repo, sha),
    matchingTags: (owner, repo, prefix) => inner.matchingTags(owner, repo, prefix),
    pin(owner, repo, id) {
      ids.set(nameOf(owner, repo), id);
      inner.pin(owner, repo, id);
    },
    matchingHeads(owner, repo, prefix) {
      const id = ids.get(nameOf(owner, repo));
      if (id === undefined) return inner.matchingHeads(owner, repo, prefix);
      return tips.read(`${id}/${prefix}`, ticket, () => inner.matchingHeads(owner, repo, prefix));
    },
  };
}
