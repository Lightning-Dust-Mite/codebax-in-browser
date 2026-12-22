import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, readInTransaction, request } from "./idb";

// CIB-30: readInTransaction resolves when the reads are done, not when the transaction commits.

let db: IDBDatabase;

beforeEach(async () => {
  db = await openDatabase(new IDBFactory(), "idb-test", 1, (d) => {
    d.createObjectStore("kv");
  });
  await new Promise<void>((res, rej) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put("v", "k");
    tx.oncomplete = () => {
      res();
    };
    tx.onerror = () => {
      rej(tx.error);
    };
  });
});
afterEach(() => {
  db.close();
});

describe("readInTransaction", () => {
  it("returns what the callback read", async () => {
    expect(await readInTransaction(db, "kv", (tx) => request(tx.objectStore("kv").get("k")))).toBe("v");
  });

  it("resolves before the transaction has completed", async () => {
    let tx: IDBTransaction | undefined;
    let completed = false;
    await readInTransaction(db, "kv", async (t) => {
      tx = t;
      t.addEventListener("complete", () => {
        completed = true;
      });
      return request(t.objectStore("kv").get("k"));
    });
    expect(completed).toBe(false);
    await new Promise<void>((res) => {
      tx?.addEventListener("complete", () => {
        res();
      });
    });
    expect(completed).toBe(true);
  });

  it("aborts the transaction and rethrows when the callback fails", async () => {
    let tx: IDBTransaction | undefined;
    const aborted = new Promise<void>((res) => {
      void readInTransaction(db, "kv", (t) => {
        tx = t;
        t.addEventListener("abort", () => {
          res();
        });
        return Promise.reject(new Error("boom"));
      }).catch(() => undefined);
    });
    await aborted;
    expect(tx?.error).toBeNull(); // aborted by the caller, not by a request failure
  });

  it("rejects with the callback's error", async () => {
    await expect(readInTransaction(db, "kv", () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  });

  it("rejects, and leaves the database usable, when a request fails", async () => {
    await expect(
      readInTransaction(db, "kv", (tx) => request(tx.objectStore("kv").get({} as unknown as IDBValidKey))),
    ).rejects.toThrow();
    expect(await readInTransaction(db, "kv", (tx) => request(tx.objectStore("kv").get("k")))).toBe("v");
  });
});
