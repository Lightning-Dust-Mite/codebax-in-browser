// TEST FIXTURE, DO NOT EDIT: a byte-for-byte copy of src/store/shardStore.ts as of S1 (PR #282, 49e0e730), the logic a build that has partial
// entries but no serving tag runs (ADR-0007 addendum A9, ADR-0016). shardStore.serving.test.ts opens a database written by the current store with THIS
// logic to prove an S1-era reader never serves a tagged entry. It is not imported by product code.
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
//  - A read answers only when checkShard(wanted, storedKey) is ok. A stale or foreign key is never answered.
//  - Eviction removes whole snapshots, least recently used first, never one marked in use. Eviction is committed BEFORE the
//    write, so a put that then fails may already have evicted snapshots; but every transaction is atomic, so a failure never
//    leaves a half-written or corrupted snapshot or manifest, and committed snapshots that were not evicted stay intact.
//  - No timers, no polling: all work happens inside a caller's call.

import { checkShard, keyString, type SnapshotKey } from "../snapshot";
import { inTransaction, isQuotaError, openDatabase, request } from "./idb";
import { DEFAULT_BUDGET_BYTES, evictionPlan, type PolicyEntry, totalBytes } from "./policy";

export const DEFAULT_DB_NAME = "codebax-shards";
/** Bump to invalidate every stored shard: the upgrade deletes all stores and recreates them empty. */
export const DB_VERSION = 1;
/** PROVISIONAL: a "writing" record older than this is an abandoned put and is swept at open. */
export const STALE_WRITE_MS = 10 * 60 * 1000;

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
  bytes: number;
  shardCount: number;
  createdAt: number;
  lastUsed: number;
};
export type Completeness = "complete" | "partial";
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
};

export type PutResult =
  | { ok: true; deduped: boolean; evicted: number }
  | { ok: false; reason: "bad-key" | "bad-shard" | "too-large" | "over-budget" | "quota" | "error" };
/** `partial: true` appears only when the caller opted in with `acceptPartial` and the entry is partial; otherwise a partial entry is `missing`. */
export type GetResult =
  | { ok: true; bytes: Uint8Array; partial?: true }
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
};

