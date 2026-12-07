import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keyString, type SnapshotKey } from "../snapshot";
import { DB_VERSION, DEFAULT_DB_NAME, openShardStore, type ShardStore } from "./shardStore";
import { openShardStore as openLegacyStore } from "./shardStore.legacy.fixture";

// ADR-0007 addendum 2026-12-07 (A1 to A4, A9): partial entries are stored flagged, invisible by default, monotonic, and unreadable by a
// build that predates them.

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
const one = (b: Uint8Array, name = "a.ts"): ReadonlyMap<string, Uint8Array> => new Map([[name, b]]);
const PARTIAL = { completeness: "partial" } as const;

let factory: IDBFactory;
let clock: number;
let open: ShardStore[];
const now = () => clock++;

async function openStore(budgetBytes = 10_000): Promise<ShardStore> {
  const s = await openShardStore({ factory, now, budgetBytes });
  open.push(s);
  return s;
}

function rawDb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = factory.open(DEFAULT_DB_NAME);
    r.onsuccess = () => {
      res(r.result);
    };
    r.onerror = () => {
      rej(r.error);
    };
  });
}

async function rawManifest(id: string): Promise<Record<string, unknown> | undefined> {
  const db = await rawDb();
  const v = await new Promise<unknown>((res, rej) => {
    const r = db.transaction("manifests").objectStore("manifests").get(id);
    r.onsuccess = () => {
      res(r.result);
    };
    r.onerror = () => {
      rej(r.error);
    };
  });
  db.close();
  return v as Record<string, unknown> | undefined;
}

async function rawPut(storeName: "manifests" | "shards", value: unknown): Promise<void> {
  const db = await rawDb();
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

async function rawShardCount(): Promise<number> {
  const db = await rawDb();
  const n = await new Promise<number>((res, rej) => {
    const r = db.transaction("shards").objectStore("shards").count();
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

beforeEach(() => {
  factory = new IDBFactory();
  clock = 1_000;
  open = [];
});
afterEach(() => {
  for (const s of open) s.close();
});

describe("a partial record is stored with an explicit flag", () => {
  it("writes completeness partial on the manifest, keeps the key, and does not bump DB_VERSION (A1)", async () => {
    const store = await openStore();
    expect(await store.putSnapshot(keyOf(1), one(bytes(4)), PARTIAL)).toEqual({ ok: true, deduped: false, evicted: 0 });
    const m = await rawManifest(keyString(keyOf(1)));
    expect(m).toMatchObject({ completeness: "partial", bytes: 4, shardCount: 1 });
    expect(m?.["key"]).toEqual(keyOf(1));
    expect(DB_VERSION).toBe(1);
  });

  it("a complete put records completeness complete", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4)));
    expect((await store.list())[0]).toMatchObject({ completeness: "complete" });
  });

  it("legacy records without the field read as complete (A1)", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4)));
    const id = keyString(keyOf(1));
    const m = await rawManifest(id);
    expect(m).toBeDefined();
    const { completeness: _dropped, ...legacy } = m as Record<string, unknown>;
    await rawPut("manifests", legacy);
    expect((await store.list())[0]).toMatchObject({ id, completeness: "complete" });
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: true, bytes: bytes(4) });
  });

  it("rejects an invalid completeness value and an inconsistent state/completeness pair", async () => {
    const store = await openStore();
    for (const n of [1, 2, 3]) await store.putSnapshot(keyOf(n), one(bytes(4)));
    const base = (await rawManifest(keyString(keyOf(1)))) as Record<string, unknown>;
    await rawPut("manifests", { ...base, completeness: "mostly" });
    // state complete + completeness partial: an older build would serve it, so it must not be trusted either
    await rawPut("manifests", { ...(await rawManifest(keyString(keyOf(2)))), completeness: "partial" });
    // state partial without completeness partial
    await rawPut("manifests", {
      ...(await rawManifest(keyString(keyOf(3)))),
      state: "partial",
      completeness: "complete",
    });
    expect(await store.list({ includePartial: true })).toEqual([]);
    for (const n of [1, 2, 3])
      expect(await store.getShard(keyOf(n), "a.ts", { acceptPartial: true })).toEqual({ ok: false, reason: "missing" });
  });
});

