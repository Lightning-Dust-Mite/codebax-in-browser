import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keyString, type SnapshotKey } from "../snapshot";
import { DB_VERSION, DEFAULT_DB_NAME, openShardStore, type ShardStore, STALE_WRITE_MS } from "./shardStore";

function keyOf(n: number, over: Partial<SnapshotKey> = {}): SnapshotKey {
  return {
    host: "github.com",
    repoId: 100,
    sha: n.toString(16).padStart(40, "0"),
    configFingerprint: "cfg-1",
    analyzer: { id: "ts", version: "1.0.0" },
    schemaVersion: 1,
    ...over,
  };
}
const bytes = (n: number, fill = 7): Uint8Array => new Uint8Array(n).fill(fill);
const one = (b: Uint8Array): ReadonlyMap<string, Uint8Array> => new Map([["a.ts", b]]);

let factory: IDBFactory;
let clock: number;
let open: ShardStore[];
const now = () => clock++;

async function openStore(budgetBytes = 10_000, dbVersion?: number): Promise<ShardStore> {
  const s = await openShardStore({
    factory,
    now,
    budgetBytes,
    ...(dbVersion === undefined ? {} : { dbVersion }),
  });
  open.push(s);
  return s;
}

/** Raw view of the database, bypassing the store, to check what is physically there. */
async function rawCount(storeName: "manifests" | "shards"): Promise<number> {
  const db = await new Promise<IDBDatabase>((res, rej) => {
    const r = factory.open(DEFAULT_DB_NAME);
    r.onsuccess = () => {
      res(r.result);
    };
    r.onerror = () => {
      rej(r.error);
    };
  });
  const n = await new Promise<number>((res, rej) => {
    const r = db.transaction(storeName).objectStore(storeName).count();
    r.onsuccess = () => {
      res(r.result);
    };
    r.onerror = () => {
      rej(r.error);
    };
  });
  db.close();
  return n;
}

async function rawWrite(storeName: "manifests" | "shards", value: unknown): Promise<void> {
  const db = await new Promise<IDBDatabase>((res, rej) => {
    const r = factory.open(DEFAULT_DB_NAME);
    r.onsuccess = () => {
      res(r.result);
    };
    r.onerror = () => {
      rej(r.error);
    };
  });
  await new Promise<void>((res, rej) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => {
      res();
    };
    tx.onerror = () => {
      rej(tx.error);
    };
  });
  db.close();
}

beforeEach(() => {
  factory = new IDBFactory();
  clock = 1_000;
  open = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const s of open) s.close();
});

describe("roundtrip and accounting", () => {
  it("returns the exact bytes and accounts size per snapshot", async () => {
    const store = await openStore();
    const data = new Uint8Array([1, 2, 3, 4]);
    expect(
      await store.putSnapshot(
        keyOf(1),
        new Map([
          ["a.ts", data],
          ["b.ts", bytes(6)],
        ]),
      ),
    ).toEqual({
      ok: true,
      deduped: false,
      evicted: 0,
    });
    const got = await store.getShard(keyOf(1), "a.ts");
    expect(got).toEqual({ ok: true, bytes: data });
    expect(await store.totalBytes()).toBe(10);
    const [entry] = await store.list();
    expect(entry).toMatchObject({ id: keyString(keyOf(1)), repoId: 100, bytes: 10, shardCount: 2 });
    expect(await store.getShard(keyOf(1), "missing.ts")).toEqual({ ok: false, reason: "missing" });
  });

  it("stores a copy: later mutation of the caller's array does not change the stored shard", async () => {
    const store = await openStore();
    const data = bytes(4, 9);
    await store.putSnapshot(keyOf(1), one(data));
    data.fill(0);
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: true, bytes: bytes(4, 9) });
  });

  it("treats a second put of the same key as a no-op (immutable shards)", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4, 1)));
    expect(await store.putSnapshot(keyOf(1), one(bytes(4, 2)))).toEqual({ ok: true, deduped: true, evicted: 0 });
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: true, bytes: bytes(4, 1) });
  });

  it("rejects a malformed key, empty or unnamed shards, and a snapshot above the budget", async () => {
    const store = await openStore(100);
    expect(await store.putSnapshot(keyOf(1, { repoId: Number.NaN }), one(bytes(1)))).toEqual({
      ok: false,
      reason: "bad-key",
    });
    expect(await store.putSnapshot(keyOf(1), new Map())).toEqual({ ok: false, reason: "bad-shard" });
    expect(await store.putSnapshot(keyOf(1), new Map([["", bytes(1)]]))).toEqual({ ok: false, reason: "bad-shard" });
    expect(await store.putSnapshot(keyOf(1), one(bytes(101)))).toEqual({ ok: false, reason: "too-large" });
    expect(await store.getShard(keyOf(1, { repoId: Number.NaN }), "a.ts")).toEqual({ ok: false, reason: "bad-key" });
    expect(await store.list()).toEqual([]);
  });
});

