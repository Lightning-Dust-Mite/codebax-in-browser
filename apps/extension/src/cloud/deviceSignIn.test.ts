// MOCK tests: an in-process fake server stands in for the SaaS device routes (NOT the real server; REAL verification is a separate, later step).
import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { memoryTokenStore } from "./cloudClient";
import { createDeviceSignIn, idbPendingStore, memoryPendingStore, type SignInView } from "./deviceSignIn";
import type { ProofKeyPair, ProofKeyStore } from "./proofKey";

const BASE = "https://api.example.test";
const TOKEN = `cbxs_${"A".repeat(43)}`;
const DEVICE_CODE = "device-code-example-1";
const START_AT = 1_800_000_000_000;

interface Seen {
  target: string;
  body: Record<string, unknown>;
}

function setup() {
  const seen: Seen[] = [];
  const server = {
    start: { status: 200, body: {} as Record<string, unknown> },
    poll: { status: 200, reply: "pending" as string },
    pollGate: null as Promise<void> | null,
  };
  // Settles when the first token request reaches the fake server, so a test waits on the event rather than on timer turns.
  let tokenRequested = () => {};
  const polled = new Promise<void>((r) => {
    tokenRequested = r;
  });
  let ms = START_AT;
  const json = (status: number, v: unknown) =>
    new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({ target: url.pathname, body: init?.body === undefined ? {} : JSON.parse(String(init.body)) });
    if (url.pathname === "/auth/device/start")
      return json(server.start.status, {
        userCode: "ABCD2345",
        deviceCode: DEVICE_CODE,
        verifyUrl: "/auth/device",
        serverTimeSec: Math.floor(ms / 1000),
        expiresInSec: 300,
        intervalSec: 5,
        ...server.start.body,
      });
    if (url.pathname === "/auth/device/token") {
      tokenRequested();
      if (server.pollGate !== null) await server.pollGate;
      return json(
        server.poll.status,
        server.poll.reply === "approved"
          ? { status: "approved", sessionToken: TOKEN, userId: "u1" }
          : { status: server.poll.reply },
      );
    }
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
  const make = () =>
    createDeviceSignIn({ baseUrl: BASE, fetch: fetchFn, now: () => ms, tokenStore, pending, keyStore });
  return {
    seen,
    server,
    polled,
    tokenStore,
    pending,
    make,
    signIn: make(),
    advance: (sec: number) => (ms += sec * 1000),
    at: () => ms,
  };
}

const sha = (s: string): string => createHash("sha256").update(s).digest("base64url");
const calls = (s: { seen: Seen[] }, target: string): number => s.seen.filter((x) => x.target === target).length;
const leaks = (v: unknown): boolean => /cbxs_|device-code-example|verifier/.test(JSON.stringify(v));

