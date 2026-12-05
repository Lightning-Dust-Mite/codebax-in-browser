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
// Liveness: a read issued with `expire` has a deadline (default 10 s) armed only while it is in flight and cancelled when it settles;
// there is no idle timer. A read that misses it is abandoned: its holders fail closed with a typed failure, the key is freed, waiters
// take a fresh follow-up read, and a late settle of the abandoned fetch is dropped (it cannot be aborted from here; it stays
// charged to the budget because the call was made). The wait of a trailing caller is one in-flight read plus its own follow-up read,
// each bounded by the deadline; no latency figure is claimed.

import type { ApiFailure, ApiResult, GithubApi } from "../refResolver";
import type { CallBudget, CallRefusal } from "./callBudget";

export interface TipCoalescer {
  /** Take a ticket when a request ARRIVES (synchronously, before its first await). */
  arrive(): number;
  /**
   * Answer `key` with a read that was issued after `ticket` was taken: join the one in flight if it qualifies, else share the one
   * follow-up read. `run` starts a read; it is called at most once per call, synchronously at the moment the read is issued.
   * `admit` is asked only when this call would cause a new read (start one or schedule the follow-up), never when it joins one: a
   * defined answer refuses the call instead and no read is scheduled. Joiners therefore spend nothing.
   */
  read<R>(
    key: string,
    ticket: number,
    run: () => Promise<R>,
    admit?: () => R | undefined,
    expire?: () => R,
  ): Promise<R>;
}

/** Arms a one-shot deadline and returns its canceller. Injected so tests drive time by hand. */
export type DeadlineTimer = (ms: number, fire: () => void) => () => void;

export type TipCoalescerOptions = {
  /** How long a read may stay in flight before it is abandoned (only when the caller gave `expire`). */
  deadlineMs?: number;
  timer?: DeadlineTimer;
};

export const DEFAULT_READ_DEADLINE_MS = 10_000;

const defaultTimer: DeadlineTimer = (ms, fire) => {
  const id = setTimeout(fire, ms);
  return () => clearTimeout(id);
};

type Flight = { readonly issued: number; readonly promise: Promise<unknown> };

