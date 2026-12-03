// Test double for the chrome.runtime surface the adapters use (RuntimeLike). Messages are JSON-round-tripped on delivery, exactly as
// Chromium serialises them, so a Uint8Array that was not encoded for the wire arrives as a plain object and fails the test.

import type { MessageSender } from "../../src/analyzer/protocol";
import type { MessageListener, RuntimeLike } from "../../src/analyzer/runtimePort";
import { FROM_OFFSCREEN, FROM_SW, RUNTIME_ID } from "./analyzerPort";

export type FakeRuntime = RuntimeLike & {
  /** Every message passed to sendMessage, as given (before serialisation). */
  sent: unknown[];
  listeners: Set<MessageListener>;
  /** Deliver a message to every listener with an arbitrary sender, as the runtime would. */
  deliver(message: unknown, sender: MessageSender): void;
  /** The next `n` sendMessage calls succeed, every later one rejects with "Receiving end does not exist". */
  failAfter(n: number): void;
  /** Hold sendMessage promises until `release()` (to observe ordering and cancellation between frames). */
  hold(): { release(): void };
};

export function fakeRuntime(onSend?: (message: unknown) => void, id: string = RUNTIME_ID): FakeRuntime {
  const listeners = new Set<MessageListener>();
  const sent: unknown[] = [];
  let budget = Number.POSITIVE_INFINITY;
  let gate: Promise<void> | null = null;
  const noResponse = (): void => undefined;
  const rt: FakeRuntime = {
    id,
    sent,
    listeners,
    getURL: (path) => `chrome-extension://${id}/${path}`,
    async sendMessage(message) {
      if (gate !== null) await gate;
      if (budget <= 0) throw new Error("Could not establish connection. Receiving end does not exist.");
      budget--;
      sent.push(message);
      onSend?.(JSON.parse(JSON.stringify(message)));
      return undefined;
    },
    onMessage: {
      addListener: (l) => void listeners.add(l),
      removeListener: (l) => void listeners.delete(l),
    },
    deliver(message, sender) {
      const wire: unknown = JSON.parse(JSON.stringify(message));
      for (const l of [...listeners]) l(wire, sender, noResponse);
    },
    failAfter(n) {
      budget = n;
    },
    hold() {
      let open: () => void = () => undefined;
      gate = new Promise<void>((r) => {
        open = r;
      });
      return {
        release: () => {
          gate = null;
          open();
        },
      };
    },
  };
  return rt;
}

/** A service-worker runtime and an offscreen runtime wired to each other: a send on one is delivered to the other's listeners. */
export function runtimePair(): { sw: FakeRuntime; off: FakeRuntime } {
  const ref: { sw?: FakeRuntime; off?: FakeRuntime } = {};
  const sw = fakeRuntime((m) => ref.off?.deliver(m, FROM_SW));
  const off = fakeRuntime((m) => ref.sw?.deliver(m, FROM_OFFSCREEN));
  ref.sw = sw;
  ref.off = off;
  return { sw, off };
}
