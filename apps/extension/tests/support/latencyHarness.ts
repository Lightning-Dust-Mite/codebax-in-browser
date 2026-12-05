// Test-only helpers for the service-worker lookup-path overhead harness (CIB-24, plan item P10). Everything here is deterministic:
// a FAKE GitHub API that only counts calls (no network, no timers), a clock that counts its own reads and moves only when told, a store
// wrapper that counts opens and reads, and a report that prints wall-clock timings as INFORMATION only. Nothing here is a real-browser
// or real-GitHub measurement.

import type { ApiResult, GithubApi, Head } from "../../src/refResolver";
import type { ShardStore } from "../../src/store/shardStore";

type Page = ApiResult<{ heads: Head[]; complete: boolean }>;

export type ApiCalls = { repoId: number; isCommit: number; matchingHeads: number; matchingTags: number };

export interface CountingApi extends GithubApi {
  readonly calls: ApiCalls;
  total(): number;
  /** From now on a branch-list read does not answer until `release()`, so a test controls which requests overlap it. */
  hold(): void;
  release(): void;
}

/** A fake repository (id 42) whose branches are `heads`; every answer is complete and nothing is a tag. */
export function countingApi(heads: readonly Head[], isCommit = false): CountingApi {
  const calls: ApiCalls = { repoId: 0, isCommit: 0, matchingHeads: 0, matchingTags: 0 };
  let held = false;
  let waiting: Array<() => void> = [];
  const page = (prefix: string): Page => ({
    ok: true,
    value: { heads: heads.filter((h) => h.name.startsWith(prefix)), complete: true },
  });
  return {
    calls,
    total: () => calls.repoId + calls.isCommit + calls.matchingHeads + calls.matchingTags,
    hold() {
      held = true;
    },
    release() {
      held = false;
      const go = waiting;
      waiting = [];
      for (const f of go) f();
    },
    async repoId() {
      calls.repoId++;
      return { ok: true, value: 42 };
    },
    async isCommit() {
      calls.isCommit++;
      return { ok: true, value: isCommit };
    },
    async matchingHeads(_owner, _repo, prefix) {
      calls.matchingHeads++;
      if (held) await new Promise<void>((resolve) => waiting.push(resolve));
      return page(prefix);
    },
    async matchingTags() {
      calls.matchingTags++;
      return { ok: true, value: { heads: [], complete: true } };
    },
    pin: () => undefined,
  };
}

/** A clock that counts how often it is read (an operation counter) and moves only through `advance`. */
export function countingClock(): { now: () => number; reads(): number; advance(ms: number): void } {
  let t = 0;
  let reads = 0;
  return {
    now: () => {
      reads++;
      return t;
    },
    reads: () => reads,
    advance(ms) {
      t += ms;
    },
  };
}

export type StoreOps = { opens: number; lists: number; getShards: number; closes: number };

/** Wraps a store opener so every open, list, shard read and close is counted. */
export function countingStore<S extends Pick<ShardStore, "list" | "getShard" | "close">>(
  open: () => Promise<S>,
): { openStore: () => Promise<Pick<ShardStore, "list" | "getShard" | "close">>; ops: StoreOps } {
  const ops: StoreOps = { opens: 0, lists: 0, getShards: 0, closes: 0 };
  return {
    ops,
    openStore: async () => {
      const s = await open();
      ops.opens++;
      return {
        list: () => {
          ops.lists++;
          return s.list();
        },
        getShard: (key, name) => {
          ops.getShards++;
          return s.getShard(key, name);
        },
        close: () => {
          ops.closes++;
          s.close();
        },
      };
    },
  };
}

/** Lets every already-queued continuation run (a macrotask turn), so overlapping requests have all reached the held read. */
export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export type ReportRow = Readonly<Record<string, string | number>>;

/**
 * Collects one row per scenario and prints them once. The counter columns are the evidence; `wallMs` comes from `performance.now()` in
 * Node on a hosted runner and is INFORMATIONAL only: it is never asserted and is NOT a real-browser measurement.
 */
export function createReport(title: string): {
  /** Runs `run` and returns its value with the elapsed wall-clock milliseconds (informational). */
  timed<T>(run: () => Promise<T>): Promise<{ value: T; wallMs: number }>;
  add(row: ReportRow): void;
  print(): void;
} {
  const rows: ReportRow[] = [];
  return {
    async timed(run) {
      const t = performance.now();
      const value = await run();
      return { value, wallMs: Number((performance.now() - t).toFixed(2)) };
    },
    add: (row) => {
      rows.push(row);
    },
    print() {
      console.log(
        `${title}\nwallMs: INFORMATIONAL ONLY (Node, fake API, fake-indexeddb); not asserted; NOT a real-browser measurement\n${rows.map((r) => JSON.stringify(r)).join("\n")}`,
      );
    },
  };
}
