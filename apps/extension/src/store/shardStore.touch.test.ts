import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keyString, type SnapshotKey } from "../snapshot";
import { DEFAULT_DB_NAME, openShardStore, type ShardStore } from "./shardStore";

// CIB-30: getShard resolves after its readonly read; the LRU touch runs afterwards, off the critical path.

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
const one = (fill: number): ReadonlyMap<string, Uint8Array> => new Map([["a.ts", new Uint8Array(100).fill(fill)]]);

let factory: IDBFactory;
let clock: number;
let open: ShardStore[];

async function openStore(): Promise<ShardStore> {
  const s = await openShardStore({ factory, now: () => clock++, budgetBytes: 10_000 });
  open.push(s);
  return s;
}

/**
 * Holds every touch (a readwrite transaction on the manifests) before it reads: its first request is kept pending, and the transaction is
 * kept alive with throw-away reads until `release()`, so the touch has not written anything while the caller carries on.
 */
function gateTouches(): { release: () => void; started: () => number } {
  let released = false;
  let n = 0;
  const original = IDBObjectStore.prototype.get;
  vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(function (
    this: IDBObjectStore,
    key: IDBValidKey | IDBKeyRange,
  ) {
    if (this.name !== "manifests" || this.transaction.mode !== "readwrite") return original.call(this, key);
    n++;
    const real = original.call(this, key);
    let resume: (() => void) | undefined;
    const keepAlive = (): void => {
      const k = original.call(this, key);
      k.onsuccess = () => {
        if (released) resume?.();
        else keepAlive();
      };
    };
    return {
      set onsuccess(f: () => void) {
        resume = f;
        keepAlive();
      },
      set onerror(_f: () => void) {},
      get result() {
        return real.result;
      },
    } as unknown as IDBRequest;
  });
  return {
    release: () => {
      released = true;
    },
    started: () => n,
  };
}

/** Counts every transaction the store creates, so a test can tell whether an operation started its own read while a touch is held. */
function countTransactions(only?: IDBTransactionMode): { created: () => number; completed: () => number } {
  let n = 0;
  let done = 0;
  const original = IDBDatabase.prototype.transaction;
  vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (
    this: IDBDatabase,
    stores: string | Iterable<string>,
    mode?: IDBTransactionMode,
  ) {
    const tx = original.call(this, stores, mode);
    if (only === undefined || mode === only) {
      n++;
      tx.addEventListener("complete", () => {
        done++;
      });
    }
    return tx;
  });
  return { created: () => n, completed: () => done };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

beforeEach(() => {
  factory = new IDBFactory();
  clock = 1000;
  open = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const s of open) s.close();
});

