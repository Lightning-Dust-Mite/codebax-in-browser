// MOCK tests: an in-process fake server stands in for the SaaS (it is NOT the real server; REAL verification is a separate, later step).
// The fake verifies the proof exactly as the ADR 0014 section 2d contract states it.
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { createCloudClient, idbTokenStore, memoryTokenStore, type TokenStore } from "./cloudClient";
import { base64urlEncode, type ProofKeyPair, type ProofKeyStore } from "./proofKey";

const TOKEN = `cbxs_${"A".repeat(43)}`;
const BASE = "https://api.example.test";
const SERVER_NOW = 1_800_000_000; // server unix seconds at local time 0 offset
const WINDOW_SEC = 30;
const sha = async (b: Uint8Array | string): Promise<string> =>
  base64urlEncode(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", typeof b === "string" ? new TextEncoder().encode(b) : Uint8Array.from(b)),
    ),
  );

interface Seen {
  method: string;
  target: string;
  url: string;
  headers: Headers;
  body: string | undefined;
  credentials: RequestCredentials | undefined;
}

/** In-process fake of the server side of the contract. `skewSec` = server clock minus the client's local clock. */
function fakeServer(initialSkewSec = 0) {
  const seen: Seen[] = [];
  const usedJti = new Set<string>();
  const state = {
    publicKey: undefined as CryptoKey | undefined,
    forceStatus: undefined as number | undefined,
    validTokens: new Set<string>([TOKEN]),
    rejections: [] as string[],
    revokes: 0,
    skewSec: initialSkewSec,
  };
  const serverNow = (localMs: number): number => Math.floor(localMs / 1000) + state.skewSec;
  let localMs = SERVER_NOW * 1000 - initialSkewSec * 1000;
  const setLocal = (ms: number) => {
    localMs = ms;
  };

  async function proofOk(s: Seen, bearer: string | undefined): Promise<string | null> {
    const header = s.headers.get("X-Cbx-Proof");
    if (header === null) return "missing proof";
    const m = /^v1\.(\d{10})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{86})$/.exec(header);
    if (m === null || state.publicKey === undefined) return "malformed proof or unknown key";
    const [, ts = "", jti = "", sig = ""] = m;
    if (Math.abs(Number(ts) - serverNow(localMs)) > WINDOW_SEC) return "ts outside window";
    if (usedJti.has(jti)) return "jti replayed";
    const canonical = [
      "cbx-proof-v1",
      s.method,
      s.target,
      ts,
      jti,
      bearer === undefined ? "" : await sha(bearer),
      s.body === undefined ? "" : await sha(s.body),
    ].join("\n");
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      state.publicKey,
      new Uint8Array(Buffer.from(sig, "base64url")),
      new TextEncoder().encode(canonical),
    );
    if (!ok) return "bad signature";
    usedJti.add(jti);
    return null;
  }

  const fetchFn = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const s: Seen = {
      method: init?.method ?? "GET",
      target: url.pathname + url.search,
      url: String(input),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : undefined,
      credentials: init?.credentials,
    };
    seen.push(s);
    const time = { "X-Cbx-Time": String(serverNow(localMs)) };
    const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { ...time, ...extra, "Content-Type": "application/json" },
      });

    if (s.target === "/auth/device/start") {
      const b = JSON.parse(s.body ?? "{}") as { publicKey: string };
      state.publicKey = await crypto.subtle.importKey(
        "raw",
        new Uint8Array(Buffer.from(b.publicKey, "base64url")),
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"],
      );
      return json(200, { deviceCode: "dev-code", serverTimeSec: serverNow(localMs) });
    }
    const auth = s.headers.get("Authorization");
    const bearer = auth?.startsWith("Bearer ") ? auth.slice(7) : undefined;
    if (state.forceStatus === 414) return new Response("URI too long", { status: 414, headers: time });
    if (state.forceStatus !== undefined) {
      return json(state.forceStatus, {}, state.forceStatus === 429 ? { "Retry-After": "7" } : {});
    }
    const isPoll = s.target === "/auth/device/token";
    if (!isPoll && (bearer === undefined || !state.validTokens.has(bearer))) return json(401, {});
    const why = await proofOk(s, bearer);
    if (why !== null) {
      state.rejections.push(why);
      return json(401, {});
    }
    if (isPoll) return json(200, { status: "approved", sessionToken: TOKEN });
    if (s.target === "/auth/device/revoke") {
      state.revokes++;
      return json(200, {});
    }
    return json(200, { hello: "world" });
  }) as typeof fetch;

  return { seen, state, fetchFn, setLocal, now: () => localMs };
}

