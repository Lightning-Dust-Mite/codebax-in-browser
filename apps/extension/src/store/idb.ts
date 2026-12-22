// Small typed promise layer over IndexedDB (CIB-30). Only what the shard store needs. Every transaction helper attaches its
// completion handlers before doing work, and aborts the transaction when the callback throws, so a failure never leaves a
// half-applied write behind.

export function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => {
      resolve(r.result);
    };
    r.onerror = () => {
      reject(r.error ?? new Error("indexeddb request failed"));
    };
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => {
      resolve();
    };
    tx.onerror = () => {
      reject(tx.error ?? new Error("indexeddb transaction failed"));
    };
    tx.onabort = () => {
      reject(tx.error ?? new Error("indexeddb transaction aborted"));
    };
  });
}

/**
 * Run `fn` inside one transaction. `fn` must only await requests of this transaction (awaiting anything else lets it
 * auto-commit). Resolves after the transaction committed; rejects, with the transaction rolled back, on any failure.
 */
export async function inTransaction<T>(
  db: IDBDatabase,
  stores: string | string[],
  mode: IDBTransactionMode,
  fn: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const tx = db.transaction(stores, mode);
  const done = transactionDone(tx);
  done.catch(() => undefined); // observed below; avoids an unhandled rejection when fn fails first
  let result: T;
  try {
    result = await fn(tx);
  } catch (e) {
    try {
      tx.abort();
    } catch {
      // already finished or aborted
    }
    await done.catch(() => undefined);
    throw e;
  }
  await done;
  return result;
}

/**
 * Run read-only requests and resolve as soon as `fn` settles, without waiting for the transaction's `complete` event (CIB-30: the extra
 * event hop is a measurable part of a lookup). Safe only because nothing is written: every value `fn` returns was already read, and a
 * readonly transaction has nothing to commit. A later abort or error of the finished transaction is observed and ignored; a failure
 * before `fn` settles rejects its requests, so `fn` rejects and the transaction is aborted.
 */
export async function readInTransaction<T>(
  db: IDBDatabase,
  stores: string | string[],
  fn: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const tx = db.transaction(stores, "readonly");
  tx.onabort = () => undefined;
  tx.onerror = () => undefined;
  try {
    return await fn(tx);
  } catch (e) {
    try {
      tx.abort();
    } catch {
      // already finished or aborted
    }
    throw e;
  }
}

export function isQuotaError(e: unknown): boolean {
  return typeof e === "object" && e !== null && "name" in e && (e as { name: unknown }).name === "QuotaExceededError";
}

function isVersionError(e: unknown): boolean {
  return typeof e === "object" && e !== null && "name" in e && (e as { name: unknown }).name === "VersionError";
}

function openOnce(
  factory: IDBFactory,
  name: string,
  version: number,
  upgrade: (db: IDBDatabase) => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = factory.open(name, version);
    r.onupgradeneeded = () => {
      upgrade(r.result);
    };
    r.onsuccess = () => {
      const db = r.result;
      db.onversionchange = () => {
        db.close(); // let a newer version of the extension upgrade or delete the database
      };
      resolve(db);
    };
    r.onerror = () => {
      reject(r.error ?? new Error("indexeddb open failed"));
    };
    r.onblocked = () => {
      reject(new Error("indexeddb open blocked by another connection"));
    };
  });
}

/**
 * Open (creating or upgrading) a database. A database written by a NEWER schema version (downgrade, VersionError) is deleted
 * and recreated: its data is unreadable to this code and must not linger.
 */
export async function openDatabase(
  factory: IDBFactory,
  name: string,
  version: number,
  upgrade: (db: IDBDatabase) => void,
): Promise<IDBDatabase> {
  try {
    return await openOnce(factory, name, version, upgrade);
  } catch (e) {
    if (!isVersionError(e)) throw e;
    await request(factory.deleteDatabase(name));
    return openOnce(factory, name, version, upgrade);
  }
}
