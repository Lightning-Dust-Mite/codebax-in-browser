// Shard store (CIB-30, ADR-0007): immutable shards in IndexedDB, keyed by the snapshot key (snapshot.ts). Layout, transaction
// order, eviction and limits are specified in docs/discovery/adr/0007-shard-store.md.
//
// Invariants:
//  - A snapshot is visible only through a manifest record in state "complete" or "partial". It is written LAST, in a transaction of
//    its own after the shards committed, so a crash or failure in between leaves an invisible "writing" record that is swept.
//  - Partial entries (ADR-0007 addendum 2026-12-07): a build that could not see all of its configuration is stored with
//    `completeness: "partial"` and, once published, the state "partial". The state value is the physical downgrade guard (A9): a build
//    that predates partial entries validates `state` as "writing" | "complete", so it drops a "partial" record as malformed and can
//    never serve it. Every reader excludes partial entries unless the caller opts in. Completeness only moves from partial to
//    complete: a partial put never replaces a complete entry, re-checked inside transaction 1 (A2).
//  - Serving tag (ADR-0016 section 6.1): an eligible partial build also carries `serving: 1`. Rank complete 2 > tagged partial 1 > untagged 0;
//    a put replaces an intact entry only when it outranks it, and the rank is re-checked inside transaction 1.
//  - A read answers only when checkShard(wanted, storedKey) is ok. A stale or foreign key is never answered.
//  - Eviction removes whole snapshots, least recently used first, never one marked in use. Eviction is committed BEFORE the
//    write, so a put that then fails may already have evicted snapshots; but every transaction is atomic, so a failure never
//    leaves a half-written or corrupted snapshot or manifest, and committed snapshots that were not evicted stay intact.
//  - No timers, no polling: all work happens inside a caller's call.

import { checkShard, keyString, type SnapshotKey } from "../snapshot";
import { inTransaction, isQuotaError, openDatabase, readInTransaction, request } from "./idb";
import { DEFAULT_BUDGET_BYTES, evictionPlan, type PolicyEntry, totalBytes } from "./policy";

export const DEFAULT_DB_NAME = "codebax-shards";
/** Bump to invalidate every stored shard: the upgrade deletes all stores and recreates them empty. */
export const DB_VERSION = 1;
/** PROVISIONAL: a "writing" record older than this is an abandoned put and is swept at open. */
export const STALE_WRITE_MS = 10 * 60 * 1000;

/**
 * The ordered boundaries of one put, for the kill-at-every-phase tests (CIB-42). Every name here is reported to `onPutPhase` exactly once
 * per attempt, in this order; shardStore.killPhases.test.ts derives its fault points from this list and fails if the source and the list
 * disagree. A kill at any boundary must leave the database in a state that readers treat as absent or fully complete.
 */
export const PUT_PHASES = [
  "planned",
  "evicted",
  "tx1-writing",
  "tx1-committed",
  "tx2-publishing",
  "published",
] as const;
export type PutPhase = (typeof PUT_PHASES)[number];

const MANIFESTS = "manifests";
const SHARDS = "shards";

type ManifestRecord = {
  /** `keyString(key)`. */
  id: string;
  key: SnapshotKey;
  repoId: number;
  state: "writing" | "complete" | "partial";
  /** Absent on a record written before partial entries existed: it reads as "complete". */
  completeness?: Completeness;
  /** Policy tag of an eligible partial index (ADR-0016 section 6.1). Valid only with state "partial", only as `SERVING_TAG`. */
  serving?: Serving;
  bytes: number;
  shardCount: number;
  createdAt: number;
  lastUsed: number;
};
export type Completeness = "complete" | "partial";
/** The current serving policy. A partial entry written under it ranks above an untagged one; a future policy bumps this value. */
export const SERVING_TAG = 1;
export type Serving = typeof SERVING_TAG;
/** Replacement order (ADR-0016): complete 2 > partial with the current serving tag 1 > partial untagged or tagged by an older policy 0. */
type Rank = 0 | 1 | 2;
type ShardRecord = { id: string; name: string; bytes: Uint8Array };

export type StoreEntry = {
  id: string;
  key: SnapshotKey;
  repoId: number;
  bytes: number;
  shardCount: number;
  createdAt: number;
  lastUsed: number;
  completeness: Completeness;
  /** Present only on a partial entry written under the current serving policy. */
  serving?: Serving;
};