function memoryKeyStore(): ProofKeyStore & { readonly stored: () => ProofKeyPair | undefined } {
  let pair: ProofKeyPair | undefined;
  return {
    get: async () => pair,
    add: async (p) => {
      if (pair !== undefined) return false;
      pair = p;
      return true;
    },
    stored: () => pair,
  };
}

function setup(opts: { skewSec?: number; token?: string } = {}) {
  const server = fakeServer(opts.skewSec ?? 0);
  const keyStore = memoryKeyStore();
  const tokenStore = memoryTokenStore(opts.token);
  const client = createCloudClient({ baseUrl: BASE, fetch: server.fetchFn, now: server.now, tokenStore, keyStore });
  return { server, keyStore, tokenStore, client };
}

describe("device start", () => {
  it("sends an 87-char publicKey, no proof header, and syncs the clock from serverTimeSec", async () => {
    const { server, client } = setup({ skewSec: 3600 });
    const r = await client.startDeviceLogin("chal", "Chrome on Mac");
    expect(r.kind).toBe("ok");
    const req = server.seen[0];
    expect(req?.headers.get("X-Cbx-Proof")).toBeNull();
    const body = JSON.parse(req?.body ?? "{}") as { challenge: string; clientLabel: string; publicKey: string };
    expect(body.publicKey).toHaveLength(87);
    expect(body).toMatchObject({ challenge: "chal", clientLabel: "Chrome on Mac" });
    // The skewed clock only works afterwards because start synced the offset: the poll is accepted first try.
    expect((await client.pollDeviceToken("dev-code", "v".repeat(43))).kind).toBe("ok");
    expect(server.seen).toHaveLength(2);
  });
});

describe("poll and bearer requests", () => {
  it("poll is signed with no token hash and stores the returned token", async () => {
    const { server, client, tokenStore } = setup();
    await client.startDeviceLogin("c", "l");
    const r = await client.pollDeviceToken("dev-code", "v".repeat(43));
    expect(r.kind).toBe("ok");
    expect(server.state.rejections).toEqual([]);
    const poll = server.seen[1];
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(JSON.parse(poll?.body ?? "{}")).toEqual({ deviceCode: "dev-code", verifier: "v".repeat(43) });
    expect(poll?.headers.get("X-Cbx-Proof")).toMatch(/^v1\./);
    expect(poll?.headers.get("Authorization")).toBeNull();
    expect(await tokenStore.get()).toBe(TOKEN);
  });

  it("bearer GET carries Authorization and a valid proof, credentials omit", async () => {
    const { server, client } = setup({ token: TOKEN });
    await client.startDeviceLogin("c", "l");
    const r = await client.request("GET", "/w/ws/repos/r/query?q=abc");
    expect(r).toMatchObject({ kind: "ok", body: { hello: "world" } });
    const req = server.seen[1];
    expect(req?.headers.get("Authorization")).toBe(`Bearer ${TOKEN}`);
    expect(req?.credentials).toBe("omit");
    expect(server.state.rejections).toEqual([]);
  });

  it("with no stored token a bearer request is signed-out and sends nothing", async () => {
    const { server, client } = setup();
    expect(await client.request("GET", "/x")).toEqual({ kind: "signed-out" });
    expect(server.seen).toHaveLength(0);
  });

  it("never sends forwarding headers, cookies, or the token/proof in a URL", async () => {
    const { server, client } = setup({ token: TOKEN });
    await client.startDeviceLogin("c", "l");
    await client.pollDeviceToken("dev-code", "v".repeat(43));
    await client.request("GET", "/w/ws/query?q=1");
    await client.request("POST", "/w/ws/thing", { a: 1 });
    await client.signOut();
    for (const s of server.seen) {
      for (const h of ["x-forwarded-for", "forwarded", "x-real-ip", "cookie"]) expect(s.headers.has(h), h).toBe(false);
      expect(s.url).not.toContain("cbxs_");
      expect(s.url).not.toMatch(/v1\.\d{10}\./);
      expect(s.credentials).toBe("omit");
    }
  });

  it("refuses a target longer than 8192 characters before any request", async () => {
    const { server, client } = setup({ token: TOKEN });
    await client.startDeviceLogin("c", "l");
    server.seen.length = 0;
    await expect(client.request("GET", `/q?${"a".repeat(8192)}`)).rejects.toThrow(/8192/);
    expect(server.seen).toHaveLength(0);
    await expect(client.request("GET", `/${"a".repeat(8191)}`)).resolves.toMatchObject({ kind: "ok" });
  });
});