export function createTipCoalescer(options: TipCoalescerOptions = {}): TipCoalescer {
  const deadlineMs = options.deadlineMs ?? DEFAULT_READ_DEADLINE_MS;
  const timer = options.timer ?? defaultTimer;
  let seq = 0;
  const flying = new Map<string, Flight>();
  const waiting = new Map<string, Promise<unknown>>();

  // With `expire`, a read gets a deadline armed when it is issued and cancelled when it settles (so nothing is armed while idle). At
  // the deadline the read is abandoned: everyone holding it gets `expire()` (a typed failure), the key is freed, and a follow-up read
  // is issued for those waiting. The abandoned fetch cannot be aborted from here (the adapter owns it) and may still settle later;
  // that late result is dropped, so it can satisfy no one.
  function issue<R>(key: string, run: () => Promise<R>, expire?: () => R): Promise<R> {
    const issued = ++seq;
    let started: Promise<R>;
    try {
      started = run();
    } catch (e) {
      started = Promise.reject(e);
    }
    let promise = started;
    if (expire !== undefined) {
      promise = new Promise<R>((resolve, reject) => {
        let over = false;
        const cancel = timer(deadlineMs, () => {
          over = true;
          resolve(expire());
        });
        started.then(
          (v) => {
            if (over) return;
            over = true;
            cancel();
            resolve(v);
          },
          (e: unknown) => {
            if (over) return;
            over = true;
            cancel();
            reject(e);
          },
        );
      });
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
    read<R>(
      key: string,
      ticket: number,
      run: () => Promise<R>,
      admit?: () => R | undefined,
      expire?: () => R,
    ): Promise<R> {
      const cur = flying.get(key);
      if (cur !== undefined && cur.issued > ticket) return cur.promise as Promise<R>;
      const next = waiting.get(key);
      if (next !== undefined) return next as Promise<R>;
      const refused = admit?.();
      if (refused !== undefined) return Promise.resolve(refused);
      if (cur === undefined) return issue(key, run, expire);
      const go = (): Promise<R> => {
        waiting.delete(key);
        return issue(key, run, expire);
      };
      const trailing = cur.promise.then(go, go);
      waiting.set(key, trailing);
      return trailing;
    },
  };
}

/** Who pays for the calls of one request: its tab's bucket and the worker's budget; `refused` records why a call was not made. */
export type CallGate = { budget: CallBudget; tab: string; refused: (reason: CallRefusal) => void };

const LIMITED: ApiFailure = { ok: false, reason: "rate-limited" };
/** What a tip read that missed its deadline answers: the resolver maps `error` to `unavailable`; no URL text. */
const TIMED_OUT: ApiFailure = { ok: false, reason: "error" };

/**
 * `inner` with its branch-list, repository-id and tag-list reads going through `tips` under this request's `ticket` (CIB-24: the id and
 * tag reads are keyed `id/github.com/<owner>/<repo>` (lowercased) and `tags/<id>/<prefix>`; a tag read without a known id passes through).
 * The branch-list reads (`matchingHeads`) go through it too. The key is the repository's
 * numeric id (learned from this wrapper's own `repoId` answer or `pin`) plus the exact prefix, which is the request path of the
 * pinned read: owner and repository names can be renamed between requests, ids cannot. Without a known id the read passes through.
 * One wrapper per request: the ticket belongs to it.
 *
 * With a `gate`, every call that would reach the network first reserves one call unit for the request's tab (see callBudget.ts): a
 * call that joins a read in flight is not charged, and the creator of a follow-up read pays when it schedules it. A refused call is
 * never made; it answers `rate-limited` to the resolver and tells the gate the real reason. The follow-up read re-checks the cool-down
 * when it is actually issued, so nothing is sent after a response started one. A `rate-limited` answer from the network that carried
 * no usable time starts the fallback cool-down.
 */
export function coalescedApi(inner: GithubApi, tips: TipCoalescer, ticket: number, gate?: CallGate): GithubApi {
  const ids = new Map<string, number>();
  const nameOf = (owner: string, repo: string): string => `${owner}/${repo}`.toLowerCase();
  const admit = (): ApiFailure | undefined => {
    if (gate === undefined) return undefined;
    const why = gate.budget.charge(gate.tab, 1);
    if (why === undefined) return undefined;
    gate.refused(why);
    return LIMITED;
  };
  /** A `rate-limited` answer from the network starts the fallback cool-down unless the adapter already started a timed one. */
  const note = (res: ApiResult<unknown>): void => {
    if (gate !== undefined && !res.ok && res.reason === "rate-limited") gate.budget.limited();
  };
  /** One counted call: reserve a unit, make the call, or answer `rate-limited` without making it. */
  const call = async <T extends ApiResult<unknown>>(run: () => Promise<T>): Promise<T | ApiFailure> => {
    const refused = admit();
    if (refused !== undefined) return refused;
    const res = await run();
    note(res);
    return res;
  };
  /** One shared read through the coalescer: the creator pays, a joiner does not; the cool-down is re-checked when the read is issued. */
  const shared = <T extends ApiResult<unknown>>(key: string, op: () => Promise<T>): Promise<T | ApiFailure> => {
    const run = async (): Promise<T | ApiFailure> => {
      if (gate?.budget.cooling() === true) {
        gate.refused("rate-limited");
        return LIMITED;
      }
      const res = await op();
      note(res);
      return res;
    };
    return tips.read<T | ApiFailure>(key, ticket, run, admit, () => TIMED_OUT);
  };
  return {
    async repoId(owner, repo) {
      // Shared under the same arrival rule as the tip read: only a read issued after this request arrived is joined, so the facts the
      // caller memoizes (dated from its own start, refMemo.ts) are never older than that date. A settled read is never reused.
      let made = false;
      const res = await shared(`id/github.com/${nameOf(owner, repo)}`, () => {
        made = true;
        return inner.repoId(owner, repo);
      });
      if (res.ok) {
        ids.set(nameOf(owner, repo), res.value);
        if (!made) inner.pin(owner, repo, res.value); // a joiner's own adapter did not make the call, so it is pinned here
      }
      return res;
    },
    isCommit: (owner, repo, sha) => call(() => inner.isCommit(owner, repo, sha)),
    matchingTags(owner, repo, prefix) {
      const id = ids.get(nameOf(owner, repo));
      if (id === undefined) return call(() => inner.matchingTags(owner, repo, prefix));
      return shared(`tags/${id}/${prefix}`, () => inner.matchingTags(owner, repo, prefix));
    },
    pin(owner, repo, id) {
      ids.set(nameOf(owner, repo), id);
      inner.pin(owner, repo, id);
    },
    matchingHeads(owner, repo, prefix) {
      const id = ids.get(nameOf(owner, repo));
      if (id === undefined) return call(() => inner.matchingHeads(owner, repo, prefix));
      return shared(`${id}/${prefix}`, () => inner.matchingHeads(owner, repo, prefix));
    },
  };
}
