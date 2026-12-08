// CIB-30 acceptance gaps on the fake IndexedDB: concurrent tabs (two handles) writing the same snapshot, and host isolation of the key.
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SnapshotKey } from "../snapshot";
import { openShardStore, type ShardStore } from "./shardStore";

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
