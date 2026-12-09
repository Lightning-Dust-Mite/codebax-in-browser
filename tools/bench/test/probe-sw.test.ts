import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (...a: never[]) => unknown;

interface Harness {
  events: string[];
  fire(): Promise<void>;
  message(m: Record<string, unknown>): Promise<unknown>;
  closed: number;
}

/** Loads the real probe service worker against a fake chrome API and fake collector; returns hooks to drive it. */
async function load(mode: string, collectorReady = true): Promise<Harness> {
  vi.resetModules();
  const events: string[] = [];
  let alarm: Listener | undefined;
  let onMessage:
    | ((m: Record<string, unknown>, s: unknown, reply: (r?: unknown) => void) => boolean | undefined)
    | undefined;
  const store: Record<string, unknown> = { n: 0, cycles: 1, mode };
  const h: Harness = {
    events,
    closed: 0,
    fire: async () => void (await alarm?.()),
    message: () => Promise.resolve(undefined),
  };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("config.json")) return { ok: true, json: async () => ({ port: 1, mode, cycles: 1 }) };
    const name = new URL(url).searchParams.get("name") ?? "";
    events.push(name);
    return { ok: true, text: async () => (name === "ready" ? (collectorReady ? "yes" : "no") : "ok") };
  });
  vi.stubGlobal("chrome", {
    runtime: {
      getURL: (p: string) => `chrome-extension://x/${p}`,
      sendMessage: async () => undefined,
      getPlatformInfo: async () => ({}),
      onInstalled: { addListener: () => undefined },
      onMessage: {
        addListener: (cb: typeof onMessage) => {
          onMessage = cb;
        },
      },
    },
    alarms: {
      create: () => undefined,
      onAlarm: {
        addListener: (cb: Listener) => {
          alarm = cb;
        },
      },
    },
    offscreen: {
      createDocument: async () => undefined,
      closeDocument: async () => {
        h.closed += 1;
      },
    },
    storage: {
      session: {
        get: async () => ({ ...store }),
        set: async (o: Record<string, unknown>) => void Object.assign(store, o),
      },
    },
  });
  await import("../src/probe/sw.js");
  h.message = (m) => new Promise((resolve) => void (onMessage?.(m, {}, resolve) ?? resolve(undefined)));
  return h;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("probe service worker modes", () => {
  it("normal: analyzer_done is reported and the close waits 3 s afterwards", async () => {
    const h = await load("normal");
    const tick = h.fire();
    await vi.advanceTimersByTimeAsync(10);
    await h.message({ type: "done" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.events).toContain("analyzer_done");
    expect(h.closed).toBe(0); // still inside the 3 s settle sleep
    await vi.advanceTimersByTimeAsync(1500);
    await tick;
    expect(h.closed).toBe(1);
    expect(h.events).toEqual(["ready", "cycle_start", "created", "analyzer_done", "closed"]);
  });

  it("close_during: closes right at the mid point, with no analyzer_done and no extra wait (regression for the lost condition)", async () => {
    const h = await load("close_during");
    const tick = h.fire();
    await vi.advanceTimersByTimeAsync(10);
    await h.message({ type: "mid", i: 1 });
    await vi.advanceTimersByTimeAsync(10);
    await tick;
    expect(h.closed).toBe(1);
    expect(h.events).toEqual(["ready", "cycle_start", "created", "analysis_mid", "closed"]);
  });

  it("control: never creates an offscreen document", async () => {
    const h = await load("control");
    const tick = h.fire();
    await vi.advanceTimersByTimeAsync(20_000);
    await tick;
    expect(h.closed).toBe(0);
    expect(h.events).toEqual(["ready", "cycle_start", "closed"]);
  });

  it("control_keepalive: never creates an offscreen document and pings like keepalive", async () => {
    const h = await load("control_keepalive");
    const tick = h.fire();
    await vi.advanceTimersByTimeAsync(20_000);
    await tick;
    expect(h.closed).toBe(0);
    expect(h.events).toEqual(["ready", "cycle_start", "closed"]);
    expect(vi.getTimerCount()).toBeGreaterThan(0); // the keep-alive interval is armed
  });

  it("waits (re-arms) instead of starting a cycle until the collector reports ready", async () => {
    const h = await load("normal", false);
    await h.fire();
    expect(h.events).toEqual(["ready"]);
  });
});
