import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SnapshotKey } from "../snapshot";
import { openBudgetSetting } from "./budgetSetting";
import { openConfiguredShardStore } from "./configuredStore";
import type { ShardStore } from "./shardStore";

const MIB = 1024 * 1024;
const keyOf = (n: number): SnapshotKey => ({
  host: "github.com",
  repoId: 100,
  sha: n.toString(16).padStart(40, "0"),
  configFingerprint: "cfg-1",
  analyzer: { id: "ts", version: "1.0.0" },
  schemaVersion: 1,
});
const shard = (n: number): ReadonlyMap<string, Uint8Array> => new Map([["a.ts", new Uint8Array(n)]]);

let factory: IDBFactory;
let store: ShardStore | undefined;
beforeEach(() => {
  factory = new IDBFactory();
});
afterEach(() => {
  store?.close();
  store = undefined;
});

describe("openConfiguredShardStore", () => {
  it("applies the user's saved budget: a snapshot above it is refused, LRU evicts to it", async () => {
    const s = await openBudgetSetting({ factory });
    await s.set(16 * MIB);
    s.close();
    store = await openConfiguredShardStore({ factory }, { factory });
    expect(await store.putSnapshot(keyOf(1), shard(17 * MIB))).toEqual({ ok: false, reason: "too-large" });
    expect((await store.putSnapshot(keyOf(2), shard(10 * MIB))).ok).toBe(true);
    const r = await store.putSnapshot(keyOf(3), shard(10 * MIB));
    expect(r).toEqual({ ok: true, deduped: false, evicted: 1 });
    expect((await store.list()).map((e) => e.key.sha)).toEqual([keyOf(3).sha]);
  });

  it("uses the default budget when nothing is saved", async () => {
    store = await openConfiguredShardStore({ factory }, { factory });
    expect((await store.putSnapshot(keyOf(1), shard(17 * MIB))).ok).toBe(true);
  });
});