describe("default visibility is fail-closed (A3)", () => {
  it("getShard and list never return a partial entry by default; the opt-in reports partial from the same read", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4)), PARTIAL);
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: false, reason: "missing" });
    expect(await store.list()).toEqual([]);
    expect(await store.getShard(keyOf(1), "a.ts", { acceptPartial: false })).toEqual({ ok: false, reason: "missing" });
    expect(await store.list({ includePartial: false })).toEqual([]);
    expect(await store.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toEqual({
      ok: true,
      bytes: bytes(4),
      partial: true,
    });
    const [e] = await store.list({ includePartial: true });
    expect(e).toMatchObject({ id: keyString(keyOf(1)), completeness: "partial", bytes: 4 });
  });

  it("an opted-in read of a complete entry carries no partial marker", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4)));
    expect(await store.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toEqual({ ok: true, bytes: bytes(4) });
  });

  it("the exact key check still applies to a partial entry", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4)), PARTIAL);
    const id = keyString(keyOf(1));
    const m = (await rawManifest(id)) as Record<string, unknown>;
    await rawPut("manifests", { ...m, key: { ...keyOf(1), sha: "f".repeat(40) } }); // key no longer reproduces the id
    expect(await store.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toEqual({ ok: false, reason: "missing" });
  });
});

describe("monotonic completeness (A2)", () => {
  it("a partial put never replaces a complete entry: no-op, bytes and flag intact", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4, 1)));
    expect(await store.putSnapshot(keyOf(1), one(bytes(4, 2)), PARTIAL)).toEqual({
      ok: true,
      deduped: true,
      evicted: 0,
    });
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: true, bytes: bytes(4, 1) });
    expect((await store.list())[0]).toMatchObject({ completeness: "complete" });
  });

  it("a partial put over a partial entry is a no-op", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4, 1)), PARTIAL);
    expect(await store.putSnapshot(keyOf(1), one(bytes(4, 2)), PARTIAL)).toEqual({
      ok: true,
      deduped: true,
      evicted: 0,
    });
    expect(await store.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toMatchObject({ bytes: bytes(4, 1) });
  });

  it("a complete put replaces a partial entry through the residue path: old shards gone, new ones visible by default", async () => {
    const store = await openStore();
    await store.putSnapshot(
      keyOf(1),
      new Map([
        ["old.ts", bytes(3)],
        ["a.ts", bytes(3, 1)],
      ]),
      PARTIAL,
    );
    expect(await store.putSnapshot(keyOf(1), one(bytes(5, 2)))).toEqual({ ok: true, deduped: false, evicted: 0 });
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: true, bytes: bytes(5, 2) });
    expect(await store.getShard(keyOf(1), "old.ts", { acceptPartial: true })).toEqual({ ok: false, reason: "missing" });
    expect(await rawShardCount()).toBe(1);
    expect((await store.list())[0]).toMatchObject({ completeness: "complete", bytes: 5, shardCount: 1 });
    expect(await store.totalBytes()).toBe(5);
  });

  it("is re-checked inside transaction 1: a complete record that lands after the queue check is not deleted by a partial put", async () => {
    const id = keyString(keyOf(1));
    let db: IDBDatabase | undefined;
    let fired = true; // armed only around the put under test
    // `now` runs after the queue-level check and before transaction 1 opens; a second handle (the options page) commits a complete entry there.
    const racing = (): number => {
      if (!fired) {
        fired = true;
        const tx = (db as IDBDatabase).transaction(["manifests", "shards"], "readwrite");
        tx.objectStore("shards").put({ id, name: "a.ts", bytes: bytes(4, 9) });
        tx.objectStore("manifests").put({
          id,
          key: keyOf(1),
          repoId: 100,
          state: "complete",
          completeness: "complete",
          bytes: 4,
          shardCount: 1,
          createdAt: 1,
          lastUsed: 1,
        });
      }
      return clock++;
    };
    const store = await openShardStore({ factory, now: racing, budgetBytes: 10_000 });
    open.push(store);
    db = await rawDb(); // after the store created the schema
    fired = false;
    const r = await store.putSnapshot(keyOf(1), one(bytes(4, 2)), PARTIAL);
    db.close();
    expect(r.ok).toBe(true);
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: true, bytes: bytes(4, 9) });
    expect((await store.list())[0]).toMatchObject({ completeness: "complete" });
  });
});