describe("exact key check", () => {
  const variants: [string, Partial<SnapshotKey>][] = [
    ["repoId", { repoId: 101 }],
    ["sha", { sha: "f".repeat(40) }],
    ["configFingerprint", { configFingerprint: "cfg-2" }],
    ["analyzer id", { analyzer: { id: "py", version: "1.0.0" } }],
    ["analyzer version", { analyzer: { id: "ts", version: "1.0.1" } }],
    ["schemaVersion", { schemaVersion: 2 }],
  ];
  it.each(variants)("never answers a key that differs in %s", async (_name, over) => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4)));
    expect(await store.getShard(keyOf(1, over), "a.ts")).toEqual({ ok: false, reason: "missing" });
    expect((await store.getShard(keyOf(1), "a.ts")).ok).toBe(true);
  });

  it.each(variants)(
    "treats a manifest whose stored key differs in %s from its id as missing, never answers",
    async (_n, over) => {
      const store = await openStore();
      await store.putSnapshot(keyOf(1), one(bytes(4)));
      const [entry] = await store.list();
      if (entry === undefined) throw new Error("no entry");
      await rawWrite("manifests", { ...entry, state: "complete", key: keyOf(1, over) });
      expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: false, reason: "missing" });
      expect(await store.list()).toEqual([]);
    },
  );

  it("treats a manifest with a missing analyzer as missing instead of throwing", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4)));
    const [entry] = await store.list();
    if (entry === undefined) throw new Error("no entry");
    const { analyzer: _a, ...noAnalyzer } = entry.key;
    await rawWrite("manifests", { ...entry, state: "complete", key: noAnalyzer });
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: false, reason: "missing" });
    expect(await store.list()).toEqual([]);
  });

  it("ignores a malformed manifest record", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4)));
    await rawWrite("manifests", { id: keyString(keyOf(1)), state: "complete" });
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: false, reason: "missing" });
    expect(await store.list()).toEqual([]);
  });
});

describe("partial writes are invisible", () => {
  it("hides a snapshot whose completion marker was never written, then sweeps it after the stale window", async () => {
    const store = await openStore();
    const id = keyString(keyOf(1));
    await rawWrite("shards", { id, name: "a.ts", bytes: bytes(4) });
    await rawWrite("manifests", {
      id,
      key: keyOf(1),
      repoId: 100,
      state: "writing",
      bytes: 4,
      shardCount: 1,
      createdAt: clock,
      lastUsed: clock,
    });
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: false, reason: "missing" });
    expect(await store.list()).toEqual([]);
    expect(await store.totalBytes()).toBe(0);
    store.close();

    await openStore(); // too fresh: could be another writer in flight
    expect(await rawCount("manifests")).toBe(1);
    clock += STALE_WRITE_MS + 1;
    await openStore();
    expect(await rawCount("manifests")).toBe(0);
    expect(await rawCount("shards")).toBe(0);
  });

  it("fails cleanly when the completion marker cannot be written: nothing visible, nothing left behind", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4)));
    const original = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      k?: IDBValidKey,
    ) {
      if (typeof value === "object" && value !== null && (value as { state?: string }).state === "complete")
        throw new DOMException("boom", "UnknownError");
      return original.call(this, value, k);
    });
    expect(await store.putSnapshot(keyOf(2), one(bytes(4)))).toEqual({ ok: false, reason: "error" });
    vi.restoreAllMocks();
    expect(await store.getShard(keyOf(2), "a.ts")).toEqual({ ok: false, reason: "missing" });
    expect((await store.getShard(keyOf(1), "a.ts")).ok).toBe(true);
    expect(await rawCount("manifests")).toBe(1);
    expect(await rawCount("shards")).toBe(1);
  });
});

