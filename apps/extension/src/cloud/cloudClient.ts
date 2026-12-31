// CIB-228 cloud client: the request half of the proof-key wire contract (SaaS ADR 0014 section 2d), built on proofKey.ts.
//   start   POST /auth/device/start   body {challenge, clientLabel, publicKey}; NO proof header; the reply's serverTimeSec sets the clock offset.
//   poll    POST /auth/device/token   carries X-Cbx-Proof, no Authorization.
//   bearer  every other call          carries Authorization: Bearer cbxs_... AND X-Cbx-Proof; credentials are always "omit".
// A 401 on poll or bearer resyncs the offset from the reply's X-Cbx-Time and retries ONCE with a fresh ts and jti; a second 401 is
// signed out (the token is dropped, the key is kept). 429 and 503 are 'try-later' with no retry loop.
//
// Like proofKey.ts this module is NOT imported by any entrypoint (cloudClient.imports.test.ts enforces it): wiring needs the API host
// permission and an options-page change, both founder-held. fetch, the clock and both stores are injected, so nothing here touches the
// network or the page by itself.

import {
  assertNoForbiddenHeaders,
  exportPublicKey,
  getOrCreateProofKey,
  idbProofKeyStore,
  offsetFromTimeHeader,
  type ProofKeyStore,
  signProof,
} from "./proofKey";

const MAX_TARGET_CHARS = 8192;
const TOKEN_DB = "cbx-cloud";
const TOKEN_STORE = "session";
const TOKEN_RECORD = "token";
const TOKEN_PATTERN = /^cbxs_[A-Za-z0-9_-]+$/;

/** Where the session token lives: its own IndexedDB database (chrome.storage would need a permission). */
export interface TokenStore {
  get(): Promise<string | undefined>;
  set(token: string): Promise<void>;
  clear(): Promise<void>;
}

export function memoryTokenStore(initial?: string): TokenStore {
  let token = initial;
  return {
    get: async () => token,
    set: async (t) => {
      token = t;
    },
    clear: async () => {
      token = undefined;
    },
  };
}

export function idbTokenStore(factory: IDBFactory = indexedDB): TokenStore {
  const openDb = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const r = factory.open(TOKEN_DB, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore(TOKEN_STORE);
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error ?? new Error("cloud: indexeddb open failed"));
    });
  const run = async <T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await openDb();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(TOKEN_STORE, mode);
        const req = op(tx.objectStore(TOKEN_STORE));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error ?? new Error("cloud: indexeddb transaction failed"));
        tx.onabort = () => reject(tx.error ?? new Error("cloud: indexeddb transaction aborted"));
      });
    } finally {
      db.close();
    }
  };
  return {
    async get() {
      const v = await run("readonly", (s) => s.get(TOKEN_RECORD));
      return typeof v === "string" ? v : undefined;
    },
    async set(token) {
      await run("readwrite", (s) => s.put(token, TOKEN_RECORD));
    },
    async clear() {
      await run("readwrite", (s) => s.delete(TOKEN_RECORD));
    },
  };
}

/** Expected states are values, not exceptions. `body` is the parsed JSON reply (undefined when the reply is not JSON). */
export type CloudResult =
  | { readonly kind: "ok"; readonly status: number; readonly body: unknown }
  | { readonly kind: "signed-out" }
  | { readonly kind: "try-later"; readonly retryAfterSec?: number | undefined }
  | { readonly kind: "error"; readonly status?: number; readonly message: string };

export interface CloudClientOptions {
  /** Origin only, e.g. `https://api.example.test`; the signed target is the path and query after it. */
  readonly baseUrl: string;
  readonly fetch: typeof fetch;
  /** Unix milliseconds. */
  readonly now: () => number;
  readonly tokenStore: TokenStore;
  readonly keyStore?: ProofKeyStore;
}

export interface CloudClient {
  startDeviceLogin(challenge: string, clientLabel: string): Promise<CloudResult>;
  /** Polls with the device code and the PKCE verifier whose challenge went to start; an `approved` reply carrying a `cbxs_` `sessionToken` stores it. */
  pollDeviceToken(deviceCode: string, verifier: string): Promise<CloudResult>;
  /** A bearer call (body, when given, is JSON). Signed out when no token is stored. */
  request(method: string, target: string, body?: unknown): Promise<CloudResult>;
  /** Best-effort revoke, then the token is dropped whatever the server said. The key is kept. */
  signOut(): Promise<void>;
}

function parseRetryAfter(value: string | null): number | undefined {
  return value !== null && /^\d{1,6}$/.test(value) ? Number(value) : undefined;
}