export type ShardStore = {
  /**
   * Store every shard of one snapshot, then publish it. Re-putting a key that is already published is a no-op (shards are immutable),
   * except that a complete put replaces a partial entry. A partial put (`completeness: "partial"`) never replaces a complete entry.
   */
  putSnapshot(
    key: SnapshotKey,
    shards: ReadonlyMap<string, Uint8Array>,
    options?: { completeness?: Completeness },
  ): Promise<PutResult>;
  /** Exact-key read; refreshes the snapshot's `lastUsed` without rewriting the shard. A partial entry is `missing` unless `acceptPartial`. */
  getShard(key: SnapshotKey, name: string, options?: { acceptPartial?: boolean }): Promise<GetResult>;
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
  };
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
  const inUse = new Map<string, number>();
  let queue: Promise<unknown> = Promise.resolve();

  /** Serialise mutations (put, evict, delete) so concurrent callers cannot double-evict or race the accounting. */
  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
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
    completeness: Completeness,
  ): Promise<{ ok: true; evicted: number; deduped?: true } | { ok: false; reason: "over-budget" | "quota" }> {
    const others = policyEntries((await publishedEntries()).filter((m) => m.id !== id));
    const target = forceFree ? Math.min(budget - size, totalBytes(others) - size) : budget - size;
    const plan = evictionPlan(others, target, pinned(id));
    if (forceFree && plan.evict.length === 0) return { ok: false, reason: "quota" }; // nothing left to give back
    if (!forceFree && !plan.fits) return { ok: false, reason: "over-budget" };
    await deleteIds(plan.evict);
    const created = now();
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
    let supersededByComplete = false;
    await inTransaction(db, [MANIFESTS, SHARDS], "readwrite", async (tx) => {
      if (completeness === "partial") {
        // A2: re-check inside the transaction. Another handle (the options page) may have published a complete entry for this key since
        // the queue-level check; the residue delete below would destroy it, so a partial put leaves it untouched and writes nothing.
        const current: unknown = await request(tx.objectStore(MANIFESTS).get(id));
        if (isManifest(current) && current.state === "complete") {
          supersededByComplete = true;
          return;
        }
      }
      await deleteSnapshotIn(tx, id); // residue of an earlier abandoned write of the same key (or the partial entry a complete put replaces)
      const store = tx.objectStore(SHARDS);
      const puts: Promise<unknown>[] = [];
      for (const [name, bytes] of shards) {
        const record: ShardRecord = { id, name, bytes: bytes.slice() }; // own buffer: never clone a larger parent ArrayBuffer
        puts.push(observed(request(store.put(record))));
      }
      puts.push(observed(request(tx.objectStore(MANIFESTS).put(writing))));
      await Promise.all(puts);
    });
    if (supersededByComplete) return { ok: true, evicted: plan.evict.length, deduped: true };
    try {
      // A partial record is published under its own state value, which a build that predates partial entries rejects (A9).
      const complete: ManifestRecord = { ...writing, state: completeness === "partial" ? "partial" : "complete" };
      await inTransaction(db, MANIFESTS, "readwrite", async (tx) => {
        // Publish only if OUR writing record is still there: another handle on the same database (the options page) may have deleted
        // it, with its shards, between the two transactions. Publishing then would leave a complete record without shards.
        const current: unknown = await request(tx.objectStore(MANIFESTS).get(id));
        if (!isManifest(current) || current.state !== "writing" || current.createdAt !== created)
          throw new WriteSupersededError();
        await request(tx.objectStore(MANIFESTS).put(complete)); // the completion marker, written last
      });
    } catch (e) {
      if (!(e instanceof WriteSupersededError)) await deleteIds([id]).catch(() => undefined); // best effort; swept later anyway
      throw e;
    }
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
    options: { completeness?: Completeness } = {},
  ): Promise<PutResult> {
    const completeness: Completeness = options.completeness === "partial" ? "partial" : "complete";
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
        // Monotonic (A2): an existing entry satisfies the put unless a complete put meets a partial entry, which it replaces.
        const existing =
          intact !== undefined && (completeness === "partial" || intact.state === "complete") ? intact : undefined;
        if (existing !== undefined) {
          await touch(id);
          return { ok: true, deduped: true, evicted: 0 };
        }
        for (const forceFree of [false, true]) {
          try {
            const r = await putOnce(key, id, shards, size, forceFree, completeness);
            return r.ok ? { ok: true, deduped: r.deduped === true, evicted: r.evicted } : r;
          } catch (e) {
            if (!isQuotaError(e)) throw e;
            // First quota failure: loop once more, forcing room for this snapshot by evicting LRU snapshots.
          }
        }
        return { ok: false, reason: "quota" };
      } catch {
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
    const result = await inTransaction(db, [MANIFESTS, SHARDS], "readonly", async (tx): Promise<GetResult> => {
      const m: unknown = await request(tx.objectStore(MANIFESTS).get(id));
      if (!isManifest(m) || !(m.state === "complete" || (m.state === "partial" && acceptPartial)))
        return { ok: false, reason: "missing" };
      if (!checkShard(key, m.key).ok) return { ok: false, reason: "refused" };
      const s: unknown = await request(tx.objectStore(SHARDS).get([id, name]));
      if (typeof s !== "object" || s === null || !((s as ShardRecord).bytes instanceof Uint8Array))
        return { ok: false, reason: "missing" };
      const bytes = (s as ShardRecord).bytes;
      return m.state === "partial" ? { ok: true, bytes, partial: true } : { ok: true, bytes };
    });
    // LRU touch in its own transaction, best effort: a failed touch (for example under quota pressure) must not fail the read.
    if (result.ok) await touch(id).catch(() => undefined);
    return result;
  }

  return {
    putSnapshot,
    getShard,
    async list(options = {}) {
      return (await publishedEntries())
        .filter((m) => m.state === "complete" || options.includePartial === true)
        .map(toEntry)
        .sort((a, b) => b.lastUsed - a.lastUsed || (a.id < b.id ? -1 : 1));
    },
    async totalBytes() {
      return totalBytes(policyEntries(await publishedEntries()));
    },
    evictTo(budgetBytes = budget) {
      return exclusive(async () => {
        const plan = evictionPlan(policyEntries(await publishedEntries()), budgetBytes, pinned());
        await deleteIds(plan.evict);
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
      db.close();
    },
  };
}