describe("LRU eviction", () => {
  async function fill(store: ShardStore): Promise<void> {
    for (const n of [1, 2, 3]) await store.putSnapshot(keyOf(n), one(bytes(100, n)));
  }

  it("evicts least recently used whole snapshots first; a read refreshes recency", async () => {
    const store = await openStore();
    await fill(store);
    await store.getShard(keyOf(1), "a.ts"); // 1 is now the most recent: order oldest to newest is 2, 3, 1
    const evicted = await store.evictTo(200);
    expect(evicted).toEqual([keyString(keyOf(2))]);
    expect((await store.list()).map((e) => e.id)).toEqual([keyString(keyOf(1)), keyString(keyOf(3))]);
    expect(await store.getShard(keyOf(2), "a.ts")).toEqual({ ok: false, reason: "missing" });
  });

  it("touch rewrites only the manifest, not the shard", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(100)));
    const shardPuts = vi.spyOn(IDBObjectStore.prototype, "put");
    await store.getShard(keyOf(1), "a.ts");
    await store.flushTouches(); // the touch runs off the read's critical path
    const written = shardPuts.mock.calls.map((c) => c[0] as { state?: string });
    expect(written).toHaveLength(1);
    expect(written[0]?.state).toBe("complete");
  });

  it("a failed LRU touch (quota) does not fail the read", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(100, 5)));
    const original = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      k?: IDBValidKey,
    ) {
      if (this.name === "manifests") throw new DOMException("quota", "QuotaExceededError");
      return original.call(this, value, k);
    });
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: true, bytes: bytes(100, 5) });
  });

  it("never evicts a snapshot marked in use, until it is released", async () => {
    const store = await openStore();
    await fill(store);
    const release = store.markInUse(keyOf(1)); // the oldest
    expect(await store.evictTo(0)).toEqual([keyString(keyOf(2)), keyString(keyOf(3))]);
    expect((await store.list()).map((e) => e.id)).toEqual([keyString(keyOf(1))]);
    release();
    release(); // idempotent
    expect(await store.evictTo(0)).toEqual([keyString(keyOf(1))]);
  });

  it("evicts to the byte budget on put, sparing the new snapshot", async () => {
    const store = await openStore(250);
    await fill(store); // 300 bytes offered into a 250 byte budget: snapshot 1 goes when 3 arrives
    expect((await store.list()).map((e) => e.id).sort()).toEqual([keyString(keyOf(2)), keyString(keyOf(3))].sort());
    expect(await store.putSnapshot(keyOf(4), one(bytes(100)))).toMatchObject({ ok: true, evicted: 1 });
    expect(await store.totalBytes()).toBeLessThanOrEqual(250);
  });

  it("refuses to evict a pinned snapshot to make room (over-budget), leaving everything intact", async () => {
    const store = await openStore(150);
    await store.putSnapshot(keyOf(1), one(bytes(100)));
    store.markInUse(keyOf(1));
    expect(await store.putSnapshot(keyOf(2), one(bytes(100)))).toEqual({ ok: false, reason: "over-budget" });
    expect((await store.getShard(keyOf(1), "a.ts")).ok).toBe(true);
  });
});

