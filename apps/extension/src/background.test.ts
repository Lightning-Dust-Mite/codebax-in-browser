import { afterEach, describe, expect, it, vi } from "vitest";
import { FROM_OFFSCREEN, RUNTIME_ID } from "../tests/support/analyzerPort";
import { CHANNEL, PROTOCOL_VERSION, WIRE_CHANNEL } from "./analyzer/protocol";

type Listener = (m: unknown, s: unknown, send: (r?: unknown) => void) => boolean | undefined;

let registered = 0;

let removedListener: ((tabId: number) => void) | undefined;

async function installed(): Promise<Listener> {
  let listener: Listener | undefined;
  registered = 0;
  removedListener = undefined;
  vi.stubGlobal("defineBackground", (main: () => void) => main);
  vi.stubGlobal("browser", {
    tabs: {
      onRemoved: {
        addListener: (l: (tabId: number) => void): void => {
          removedListener = l;
        },
      },
    },
    runtime: {
      id: RUNTIME_ID,
      onMessage: {
        addListener: (l: Listener): void => {
          registered++;
          listener = l;
        },
      },
    },
  });
  const mod = (await import("../entrypoints/background")) as unknown as { default: () => void };
  mod.default();
  if (listener === undefined) throw new Error("background registered no onMessage listener");
  return listener;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("background control plane and analyzer traffic", () => {
  it("starts nothing for the analyzer: one listener (the control plane), no offscreen or runtime URL access", async () => {
    // The stubbed `browser` has no `offscreen`, no `getURL` and no `sendMessage`: an eager analyzer would throw here.
    await installed();
    expect(registered).toBe(1);
  });

  it.each([
    [
      "a protocol message",
      { channel: CHANNEL, v: PROTOCOL_VERSION, type: "progress", id: "req-00000001", phase: "indexing" },
    ],
    ["a wire frame", { channel: WIRE_CHANNEL, v: PROTOCOL_VERSION, kind: "chunk", id: "req-00000001" }],
  ])("does not claim, parse or answer %s", async (_n, message) => {
    const send = vi.fn();
    const listener = await installed();
    expect(listener(message, FROM_OFFSCREEN, send)).toBe(false);
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
  });

  it("still answers a control-plane message asynchronously (listener returns true)", async () => {
    const send = vi.fn();
    const listener = await installed();
    expect(listener({ type: "anything" }, FROM_OFFSCREEN, send)).toBe(true);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ ok: false, reason: "bad-request" }));
  });

  it("registers a tabs.onRemoved listener (no permission needed) that accepts a closed tab id", async () => {
    await installed();
    if (removedListener === undefined) throw new Error("background registered no tabs.onRemoved listener");
    expect(() => removedListener?.(7)).not.toThrow();
  });

  it("routes a shard query to the store-only handler (sender checked, own reply shape), not to defShard", async () => {
    const send = vi.fn();
    const listener = await installed();
    const href = "https://github.com/o/r/blob/main/src/x.ts";
    expect(listener({ kind: "shard", href }, { ...FROM_OFFSCREEN, id: "other" }, send)).toBe(true);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ ok: false, reason: "forbidden" }));
    const bad = vi.fn();
    expect(listener({ kind: "shard" }, FROM_OFFSCREEN, bad)).toBe(true);
    await vi.waitFor(() => expect(bad).toHaveBeenCalledWith({ ok: false, reason: "bad-href" }));
  });

  it("routes the index messages to the index handler (own reply shapes, sender checked), not to handleMessage", async () => {
    const listener = await installed();
    const href = "https://github.com/o/r/blob/main/src/x.ts";
    const job = "00000000-0000-4000-8000-000000000001";
    const cases: [unknown, typeof FROM_OFFSCREEN, unknown][] = [
      [
        { kind: "index", href },
        { ...FROM_OFFSCREEN, id: "other" },
        { ok: false, reason: "forbidden" },
      ],
      [{ kind: "index" }, FROM_OFFSCREEN, { ok: false, reason: "bad-href" }],
      [{ kind: "indexStatus" }, FROM_OFFSCREEN, { ok: false, reason: "bad-href" }],
      [{ kind: "indexStatus", jobId: job }, FROM_OFFSCREEN, { ok: false, reason: "forbidden" }],
      [{ kind: "indexCancel", jobId: job }, FROM_OFFSCREEN, { ok: false, reason: "forbidden" }],
    ];
    for (const [message, from, reply] of cases) {
      const send = vi.fn();
      expect(listener(message, from, send)).toBe(true);
      await vi.waitFor(() => expect(send).toHaveBeenCalledWith(reply));
    }
  });
});