describe("start", () => {
  it("sends the SHA-256 of a 43-character verifier and keeps the verifier for the poll", async () => {
    const s = setup();
    await s.signIn.start();
    const sent = s.seen.find((x) => x.target === "/auth/device/start")?.body.challenge;
    const stored = await s.pending.get();
    expect(stored?.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sent).toBe(sha(stored?.verifier ?? ""));
    s.advance(5);
    await s.signIn.check();
    expect(s.seen.find((x) => x.target === "/auth/device/token")?.body).toEqual({
      deviceCode: DEVICE_CODE,
      verifier: stored?.verifier,
    });
  });

  it("stores the pending request and answers with the code and an absolute approval address only", async () => {
    const s = setup();
    const view = await s.signIn.start();
    expect(view).toEqual({
      state: "pending",
      userCode: "ABCD2345",
      verifyUrl: `${BASE}/auth/device`,
      expiresAtSec: Math.floor(s.at() / 1000) + 300,
    });
    expect(leaks(view)).toBe(false);
    expect(await s.pending.get()).toMatchObject({
      deviceCode: DEVICE_CODE,
      intervalSec: 5,
      expiresAt: s.at() + 300_000,
    });
  });

  it("returns the pending request instead of starting another", async () => {
    const s = setup();
    await s.signIn.start();
    expect(await s.signIn.start()).toMatchObject({ state: "pending", userCode: "ABCD2345" });
    expect(calls(s, "/auth/device/start")).toBe(1);
  });

  it("starts anew once the pending request has expired", async () => {
    const s = setup();
    await s.signIn.start();
    s.advance(301);
    await s.signIn.start();
    expect(calls(s, "/auth/device/start")).toBe(2);
  });

  it("makes no request when a token is already stored", async () => {
    const s = setup();
    await s.tokenStore.set(TOKEN);
    expect(await s.signIn.start()).toEqual({ state: "signed-in" });
    expect(s.seen).toHaveLength(0);
  });

  it("maps 429 to try-later and stores nothing", async () => {
    const s = setup();
    s.server.start.status = 429;
    expect(await s.signIn.start()).toEqual({ state: "try-later" });
    expect(await s.pending.get()).toBeUndefined();
  });

  it.each([
    ["a protocol-relative address", "//evil.example.test/x"],
    ["an absolute address", "https://evil.example.test/x"],
    ["a backslash host", "/\\evil.example.test"],
    ["a relative path without a slash", "auth/device"],
    ["whitespace", "/auth device"],
  ])("rejects %s as the approval address and stores nothing", async (_n, verifyUrl) => {
    const s = setup();
    s.server.start.body = { verifyUrl };
    expect(await s.signIn.start()).toEqual({ state: "error" });
    expect(await s.pending.get()).toBeUndefined();
  });

  it.each([
    ["no device code", { deviceCode: undefined }],
    ["a zero interval", { intervalSec: 0 }],
    ["a non-numeric lifetime", { expiresInSec: "300" }],
  ])("answers error for a reply with %s and stores nothing", async (_n, body) => {
    const s = setup();
    s.server.start.body = body;
    expect(await s.signIn.start()).toEqual({ state: "error" });
    expect(await s.pending.get()).toBeUndefined();
  });
});

describe("check", () => {
  it("answers signed-out with no request when nothing is pending", async () => {
    const s = setup();
    expect(await s.signIn.check()).toEqual({ state: "signed-out" });
    expect(s.seen).toHaveLength(0);
  });

  it("makes no request inside the poll interval and polls once after it", async () => {
    const s = setup();
    await s.signIn.start();
    s.advance(4);
    expect(await s.signIn.check()).toMatchObject({ state: "pending", userCode: "ABCD2345" });
    expect(calls(s, "/auth/device/token")).toBe(0);
    s.advance(1);
    expect(await s.signIn.check()).toMatchObject({ state: "pending" });
    expect(calls(s, "/auth/device/token")).toBe(1);
    expect(await s.signIn.check()).toMatchObject({ state: "pending" });
    expect(calls(s, "/auth/device/token")).toBe(1);
  });

  it("continues a request started by an earlier instance: no state lives in memory", async () => {
    const s = setup();
    await s.signIn.start();
    s.advance(5);
    expect(await s.make().check()).toMatchObject({ state: "pending" });
    expect(calls(s, "/auth/device/token")).toBe(1);
  });

  it("stores the token and clears the pending request when approved, and shows neither", async () => {
    const s = setup();
    await s.signIn.start();
    s.advance(5);
    s.server.poll.reply = "approved";
    const view = await s.signIn.check();
    expect(view).toEqual({ state: "signed-in" });
    expect(leaks(view)).toBe(false);
    expect(await s.tokenStore.get()).toBe(TOKEN);
    expect(await s.pending.get()).toBeUndefined();
    expect(await s.signIn.check()).toEqual({ state: "signed-in" });
  });

  it.each(["denied", "expired"] as const)("answers %s and clears the pending request", async (status) => {
    const s = setup();
    await s.signIn.start();
    s.advance(5);
    s.server.poll.reply = status;
    expect(await s.signIn.check()).toEqual({ state: status });
    expect(await s.pending.get()).toBeUndefined();
    expect(await s.tokenStore.get()).toBeUndefined();
    expect(await s.signIn.check()).toEqual({ state: "signed-out" });
  });

  it("keeps the pending request for slow_down and for a busy server", async () => {
    const s = setup();
    await s.signIn.start();
    s.advance(5);
    s.server.poll.reply = "slow_down";
    expect(await s.signIn.check()).toMatchObject({ state: "pending" });
    s.advance(5);
    s.server.poll.status = 503;
    expect(await s.signIn.check()).toEqual({ state: "try-later" });
    expect(await s.pending.get()).toBeDefined();
    expect(await s.tokenStore.get()).toBeUndefined();
  });

  it("answers error for an unknown poll status and keeps the pending request", async () => {
    const s = setup();
    await s.signIn.start();
    s.advance(5);
    s.server.poll.reply = "surprise";
    expect(await s.signIn.check()).toEqual({ state: "error" });
    expect(await s.pending.get()).toBeDefined();
  });

  it("answers expired without a request once the lifetime has passed", async () => {
    const s = setup();
    await s.signIn.start();
    s.advance(300);
    expect(await s.signIn.check()).toEqual({ state: "expired" });
    expect(calls(s, "/auth/device/token")).toBe(0);
    expect(await s.pending.get()).toBeUndefined();
  });
});