describe("quota handling", () => {
  function failPutsWith(name: string, times: number): void {
    const original = IDBObjectStore.prototype.put;
    let left = times;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      k?: IDBValidKey,
    ) {
      if (left > 0 && this.name === "shards") {
        left -= 1;
        throw new DOMException("quota", name);
      }
      return original.call(this, value, k);
    });
  }

  it("evicts then retries once on QuotaExceededError, and the retry succeeds", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(100)));
    await store.putSnapshot(keyOf(2), one(bytes(100)));
    failPutsWith("QuotaExceededError", 1);
    expect(await store.putSnapshot(keyOf(3), one(bytes(100)))).toEqual({ ok: true, deduped: false, evicted: 1 });
    vi.restoreAllMocks();
    expect((await store.list()).map((e) => e.id).sort()).toEqual([keyString(keyOf(2)), keyString(keyOf(3))].sort());
    expect((await store.getShard(keyOf(3), "a.ts")).ok).toBe(true);
  });

  it("reports a typed failure after the single retry and keeps the manifest and old snapshots intact", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(100)));
    await store.putSnapshot(keyOf(2), one(bytes(100)));
    failPutsWith("QuotaExceededError", 1000);
    expect(await store.putSnapshot(keyOf(3), one(bytes(100)))).toEqual({ ok: false, reason: "quota" });
    vi.restoreAllMocks();
    expect(await store.getShard(keyOf(3), "a.ts")).toEqual({ ok: false, reason: "missing" });
    // One snapshot was given up by the single eviction round; the survivor and the manifest are uncorrupted.
    const left = await store.list();
    expect(left).toHaveLength(1);
    const survivor = left[0];
    expect(survivor?.id).toBe(keyString(keyOf(2)));
    expect((await store.getShard(keyOf(2), "a.ts")).ok).toBe(true);
    expect(await rawCount("manifests")).toBe(1);
    expect(await rawCount("shards")).toBe(1);
  });

  it("the quota retry gives back the least recently used snapshot, not the oldest written: a read refreshes recency", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(100)));
    await store.putSnapshot(keyOf(2), one(bytes(100)));
    await store.getShard(keyOf(1), "a.ts"); // 1 was written first but is now the most recently used
    failPutsWith("QuotaExceededError", 1);
    expect(await store.putSnapshot(keyOf(3), one(bytes(100)))).toEqual({ ok: true, deduped: false, evicted: 1 });
    vi.restoreAllMocks();
    expect((await store.list()).map((e) => e.id).sort()).toEqual([keyString(keyOf(1)), keyString(keyOf(3))].sort());
  });

  it("the quota retry never gives back a snapshot marked in use: typed quota failure, pinned snapshot intact", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(100, 3)));
    store.markInUse(keyOf(1));
    failPutsWith("QuotaExceededError", 1000);
    expect(await store.putSnapshot(keyOf(2), one(bytes(100)))).toEqual({ ok: false, reason: "quota" });
    vi.restoreAllMocks();
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: true, bytes: bytes(100, 3) });
    expect(await store.getShard(keyOf(2), "a.ts")).toEqual({ ok: false, reason: "missing" });
    expect(await rawCount("manifests")).toBe(1);
    expect(await rawCount("shards")).toBe(1);
  });

  it("fails fast with quota when nothing can be evicted", async () => {
    const store = await openStore();
    failPutsWith("QuotaExceededError", 1000);
    expect(await store.putSnapshot(keyOf(1), one(bytes(100)))).toEqual({ ok: false, reason: "quota" });
    vi.restoreAllMocks();
    expect(await store.list()).toEqual([]);
    expect(await rawCount("shards")).toBe(0);
  });

  it("does not retry other errors", async () => {
    const store = await openStore();
    failPutsWith("DataError", 1);
    expect(await store.putSnapshot(keyOf(1), one(bytes(100)))).toEqual({ ok: false, reason: "error" });
  });
});

describe("delete scopes", () => {
  async function seed(store: ShardStore): Promise<void> {
    await store.putSnapshot(keyOf(1, { repoId: 1 }), one(bytes(10)));
    await store.putSnapshot(keyOf(2, { repoId: 1 }), one(bytes(10)));
    await store.putSnapshot(keyOf(3, { repoId: 2 }), one(bytes(10)));
  }

  it("deleteSnapshot removes exactly one snapshot and its shards", async () => {
    const store = await openStore();
    await seed(store);
    await store.deleteSnapshot(keyOf(1, { repoId: 1 }));
    expect((await store.list()).map((e) => e.id).sort()).toEqual(
      [keyString(keyOf(2, { repoId: 1 })), keyString(keyOf(3, { repoId: 2 }))].sort(),
    );
    expect(await rawCount("shards")).toBe(2);
  });

  it("deleteRepository removes every snapshot of that repoId only", async () => {
    const store = await openStore();
    await seed(store);
    expect(await store.deleteRepository(1)).toBe(2);
    expect((await store.list()).map((e) => e.repoId)).toEqual([2]);
    expect(await rawCount("shards")).toBe(1);
    expect(await store.deleteRepository(999)).toBe(0);
  });

  it("deleteAll empties both stores, and deletion overrides in-use", async () => {
    const store = await openStore();
    await seed(store);
    store.markInUse(keyOf(1, { repoId: 1 }));
    await store.deleteAll();
    expect(await store.list()).toEqual([]);
    expect(await rawCount("manifests")).toBe(0);
    expect(await rawCount("shards")).toBe(0);
  });
});