export function createCloudClient(opts: CloudClientOptions): CloudClient {
  const origin = new URL(opts.baseUrl);
  if (origin.pathname !== "/" || origin.search !== "" || origin.hash !== "")
    throw new Error("cloud: baseUrl must be an origin without path, query or fragment");
  const keyStore = opts.keyStore ?? idbProofKeyStore();
  let offsetSec = 0;
  const nowSec = (): number => Math.floor(opts.now() / 1000);

  async function send(
    method: string,
    target: string,
    body: string | undefined,
    token: string | undefined,
    proof: boolean,
  ) {
    if (target.length > MAX_TARGET_CHARS)
      throw new Error(`cloud: the request target exceeds ${MAX_TARGET_CHARS} characters`);
    // The token and proof go only to the configured origin: a target such as "@evil.com/x" would otherwise change the URL's host.
    if (!/^\/(?!\/)[^\s#\\]*$/.test(target))
      throw new Error("cloud: the request target must be a path and query starting with a single /");
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token !== undefined) headers.Authorization = `Bearer ${token}`;
    if (proof) {
      const pair = await getOrCreateProofKey(keyStore);
      headers["X-Cbx-Proof"] = await signProof({
        pair,
        method,
        target,
        ...(token === undefined ? {} : { token }),
        ...(body === undefined ? {} : { body }),
        nowSec: nowSec(),
        offsetSec,
      });
    }
    assertNoForbiddenHeaders(headers);
    return opts.fetch(`${origin.origin}${target}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      credentials: "omit",
    });
  }

  async function finish(res: Response): Promise<CloudResult> {
    if (res.status === 429 || res.status === 503)
      return { kind: "try-later", retryAfterSec: parseRetryAfter(res.headers.get("Retry-After")) };
    if (!res.ok) return { kind: "error", status: res.status, message: `HTTP ${res.status}` };
    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      parsed = undefined;
    }
    return { kind: "ok", status: res.status, body: parsed };
  }

  /** Signed call with the retry-once-on-401 rule; `token` undefined is the poll. */
  async function signed(method: string, target: string, body: string | undefined, token: string | undefined) {
    try {
      let res = await send(method, target, body, token, true);
      if (res.status === 401) {
        const resync = offsetFromTimeHeader(res.headers.get("X-Cbx-Time"), nowSec());
        if (resync !== null) offsetSec = resync;
        res = await send(method, target, body, token, true);
        if (res.status === 401) {
          if (token !== undefined) await opts.tokenStore.clear();
          return { kind: "signed-out" } as const;
        }
      }
      return await finish(res);
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("cloud: the request target")) throw e;
      return { kind: "error", message: e instanceof Error ? e.message : "request failed" } as const;
    }
  }

  async function request(method: string, target: string, body?: unknown): Promise<CloudResult> {
    const token = await opts.tokenStore.get();
    if (token === undefined) return { kind: "signed-out" };
    return signed(method, target, body === undefined ? undefined : JSON.stringify(body), token);
  }

  return {
    async startDeviceLogin(challenge, clientLabel) {
      const pair = await getOrCreateProofKey(keyStore);
      const body = JSON.stringify({ challenge, clientLabel, publicKey: await exportPublicKey(pair) });
      let result: CloudResult;
      try {
        result = await finish(await send("POST", "/auth/device/start", body, undefined, false));
      } catch (e) {
        return { kind: "error", message: e instanceof Error ? e.message : "request failed" };
      }
      if (result.kind === "ok" && typeof result.body === "object" && result.body !== null) {
        const t = (result.body as { serverTimeSec?: unknown }).serverTimeSec;
        if (typeof t === "number" && Number.isSafeInteger(t)) offsetSec = t - nowSec();
      }
      return result;
    },

    async pollDeviceToken(deviceCode, verifier) {
      const result = await signed("POST", "/auth/device/token", JSON.stringify({ deviceCode, verifier }), undefined);
      if (result.kind === "ok" && typeof result.body === "object" && result.body !== null) {
        const b = result.body as { status?: unknown; sessionToken?: unknown };
        if (b.status === "approved" && typeof b.sessionToken === "string" && TOKEN_PATTERN.test(b.sessionToken))
          await opts.tokenStore.set(b.sessionToken);
        // The token now lives only in the store: a caller that logs the result cannot leak it.
        return { ...result, body: { status: b.status } };
      }
      return result;
    },

    request,

    async signOut() {
      try {
        await request("POST", "/auth/device/revoke", {});
      } finally {
        await opts.tokenStore.clear();
      }
    },
  };
}
