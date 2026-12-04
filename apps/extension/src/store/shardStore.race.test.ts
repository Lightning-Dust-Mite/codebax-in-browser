import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keyString, type SnapshotKey } from "../snapshot";
import { openShardStore, type ShardStore } from "./shardStore";

// Two handles on one database (the service worker and the options page). Their in-memory queues and pins do not serialize against each
// other, so a delete by one can land between the two put transactions of the other. The put must not publish a complete record
// without shards, and a delete wins (ADR-0011).

const keyOf = (n: number, repoId = 100): SnapshotKey => ({
  host: "github.com",
  repoId,
  sha: n.toString(16).padEnd(40, "0"),
  configFingerprint: "cfg",
  analyzer: { id: "ts", version: "1" },
  schemaVersion: 1,
});
const shards = (): ReadonlyMap<string, Uint8Array> => new Map([["a.ts", new Uint8Array(10).fill(3)]]);

let factory: IDBFactory;
let open: ShardStore[];
const handle = async (): Promise<ShardStore> => {
  const s = await openShardStore({ factory, budgetBytes: 10_000 });
  open.push(s);
  return s;
};
const realTransaction = IDBDatabase.prototype.transaction;
type Interleave = (db: IDBDatabase) => void;
/** Runs `delete` synchronously just before the completion transaction (manifests only, readwrite) is created: it is ordered first. */
function interleaveBeforeCompletion(run: Interleave): void {
  let fired = false;
  vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (this: IDBDatabase, stores, mode) {
    if (!fired && mode === "readwrite" && stores === "manifests") {
      fired = true;
      run(this);
    }
    return realTransaction.call(this, stores, mode);
  } as typeof IDBDatabase.prototype.transaction);
}
const rawDeleteAll: Interleave = (db) => {
  const tx = realTransaction.call(db, ["manifests", "shards"], "readwrite");
  tx.objectStore("manifests").clear();
  tx.objectStore("shards").clear();
};
const rawDeleteRepository =
  (repoId: number): Interleave =>
  (db) => {
    const tx = realTransaction.call(db, ["manifests", "shards"], "readwrite");
    const id = keyString(keyOf(1, repoId));
    tx.objectStore("manifests").delete(id);
    tx.objectStore("shards").delete(IDBKeyRange.bound([id], [id, []]));
  };

beforeEach(() => {
  factory = new IDBFactory();
  open = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const s of open) s.close();
});

describe("a delete by a second handle between the two put transactions", () => {
  it.each([
    ["deleteAll", rawDeleteAll],
    ["deleteRepository", rawDeleteRepository(100)],
  ])("%s: the put does not publish a snapshot without shards", async (_name, run) => {
    const a = await handle();
    const b = await handle();
    interleaveBeforeCompletion(run);
    const r = await a.putSnapshot(keyOf(1), shards());
    vi.restoreAllMocks();
    expect(r).toEqual({ ok: false, reason: "error" });
    expect(await b.list()).toEqual([]);
    expect(await b.totalBytes()).toBe(0);
    expect((await b.getShard(keyOf(1), "a.ts")).ok).toBe(false);
    // The key can be stored again: no ghost record blocks it.
    expect(await a.putSnapshot(keyOf(1), shards())).toEqual({ ok: true, deduped: false, evicted: 0 });
    expect((await b.getShard(keyOf(1), "a.ts")).ok).toBe(true);
  });

  it("a delete of another repository does not abort the put", async () => {
    const a = await handle();
    interleaveBeforeCompletion(rawDeleteRepository(7));
    expect(await a.putSnapshot(keyOf(1), shards())).toEqual({ ok: true, deduped: false, evicted: 0 });
    expect((await a.getShard(keyOf(1), "a.ts")).ok).toBe(true);
  });

  it("real deleteRepository and deleteAll on a second handle leave no complete record without shards", async () => {
    const a = await handle();
    const b = await handle();
    await a.putSnapshot(keyOf(1), shards());
    await b.deleteRepository(100);
    expect(await a.list()).toEqual([]);
    expect(await a.putSnapshot(keyOf(1), shards())).toEqual({ ok: true, deduped: false, evicted: 0 });
    await b.deleteAll();
    expect(await a.totalBytes()).toBe(0);
  });
});

describe("a complete record whose shards are gone", () => {
  it("is not deduplicated: the put rewrites the shards", async () => {
    const a = await handle();
    await a.putSnapshot(keyOf(1), shards());
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = factory.open("codebax-shards");
      r.onsuccess = () => {
        res(r.result);
      };
      r.onerror = () => {
        rej(r.error);
      };
    });
    await new Promise<void>((res, rej) => {
      const tx = db.transaction("shards", "readwrite");
      tx.objectStore("shards").clear();
      tx.oncomplete = () => {
        res();
      };
      tx.onerror = () => {
        rej(tx.error);
      };
    });
    db.close();
    expect((await a.getShard(keyOf(1), "a.ts")).ok).toBe(false);
    expect(await a.putSnapshot(keyOf(1), shards())).toEqual({ ok: true, deduped: false, evicted: 0 });
    expect((await a.getShard(keyOf(1), "a.ts")).ok).toBe(true);
  });
});
