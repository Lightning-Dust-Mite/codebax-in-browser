// CIB-228 "proof key v1": the client half of the wire contract (FOUNDER-20261230-NCC-ARE-01 item 5, Option A). Section numbers below are
// those of the contract as finalised by the RefWing SaaS session.
//   1 Key        one non-extractable ECDSA P-256 key per install, kept in IndexedDB; a lost key is a new install identity (getOrCreateProofKey).
//   2 Start      the public key goes out as base64url of its raw 65-byte point (exportPublicKey); the server clock offset is clockOffset.
//   3 Header     `X-Cbx-Proof: v1.<ts>.<jti>.<sig>` over the canonical string (canonicalProofString, signProof).
//   6 Never send IP-forwarding headers, cookies, private key material, a key or user id, a reused jti, or a proof or token in a URL
//                (signProof refuses the last two; assertNoForbiddenHeaders is for the caller that builds the request).
//   2b Time      every reply to the poll and to every bearer request, a 401 included, carries `X-Cbx-Time: <server unix seconds>`. Rule for the
//                integration (NOT implemented here): on a 401 take offsetFromTimeHeader(that header, localNowSec), retry ONCE with a fresh ts
//                and a fresh jti (a replayed jti is itself a 401); only a second 401 means signed out.
// Sections 4 (which requests carry the header, origin, credentials) and 5 (how to react to 401/429/503) belong to the CIB-228 integration.
//
// This module is NOT imported by any entrypoint, on purpose: it must stay out of the default OSS bundle until the integration, which needs a
// founder-held manifest decision, wires it in (proofKey.imports.test.ts fails the build if an entrypoint or shipped file imports it early).
// It makes no network call, holds no origin, and neither stores nor handles the session token: a token is only an argument to signProof.

const ECDSA_P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const ECDSA_SHA256 = { name: "ECDSA", hash: "SHA-256" } as const;
const DB_NAME = "cbx-proof";
const STORE_NAME = "keys";
const RECORD_KEY = "install";
const PROOF_HEADER_PATTERN = /^v1\.\d{10}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{86}$/;
const TOKEN_PATTERN = /^cbxs_[A-Za-z0-9_-]+$/;

/** The private key is non-extractable; the public key of a generated pair is always extractable. */
export interface ProofKeyPair {
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
}

/**
 * Where the one key lives. `add` stores the pair only if none is stored yet and reports whether it did (false: another context won the
 * race); the IndexedDB implementation does it in a single readwrite transaction so concurrent contexts converge on one key.
 */
export interface ProofKeyStore {
  get(): Promise<ProofKeyPair | undefined>;
  add(pair: ProofKeyPair): Promise<boolean>;
}

// ---- base64url (no padding) and hashing --------------------------------------------------------------------------------------------

export function base64urlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Base64url(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return base64urlEncode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

// ---- section 1: the key ------------------------------------------------------------------------------------------------------------

/**
 * The install's key. Generates a candidate and offers it to the store; if another context stored one first the candidate is discarded and
 * the stored key is used, so the service worker and the options page converge on one key.
 */
export async function getOrCreateProofKey(store: ProofKeyStore): Promise<ProofKeyPair> {
  const existing = await store.get();
  if (existing !== undefined) return existing;
  const candidate = (await crypto.subtle.generateKey(ECDSA_P256, false, ["sign"])) as CryptoKeyPair;
  if (await store.add({ privateKey: candidate.privateKey, publicKey: candidate.publicKey })) return candidate;
  const winner = await store.get();
  if (winner === undefined) throw new Error("proof key: the store refused the key but holds none");
  return winner;
}

/** Thin IndexedDB store in its own database, separate from the shard store (which it never touches). */
export function idbProofKeyStore(factory: IDBFactory = indexedDB): ProofKeyStore {
  const openDb = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const r = factory.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore(STORE_NAME);
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error ?? new Error("proof key: indexeddb open failed"));
    });
  return {
    async get() {
      const db = await openDb();
      try {
        const req = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(RECORD_KEY);
        const value = await new Promise<unknown>((resolve, reject) => {
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error ?? new Error("proof key: indexeddb read failed"));
        });
        return value === undefined ? undefined : (value as ProofKeyPair);
      } finally {
        db.close();
      }
    },
    async add(pair) {
      const db = await openDb();
      try {
        return await new Promise<boolean>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, "readwrite");
          let added = true;
          const req = tx
            .objectStore(STORE_NAME)
            .add({ privateKey: pair.privateKey, publicKey: pair.publicKey }, RECORD_KEY);
          req.onerror = (event) => {
            if (req.error?.name === "ConstraintError") {
              event.preventDefault(); // keep the transaction alive: losing the race is an answer, not a failure
              added = false;
            }
          };
          tx.oncomplete = () => resolve(added);
          tx.onerror = () => {
            if (added) reject(tx.error ?? new Error("proof key: indexeddb write failed")); // else: the ConstraintError handled above bubbling up
          };
          tx.onabort = () => reject(tx.error ?? new Error("proof key: indexeddb write aborted"));
        });
      } finally {
        db.close();
      }
    },
  };
}

/** Section 2: the public key as base64url (no padding) of its raw uncompressed P-256 point, 65 bytes, 87 characters. */
export async function exportPublicKey(pair: ProofKeyPair): Promise<string> {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  if (raw.length !== 65 || raw[0] !== 0x04)
    throw new Error("proof key: the public key is not an uncompressed P-256 point");
  return base64urlEncode(raw);
}

// ---- section 2: server clock -------------------------------------------------------------------------------------------------------