describe("request target", () => {
  it("refuses a target that could leave the configured origin, before any request", async () => {
    const { server, client } = setup({ token: TOKEN });
    await client.startDeviceLogin("c", "l");
    server.seen.length = 0;
    for (const bad of [
      "@evil.example/x",
      ".evil.example/x",
      "//evil.example/x",
      "https://evil.example/x",
      "/a#b",
      "/a b",
      "/a\\b",
      "",
    ]) {
      await expect(client.request("GET", bad)).rejects.toThrow(/single \//);
    }
    expect(server.seen).toHaveLength(0);
  });
});

describe("401 handling", () => {
  it("one 401 resyncs from X-Cbx-Time and the retry (fresh jti, fresh ts) succeeds", async () => {
    const { server, client } = setup({ token: TOKEN });
    await client.startDeviceLogin("c", "l");
    server.state.skewSec = 3600; // the server clock jumps an hour ahead: the first proof is outside the window
    server.seen.length = 0;
    const r = await client.request("GET", "/w/ws/query?q=1");
    expect(r.kind).toBe("ok");
    expect(server.seen).toHaveLength(2);
    expect(server.state.rejections).toEqual(["ts outside window"]);
    const [a, b] = server.seen.map((s) => s.headers.get("X-Cbx-Proof")?.split(".") ?? []);
    expect(a?.[2]).not.toBe(b?.[2]); // jti
    expect(Math.abs(Number(b?.[1]) - (SERVER_NOW + 3600))).toBeLessThanOrEqual(WINDOW_SEC);
  });

  it("a second 401 is signed-out: token dropped, key kept, exactly two requests", async () => {
    const { server, client, tokenStore, keyStore } = setup({ token: TOKEN });
    await client.startDeviceLogin("c", "l");
    server.state.validTokens.clear(); // the server no longer knows the token: every bearer call is 401
    const before = server.seen.length;
    expect(await client.request("GET", "/w/ws/query")).toEqual({ kind: "signed-out" });
    expect(server.seen.length - before).toBe(2);
    expect(await tokenStore.get()).toBeUndefined();
    expect(keyStore.stored()).toBeDefined();
  });
});

describe("try-later", () => {
  it.each([
    [429, 7],
    [503, undefined],
  ])("status %i is try-later after a single request", async (status, retryAfterSec) => {
    const { server, client } = setup({ token: TOKEN });
    await client.startDeviceLogin("c", "l");
    server.state.forceStatus = status;
    const before = server.seen.length;
    expect(await client.request("GET", "/w/ws/query")).toEqual({ kind: "try-later", retryAfterSec });
    expect(server.seen.length - before).toBe(1);
  });
});

describe("HTTP 414 (target over the server limit)", () => {
  it("is an error with the status, one request, no sign-out and the token kept", async () => {
    const { server, client, tokenStore } = setup({ token: TOKEN });
    await client.startDeviceLogin("c", "l");
    server.state.forceStatus = 414;
    const before = server.seen.length;
    expect(await client.request("GET", "/w/ws/query")).toEqual({ kind: "error", status: 414, message: "HTTP 414" });
    expect(server.seen.length - before).toBe(1);
    expect(await tokenStore.get()).toBe(TOKEN);
    expect(server.state.revokes).toBe(0);
  });
});

describe("signOut", () => {
  it("posts a signed revoke with body {} then drops the token", async () => {
    const { server, client, tokenStore } = setup({ token: TOKEN });
    await client.startDeviceLogin("c", "l");
    await client.signOut();
    expect(server.state.revokes).toBe(1);
    expect(server.seen.at(-1)?.body).toBe("{}");
    expect(await tokenStore.get()).toBeUndefined();
  });

  it("drops the token even when the revoke fails", async () => {
    const { server, client, tokenStore } = setup({ token: TOKEN });
    await client.startDeviceLogin("c", "l");
    server.state.forceStatus = 503;
    await client.signOut();
    expect(await tokenStore.get()).toBeUndefined();
  });
});

describe("token store and baseUrl", () => {
  it("idbTokenStore round-trips and clears in its own database", async () => {
    const store: TokenStore = idbTokenStore(new IDBFactory());
    expect(await store.get()).toBeUndefined();
    await store.set(TOKEN);
    expect(await store.get()).toBe(TOKEN);
    await store.clear();
    expect(await store.get()).toBeUndefined();
  });

  it("rejects a baseUrl with a path", () => {
    expect(() =>
      createCloudClient({ baseUrl: `${BASE}/v1`, fetch, now: Date.now, tokenStore: memoryTokenStore() }),
    ).toThrow(/origin/);
  });
});