export type PutResult =
  | { ok: true; deduped: boolean; evicted: number }
  | { ok: false; reason: "bad-key" | "bad-shard" | "too-large" | "over-budget" | "quota" | "error" };
/**
 * `partial: true` appears only when the caller opted in with `acceptPartial` and the entry is partial; otherwise a partial entry is
 * `missing`. `serving` accompanies it only for an entry written under the current serving policy.
 */
export type GetResult =
  | { ok: true; bytes: Uint8Array; partial?: true; serving?: Serving }
  | { ok: false; reason: "missing" | "refused" | "bad-key" };

export type ShardStoreOptions = {
  /** Aggregate byte budget for stored shards. PROVISIONAL default: DEFAULT_BUDGET_BYTES. */
  budgetBytes?: number;
  dbName?: string;
  dbVersion?: number;
  /** Injected for tests; defaults to the global `indexedDB`. */
  factory?: IDBFactory;
  /** Injected for tests; defaults to `Date.now`. */
  now?: () => number;
  /**
   * Test seam: called at each `PUT_PHASES` boundary of a put. Throwing or never resolving simulates a fault or a killed worker at that
   * point; the `tx1-writing` and `tx2-publishing` boundaries are inside a transaction, so only a throw is meaningful there.
   */
  onPutPhase?: (phase: PutPhase) => void | Promise<void>;
  /** CIB-230: called with the number of snapshots a put or `evictTo` just deleted to make room (never with 0). Must not throw. */
  onEvict?: (count: number) => void;
};

export type ShardStore = {
  /**
   * Store every shard of one snapshot, then publish it. Re-putting a key that is already published is a no-op (shards are immutable),
   * except that a put of a higher rank replaces the entry (complete 2 > partial with `serving` 1 > partial 0). A partial put never
   * replaces a complete entry, and an untagged one never replaces a tagged one. `serving` is honoured only with `completeness: "partial"`.
   */
  putSnapshot(
    key: SnapshotKey,
    shards: ReadonlyMap<string, Uint8Array>,
    options?: { completeness?: Completeness; serving?: Serving },
  ): Promise<PutResult>;
  /**
   * Exact-key read in one readonly transaction (manifest and shard requested together; resolves when both are read, not at commit);
   * refreshes the snapshot's `lastUsed` without rewriting the shard. The refresh is a separate best-effort transaction
   * that is NOT awaited: the read resolves as soon as the bytes are read. Every mutation, `list` and `totalBytes` settle pending refreshes
   * first, so recency they observe is unchanged. A partial entry is `missing` unless `acceptPartial`.
   */
  getShard(key: SnapshotKey, name: string, options?: { acceptPartial?: boolean }): Promise<GetResult>;
  /** Resolves once every LRU refresh started by an earlier `getShard` has settled (never rejects). */
  flushTouches(): Promise<void>;
  /** Complete snapshots, plus partial ones when `includePartial`; most recently used first. */
  list(options?: { includePartial?: boolean }): Promise<StoreEntry[]>;
  /** Bytes of every published snapshot, partial ones included: they share the one budget (A4). */
  totalBytes(): Promise<number>;
  /** Evict least recently used snapshots until the total fits `budgetBytes` (default: the store's budget). Returns evicted ids. */
  evictTo(budgetBytes?: number): Promise<string[]>;
  /** Pin a snapshot against eviction (in memory, until the returned release is called). */
  markInUse(key: SnapshotKey): () => void;
  deleteSnapshot(key: SnapshotKey): Promise<void>;
  deleteRepository(repoId: number): Promise<number>;
  deleteAll(): Promise<void>;
  close(): void;
};

function upgrade(db: IDBDatabase): void {
  for (const name of Array.from(db.objectStoreNames)) db.deleteObjectStore(name); // old schema: unreadable, so cleaned
  const manifests = db.createObjectStore(MANIFESTS, { keyPath: "id" });
  manifests.createIndex("byRepo", "repoId");
  db.createObjectStore(SHARDS, { keyPath: ["id", "name"] });
}

