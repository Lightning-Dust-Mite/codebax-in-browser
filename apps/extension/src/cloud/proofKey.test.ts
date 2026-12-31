import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import {
  assertNoForbiddenHeaders,
  base64urlEncode,
  canonicalProofString,
  clockOffset,
  exportPublicKey,
  getOrCreateProofKey,
  idbProofKeyStore,
  offsetFromTimeHeader,
  type ProofKeyPair,
  type ProofKeyStore,
  signProof,
} from "./proofKey";

const HEADER = /^v1\.\d{10}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{86}$/;
const TOKEN = "cbxs_AbC123-_xyz";
const fromB64u = (s: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(s, "base64url"));
const sha = async (s: string): Promise<string> =>
  base64urlEncode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
let counter = 0;
/** A jti source that never collides across tests in this file (the per-process guard is module state). */
const fresh = (): ((n: number) => Uint8Array) => {
  const id = ++counter;
  return () => new Uint8Array(16).fill(0).map((_, i) => (i === 0 ? id & 255 : i === 1 ? id >> 8 : 0xa0 + i));
};
const newPair = async (): Promise<ProofKeyPair> =>
  (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])) as CryptoKeyPair;

/** The independent verifier: re-imports the exported raw public key and checks the signature over the expected canonical bytes. */
async function verifies(pair: ProofKeyPair, header: string, canonical: string): Promise<boolean> {
  const pub = await crypto.subtle.importKey(
    "raw",
    fromB64u(await exportPublicKey(pair)),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const sig = fromB64u(header.split(".")[3] ?? "");
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, sig, new TextEncoder().encode(canonical));
}
const parts = (h: string) => {
  const [, ts = "", jti = "", sig = ""] = h.split(".");
  return { ts, jti, sig };
};

