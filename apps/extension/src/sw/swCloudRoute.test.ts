// MOCK tests: the route is built over a fake IndexedDB and a fake server; no real origin is contacted.
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { idbOptInStore } from "../cloud/cloudOptIn";
import { createCloudRoute } from "./swCloudRoute";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const OPTIONS = `chrome-extension://${ID}/options.html`;
const PATTERN = "https://api.example.test/*";
const SIGN_IN = { kind: "cloudSignIn", v: 1 };

function setup(opts: { granted: boolean }) {
  const idb = new IDBFactory();
  const fetchFn = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          userCode: "ABCD2345",
          deviceCode: "device-code-example-1",
          verifyUrl: "/auth/device",
          serverTimeSec: 1_800_000_000,
          expiresInSec: 300,
          intervalSec: 5,
        }),
        { status: 200 },
      ),
  ) as unknown as typeof fetch;
  const contains = vi.fn(async () => opts.granted);
  const route = createCloudRoute(PATTERN, {
    runtimeId: ID,
    optionsUrl: OPTIONS,
    permissions: { contains },
    idb,
    fetch: fetchFn,
    now: () => 1_800_000_000_000,
  });
  return { idb, fetchFn, contains, route, turnOn: () => idbOptInStore(idb).set(true) };
}

describe("createCloudRoute", () => {
  it("is not created when no Cloud origin is built in", () => {
    const env = { runtimeId: ID, optionsUrl: OPTIONS, permissions: { contains: async () => true } };
    expect(createCloudRoute(null, env)).toBeNull();
  });

  it("answers a sender that is not the options page forbidden, with no request and no permission read", async () => {
    const s = setup({ granted: true });
    await s.turnOn();
    const foreign = [
      { id: ID, url: "https://github.com/x/y", frameId: 0 },
      { id: "other", url: OPTIONS, frameId: 0 },
      { id: ID, url: OPTIONS, frameId: 3 },
      {},
    ];
    for (const sender of foreign) expect(await s.route?.(SIGN_IN, sender)).toEqual({ ok: false, reason: "forbidden" });
    expect(s.fetchFn).not.toHaveBeenCalled();
    expect(s.contains).not.toHaveBeenCalled();
  });

  it("answers off with no request while the user has not opted in", async () => {
    const s = setup({ granted: true });
    expect(await s.route?.(SIGN_IN, { id: ID, url: OPTIONS, frameId: 0 })).toEqual({ ok: true, v: 1, state: "off" });
    expect(s.fetchFn).not.toHaveBeenCalled();
  });

  it("answers off with no request when the flag is set but the host permission is not granted", async () => {
    const s = setup({ granted: false });
    await s.turnOn();
    expect(await s.route?.(SIGN_IN, { id: ID, url: OPTIONS, frameId: 0 })).toEqual({ ok: true, v: 1, state: "off" });
    expect(s.fetchFn).not.toHaveBeenCalled();
    expect(s.contains).toHaveBeenCalledWith({ origins: [PATTERN] });
  });

  it("starts a sign-in against the build's origin only, when Cloud is on", async () => {
    const s = setup({ granted: true });
    await s.turnOn();
    const reply = await s.route?.(SIGN_IN, { id: ID, url: OPTIONS, frameId: 0 });
    expect(reply).toMatchObject({
      ok: true,
      state: "pending",
      userCode: "ABCD2345",
      verifyUrl: "https://api.example.test/auth/device",
    });
    expect(s.fetchFn).toHaveBeenCalledTimes(1);
    expect(String((s.fetchFn as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]?.[0])).toBe(
      "https://api.example.test/auth/device/start",
    );
    expect(JSON.stringify(reply)).not.toContain("device-code-example-1");
  });
});
