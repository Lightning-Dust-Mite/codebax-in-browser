import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SnapshotKey } from "../snapshot";
import { openShardStore, type ShardStore } from "./shardStore";

// CIB-30: getShard issues its manifest read and shard read together in one readonly transaction and resolves when both are done.

function keyOf(n: number): SnapshotKey {
  return {
    host: "github.com",
    repoId: 100,
    sha: n.toString(16).padStart(40, "0"),
    configFingerprint: "cfg-1",
    analyzer: { id: "ts", version: "1.0.0" },
    schemaVersion: 1,
  };
}
const bytes = (fill: number): Uint8Array => new Uint8Array(64).fill(fill);

let factory: IDBFactory;
let open: ShardStore[];

async function openStore(): Promise<ShardStore> {
  const s = await openShardStore({ factory });
  open.push(s);
  return s;
}

beforeEach(() => {
  factory = new IDBFactory();
  open = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const s of open) s.close();
});

describe("getShard read path", () => {
  it("returns the stored bytes of a complete snapshot", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), new Map([["a.ts", bytes(7)]]));
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: true, bytes: bytes(7) });
  });

  it("requests the manifest and the shard in the same synchronous step, in one readonly transaction", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), new Map([["a.ts", bytes(7)]]));
    const stores: string[] = [];
    const modes: (IDBTransactionMode | undefined)[] = [];
    const get = IDBObjectStore.prototype.get;
    vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(function (this: IDBObjectStore, k) {
      stores.push(this.name);
      modes.push(this.transaction.mode);
      return get.call(this, k);
    });
    const pending = store.getShard(keyOf(1), "a.ts"); // no await yet: only the synchronous part has run
    expect(stores).toEqual(["manifests", "shards"]);
    expect(modes).toEqual(["readonly", "readonly"]);
    expect((await pending).ok).toBe(true);
  });

  it("resolves before its transaction has completed", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), new Map([["a.ts", bytes(7)]]));
    let completed = 0;
    const transaction = IDBDatabase.prototype.transaction;
    vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (
      this: IDBDatabase,
      s: string | Iterable<string>,
      mode?: IDBTransactionMode,
    ) {
      const tx = transaction.call(this, s, mode);
      if (mode === "readonly")
        tx.addEventListener("complete", () => {
          completed++;
        });
      return tx;
    });
    expect((await store.getShard(keyOf(1), "a.ts")).ok).toBe(true);
    expect(completed).toBe(0);
    await store.flushTouches();
  });

  it("never returns the speculatively read shard of a snapshot that is not served", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), new Map([["a.ts", bytes(7)]]), { completeness: "partial" });
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: false, reason: "missing" }); // partial, no opt-in
    expect(await store.getShard(keyOf(2), "a.ts")).toEqual({ ok: false, reason: "missing" }); // unknown snapshot
  });

  it("a shard that is not stored under a published snapshot is missing", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), new Map([["a.ts", bytes(7)]]));
    expect(await store.getShard(keyOf(1), "b.ts")).toEqual({ ok: false, reason: "missing" });
  });

  it("a failed read rejects and does not break later reads", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), new Map([["a.ts", bytes(7)]]));
    const get = IDBObjectStore.prototype.get;
    let fail = true;
    vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(function (this: IDBObjectStore, k) {
      if (fail && this.name === "shards") {
        fail = false;
        throw new DOMException("boom", "UnknownError");
      }
      return get.call(this, k);
    });
    await expect(store.getShard(keyOf(1), "a.ts")).rejects.toThrow();
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: true, bytes: bytes(7) });
  });
});