describe("signOut", () => {
  it("revokes, then drops the token and the pending request", async () => {
    const s = setup();
    await s.tokenStore.set(TOKEN);
    await s.pending.set({
      deviceCode: "d",
      verifier: "v",
      userCode: "U",
      verifyPath: "/auth/device",
      expiresAt: s.at() + 1000,
      intervalSec: 5,
      lastPollAt: s.at(),
    });
    await s.signIn.signOut(true);
    expect(calls(s, "/auth/device/revoke")).toBe(1);
    expect(await s.tokenStore.get()).toBeUndefined();
    expect(await s.pending.get()).toBeUndefined();
  });

  it("drops both with no request when revoke is off", async () => {
    const s = setup();
    await s.tokenStore.set(TOKEN);
    await s.signIn.start().catch(() => undefined);
    s.seen.length = 0;
    await s.signIn.signOut(false);
    expect(s.seen).toHaveLength(0);
    expect(await s.tokenStore.get()).toBeUndefined();
    expect(await s.pending.get()).toBeUndefined();
  });
});

describe("idbPendingStore", () => {
  const record = {
    deviceCode: "d",
    verifier: "v",
    userCode: "U",
    verifyPath: "/auth/device",
    expiresAt: 1,
    intervalSec: 5,
    lastPollAt: 0,
  };

  it("round-trips and clears a record", async () => {
    const store = idbPendingStore(new IDBFactory());
    expect(await store.get()).toBeUndefined();
    await store.set(record);
    expect(await store.get()).toEqual(record);
    await store.clear();
    expect(await store.get()).toBeUndefined();
  });

  it("touch stamps the poll time of the matching record only", async () => {
    const store = idbPendingStore(new IDBFactory());
    expect(await store.touch("d", 9)).toBe(false);
    expect(await store.get()).toBeUndefined();
    await store.set(record);
    expect(await store.touch("other", 9)).toBe(false);
    expect(await store.get()).toEqual(record);
    expect(await store.touch("d", 9)).toBe(true);
    expect(await store.get()).toEqual({ ...record, lastPollAt: 9 });
  });

  it("ignores a stored value that is not a well-formed record", async () => {
    const factory = new IDBFactory();
    const store = idbPendingStore(factory);
    await store.set({ ...record, verifyPath: "//evil.example.test" });
    expect(await store.get()).toBeUndefined();
  });
});

describe("views", () => {
  it("never carry a field outside the wire shape", async () => {
    const s = setup();
    const views: SignInView[] = [await s.signIn.start()];
    s.advance(5);
    views.push(await s.signIn.check());
    for (const v of views) expect(Object.keys(v).sort()).toEqual(["expiresAtSec", "state", "userCode", "verifyUrl"]);
  });
});

describe("sign-out while a poll is in flight", () => {
  it("does not keep the session the late approved reply delivers", async () => {
    const s = setup();
    await s.signIn.start();
    s.advance(5);
    s.server.poll.reply = "approved";
    let release = () => {};
    s.server.pollGate = new Promise<void>((r) => {
      release = r;
    });
    const inFlight = s.signIn.check();
    for (let i = 0; i < 50 && calls(s, "/auth/device/token") === 0; i++) await new Promise((r) => setTimeout(r, 0));
    expect(calls(s, "/auth/device/token")).toBe(1);
    await s.signIn.signOut(false);
    release();
    expect(await inFlight).toEqual({ state: "signed-out" });
    expect(await s.tokenStore.get()).toBeUndefined();
    expect(await s.pending.get()).toBeUndefined();
  });
});

