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

  it("flushes a pending touch before an eviction decision, so LRU order is unchanged", async () => {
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

  it("list sees the refreshed recency of a read that already returned", async () => {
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
});
