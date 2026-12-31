import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { createCloudOptIn, idbOptInStore, memoryOptInStore, type PermissionsApi } from "./cloudOptIn";

const ORIGIN = "https://api.example.test/*";

function fakePermissions(
  opts: { granted?: boolean; held?: boolean; throwOn?: "contains" | "request" | "remove" } = {},
) {
  const state = { held: opts.held ?? false, calls: [] as string[] };
  const maybeThrow = (name: "contains" | "request" | "remove") => {
    if (opts.throwOn === name) throw new Error(`${name} failed`);
  };
  const api: PermissionsApi = {
    async contains(q) {
      state.calls.push(`contains:${q.origins.join(",")}`);
      maybeThrow("contains");
      return state.held;
    },
    async request(q) {
      state.calls.push(`request:${q.origins.join(",")}`);
      maybeThrow("request");
      if (opts.granted ?? true) state.held = true;
      return opts.granted ?? true;
    },
    async remove(q) {
      state.calls.push(`remove:${q.origins.join(",")}`);
      maybeThrow("remove");
      state.held = false;
      return true;
    },
  };
  return { api, state };
}

describe("cloudOptIn", () => {
  it("is off by default", async () => {
    const { api } = fakePermissions();
    expect(await createCloudOptIn({ origin: ORIGIN, permissions: api, store: memoryOptInStore() }).isEnabled()).toBe(
      false,
    );
  });

  it("flag without permission is off", async () => {
    const { api } = fakePermissions({ held: false });
    const o = createCloudOptIn({ origin: ORIGIN, permissions: api, store: memoryOptInStore(true) });
    expect(await o.isEnabled()).toBe(false);
  });

  it("permission without flag is off", async () => {
    const { api } = fakePermissions({ held: true });
    const o = createCloudOptIn({ origin: ORIGIN, permissions: api, store: memoryOptInStore(false) });
    expect(await o.isEnabled()).toBe(false);
  });

  it("enable granted turns it on, requesting only the injected origin", async () => {
    const { api, state } = fakePermissions({ granted: true });
    const store = memoryOptInStore();
    const o = createCloudOptIn({ origin: ORIGIN, permissions: api, store });
    expect(await o.enable()).toEqual({ ok: true });
    expect(state.calls[0]).toBe(`request:${ORIGIN}`);
    expect(await o.isEnabled()).toBe(true);
  });

  it("enable denied stays off and does not set the flag", async () => {
    const { api } = fakePermissions({ granted: false });
    const store = memoryOptInStore();
    const o = createCloudOptIn({ origin: ORIGIN, permissions: api, store });
    expect(await o.enable()).toEqual({ ok: false, reason: "denied" });
    expect(await store.get()).toBe(false);
    expect(await o.isEnabled()).toBe(false);
  });

  it("enable when request throws returns error and does not set the flag", async () => {
    const { api } = fakePermissions({ throwOn: "request" });
    const store = memoryOptInStore();
    const o = createCloudOptIn({ origin: ORIGIN, permissions: api, store });
    expect(await o.enable()).toEqual({ ok: false, reason: "error" });
    expect(await store.get()).toBe(false);
  });

  it("disable clears the flag, removes the permission and signs out", async () => {
    const { api, state } = fakePermissions({ held: true });
    const store = memoryOptInStore(true);
    const onSignedOut = vi.fn(async () => {});
    const o = createCloudOptIn({ origin: ORIGIN, permissions: api, store });
    await o.disable(onSignedOut);
    expect(await store.get()).toBe(false);
    expect(state.calls).toContain(`remove:${ORIGIN}`);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    expect(await o.isEnabled()).toBe(false);
  });

  it("disable still clears the flag and signs out when remove throws", async () => {
    const { api } = fakePermissions({ held: true, throwOn: "remove" });
    const store = memoryOptInStore(true);
    const onSignedOut = vi.fn(async () => {});
    await createCloudOptIn({ origin: ORIGIN, permissions: api, store }).disable(onSignedOut);
    expect(await store.get()).toBe(false);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });

  it("is off when contains throws", async () => {
    const { api } = fakePermissions({ throwOn: "contains" });
    const o = createCloudOptIn({ origin: ORIGIN, permissions: api, store: memoryOptInStore(true) });
    expect(await o.isEnabled()).toBe(false);
  });
});

describe("idbOptInStore", () => {
  it("defaults false, persists, and uses its own database", async () => {
    const factory = new IDBFactory();
    const store = idbOptInStore(factory);
    expect(await store.get()).toBe(false);
    await store.set(true);
    expect(await idbOptInStore(factory).get()).toBe(true);
    await store.set(false);
    expect(await store.get()).toBe(false);
    expect((await factory.databases()).map((d) => d.name)).toEqual(["cbx-cloud-optin"]);
  });
});
