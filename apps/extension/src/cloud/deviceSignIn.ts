// CIB-228 device sign-in, extension side (SaaS ADR 0014 section 2a): start a request with the PKCE challenge of a verifier kept here, show the user
// the short code, then poll with the verifier. Built on cloudClient.ts, so the session token goes straight into the token store and nothing here
// (or in any reply built from it) carries the token, the device code or the verifier out.
//
// Like cloudClient.ts this module is NOT imported by any entrypoint. It keeps no in-memory state: the one pending request lives in its own
// IndexedDB database, so a service worker that was stopped between two calls loses nothing. There is no timer: the caller asks, and a check made
// inside the server's poll interval is answered from the record without a request.

import { type CloudResult, createCloudClient, type TokenStore } from "./cloudClient";
import { base64urlEncode, type ProofKeyStore } from "./proofKey";

const LABEL = "RefWing extension";
const PENDING_DB = "cbx-cloud-signin";
const PENDING_STORE = "pending";
const PENDING_RECORD = "request";
const MAX_SEC = 3600;
// A single leading "/": "//host" and "/\host" would move the approval page to another host.
const RELATIVE_PATH = /^\/(?!\/)[^\s#\\]{0,256}$/;

export interface PendingRecord {
  readonly deviceCode: string;
  readonly verifier: string;
  readonly userCode: string;
  /** Path on the API origin, validated when stored. */
  readonly verifyPath: string;
  /** Unix milliseconds. */
  readonly expiresAt: number;
  readonly intervalSec: number;
  readonly lastPollAt: number;
}

export interface PendingStore {
  get(): Promise<PendingRecord | undefined>;
  set(record: PendingRecord): Promise<void>;
  /** Stamps `lastPollAt` only if a record with this device code still exists; false when it was cleared or replaced meanwhile. */
  touch(deviceCode: string, lastPollAt: number): Promise<boolean>;
  clear(): Promise<void>;
}

export type SignInView =
  | { readonly state: "pending"; readonly userCode: string; readonly verifyUrl: string; readonly expiresAtSec: number }
  | { readonly state: "signed-out" | "signed-in" | "denied" | "expired" | "try-later" | "error" };

export interface DeviceSignIn {
  /** Starts a request (or returns the pending one). Signed in already: no request. */
  start(): Promise<SignInView>;
  /** Polls the pending request when the server's interval has passed; otherwise answers from the record. */
  check(): Promise<SignInView>;
  /** One bearer GET of the session (bearer allowlist: GET /auth/device/session). A 401 has already dropped the token (`signed-out`); nothing else is lost. */
  session(): Promise<CloudResult>;
  /** Drops the token and the pending request whatever happens. `revoke: false` skips the best-effort server revoke (Cloud is off). */
  signOut(revoke: boolean): Promise<void>;
}

export interface DeviceSignInOptions {
  /** Origin only, e.g. `https://api.example.test`; supplied by the build, never read here. */
  readonly baseUrl: string;
  readonly fetch: typeof fetch;
  /** Unix milliseconds. */
  readonly now: () => number;
  readonly tokenStore: TokenStore;
  readonly pending: PendingStore;
  readonly keyStore?: ProofKeyStore;
}

export function memoryPendingStore(): PendingStore {
  let record: PendingRecord | undefined;
  return {
    get: async () => record,
    set: async (r) => {
      record = r;
    },
    touch: async (deviceCode, lastPollAt) => {
      if (record?.deviceCode !== deviceCode) return false;
      record = { ...record, lastPollAt };
      return true;
    },
    clear: async () => {
      record = undefined;
    },
  };
}

/** Own IndexedDB database, separate from the token, key and opt-in stores. */
export function idbPendingStore(factory: IDBFactory = indexedDB): PendingStore {
  const run = async <T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = factory.open(PENDING_DB, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore(PENDING_STORE);
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error ?? new Error("cloud sign-in: indexeddb open failed"));
    });
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(PENDING_STORE, mode);
        const req = op(tx.objectStore(PENDING_STORE));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error ?? new Error("cloud sign-in: indexeddb transaction failed"));
        tx.onabort = () => reject(tx.error ?? new Error("cloud sign-in: indexeddb transaction aborted"));
      });
    } finally {
      db.close();
    }
  };
  return {
    async get() {
      const v = await run("readonly", (s) => s.get(PENDING_RECORD));
      return isPendingRecord(v) ? v : undefined;
    },
    async set(record) {
      await run("readwrite", (s) => s.put(record, PENDING_RECORD));
    },
    async touch(deviceCode, lastPollAt) {
      // Read and write in one transaction, so a clear cannot land between them.
      const v = await run("readwrite", (s) => {
        const req = s.get(PENDING_RECORD);
        req.onsuccess = () => {
          if (isPendingRecord(req.result) && req.result.deviceCode === deviceCode)
            s.put({ ...req.result, lastPollAt }, PENDING_RECORD);
        };
        return req;
      });
      return isPendingRecord(v) && v.deviceCode === deviceCode;
    },
    async clear() {
      await run("readwrite", (s) => s.delete(PENDING_RECORD));
    },
  };
}

const isSec = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x > 0 && x <= MAX_SEC;
const isText = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 256;