describe("sign-out racing the token write of a poll", () => {
  it("does not report signed-in when the token lands between the sign-out's two clears", async () => {
    const s = setup();
    await s.signIn.start();
    s.advance(5);
    s.server.poll.reply = "approved";
    let releasePoll = () => {};
    s.server.pollGate = new Promise<void>((r) => {
      releasePoll = r;
    });
    let releaseClear = () => {};
    const clearGate = new Promise<void>((r) => {
      releaseClear = r;
    });
    const clearToken = s.tokenStore.clear.bind(s.tokenStore);
    let first = true;
    s.tokenStore.clear = async () => {
      if (first) {
        first = false;
        await clearGate;
      }
      await clearToken();
    };
    const inFlight = s.signIn.check();
    for (let i = 0; i < 50 && calls(s, "/auth/device/token") === 0; i++) await new Promise((r) => setTimeout(r, 0));
    const out = s.signIn.signOut(false);
    await new Promise((r) => setTimeout(r, 0));
    releasePoll();
    const view = await inFlight;
    releaseClear();
    await out;
    expect(view).toEqual({ state: "signed-out" });
    expect(await s.tokenStore.get()).toBeUndefined();
    expect(await s.pending.get()).toBeUndefined();
  });
});

describe("sign-out between reading the pending record and stamping its poll time", () => {
  it("does not bring the record back and makes no token request", async () => {
    const s = setup();
    await s.signIn.start();
    s.advance(5);
    const get = s.pending.get.bind(s.pending);
    s.pending.get = async () => {
      const r = await get();
      await s.pending.clear();
      return r;
    };
    expect(await s.signIn.check()).toEqual({ state: "signed-out" });
    s.pending.get = get;
    expect(await s.pending.get()).toBeUndefined();
    expect(calls(s, "/auth/device/token")).toBe(0);
  });
});

describe("concurrent start", () => {
  it("sends one start request and gives both callers the same view", async () => {
    const s = setup();
    const [a, b] = await Promise.all([s.signIn.start(), s.signIn.start()]);
    expect(calls(s, "/auth/device/start")).toBe(1);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ state: "pending", userCode: "ABCD2345" });
  });
});

describe("concurrent check", () => {
  it("sends one token request for two callers and ends signed in", async () => {
    const s = setup();
    await s.signIn.start();
    s.advance(5);
    s.server.poll.reply = "approved";
    let release = () => {};
    s.server.pollGate = new Promise<void>((r) => {
      release = r;
    });
    const both = Promise.all([s.signIn.check(), s.signIn.check()]);
    await s.polled;
    release();
    const [a, b] = await both;
    expect(calls(s, "/auth/device/token")).toBe(1);
    expect(a).toEqual({ state: "signed-in" });
    expect(b).toEqual(a);
    expect(await s.tokenStore.get()).toBe(TOKEN);
  });
});

describe("start after a failed begin", () => {
  it("clears the in-flight promise so the next start retries and succeeds", async () => {
    const s = setup();
    const set = s.pending.set.bind(s.pending);
    let fail = true;
    s.pending.set = async (r) => {
      if (fail) {
        fail = false;
        throw new Error("store unavailable");
      }
      await set(r);
    };
    await expect(s.signIn.start()).rejects.toThrow("store unavailable");
    expect(await s.signIn.start()).toMatchObject({ state: "pending", userCode: "ABCD2345" });
    expect(calls(s, "/auth/device/start")).toBe(2);
  });
});

describe("sign-out when clearing the pending request fails once", () => {
  it("does not let a later check sign the user back in", async () => {
    const s = setup();
    await s.signIn.start();
    const clear = s.pending.clear.bind(s.pending);
    let fail = true;
    s.pending.clear = async () => {
      if (fail) {
        fail = false;
        throw new Error("store unavailable");
      }
      await clear();
    };
    await s.signIn.signOut(false).catch(() => undefined);
    s.advance(5);
    s.server.poll.reply = "approved";
    expect((await s.signIn.check()).state).not.toBe("signed-in");
    expect(await s.tokenStore.get()).toBeUndefined();
  });
});

describe("sign-out when clearing the pending request fails twice", () => {
  it("still drops the token and rejects, so the caller knows the request may remain", async () => {
    const s = setup();
    await s.signIn.start();
    await s.tokenStore.set(TOKEN);
    s.pending.clear = async () => {
      throw new Error("store unavailable");
    };
    await expect(s.signIn.signOut(false)).rejects.toThrow("store unavailable");
    expect(await s.tokenStore.get()).toBeUndefined();
  });
});
