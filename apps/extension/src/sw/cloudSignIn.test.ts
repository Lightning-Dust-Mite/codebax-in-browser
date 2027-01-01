// MOCK tests: the sign-in core runs against an in-process fake of the server's device routes, behind the real message handler.
import { describe, expect, it } from "vitest";
import { memoryTokenStore } from "../cloud/cloudClient";
import { createDeviceSignIn, memoryPendingStore } from "../cloud/deviceSignIn";
import type { ProofKeyPair, ProofKeyStore } from "../cloud/proofKey";
import { parseCloudReply } from "../options/cloudWire";
import { handleCloudSignIn, isCloudMessage } from "./cloudSignIn";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const OPTIONS = `chrome-extension://${ID}/options.html`;
const SENDER = { id: ID, url: OPTIONS, frameId: 0 };
const BASE = "https://api.example.test";
const TOKEN = `cbxs_${"A".repeat(43)}`;
const DEVICE_CODE = "device-code-example-1";
const SIGN_IN = { kind: "cloudSignIn", v: 1 };
const CHECK = { kind: "cloudCheck", v: 1 };
const SIGN_OUT = { kind: "cloudSignOut", v: 1 };

function setup(opts: { enabled?: boolean } = {}) {
  let ms = 1_800_000_000_000;
  let approved = false;
  const targets: string[] = [];
  const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status });
  const fetchFn = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname;
    targets.push(path);
    if (path === "/auth/device/start")
      return json(200, {
        userCode: "ABCD2345",
        deviceCode: DEVICE_CODE,
        verifyUrl: "/auth/device",
        serverTimeSec: Math.floor(ms / 1000),
        expiresInSec: 300,
        intervalSec: 5,
      });
    if (path === "/auth/device/token")
      return json(200, approved ? { status: "approved", sessionToken: TOKEN, userId: "u1" } : { status: "pending" });
    return json(200, {});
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
  const tokenStore = memoryTokenStore();
  const pending = memoryPendingStore();
  const state = { enabled: opts.enabled ?? true };
  const deps = {
    runtimeId: ID,
    optionsUrl: OPTIONS,
    enabled: async () => state.enabled,
    signIn: createDeviceSignIn({ baseUrl: BASE, fetch: fetchFn, now: () => ms, tokenStore, pending, keyStore }),
  };
  return {
    deps,
    state,
    targets,
    tokenStore,
    pending,
    approve: () => (approved = true),
    advance: (sec: number) => (ms += sec * 1000),
  };
}

describe("isCloudMessage", () => {
  it("names the three cloud kinds", () => {
    expect([SIGN_IN, CHECK, SIGN_OUT].map(isCloudMessage)).toEqual([true, true, true]);
  });
});

describe("handleCloudSignIn: who may ask", () => {
  it.each([
    ["a content script on a web page", { ...SENDER, url: "https://github.com/a/b", tab: { id: 1 } }],
    ["another extension", { ...SENDER, id: "otherextensionidotherextensionid" }],
    ["a subframe", { ...SENDER, frameId: 1 }],
    ["no sender url", { id: ID, frameId: 0 }],
  ])("answers forbidden to %s, touching nothing", async (_n, sender) => {
    for (const msg of [SIGN_IN, CHECK, SIGN_OUT]) {
      const s = setup();
      await s.tokenStore.set(TOKEN);
      expect(await handleCloudSignIn(s.deps, msg, sender)).toEqual({ ok: false, reason: "forbidden" });
      expect(s.targets).toEqual([]);
      expect(await s.tokenStore.get()).toBe(TOKEN);
    }
  });

  it("answers forbidden before parsing a malformed message", async () => {
    expect(await handleCloudSignIn(setup().deps, { kind: "cloudSignIn" }, { id: "x" })).toEqual({
      ok: false,
      reason: "forbidden",
    });
  });
});

describe("handleCloudSignIn: malformed requests", () => {
  it.each([
    ["an extra key", { ...SIGN_IN, deviceCode: "x" }],
    ["another version", { kind: "cloudCheck", v: 2 }],
    ["an unknown kind", { kind: "cloudRefresh", v: 1 }],
    ["a string", "cloudSignIn"],
    ["null", null],
  ])("answers bad-request to %s with no request made", async (_n, msg) => {
    const s = setup();
    expect(await handleCloudSignIn(s.deps, msg, SENDER)).toEqual({ ok: false, reason: "bad-request" });
    expect(s.targets).toEqual([]);
  });
});