function isPendingRecord(x: unknown): x is PendingRecord {
  if (typeof x !== "object" || x === null) return false;
  const r = x as Record<string, unknown>;
  return (
    isText(r.deviceCode) &&
    isText(r.verifier) &&
    isText(r.userCode) &&
    typeof r.verifyPath === "string" &&
    RELATIVE_PATH.test(r.verifyPath) &&
    Number.isFinite(r.expiresAt) &&
    isSec(r.intervalSec) &&
    Number.isFinite(r.lastPollAt)
  );
}

export function createDeviceSignIn(opts: DeviceSignInOptions): DeviceSignIn {
  const origin = new URL(opts.baseUrl).origin;
  const client = createCloudClient({
    baseUrl: opts.baseUrl,
    fetch: opts.fetch,
    now: opts.now,
    tokenStore: opts.tokenStore,
    ...(opts.keyStore === undefined ? {} : { keyStore: opts.keyStore }),
  });

  const pendingView = (r: PendingRecord): SignInView => ({
    state: "pending",
    userCode: r.userCode,
    verifyUrl: `${origin}${r.verifyPath}`,
    expiresAtSec: Math.floor(r.expiresAt / 1000),
  });

  async function begin(): Promise<SignInView> {
    const verifier = base64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = base64urlEncode(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    );
    const res = await client.startDeviceLogin(challenge, LABEL);
    if (res.kind === "try-later") return { state: "try-later" };
    const b =
      res.kind === "ok" && typeof res.body === "object" && res.body !== null
        ? (res.body as Record<string, unknown>)
        : undefined;
    const path = b?.verifyUrl;
    if (
      b === undefined ||
      !isText(b.deviceCode) ||
      !isText(b.userCode) ||
      typeof path !== "string" ||
      !RELATIVE_PATH.test(path) ||
      !isSec(b.expiresInSec) ||
      !isSec(b.intervalSec)
    )
      return { state: "error" };
    const now = opts.now();
    const record: PendingRecord = {
      deviceCode: b.deviceCode,
      verifier,
      userCode: b.userCode,
      verifyPath: path,
      expiresAt: now + b.expiresInSec * 1000,
      intervalSec: b.intervalSec,
      lastPollAt: now,
    };
    await opts.pending.set(record);
    return pendingView(record);
  }

  async function stillPending(r: PendingRecord): Promise<boolean> {
    const current = await opts.pending.get();
    return current !== undefined && current.deviceCode === r.deviceCode;
  }

  async function dropLateSession(): Promise<SignInView> {
    try {
      await client.signOut();
    } finally {
      await opts.tokenStore.clear();
    }
    return { state: "signed-out" };
  }

  async function poll(r: PendingRecord): Promise<SignInView> {
    // Recorded before the request: a second caller arriving while this one is in flight is inside the interval and makes no request.
    // Conditional, so a sign-out since the caller read the record is not undone; nothing is sent then.
    if (!(await opts.pending.touch(r.deviceCode, opts.now()))) return { state: "signed-out" };
    const res = await client.pollDeviceToken(r.deviceCode, r.verifier);
    // Sign-out (or a newer request) during the poll clears the record: whatever token arrived late belongs to a session the user ended.
    if (!(await stillPending(r))) return dropLateSession();
    if (res.kind === "try-later") return { state: "try-later" };
    const status =
      res.kind === "ok" && typeof res.body === "object" && res.body !== null
        ? (res.body as { status?: unknown }).status
        : undefined;
    if (status === "pending" || status === "slow_down") return pendingView(r);
    if (status === "approved" || status === "denied" || status === "expired") {
      await opts.pending.clear();
      if (status !== "approved") return { state: status };
      // The server consumed the request: a reply without a usable token is an error, not a reason to keep polling.
      return (await opts.tokenStore.get()) !== undefined ? { state: "signed-in" } : { state: "error" };
    }
    return { state: "error" };
  }

  async function startOnce(): Promise<SignInView> {
    if ((await opts.tokenStore.get()) !== undefined) return { state: "signed-in" };
    const r = await opts.pending.get();
    return r !== undefined && opts.now() < r.expiresAt ? pendingView(r) : begin();
  }

  // In memory only: concurrent calls share one instance's start; a restarted service worker has none in flight to share.
  let starting: Promise<SignInView> | undefined;

  async function checkOnce(): Promise<SignInView> {
    if ((await opts.tokenStore.get()) !== undefined) return { state: "signed-in" };
    const r = await opts.pending.get();
    if (r === undefined) return { state: "signed-out" };
    const now = opts.now();
    if (now >= r.expiresAt) {
      await opts.pending.clear();
      return { state: "expired" };
    }
    return now - r.lastPollAt < r.intervalSec * 1000 ? pendingView(r) : poll(r);
  }

  // Concurrent checks (two options tabs) would both pass the interval test before either stamps it and redeem the same request twice.
  let checking: Promise<SignInView> | undefined;

  return {
    start() {
      starting ??= startOnce().finally(() => {
        starting = undefined;
      });
      return starting;
    },

    check() {
      checking ??= checkOnce().finally(() => {
        checking = undefined;
      });
      return checking;
    },

    session: () => client.request("GET", "/auth/device/session"),

    async signOut(revoke) {
      // Pending first: a poll that lands its token between the two steps then finds no record and drops the session itself.
      // One retry: a record that survives could later be redeemed and sign the user back in.
      try {
        await opts.pending.clear().catch(() => opts.pending.clear());
      } finally {
        if (revoke) await client.signOut();
        else await opts.tokenStore.clear();
      }
    },
  };
}