describe("persistence and schema versions", () => {
  it("survives close and reopen on the same factory, keeping lastUsed", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(8, 3)));
    await store.getShard(keyOf(1), "a.ts");
    const before = await store.list();
    store.close();
    const again = await openStore();
    expect(await again.getShard(keyOf(1), "a.ts")).toEqual({ ok: true, bytes: bytes(8, 3) });
    expect(before[0]?.lastUsed).toBeGreaterThan(before[0]?.createdAt ?? Infinity);
  });

  it("a version bump leaves old data unreadable and cleaned, and the store usable", async () => {
    const v1 = await openStore(10_000, DB_VERSION);
    await v1.putSnapshot(keyOf(1), one(bytes(8)));
    v1.close();
    const v2 = await openStore(10_000, DB_VERSION + 1);
    expect(await v2.getShard(keyOf(1), "a.ts")).toEqual({ ok: false, reason: "missing" });
    expect(await v2.list()).toEqual([]);
    expect(await rawCount("shards")).toBe(0);
    expect(await rawCount("manifests")).toBe(0);
    expect((await v2.putSnapshot(keyOf(2), one(bytes(8)))).ok).toBe(true);
  });

  it("a database written by a newer version is deleted and recreated, not misread", async () => {
    const v2 = await openStore(10_000, DB_VERSION + 1);
    await v2.putSnapshot(keyOf(1), one(bytes(8)));
    v2.close();
    const v1 = await openStore(10_000, DB_VERSION);
    expect(await v1.list()).toEqual([]);
    expect(await rawCount("shards")).toBe(0);
  });
});

describe("concurrency", () => {
  it("serialises concurrent puts: the budget holds and every surviving snapshot is complete and readable", async () => {
    const store = await openStore(350);
    const results = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => store.putSnapshot(keyOf(n), one(bytes(100, n)))));
    expect(results.every((r) => r.ok)).toBe(true);
    const listed = await store.list();
    expect(listed).toHaveLength(3);
    expect(await store.totalBytes()).toBeLessThanOrEqual(350);
    for (const entry of listed) {
      const r = await store.getShard(entry.key, "a.ts");
      expect(r.ok && r.bytes.byteLength === 100).toBe(true);
    }
    expect(await rawCount("shards")).toBe(3);
  });

  it("serves reads while a put is in flight, never a partial snapshot", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(100)));
    const [put, r1, inA, inB] = await Promise.all([
      store.putSnapshot(
        keyOf(2),
        new Map([
          ["a.ts", bytes(50)],
          ["b.ts", bytes(50)],
        ]),
      ),
      store.getShard(keyOf(1), "a.ts"),
      store.getShard(keyOf(2), "a.ts"),
      store.getShard(keyOf(2), "b.ts"),
    ]);
    expect(put.ok).toBe(true);
    expect(r1.ok).toBe(true);
    // Visibility is all-or-nothing per snapshot: the two in-flight reads agree, and a complete shard is never truncated.
    expect(inA.ok).toBe(inB.ok);
    if (inA.ok) expect(inA.bytes.byteLength).toBe(50);
    expect((await store.getShard(keyOf(2), "a.ts")).ok).toBe(true);
    expect((await store.getShard(keyOf(2), "b.ts")).ok).toBe(true);
  });
});

describe("eviction callback (CIB-230)", () => {
  it("reports the snapshots a put evicted after the budget was reduced, and nothing when none was", async () => {
    const big = await openStore(120);
    for (const n of [1, 2, 3]) await big.putSnapshot(keyOf(n), one(bytes(40)));
    big.close();
    const seen: number[] = [];
    const small = await openShardStore({ factory, now, budgetBytes: 80, onEvict: (c) => seen.push(c) });
    open.push(small);
    const put = await small.putSnapshot(keyOf(4), one(bytes(40)));
    expect(put).toMatchObject({ ok: true, evicted: 2 });
    expect(seen).toEqual([2]);
    await small.putSnapshot(keyOf(4), one(bytes(40))); // deduped: nothing evicted, nothing reported
    expect(seen).toEqual([2]);
  });

  it("evictTo reports its count, and a limit the store already fits reports nothing", async () => {
    const seen: number[] = [];
    const store = await openShardStore({ factory, now, budgetBytes: 1000, onEvict: (c) => seen.push(c) });
    open.push(store);
    for (const n of [1, 2, 3]) await store.putSnapshot(keyOf(n), one(bytes(40)));
    await store.evictTo(1000);
    expect(seen).toEqual([]);
    expect(await store.evictTo(40)).toHaveLength(2);
    expect(seen).toEqual([2]);
  });
});