describe("proof header", () => {
  it("matches the v1 format exactly and verifies for a GET with empty token and body hashes", async () => {
    const pair = await newPair();
    const h = await signProof({
      pair,
      method: "GET",
      target: "/auth/device/session?x=1",
      nowSec: 1_700_000_000,
      offsetSec: 5,
      randomBytes: fresh(),
    });
    expect(h).toMatch(HEADER);
    const { ts, jti } = parts(h);
    expect(ts).toBe("1700000005");
    const canonical = `cbx-proof-v1\nGET\n/auth/device/session?x=1\n${ts}\n${jti}\n\n`;
    expect(await verifies(pair, h, canonical)).toBe(true);
  });

  it("verifies the poll: no token hash, body hash of the exact body", async () => {
    const pair = await newPair();
    const body = '{"deviceCode":"d"}';
    const h = await signProof({
      pair,
      method: "POST",
      target: "/auth/device/token",
      body,
      nowSec: 1_700_000_000,
      offsetSec: 0,
      randomBytes: fresh(),
    });
    const { ts, jti } = parts(h);
    expect(await verifies(pair, h, `cbx-proof-v1\nPOST\n/auth/device/token\n${ts}\n${jti}\n\n${await sha(body)}`)).toBe(
      true,
    );
  });

  it("verifies a bearer GET with the token hash, and a revoke with body {}", async () => {
    const pair = await newPair();
    const get = await signProof({
      pair,
      method: "GET",
      target: "/w/ws/repos/r/query?q=a",
      token: TOKEN,
      nowSec: 1_700_000_000,
      offsetSec: 0,
      randomBytes: fresh(),
    });
    let p = parts(get);
    expect(
      await verifies(pair, get, `cbx-proof-v1\nGET\n/w/ws/repos/r/query?q=a\n${p.ts}\n${p.jti}\n${await sha(TOKEN)}\n`),
    ).toBe(true);
    const revoke = await signProof({
      pair,
      method: "POST",
      target: "/auth/device/revoke",
      token: TOKEN,
      body: new TextEncoder().encode("{}"),
      nowSec: 1_700_000_000,
      offsetSec: 0,
      randomBytes: fresh(),
    });
    p = parts(revoke);
    expect(
      await verifies(
        pair,
        revoke,
        `cbx-proof-v1\nPOST\n/auth/device/revoke\n${p.ts}\n${p.jti}\n${await sha(TOKEN)}\n${await sha("{}")}`,
      ),
    ).toBe(true);
  });

  it("FAILING CONTROL: any change to method, target, ts, jti, token or body makes verification fail", async () => {
    const pair = await newPair();
    const body = "{}";
    const h = await signProof({
      pair,
      method: "POST",
      target: "/auth/device/revoke",
      token: TOKEN,
      body,
      nowSec: 1_700_000_000,
      offsetSec: 0,
      randomBytes: fresh(),
    });
    const { ts, jti } = parts(h);
    const th = await sha(TOKEN);
    const bh = await sha(body);
    const good = { method: "POST", target: "/auth/device/revoke", ts, jti, tokenHash: th, bodyHash: bh };
    expect(await verifies(pair, h, canonicalProofString(good))).toBe(true); // the control itself passes
    const wrongJti = base64urlEncode(new Uint8Array(16).fill(7));
    const changes = [
      { method: "GET" },
      { target: "/auth/device/revoke?a=1" },
      { ts: String(Number(ts) + 1) },
      { jti: wrongJti },
      { tokenHash: await sha("cbxs_other") },
      { bodyHash: await sha('{"a":1}') },
    ];
    for (const c of changes)
      expect(await verifies(pair, h, canonicalProofString({ ...good, ...c })), JSON.stringify(c)).toBe(false);
  });

  it("builds the canonical string byte for byte (fixed vector)", () => {
    expect(
      canonicalProofString({
        method: "GET",
        target: "/a?b=c",
        ts: "1700000000",
        jti: "AAAAAAAAAAAAAAAAAAAAAA",
        tokenHash: "",
        bodyHash: "",
      }),
    ).toBe("cbx-proof-v1\nGET\n/a?b=c\n1700000000\nAAAAAAAAAAAAAAAAAAAAAA\n\n");
    expect(
      canonicalProofString({
        method: "POST",
        target: "/p",
        ts: "1700000001",
        jti: "BBBBBBBBBBBBBBBBBBBBBB",
        tokenHash: "T",
        bodyHash: "B",
      }),
    ).toBe("cbx-proof-v1\nPOST\n/p\n1700000001\nBBBBBBBBBBBBBBBBBBBBBB\nT\nB");
  });

  it("never repeats a jti over 1000 signs, signing the same request twice gives two jti values, and a forced reuse throws", async () => {
    const pair = await newPair();
    const jtis = new Set<string>();
    for (let i = 0; i < 1000; i++)
      jtis.add(
        parts(
          await signProof({ pair, method: "GET", target: "/auth/device/session", nowSec: 1_700_000_000, offsetSec: 0 }),
        ).jti,
      );
    expect(jtis.size).toBe(1000);
    const a = await signProof({
      pair,
      method: "GET",
      target: "/auth/device/session",
      token: TOKEN,
      nowSec: 1_700_000_000,
      offsetSec: 0,
    });
    const b = await signProof({
      pair,
      method: "GET",
      target: "/auth/device/session",
      token: TOKEN,
      nowSec: 1_700_000_000,
      offsetSec: 0,
    });
    expect(parts(a).jti).not.toBe(parts(b).jti);
    const same = (): Uint8Array => new Uint8Array(16).fill(0xee);
    await signProof({ pair, method: "GET", target: "/x", nowSec: 1_700_000_000, offsetSec: 0, randomBytes: same });
    await expect(
      signProof({ pair, method: "GET", target: "/x", nowSec: 1_700_000_000, offsetSec: 0, randomBytes: same }),
    ).rejects.toThrow(/reused/);
  });

  it("refuses what the contract forbids, without signing", async () => {
    const pair = await newPair();
    const base = { pair, method: "GET", target: "/ok", nowSec: 1_700_000_000, offsetSec: 0 };
    const ok = await signProof({ ...base, randomBytes: fresh() });
    expect(ok).toMatch(HEADER); // control: the base arguments are valid
    const bad: [string, Partial<Parameters<typeof signProof>[0]>][] = [
      ["lower-case method", { method: "get" }],
      ["absolute URL target", { target: "https://example.invalid/ok" }],
      ["scheme-relative target", { target: "//example.invalid/ok" }],
      ["target without a leading slash", { target: "ok" }],
      ["token in the query", { target: "/ok?t=cbxs_abc" }],
      ["token in the path", { target: "/cbxs_abc" }],
      ["proof in the query", { target: "/ok?p=v1.1700000000.x.y" }],
      ["bad token shape", { token: "Bearer x" }],
      ["token without the prefix", { token: "abc" }],
      ["empty body", { body: "" }],
      ["short timestamp", { nowSec: 99_999_999, offsetSec: 0 }],
      ["fractional clock", { nowSec: 1_700_000_000.5 }],
    ];
    for (const [name, change] of bad)
      await expect(signProof({ ...base, ...change, randomBytes: fresh() }), name).rejects.toThrow();
  });
});