function isManifest(v: unknown): v is ManifestRecord {
  if (typeof v !== "object" || v === null) return false;
  const m = v as Partial<ManifestRecord>;
  return (
    typeof m.id === "string" &&
    typeof m.key === "object" &&
    m.key !== null &&
    typeof m.key.analyzer === "object" &&
    m.key.analyzer !== null &&
    idOf(m.key) === m.id &&
    typeof m.repoId === "number" &&
    (m.state === "writing" || m.state === "complete" || m.state === "partial") &&
    (m.completeness === undefined || m.completeness === "complete" || m.completeness === "partial") &&
    (m.state !== "partial" || m.completeness === "partial") && // a published partial record must say so
    (m.state !== "complete" || m.completeness !== "partial") && // a record an older build would serve must not claim to be partial
    (m.serving === undefined || (m.serving === SERVING_TAG && m.state === "partial")) && // the tag exists only on a published partial
    typeof m.bytes === "number" &&
    typeof m.shardCount === "number" &&
    typeof m.createdAt === "number" &&
    typeof m.lastUsed === "number"
  );
}

/** `keyString` or null for a malformed key: a stored record whose key does not reproduce its id is not trusted. */
function idOf(key: SnapshotKey): string | null {
  try {
    return keyString(key);
  } catch {
    return null;
  }
}

/** The writing record was deleted (or replaced) by another handle before this put could publish it. */
class WriteSupersededError extends Error {
  constructor() {
    super("snapshot write superseded by a delete");
  }
}

/**
 * A request promise that is already observed. A put that throws synchronously aborts the transaction before `Promise.all(puts)` runs, and
 * the abort rejects every request still pending: without this, those rejections are unhandled.
 */
function observed<T>(p: Promise<T>): Promise<T> {
  p.catch(() => undefined);
  return p;
}

function shardRange(id: string): IDBKeyRange {
  return IDBKeyRange.bound([id], [id, []]); // arrays sort after strings, so [id, []] bounds every [id, name]
}

function toEntry(m: ManifestRecord): StoreEntry {
  const { id, key, repoId, bytes, shardCount, createdAt, lastUsed } = m;
  return {
    id,
    key,
    repoId,
    bytes,
    shardCount,
    createdAt,
    lastUsed,
    completeness: m.state === "partial" ? "partial" : "complete",
    ...(m.state === "partial" && m.serving === SERVING_TAG ? { serving: SERVING_TAG } : {}),
  };
}

function rankOf(m: ManifestRecord): Rank {
  if (m.state === "complete") return 2;
  return m.state === "partial" && m.serving === SERVING_TAG ? 1 : 0;
}

/** A record readers can see: complete or partial (a "writing" record is never visible). */
const published = (m: ManifestRecord): boolean => m.state === "complete" || m.state === "partial";

function deleteSnapshotIn(tx: IDBTransaction, id: string): Promise<unknown> {
  return Promise.all([
    request(tx.objectStore(MANIFESTS).delete(id)),
    request(tx.objectStore(SHARDS).delete(shardRange(id))),
  ]);
}

