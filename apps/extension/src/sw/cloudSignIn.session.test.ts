// MOCK tests: the cloudSession message behind the real handler, the real sign-in core and an in-process fake of GET /auth/device/session.
import { describe, expect, it } from "vitest";
import { memoryTokenStore } from "../cloud/cloudClient";
import { createDeviceSignIn, memoryPendingStore } from "../cloud/deviceSignIn";
import type { ProofKeyPair, ProofKeyStore } from "../cloud/proofKey";
import { parseCloudReply } from "../options/cloudWire";
import { handleCloudSignIn } from "./cloudSignIn";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const OPTIONS = `chrome-extension://${ID}/options.html`;
const SENDER = { id: ID, url: OPTIONS, frameId: 0 };
const BASE = "https://api.example.test";
const TOKEN = `cbxs_${"A".repeat(43)}`;
const SESSION = { kind: "cloudSession", v: 1 };
const GOOD = { userId: "u1", expiresAtSec: 1_800_086_400, workspaces: [{ id: "ws_1", kind: "personal" }] };

type Seen = { method: string; path: string; auth: string | null; proof: string | null };

function setup(answer: (n: number) => Response | Error, opts: { enabled?: boolean } = {}) {
  const seen: Seen[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    seen.push({
      method: init?.method ?? "GET",
      path: new URL(String(input)).pathname,
      auth: h.get("Authorization"),
      proof: h.get("X-Cbx-Proof"),
    });
    const r = answer(seen.length);
    if (r instanceof Error) throw r;
    return r;
  }) as typeof fetch;
  let pair: ProofKeyPair | undefined;
  const keyStore: ProofKeyStore = {
    get: async () => pair,
    add: async (p) => {
      if (pair !== undefined) return false;
      pair = p;
      return true;
    },
  };
  const tokenStore = memoryTokenStore(TOKEN);
  const state = { enabled: opts.enabled ?? true };
  const deps = {
    runtimeId: ID,
    optionsUrl: OPTIONS,
    enabled: async () => state.enabled,
    signIn: createDeviceSignIn({
      baseUrl: BASE,
      fetch: fetchFn,
      now: () => 1_800_000_000_000,
      tokenStore,
      pending: memoryPendingStore(),
      keyStore,
    }),
  };
  return { deps, seen, tokenStore, state };
}
const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status });

describe("cloudSession: who may ask", () => {
  it.each([
    ["a content script on a web page", { ...SENDER, url: "https://github.com/a/b", tab: { id: 1 } }],
    ["another extension", { ...SENDER, id: "otherextensionidotherextensionid" }],
    ["a subframe", { ...SENDER, frameId: 1 }],
  ])("answers forbidden to %s, with no request", async (_n, sender) => {
    const s = setup(() => json(200, GOOD));
    expect(await handleCloudSignIn(s.deps, SESSION, sender)).toEqual({ ok: false, reason: "forbidden" });
    expect(s.seen).toEqual([]);
  });

  it("answers bad-request to a cloudSession with an extra key", async () => {
    const s = setup(() => json(200, GOOD));
    expect(await handleCloudSignIn(s.deps, { ...SESSION, token: "x" }, SENDER)).toEqual({
      ok: false,
      reason: "bad-request",
    });
    expect(s.seen).toEqual([]);
  });
});

describe("cloudSession: Cloud off", () => {
  it("answers off with no request", async () => {
    const s = setup(() => json(200, GOOD), { enabled: false });
    expect(await handleCloudSignIn(s.deps, SESSION, SENDER)).toEqual({ ok: true, v: 1, state: "off" });
    expect(s.seen).toEqual([]);
  });
});

describe("cloudSession: the lookup", () => {
  it("sends one bearer GET with a proof and answers the strict session shape, without the user id or token", async () => {
    const s = setup(() => json(200, GOOD));
    const reply = await handleCloudSignIn(s.deps, SESSION, SENDER);
    expect(reply).toEqual({
      ok: true,
      v: 1,
      state: "session",
      expiresAtSec: 1_800_086_400,
      workspaces: [{ id: "ws_1", kind: "personal" }],
    });
    expect(s.seen).toHaveLength(1);
    expect(s.seen[0]).toMatchObject({ method: "GET", path: "/auth/device/session", auth: `Bearer ${TOKEN}` });
    expect(s.seen[0]?.proof).toBeTruthy();
    expect(JSON.stringify(reply)).not.toMatch(/cbxs_|u1|proof/i);
    expect(parseCloudReply(reply)).toEqual(reply);
  });

  it("answers signed-out with no request when nothing is stored", async () => {
    const s = setup(() => json(200, GOOD));
    await s.tokenStore.clear();
    expect(await handleCloudSignIn(s.deps, SESSION, SENDER)).toEqual({ ok: true, v: 1, state: "signed-out" });
    expect(s.seen).toEqual([]);
  });

  it("answers signed-out on a 401 (after the client's one retry), clears the token and makes no third request", async () => {
    const s = setup(() => json(401, { error: "unauthorized" }));
    expect(await handleCloudSignIn(s.deps, SESSION, SENDER)).toEqual({ ok: true, v: 1, state: "signed-out" });
    expect(s.seen).toHaveLength(2);
    expect(await s.tokenStore.get()).toBeUndefined();
    expect(await handleCloudSignIn(s.deps, SESSION, SENDER)).toEqual({ ok: true, v: 1, state: "signed-out" });
    expect(s.seen).toHaveLength(2);
  });

  it("keeps the token on a network error and answers error", async () => {
    const s = setup(() => new Error("offline"));
    expect(await handleCloudSignIn(s.deps, SESSION, SENDER)).toEqual({ ok: true, v: 1, state: "error" });
    expect(await s.tokenStore.get()).toBe(TOKEN);
  });

  it("answers try-later on 503 and error on 500, keeping the token", async () => {
    expect(await handleCloudSignIn(setup(() => json(503, {})).deps, SESSION, SENDER)).toEqual({
      ok: true,
      v: 1,
      state: "try-later",
    });
    const s = setup(() => json(500, {}));
    expect(await handleCloudSignIn(s.deps, SESSION, SENDER)).toEqual({ ok: true, v: 1, state: "error" });
    expect(await s.tokenStore.get()).toBe(TOKEN);
  });

  it.each([
    ["an extra key", { ...GOOD, extra: 1 }],
    ["a fractional expiry", { ...GOOD, expiresAtSec: 1.5 }],
    [
      "too many workspaces",
      { ...GOOD, workspaces: Array.from({ length: 21 }, (_, i) => ({ id: `w${i}`, kind: "team" })) },
    ],
    ["a hostile id", { ...GOOD, workspaces: [{ id: "<script>", kind: "team" }] }],
    ["not an object", "ok"],
  ])("answers error, not the body, to a reply with %s", async (_n, body) => {
    const s = setup(() => json(200, body));
    expect(await handleCloudSignIn(s.deps, SESSION, SENDER)).toEqual({ ok: true, v: 1, state: "error" });
    expect(await s.tokenStore.get()).toBe(TOKEN);
  });

  it("answers error, not a rejection, when the core throws", async () => {
    const s = setup(() => json(200, GOOD));
    s.deps.signIn = { ...s.deps.signIn, session: () => Promise.reject(new Error("boom")) };
    expect(await handleCloudSignIn(s.deps, SESSION, SENDER)).toEqual({ ok: true, v: 1, state: "error" });
  });
});