describe("handleCloudSignIn: Cloud off", () => {
  it.each([SIGN_IN, CHECK])("answers off to %j with no request", async (msg) => {
    const s = setup({ enabled: false });
    expect(await handleCloudSignIn(s.deps, msg, SENDER)).toEqual({ ok: true, v: 1, state: "off" });
    expect(s.targets).toEqual([]);
    expect(await s.pending.get()).toBeUndefined();
  });

  it("treats a failing opt-in read as off", async () => {
    const s = setup();
    s.deps.enabled = async () => {
      throw new Error("idb");
    };
    expect(await handleCloudSignIn(s.deps, SIGN_IN, SENDER)).toEqual({ ok: true, v: 1, state: "off" });
    expect(s.targets).toEqual([]);
  });

  it("signs out anyway: drops the token and the pending request with no request", async () => {
    const s = setup();
    await handleCloudSignIn(s.deps, SIGN_IN, SENDER);
    await s.tokenStore.set(TOKEN);
    s.targets.length = 0;
    s.state.enabled = false;
    expect(await handleCloudSignIn(s.deps, SIGN_OUT, SENDER)).toEqual({ ok: true, v: 1, state: "signed-out" });
    expect(s.targets).toEqual([]);
    expect(await s.tokenStore.get()).toBeUndefined();
    expect(await s.pending.get()).toBeUndefined();
  });
});

describe("handleCloudSignIn: the sign-in flow", () => {
  it("starts, waits inside the interval, then signs in, and no reply ever carries a secret", async () => {
    const s = setup();
    const replies: unknown[] = [];
    const ask = async (msg: unknown) => {
      const r = await handleCloudSignIn(s.deps, msg, SENDER);
      replies.push(r);
      return r;
    };
    expect(await ask(SIGN_IN)).toEqual({
      ok: true,
      v: 1,
      state: "pending",
      userCode: "ABCD2345",
      verifyUrl: `${BASE}/auth/device`,
      expiresAtSec: 1_800_000_300,
    });
    expect(await s.pending.get()).toMatchObject({ deviceCode: DEVICE_CODE });
    s.approve();
    expect(await ask(CHECK)).toMatchObject({ state: "pending" });
    expect(s.targets).toEqual(["/auth/device/start"]);
    s.advance(5);
    expect(await ask(CHECK)).toEqual({ ok: true, v: 1, state: "signed-in" });
    expect(await s.tokenStore.get()).toBe(TOKEN);
    expect(await s.pending.get()).toBeUndefined();
    const text = JSON.stringify(replies);
    expect(text).not.toMatch(/cbxs_|device-code-example|verifier|sessionToken|deviceCode/);
    for (const r of replies) expect(parseCloudReply(r)).toEqual(r);
  });

  it("answers signed-out to a check with nothing pending", async () => {
    expect(await handleCloudSignIn(setup().deps, CHECK, SENDER)).toEqual({ ok: true, v: 1, state: "signed-out" });
  });

  it("signs out when Cloud is on: revokes, then drops the token", async () => {
    const s = setup();
    await s.tokenStore.set(TOKEN);
    expect(await handleCloudSignIn(s.deps, SIGN_OUT, SENDER)).toEqual({ ok: true, v: 1, state: "signed-out" });
    expect(s.targets).toEqual(["/auth/device/revoke"]);
    expect(await s.tokenStore.get()).toBeUndefined();
  });

  it("answers error, not a rejection, when the core throws", async () => {
    const s = setup();
    s.deps.signIn = {
      start: () => Promise.reject(new Error("boom")),
      check: () => Promise.reject(new Error("boom")),
      session: () => Promise.reject(new Error("boom")),
      signOut: () => Promise.reject(new Error("boom")),
    };
    expect(await handleCloudSignIn(s.deps, SIGN_IN, SENDER)).toEqual({ ok: true, v: 1, state: "error" });
  });
});