describe("public key and private key", () => {
  it("exports 65-byte raw point as 87 base64url characters that re-imports as a valid P-256 public key", async () => {
    const pair = await newPair();
    const pub = await exportPublicKey(pair);
    expect(pub).toMatch(/^[A-Za-z0-9_-]{87}$/);
    const raw = fromB64u(pub);
    expect(raw.length).toBe(65);
    expect(raw[0]).toBe(0x04);
    const key = await crypto.subtle.importKey("raw", raw, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
    expect(key.type).toBe("public");
    expect(pub).not.toMatch(/=|\+|\//);
  });

  it("the private key is non-extractable and the public key is extractable", async () => {
    const pair = await newPair();
    expect(pair.privateKey.extractable).toBe(false);
    expect(pair.publicKey.extractable).toBe(true);
    await expect(crypto.subtle.exportKey("jwk", pair.privateKey)).rejects.toThrow();
  });
});

describe("get-or-create", () => {
  /** An in-memory store whose get and add yield, so two callers interleave the way two contexts would. */
  function memoryStore(): ProofKeyStore & { adds: number } {
    let stored: ProofKeyPair | undefined;
    const s = {
      adds: 0,
      async get() {
        await Promise.resolve();
        return stored;
      },
      async add(pair: ProofKeyPair) {
        await Promise.resolve();
        s.adds++;
        if (stored !== undefined) return false;
        stored = pair;
        return true;
      },
    };
    return s;
  }

  it("two concurrent calls converge on one key and the loser's candidate is discarded", async () => {
    const store = memoryStore();
    const [a, b] = await Promise.all([getOrCreateProofKey(store), getOrCreateProofKey(store)]);
    expect(store.adds).toBe(2);
    expect(await exportPublicKey(a)).toBe(await exportPublicKey(b));
    expect(await exportPublicKey(await getOrCreateProofKey(store))).toBe(await exportPublicKey(a));
  });

  it("FAILING CONTROL: a store that never refuses lets two calls end with two different keys", async () => {
    let stored: ProofKeyPair | undefined;
    const overwriting: ProofKeyStore = {
      get: async () => stored,
      add: async (p) => {
        stored = p;
        return true;
      },
    };
    const [a, b] = await Promise.all([getOrCreateProofKey(overwriting), getOrCreateProofKey(overwriting)]);
    expect(await exportPublicKey(a)).not.toBe(await exportPublicKey(b));
  });

  it("the IndexedDB store keeps one non-extractable key across connections and concurrent contexts", async () => {
    const factory = new IDBFactory();
    const [a, b] = await Promise.all([
      getOrCreateProofKey(idbProofKeyStore(factory)),
      getOrCreateProofKey(idbProofKeyStore(factory)),
    ]);
    const later = await getOrCreateProofKey(idbProofKeyStore(factory));
    expect(await exportPublicKey(a)).toBe(await exportPublicKey(b));
    expect(await exportPublicKey(later)).toBe(await exportPublicKey(a));
    expect(later.privateKey.extractable).toBe(false);
    expect((await factory.databases()).map((d) => d.name)).toEqual(["cbx-proof"]);
    const h = await signProof({
      pair: later,
      method: "GET",
      target: "/ok",
      nowSec: 1_700_000_000,
      offsetSec: 0,
      randomBytes: fresh(),
    });
    expect(
      await verifies(
        a,
        h,
        canonicalProofString({
          method: "GET",
          target: "/ok",
          ts: parts(h).ts,
          jti: parts(h).jti,
          tokenHash: "",
          bodyHash: "",
        }),
      ),
    ).toBe(true);
  });
});

describe("clock offset", () => {
  it("computes positive and negative offsets and keeps ts at 10 digits", async () => {
    expect(clockOffset(1_700_000_030, 1_700_000_000)).toBe(30);
    expect(clockOffset(1_700_000_000, 1_700_000_090)).toBe(-90);
    const pair = await newPair();
    const h = await signProof({
      pair,
      method: "GET",
      target: "/ok",
      nowSec: 1_700_000_090,
      offsetSec: -90,
      randomBytes: fresh(),
    });
    expect(parts(h).ts).toBe("1700000000");
    expect(() => clockOffset(1.5, 1)).toThrow();
  });

  it("offsetFromTimeHeader accepts exactly ten decimal digits and rejects everything else", () => {
    expect(offsetFromTimeHeader("1700000030", 1_700_000_000)).toBe(30);
    expect(offsetFromTimeHeader("1700000000", 1_700_000_090)).toBe(-90);
    for (const bad of [
      "",
      " 1700000000",
      "+170000000",
      "1e9",
      "0123456789 ",
      "1700000000 ",
      "123456789",
      "17000000000",
      "-170000000",
      "0123456789",
      "1700000000\n",
      "17000000.0",
      null,
      undefined,
    ])
      expect(offsetFromTimeHeader(bad as string, 1_700_000_000), JSON.stringify(bad)).toBeNull();
  });
});

describe("forbidden headers", () => {
  it("passes ordinary headers in every accepted shape", () => {
    expect(() => assertNoForbiddenHeaders({ "X-Cbx-Proof": "v1.x", Accept: "application/json" })).not.toThrow();
    expect(() => assertNoForbiddenHeaders(new Headers({ "Content-Type": "application/json" }))).not.toThrow();
    expect(() => assertNoForbiddenHeaders([["accept", "*/*"]])).not.toThrow();
  });

  it("rejects forwarding headers, cookies and private key material", () => {
    const dash = "-".repeat(5);
    const pem = `${dash}BEGIN EC PRIVATE KEY${dash}`;
    for (const h of [
      { "X-Forwarded-For": "1.2.3.4" },
      { Forwarded: "for=1.2.3.4" },
      { "x-real-ip": "1.2.3.4" },
      { Cookie: "a=b" },
      { "X-Debug": pem },
      { "X-Debug": '{"kty":"EC","d":"abc"}' },
      { "X-Private-Key": "abc" },
    ])
      expect(() => assertNoForbiddenHeaders(h), JSON.stringify(h)).toThrow();
    expect(() => assertNoForbiddenHeaders(new Headers({ Cookie: "a=b" }))).toThrow();
    expect(() => assertNoForbiddenHeaders([["x-forwarded-for", "1"]])).toThrow();
  });
});