describe("partial bytes share the one budget (A4)", () => {
  it("totalBytes counts partial entries", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4)));
    await store.putSnapshot(keyOf(2), one(bytes(6)), PARTIAL);
    expect(await store.totalBytes()).toBe(10);
  });

  it("a put evicts the least recently used snapshot even when it is partial", async () => {
    const store = await openStore(10);
    await store.putSnapshot(keyOf(1), one(bytes(6)), PARTIAL);
    await store.putSnapshot(keyOf(2), one(bytes(4)));
    expect(await store.putSnapshot(keyOf(3), one(bytes(6)))).toEqual({ ok: true, deduped: false, evicted: 1 });
    expect(await store.list({ includePartial: true })).toHaveLength(2);
    expect(await store.getShard(keyOf(1), "a.ts", { acceptPartial: true })).toEqual({ ok: false, reason: "missing" });
    expect(await rawShardCount()).toBe(2);
  });

  it("a partial put evicts older complete snapshots to fit", async () => {
    const store = await openStore(10);
    await store.putSnapshot(keyOf(1), one(bytes(6)));
    expect(await store.putSnapshot(keyOf(2), one(bytes(6)), PARTIAL)).toEqual({ ok: true, deduped: false, evicted: 1 });
    expect((await store.list({ includePartial: true })).map((e) => e.completeness)).toEqual(["partial"]);
  });

  it("evictTo evicts partial entries", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(6)), PARTIAL);
    await store.putSnapshot(keyOf(2), one(bytes(4)));
    expect(await store.evictTo(4)).toEqual([keyString(keyOf(1))]);
    expect(await store.totalBytes()).toBe(4);
  });

  it("an opted-in read refreshes the partial entry's lastUsed, so it outlives an older complete one", async () => {
    const store = await openStore(10);
    await store.putSnapshot(keyOf(1), one(bytes(5)), PARTIAL);
    await store.putSnapshot(keyOf(2), one(bytes(5)));
    expect((await store.getShard(keyOf(1), "a.ts", { acceptPartial: true })).ok).toBe(true);
    await store.putSnapshot(keyOf(3), one(bytes(5)));
    const ids = (await store.list({ includePartial: true })).map((e) => e.id);
    expect(ids).toContain(keyString(keyOf(1)));
    expect(ids).not.toContain(keyString(keyOf(2)));
  });

  it("a default read of a partial entry does not touch it", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(5)), PARTIAL);
    const before = (await rawManifest(keyString(keyOf(1))))?.["lastUsed"];
    await store.getShard(keyOf(1), "a.ts");
    expect((await rawManifest(keyString(keyOf(1))))?.["lastUsed"]).toBe(before);
  });

  it("deleteSnapshot, deleteRepository and deleteAll remove partial entries and their shards", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4)), PARTIAL);
    await store.putSnapshot(keyOf(2), one(bytes(4)), PARTIAL);
    await store.putSnapshot(keyOf(3, { repoId: 7 }), one(bytes(4)), PARTIAL);
    await store.deleteSnapshot(keyOf(1));
    expect(await store.deleteRepository(100)).toBe(1);
    expect(await rawShardCount()).toBe(1);
    await store.deleteAll();
    expect(await store.totalBytes()).toBe(0);
    expect(await rawShardCount()).toBe(0);
  });

  it("an abandoned partial write is swept like any other writing record", async () => {
    const store = await openStore();
    const id = keyString(keyOf(1));
    await rawPut("manifests", {
      id,
      key: keyOf(1),
      repoId: 100,
      state: "writing",
      completeness: "partial",
      bytes: 4,
      shardCount: 1,
      createdAt: 1,
      lastUsed: 1,
    });
    await rawPut("shards", { id, name: "a.ts", bytes: bytes(4) });
    store.close();
    clock = 1_000_000_000;
    const again = await openStore();
    expect(await again.totalBytes()).toBe(0);
    expect(await rawShardCount()).toBe(0);
  });
});

describe("downgrade guard (A9): a build that predates partial records never serves one", () => {
  it("the OLD isManifest/get logic, run against the current database, answers missing for a partial record and lists nothing", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4)), PARTIAL);
    await store.putSnapshot(keyOf(2), one(bytes(4)));
    store.close();
    const legacy = await openLegacyStore({ factory, now });
    try {
      expect(await legacy.getShard(keyOf(1), "a.ts")).toEqual({ ok: false, reason: "missing" });
      expect((await legacy.list()).map((e) => e.id)).toEqual([keyString(keyOf(2))]); // control: it still serves a complete one
      expect(await legacy.getShard(keyOf(2), "a.ts")).toEqual({ ok: true, bytes: bytes(4) });
    } finally {
      legacy.close();
    }
  });

  it("the old build cannot account for the record (accepted orphan drift) but a complete put of the same key by it replaces the entry", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4, 1)), PARTIAL);
    store.close();
    const legacy = await openLegacyStore({ factory, now });
    try {
      expect(await legacy.totalBytes()).toBe(0);
      expect((await legacy.putSnapshot(keyOf(1), one(bytes(4, 2)))).ok).toBe(true);
      expect(await legacy.getShard(keyOf(1), "a.ts")).toEqual({ ok: true, bytes: bytes(4, 2) });
    } finally {
      legacy.close();
    }
  });

  it("the same guard holds for the record state of a write that already completed: the stored state is not one the old validator accepts", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(bytes(4)), PARTIAL);
    const m = await rawManifest(keyString(keyOf(1)));
    expect(m?.["state"]).not.toBe("complete");
    expect(m?.["state"]).not.toBe("writing");
  });
});