export async function openShardStore(options: ShardStoreOptions = {}): Promise<ShardStore> {
  const budget = options.budgetBytes ?? DEFAULT_BUDGET_BYTES;
  const now = options.now ?? Date.now;
  const factory = options.factory ?? indexedDB;
  const db = await openDatabase(factory, options.dbName ?? DEFAULT_DB_NAME, options.dbVersion ?? DB_VERSION, upgrade);
  const phase = async (p: PutPhase): Promise<void> => {
    if (options.onPutPhase !== undefined) await options.onPutPhase(p);
  };
  const inUse = new Map<string, number>();
  let queue: Promise<unknown> = Promise.resolve();
  /**
   * LRU refreshes started by getShard and not yet settled, one per snapshot id. `run`: the touch transaction currently in flight.
   * `again`: a read arrived while it was in flight, so one more run starts when it settles.
   */
  type PendingTouch = { run: Promise<void>; again: boolean };
  const pendingTouches = new Map<string, PendingTouch>();

  /** Serialise mutations (put, evict, delete) so concurrent callers cannot double-evict or race the accounting. */
  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const start = async (): Promise<T> => {
      await flushTouches(); // recency decisions below must see every read that already returned
      return fn();
    };
    const run = queue.then(start, start);
    queue = run.catch(() => undefined);
    return run;
  }

  async function allManifests(): Promise<ManifestRecord[]> {
    const rows: unknown[] = await inTransaction(db, MANIFESTS, "readonly", (tx) =>
      request(tx.objectStore(MANIFESTS).getAll()),
    );
    return rows.filter(isManifest);
  }

  /** Every published snapshot, partial included: the budget, eviction and totals count all of them (A4). */
  async function publishedEntries(): Promise<ManifestRecord[]> {
    return (await allManifests()).filter(published);
  }

  function policyEntries(ms: readonly ManifestRecord[]): PolicyEntry[] {
    return ms.map((m) => ({ id: m.id, repoId: m.repoId, bytes: m.bytes, lastUsed: m.lastUsed }));
  }

  async function deleteIds(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await inTransaction(db, [MANIFESTS, SHARDS], "readwrite", async (tx) => {
      await Promise.all(ids.map((id) => deleteSnapshotIn(tx, id)));
    });
  }

  function pinned(extra?: string): Set<string> {
    const s = new Set(inUse.keys());
    if (extra !== undefined) s.add(extra);
    return s;
  }

  async function sweepStale(): Promise<void> {
    const cutoff = now() - STALE_WRITE_MS;
    const stale = (await allManifests()).filter((m) => m.state === "writing" && m.createdAt < cutoff).map((m) => m.id);
    await deleteIds(stale);
  }
  try {
    await exclusive(sweepStale);
  } catch (e) {
    db.close();
    throw e;
  }

  async function putOnce(
    key: SnapshotKey,
    id: string,
    shards: ReadonlyMap<string, Uint8Array>,
    size: number,
    forceFree: boolean,
    rank: Rank,
  ): Promise<{ ok: true; evicted: number; deduped?: true } | { ok: false; reason: "over-budget" | "quota" }> {
    const others = policyEntries((await publishedEntries()).filter((m) => m.id !== id));
    const target = forceFree ? Math.min(budget - size, totalBytes(others) - size) : budget - size;
    const plan = evictionPlan(others, target, pinned(id));
    if (forceFree && plan.evict.length === 0) return { ok: false, reason: "quota" }; // nothing left to give back
    if (!forceFree && !plan.fits) return { ok: false, reason: "over-budget" };
    await phase("planned");
    await deleteIds(plan.evict);
    if (plan.evict.length > 0) options.onEvict?.(plan.evict.length);
    await phase("evicted");
    const created = now();
    const completeness: Completeness = rank === 2 ? "complete" : "partial";
    const writing: ManifestRecord = {
      id,
      key,
      repoId: key.repoId,
      state: "writing",
      completeness,
      bytes: size,
      shardCount: shards.size,
      createdAt: created,
      lastUsed: created,
    };
    let satisfied = false;
    await inTransaction(db, [MANIFESTS, SHARDS], "readwrite", async (tx) => {
      // A2: re-check the rank inside the transaction. Another handle (the options page) may have published an entry of at least this rank
      // for this key since the queue-level check; the residue delete below would destroy it, so the put leaves it untouched and writes nothing.
      const current: unknown = await request(tx.objectStore(MANIFESTS).get(id));
      if (isManifest(current) && published(current) && rankOf(current) >= rank) {
        const n = await request(tx.objectStore(SHARDS).count(shardRange(id)));
        if (n === current.shardCount) {
          satisfied = true;
          return;
        }
      }
      await deleteSnapshotIn(tx, id); // residue of an earlier abandoned write of the same key (or the lower-rank entry this put replaces)
      const store = tx.objectStore(SHARDS);
      const puts: Promise<unknown>[] = [];
      for (const [name, bytes] of shards) {
        const record: ShardRecord = { id, name, bytes: bytes.slice() }; // own buffer: never clone a larger parent ArrayBuffer
        puts.push(observed(request(store.put(record))));
      }
      puts.push(observed(request(tx.objectStore(MANIFESTS).put(writing))));
      await phase("tx1-writing");
      await Promise.all(puts);
    });
    if (satisfied) return { ok: true, evicted: plan.evict.length, deduped: true };
    await phase("tx1-committed");
    try {
      // A partial record is published under its own state value, which a build that predates partial entries rejects (A9).
      const complete: ManifestRecord = {
        ...writing,
        state: completeness === "partial" ? "partial" : "complete",
        ...(rank === 1 ? { serving: SERVING_TAG } : {}), // the tag is added at publication only: a writing record never carries it
      };
      await inTransaction(db, MANIFESTS, "readwrite", async (tx) => {
        // Publish only if OUR writing record is still there: another handle on the same database (the options page) may have deleted
        // it, with its shards, between the two transactions. Publishing then would leave a complete record without shards.
        const current: unknown = await request(tx.objectStore(MANIFESTS).get(id));
        if (!isManifest(current) || current.state !== "writing" || current.createdAt !== created)
          throw new WriteSupersededError();
        await phase("tx2-publishing");
        await request(tx.objectStore(MANIFESTS).put(complete)); // the completion marker, written last
      });
    } catch (e) {
      if (!(e instanceof WriteSupersededError)) await deleteIds([id]).catch(() => undefined); // best effort; swept later anyway
      throw e;
    }
    await phase("published");
    return { ok: true, evicted: plan.evict.length };
  }

  async function shardsIntact(m: ManifestRecord): Promise<boolean> {
    const n = await inTransaction(db, SHARDS, "readonly", (tx) =>
      request(tx.objectStore(SHARDS).count(shardRange(m.id))),
    );
    return n === m.shardCount;
  }

  async function putSnapshot(
    key: SnapshotKey,
    shards: ReadonlyMap<string, Uint8Array>,
    options: { completeness?: Completeness; serving?: Serving } = {},
  ): Promise<PutResult> {
    const rank: Rank = options.completeness !== "partial" ? 2 : options.serving === SERVING_TAG ? 1 : 0;
    let id: string;
    try {
      id = keyString(key);
    } catch {
      return { ok: false, reason: "bad-key" };
    }
    if (shards.size === 0 || [...shards.keys()].some((n) => n === "")) return { ok: false, reason: "bad-shard" };
    let size = 0;
    for (const b of shards.values()) size += b.byteLength;
    if (size > budget) return { ok: false, reason: "too-large" };
    return exclusive(async () => {
      try {
        const found = (await allManifests()).find((m) => m.id === id && published(m));
        // A published record whose shards are gone (deleted by another handle) is treated as absent and rewritten.
        const intact = found !== undefined && (await shardsIntact(found)) ? found : undefined;
        // Monotonic (A2): an intact entry satisfies the put unless the put outranks it, in which case it is replaced.
        if (intact !== undefined && rankOf(intact) >= rank) {
          await touch(id);
          return { ok: true, deduped: true, evicted: 0 };
        }
        for (const forceFree of [false, true]) {
          try {
            const r = await putOnce(key, id, shards, size, forceFree, rank);
            return r.ok ? { ok: true, deduped: r.deduped === true, evicted: r.evicted } : r;
          } catch (e) {
            if (!isQuotaError(e)) throw e;
            // First quota failure: loop once more, forcing room for this snapshot by evicting LRU snapshots.
          }
        }
        return { ok: false, reason: "quota" };
      } catch (e) {
        // Another handle (a second tab) replaced our writing record, and so owns this snapshot. If it has published an entry that satisfies
        // this put by now, the snapshot IS stored: report that instead of a failure the caller would retry or re-index for.
        if (e instanceof WriteSupersededError) {
          const found = (await allManifests().catch(() => [])).find((m) => m.id === id && published(m));
          if (found !== undefined && rankOf(found) >= rank && (await shardsIntact(found).catch(() => false)))
            return { ok: true, deduped: true, evicted: 0 };
        }
        return { ok: false, reason: "error" };
      }
    });
  }

  async function touch(id: string): Promise<void> {
    await inTransaction(db, MANIFESTS, "readwrite", async (tx) => {
      const store = tx.objectStore(MANIFESTS);
      const m: unknown = await request(store.get(id));
      if (isManifest(m) && published(m)) await request(store.put({ ...m, lastUsed: now() }));
    });
  }

  /**
   * Wait until every read that already returned has its recency stored. Bounded: per snapshot it waits for the run in flight plus at most
   * one re-run, and only if a read was already marked `again` when flush was called (that single re-run reads the clock when it starts, so
   * it covers every read made before the flush). Reads arriving later keep scheduling touches normally but cannot extend this wait, so a
   * hot read stream cannot starve `exclusive`, `list` or `totalBytes`.
   */
  async function flushTouches(): Promise<void> {
    await Promise.all(
      [...pendingTouches.values()].map(async (t) => {
        const rerun = t.again;
        await t.run;
        if (rerun) await t.run; // `run` now holds the re-run started when the first settled
      }),
    );
  }

  /**
   * Start the LRU refresh of `id`. Reads of one id coalesce: while a refresh is in flight a later read only marks it `again`, and one more
   * refresh runs after it, so the stored recency always ends at or after the latest read (the clock is read when the refresh runs).
   * Best effort: close() does not wait, a pending re-run is dropped when the database closes (its transaction fails and is swallowed), and
   * another handle on the same database may then see a slightly stale `lastUsed`.
   */
  function touchLater(id: string): void {
    const inFlight = pendingTouches.get(id);
    if (inFlight !== undefined) {
      inFlight.again = true;
      return;
    }
    const entry: PendingTouch = { run: Promise.resolve(), again: false };
    const start = (): void => {
      entry.run = touch(id)
        .catch(() => undefined) // best effort: a failed touch (for example under quota pressure) must not fail anything
        .then(() => {
          if (entry.again) {
            entry.again = false;
            start();
          } else pendingTouches.delete(id);
        });
    };
    start();
    pendingTouches.set(id, entry);
  }

  async function getShard(
    key: SnapshotKey,
    name: string,
    options: { acceptPartial?: boolean } = {},
  ): Promise<GetResult> {
    const acceptPartial = options.acceptPartial === true;
    let id: string;
    try {
      id = keyString(key);
    } catch {
      return { ok: false, reason: "bad-key" };
    }
    // Both reads are issued at once: the shard read is speculative (a missing, partial-without-opt-in or refused snapshot discards it), but
    // nothing is returned before the manifest checks below, and both come from the one readonly transaction, so they see one snapshot.
    const result = await readInTransaction(db, [MANIFESTS, SHARDS], async (tx): Promise<GetResult> => {
      const [m, s]: [unknown, unknown] = await Promise.all([
        observed(request(tx.objectStore(MANIFESTS).get(id))),
        observed(request(tx.objectStore(SHARDS).get([id, name]))),
      ]);
      if (!isManifest(m) || !(m.state === "complete" || (m.state === "partial" && acceptPartial)))
        return { ok: false, reason: "missing" };
      if (!checkShard(key, m.key).ok) return { ok: false, reason: "refused" };
      if (typeof s !== "object" || s === null || !((s as ShardRecord).bytes instanceof Uint8Array))
        return { ok: false, reason: "missing" };
      const bytes = (s as ShardRecord).bytes;
      if (m.state !== "partial") return { ok: true, bytes };
      return { ok: true, bytes, partial: true, ...(m.serving === SERVING_TAG ? { serving: SERVING_TAG } : {}) };
    });
    // LRU touch in its own transaction, off the critical path (see flushTouches).
    if (result.ok) touchLater(id);
    return result;
  }

  return {
    putSnapshot,
    getShard,
    flushTouches,
    async list(options = {}) {
      await flushTouches();
      return (await publishedEntries())
        .filter((m) => m.state === "complete" || options.includePartial === true)
        .map(toEntry)
        .sort((a, b) => b.lastUsed - a.lastUsed || (a.id < b.id ? -1 : 1));
    },
    async totalBytes() {
      await flushTouches();
      return totalBytes(policyEntries(await publishedEntries()));
    },
    evictTo(budgetBytes = budget) {
      return exclusive(async () => {
        const plan = evictionPlan(policyEntries(await publishedEntries()), budgetBytes, pinned());
        await deleteIds(plan.evict);
        if (plan.evict.length > 0) options.onEvict?.(plan.evict.length);
        return plan.evict;
      });
    },
    markInUse(key) {
      const id = keyString(key);
      inUse.set(id, (inUse.get(id) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const n = (inUse.get(id) ?? 1) - 1;
        if (n <= 0) inUse.delete(id);
        else inUse.set(id, n);
      };
    },
    deleteSnapshot(key) {
      const id = keyString(key);
      return exclusive(() => deleteIds([id]));
    },
    deleteRepository(repoId) {
      return exclusive(async () => {
        const ids = await inTransaction(db, MANIFESTS, "readonly", (tx) =>
          request(tx.objectStore(MANIFESTS).index("byRepo").getAllKeys(repoId)),
        );
        const strings = ids.filter((i): i is string => typeof i === "string");
        await deleteIds(strings);
        return strings.length;
      });
    },
    deleteAll() {
      return exclusive(async () => {
        await inTransaction(db, [MANIFESTS, SHARDS], "readwrite", async (tx) => {
          await Promise.all([request(tx.objectStore(MANIFESTS).clear()), request(tx.objectStore(SHARDS).clear())]);
        });
      });
    },
    close() {
      db.close(); // IndexedDB lets an already started touch transaction finish; a later one (a pending re-run) fails and is swallowed
    },
  };
}
