// Cloud opt-in (FLEET-RFR-01): local by default; Cloud is on only when the user opted in AND the optional host permission is granted.
// Mounted only by the options entry, and only when the build has a Cloud API origin (CIB-228). Performs no network request; the origin match pattern is injected, never hardcoded.

/** The slice of chrome.permissions this module needs (chrome.permissions satisfies it). */
export interface PermissionsApi {
  contains(query: { origins: string[] }): Promise<boolean>;
  request(query: { origins: string[] }): Promise<boolean>;
  remove(query: { origins: string[] }): Promise<boolean>;
}

export interface OptInStore {
  get(): Promise<boolean>;
  set(value: boolean): Promise<void>;
}

export type EnableResult = { ok: true } | { ok: false; reason: "denied" | "error" };

export interface CloudOptIn {
  isEnabled(): Promise<boolean>;
  /** Must be called from a user gesture (e.g. a click handler): chrome.permissions.request rejects otherwise. */
  enable(): Promise<EnableResult>;
  /** Clears the flag first, then drops the permission, then awaits `onSignedOut` (the caller drops the token). */
  disable(onSignedOut: () => Promise<void>): Promise<void>;
}

export interface CloudOptInOptions {
  /** Match pattern such as "https://api.example.test/*". */
  origin: string;
  permissions: PermissionsApi;
  store: OptInStore;
}

export function createCloudOptIn({ origin, permissions, store }: CloudOptInOptions): CloudOptIn {
  const query = { origins: [origin] };
  return {
    async isEnabled() {
      try {
        return (await store.get()) && (await permissions.contains(query));
      } catch {
        return false;
      }
    },
    async enable() {
      let granted: boolean;
      try {
        granted = await permissions.request(query);
      } catch {
        return { ok: false, reason: "error" };
      }
      if (!granted) return { ok: false, reason: "denied" };
      try {
        await store.set(true);
      } catch {
        return { ok: false, reason: "error" };
      }
      return { ok: true };
    },
    async disable(onSignedOut) {
      try {
        await store.set(false);
      } finally {
        try {
          await permissions.remove(query);
        } catch {
          // The flag is already cleared, so Cloud is off either way; a leftover permission is harmless without the flag.
        }
        await onSignedOut();
      }
    },
  };
}

export function memoryOptInStore(initial = false): OptInStore {
  let value = initial;
  return {
    async get() {
      return value;
    },
    async set(v) {
      value = v;
    },
  };
}

const DB_NAME = "cbx-cloud-optin";
const STORE_NAME = "flag";
const RECORD_KEY = "enabled";

/** Own IndexedDB database, separate from the token and proof-key stores. */
export function idbOptInStore(factory: IDBFactory = indexedDB): OptInStore {
  const openDb = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const r = factory.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore(STORE_NAME);
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error ?? new Error("cloud opt-in: indexeddb open failed"));
    });
  return {
    async get() {
      const db = await openDb();
      try {
        const req = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(RECORD_KEY);
        const value = await new Promise<unknown>((resolve, reject) => {
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error ?? new Error("cloud opt-in: indexeddb read failed"));
        });
        return value === true;
      } finally {
        db.close();
      }
    },
    async set(v) {
      const db = await openDb();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, "readwrite");
          tx.objectStore(STORE_NAME).put(v, RECORD_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error("cloud opt-in: indexeddb write failed"));
          tx.onabort = () => reject(tx.error ?? new Error("cloud opt-in: indexeddb write aborted"));
        });
      } finally {
        db.close();
      }
    },
  };
}
