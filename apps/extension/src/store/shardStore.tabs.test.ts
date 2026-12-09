// CIB-30 acceptance gaps on the fake IndexedDB: concurrent tabs (two handles) writing the same snapshot, and host isolation of the key.
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SnapshotKey } from "../snapshot";
import { DEFAULT_DB_NAME, openShardStore, type ShardStore } from "./shardStore";

function keyOf(over: Partial<SnapshotKey> = {}): SnapshotKey {
  return {
    host: "github.com",
    repoId: 100,
    sha: "a".repeat(40),
    configFingerprint: "cfg-1",
    analyzer: { id: "ts", version: "1.0.0" },
    schemaVersion: 1,
    ...over,
  };
}
const shards = (fill: number): ReadonlyMap<string, Uint8Array> =>
  new Map([
    ["a.ts", new Uint8Array(50).fill(fill)],
    ["b.ts", new Uint8Array(50).fill(fill)],
  ]);

let factory: IDBFactory;
let handles: ShardStore[];
async function tab(): Promise<ShardStore> {
  const s = await openShardStore({ factory, budgetBytes: 10_000 });
  handles.push(s);
  return s;
}

beforeEach(() => {
  factory = new IDBFactory();
  handles = [];
});
afterEach(() => {
  for (const s of handles) s.close();
});

describe("concurrent tabs writing the same snapshot", () => {
  it("leaves one complete snapshot with every shard readable from either tab", async () => {
    const [t1, t2, t3] = [await tab(), await tab(), await tab()];
    const results = await Promise.all([
      t1.putSnapshot(keyOf(), shards(7)),
      t2.putSnapshot(keyOf(), shards(7)),
      t3.putSnapshot(keyOf(), shards(7)),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.deduped)).toHaveLength(1); // one tab wrote it; the others report it stored
    for (const t of [t1, t2, t3]) {
      const listed = await t.list();
      expect(listed).toHaveLength(1);
      expect(listed[0]?.bytes).toBe(100);
      for (const name of ["a.ts", "b.ts"]) {
        const r = await t.getShard(keyOf(), name);
        expect(r.ok && r.bytes.byteLength === 50 && r.bytes[0] === 7).toBe(true);
      }
    }
    expect(await t1.totalBytes()).toBe(100);
  });

  it("a delete by one tab during another tab's repeated put never leaves a complete record without its shards", async () => {
    const [t1, t2] = [await tab(), await tab()];
    await t1.putSnapshot(keyOf(), shards(7));
    await Promise.all([t2.deleteAll(), t1.putSnapshot(keyOf(), shards(7)), t2.putSnapshot(keyOf(), shards(7))]);
    for (const entry of await t1.list()) {
      for (const name of ["a.ts", "b.ts"]) expect((await t2.getShard(entry.key, name)).ok).toBe(true);
    }
  });
});

describe("host isolation of the key", () => {
  it("refuses a foreign host on put and get, and stores nothing for it", async () => {
    const t = await tab();
    const foreign = { ...keyOf(), host: "ghe.example.com" } as unknown as SnapshotKey;
    expect(await t.getShard(foreign, "a.ts")).toEqual({ ok: false, reason: "bad-key" });
    expect((await t.putSnapshot(foreign, shards(2))).ok).toBe(false);
    expect(await t.list({ includePartial: true })).toEqual([]);
    expect(await t.totalBytes()).toBe(0);
  });
});

describe("a put superseded by another tab reports stored only when the winner satisfies it", () => {
  /** Tab A puts `key` as complete; at the gap between its two transactions, `during` runs on a second handle with a later clock. */
  async function supersededPut(during: (other: ShardStore) => Promise<void>) {
    const a = await openShardStore({
      factory,
      budgetBytes: 10_000,
      now: () => 1_000,
      onPutPhase: async (phase) => {
        if (phase === "tx1-committed")
          await during(await openShardStore({ factory, budgetBytes: 10_000, now: () => 5_000 }));
      },
    });
    handles.push(a);
    return a.putSnapshot(keyOf(), shards(7));
  }

  it("a winner of lower rank (partial) does not satisfy a complete put: error", async () => {
    const r = await supersededPut(async (other) => {
      expect((await other.putSnapshot(keyOf(), shards(7), { completeness: "partial" })).ok).toBe(true);
      other.close();
    });
    expect(r).toEqual({ ok: false, reason: "error" });
  });

  it("a winner whose shards are missing does not satisfy the put: error", async () => {
    const r = await supersededPut(async (other) => {
      expect((await other.putSnapshot(keyOf(), shards(7))).ok).toBe(true);
      other.close();
      const db = await new Promise<IDBDatabase>((res, rej) => {
        const q = factory.open(DEFAULT_DB_NAME);
        q.onsuccess = () => res(q.result);
        q.onerror = () => rej(q.error);
      });
      await new Promise<void>((res, rej) => {
        const tx = db.transaction("shards", "readwrite");
        tx.objectStore("shards").clear();
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
      db.close();
    });
    expect(r).toEqual({ ok: false, reason: "error" });
  });

  it("a complete winner with every shard satisfies the put: ok, deduped", async () => {
    const r = await supersededPut(async (other) => {
      expect((await other.putSnapshot(keyOf(), shards(7))).ok).toBe(true);
      other.close();
    });
    expect(r).toEqual({ ok: true, deduped: true, evicted: 0 });
  });
});
