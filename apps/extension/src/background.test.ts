import { afterEach, describe, expect, it, vi } from "vitest";
import { FROM_OFFSCREEN, RUNTIME_ID } from "../tests/support/analyzerPort";
import { CHANNEL, PROTOCOL_VERSION, WIRE_CHANNEL } from "./analyzer/protocol";

type Listener = (m: unknown, s: unknown, send: (r?: unknown) => void) => boolean | undefined;

async function installed(): Promise<Listener> {
  let listener: Listener | undefined;
  vi.stubGlobal("defineBackground", (main: () => void) => main);
  vi.stubGlobal("browser", {
    runtime: {
      id: RUNTIME_ID,
      onMessage: {
        addListener: (l: Listener): void => {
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
});