/** Offset to add to the local clock to get server time; may be negative. Both arguments are whole seconds. */
export function clockOffset(serverTimeSec: number, localNowSec: number): number {
  if (!Number.isSafeInteger(serverTimeSec) || !Number.isSafeInteger(localNowSec))
    throw new Error("proof key: clock values must be whole seconds");
  return serverTimeSec - localNowSec;
}

/** Strict parse of `X-Cbx-Time`: exactly ten decimal digits, nothing else (no sign, space, exponent or leading zero). Null otherwise. */
export function offsetFromTimeHeader(headerValue: string | null | undefined, localNowSec: number): number | null {
  if (typeof headerValue !== "string" || !/^[1-9]\d{9}$/.test(headerValue)) return null;
  return clockOffset(Number(headerValue), localNowSec);
}

// ---- section 3: the proof header ---------------------------------------------------------------------------------------------------

export interface ProofInput {
  readonly method: string;
  readonly target: string;
  readonly ts: string;
  readonly jti: string;
  readonly tokenHash: string;
  readonly bodyHash: string;
}

/** The exact string that is signed. No trailing newline: the last field (the body hash) is empty for a GET. */
export function canonicalProofString(p: ProofInput): string {
  return ["cbx-proof-v1", p.method, p.target, p.ts, p.jti, p.tokenHash, p.bodyHash].join("\n");
}

export interface SignProofArgs {
  readonly pair: ProofKeyPair;
  /** Upper case, as sent. */
  readonly method: string;
  /** Path and query exactly as sent (`u.pathname + u.search`); never a URL with scheme or host. */
  readonly target: string;
  /** The ASCII session token (`cbxs_...`); omitted on the poll. */
  readonly token?: string;
  /** The exact bytes sent; omitted for a GET. */
  readonly body?: Uint8Array | string;
  readonly nowSec: number;
  readonly offsetSec: number;
  /** Test seam; defaults to crypto.getRandomValues. */
  readonly randomBytes?: (length: number) => Uint8Array;
}

// Per process (service worker lifetime or page): a jti is never signed twice. A restart loses the set, which is what the server's
// accept-once window covers.
const usedJti = new Set<string>();

function checkTarget(target: string): void {
  if (!target.startsWith("/") || target.startsWith("//") || /[\s#\\]/.test(target))
    throw new Error("proof key: the target must be a path and query without scheme or host");
  const q = target.indexOf("?");
  if (target.includes("cbxs_") || (q >= 0 && target.slice(q).includes("v1.")))
    throw new Error("proof key: a token or proof must never be placed in the target");
}

function bodyBytes(body: Uint8Array | string): Uint8Array<ArrayBuffer> {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : Uint8Array.from(body);
  // An empty body would hash to a value the contract does not define (the empty hash means "no body"); no endpoint sends one.
  if (bytes.length === 0) throw new Error("proof key: an empty body is not signable; omit the body for a GET");
  return bytes;
}

/** Builds the `X-Cbx-Proof` header value. Throws, without signing, on anything the contract forbids. */
export async function signProof(args: SignProofArgs): Promise<string> {
  const { pair, method, target, token, body, nowSec, offsetSec } = args;
  if (!/^[A-Z]+$/.test(method)) throw new Error("proof key: the method must be upper case");
  checkTarget(target);
  if (token !== undefined && !TOKEN_PATTERN.test(token)) throw new Error("proof key: the token is not a cbxs_ token");
  if (!Number.isSafeInteger(nowSec) || !Number.isSafeInteger(offsetSec))
    throw new Error("proof key: clock values must be whole seconds");
  const ts = String(nowSec + offsetSec);
  if (!/^\d{10}$/.test(ts)) throw new Error("proof key: the timestamp must be 10 digits");

  const random = args.randomBytes ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  const rawJti = random(16);
  if (rawJti.length !== 16) throw new Error("proof key: the jti needs 16 random bytes");
  const jti = base64urlEncode(rawJti);
  if (usedJti.has(jti)) throw new Error("proof key: a jti must never be reused");

  const tokenHash = token === undefined ? "" : await sha256Base64url(new TextEncoder().encode(token));
  const bodyHash = body === undefined ? "" : await sha256Base64url(bodyBytes(body));
  usedJti.add(jti);
  const message = new TextEncoder().encode(canonicalProofString({ method, target, ts, jti, tokenHash, bodyHash }));
  const sig = base64urlEncode(new Uint8Array(await crypto.subtle.sign(ECDSA_SHA256, pair.privateKey, message)));
  const header = `v1.${ts}.${jti}.${sig}`;
  if (!PROOF_HEADER_PATTERN.test(header)) throw new Error("proof key: the proof does not match the v1 format");
  return header;
}

// ---- section 6: headers that must never be sent ------------------------------------------------------------------------------------

const FORBIDDEN_HEADER_NAMES = new Set(["x-forwarded-for", "forwarded", "x-real-ip", "cookie"]);
const PRIVATE_KEY_VALUE = /BEGIN [A-Z ]*PRIVATE KEY|"kty"\s*:|"d"\s*:/;

/** Throws when a request's headers carry an IP-forwarding header, a cookie, or anything that looks like private key material. */
export function assertNoForbiddenHeaders(
  headers: Headers | Record<string, string> | Iterable<readonly [string, string]>,
): void {
  const entries: Iterable<readonly [string, string]> =
    headers instanceof Headers
      ? headers.entries()
      : Symbol.iterator in headers
        ? (headers as Iterable<readonly [string, string]>)
        : Object.entries(headers);
  for (const [name, value] of entries) {
    const lower = name.toLowerCase();
    if (FORBIDDEN_HEADER_NAMES.has(lower)) throw new Error(`proof key: the ${lower} header must never be sent`);
    if (lower.includes("private") || PRIVATE_KEY_VALUE.test(value))
      throw new Error(`proof key: the ${lower} header looks like private key material`);
  }
}