describe("getShard touch off the critical path", () => {
  it("resolves without waiting for the touch transaction", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(5));
    const gate = gateTouches();
    const r = await store.getShard(keyOf(1), "a.ts"); // would hang here if the touch were awaited
    expect(r.ok).toBe(true);
    let flushed = false;
    const flush = store.flushTouches().then(() => {
      flushed = true;
    });
    await tick();
    expect(gate.started()).toBe(1);
    expect(flushed).toBe(false); // the touch is still pending
    gate.release();
    await flush;
    expect(flushed).toBe(true);
  });

  it("evicting right after a read keeps the snapshot that was read (end to end; the flush itself is pinned below)", async () => {
    const store = await openStore();
    for (const n of [1, 2, 3]) await store.putSnapshot(keyOf(n), one(n));
    const gate = gateTouches();
    await store.getShard(keyOf(1), "a.ts"); // 1 is now the most recent; its touch is held
    const evicting = store.evictTo(200);
    await tick();
    gate.release();
    expect(await evicting).toEqual([keyString(keyOf(2))]); // not 1: the eviction saw the refreshed recency
    expect((await store.list()).map((e) => e.id)).toEqual([keyString(keyOf(1)), keyString(keyOf(3))]);
  });

  it("list orders by recency after a read (end to end; the flush itself is pinned below)", async () => {
    const store = await openStore();
    for (const n of [1, 2]) await store.putSnapshot(keyOf(n), one(n));
    await store.getShard(keyOf(1), "a.ts");
    expect((await store.list()).map((e) => e.id)).toEqual([keyString(keyOf(1)), keyString(keyOf(2))]);
  });

  it("overlapping reads of one snapshot leave recency at the latest read", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(1));
    await store.putSnapshot(keyOf(2), one(2));
    const reads = [1, 1, 2, 1].map((n) => store.getShard(keyOf(n), "a.ts")); // 1 is the latest read; touches overlap in flight
    for (const r of await Promise.all(reads)) expect(r.ok).toBe(true);
    await store.flushTouches();
    expect((await store.list()).map((e) => e.id)).toEqual([keyString(keyOf(1)), keyString(keyOf(2))]);
  });

  it("a failed touch does not fail the read or the flush", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(5));
    const original = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      k?: IDBValidKey,
    ) {
      if (this.name === "manifests") throw new DOMException("quota", "QuotaExceededError");
      return original.call(this, value, k);
    });
    expect((await store.getShard(keyOf(1), "a.ts")).ok).toBe(true);
    await expect(store.flushTouches()).resolves.toBeUndefined();
  });

  it("a touch never resurrects a snapshot deleted meanwhile", async () => {
    const store = await openStore();
    const other = await openStore(); // a second handle, as the options page would be
    await store.putSnapshot(keyOf(1), one(5));
    expect((await store.getShard(keyOf(1), "a.ts")).ok).toBe(true);
    await other.deleteSnapshot(keyOf(1)); // touch of `store` may still be in flight
    await store.flushTouches();
    expect(await store.list({ includePartial: true })).toEqual([]);
    expect(await store.getShard(keyOf(1), "a.ts")).toEqual({ ok: false, reason: "missing" });
    await store.flushTouches();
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
      const r = db.transaction("manifests").objectStore("manifests").count();
      r.onsuccess = () => {
        res(r.result);
      };
      r.onerror = () => {
        rej(r.error);
      };
    });
    db.close();
    expect(n).toBe(0);
  });

  it("deleteSnapshot right after a read leaves nothing behind", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(5));
    await store.getShard(keyOf(1), "a.ts");
    await store.deleteSnapshot(keyOf(1));
    expect(await store.list({ includePartial: true })).toEqual([]);
  });

  // The IDB engine already queues a readonly transaction behind an earlier readwrite one on the same store, so the end-to-end results
  // above would hold even without the flush. What the flush adds is that the decision does not START (create its transaction) until the
  // touch settled; that, and the re-run case where the touch has not even been created yet, is what these pin.
  describe("operations that decide on recency wait for the touch first", () => {
    const ops: [string, (s: ShardStore) => Promise<unknown>][] = [
      ["exclusive (evictTo)", (s) => s.evictTo(200)],
      ["list", (s) => s.list()],
      ["totalBytes", (s) => s.totalBytes()],
    ];
    for (const [name, op] of ops) {
      it(`${name} creates no transaction while a touch is pending`, async () => {
        const store = await openStore();
        for (const n of [1, 2, 3]) await store.putSnapshot(keyOf(n), one(n));
        const gate = gateTouches();
        await store.getShard(keyOf(1), "a.ts");
        await tick();
        expect(gate.started()).toBe(1);
        const txs = countTransactions();
        const before = txs.created();
        const running = op(store);
        await tick();
        expect(txs.created()).toBe(before); // without the flush the operation would already have opened its own read
        gate.release();
        await running;
        expect(txs.created()).toBeGreaterThan(before);
      });
    }
  });

  it("flush does not wait for reads that arrive after it was called (a hot stream cannot starve it)", async () => {
    const store = await openStore();
    await store.putSnapshot(keyOf(1), one(1));
    const touches = countTransactions("readwrite");
    // A hot stream, made deterministic: every touch write is answered by another read of the same snapshot, so a re-run is always pending.
    const MAX = 40;
    let rearmed = 0;
    const original = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      k?: IDBValidKey,
    ) {
      if (this.name === "manifests" && rearmed < MAX) {
        rearmed++;
        void store.getShard(keyOf(1), "a.ts");
      }
      return original.call(this, value, k);
    });
    await Promise.all([store.getShard(keyOf(1), "a.ts"), store.getShard(keyOf(1), "a.ts")]); // the second one marks a re-run
    await store.flushTouches();
    expect(touches.created()).toBeLessThanOrEqual(3); // the run in flight at flush time and the one re-run it had pending; the unbounded loop keeps going until the stream ends
    expect(rearmed).toBeLessThan(MAX); // the stream had not run itself out when the flush resolved
    while (rearmed < MAX) await tick(); // let the stream end so later tests start clean
    await store.flushTouches();
    await tick();
  });

  it("a read marked pending before the flush is covered by exactly one re-run", async () => {
    const store = await openStore();
    for (const n of [1, 2]) await store.putSnapshot(keyOf(1 + n), one(n));
    const touches = countTransactions("readwrite");
    await Promise.all([store.getShard(keyOf(2), "a.ts"), store.getShard(keyOf(2), "a.ts")]); // run 1 starts, the second marks a re-run
    await store.flushTouches();
    expect(touches.completed()).toBe(2); // the in-flight run AND the re-run are both committed when the flush resolves
    await tick();
    expect(touches.created()).toBe(2); // nothing keeps running after the flush
    expect((await store.list()).map((e) => e.id)).toEqual([keyString(keyOf(2)), keyString(keyOf(3))]);
  });
});
