// chrome.runtime adapter core for the AnalyzerPort (CIB-28). Everything chrome-specific is behind `RuntimeLike`, so both sides are
// unit-testable with a fake. Outbound: validate with the protocol parser, then send the frames of `encodeMessage` one after the
// other (a rejected send aborts the rest and rejects, so the caller sees a failure, never a half message treated as sent).
// Inbound: the sender is checked FIRST (reusing the #100 predicates), before anything is parsed or allocated; unframed protocol
// messages go to the subscribers, wire frames go to the assembler. No timer and no work exists until something is sent or received.

import { type AnalyzerPort, CHANNEL, type MessageSender, WIRE_CHANNEL } from "./protocol";
import { createAssembler, encodeMessage } from "./wire";

/** Paths of the two extension documents, relative to the extension root (WXT build output). */
export const OFFSCREEN_PATH = "offscreen.html";
export const SW_PATH = "background.js";

export type MessageListener = (
  message: unknown,
  sender: MessageSender,
  sendResponse: (r?: unknown) => void,
) => undefined;
/** The subset of `chrome.runtime` the adapters use. */
export interface RuntimeLike {
  readonly id: string;
  getURL(path: string): string;
  /** Rejects when there is no receiver. */
  sendMessage(message: unknown): Promise<unknown>;
  readonly onMessage: {
    addListener(listener: MessageListener): void;
    removeListener(listener: MessageListener): void;
  };
}

export type RuntimePortOptions = {
  runtime: RuntimeLike;
  acceptSender: (sender: MessageSender) => boolean;
  /** Protocol type the other side's parser rejects, used to fail an interrupted message closed. */
  poison: "analyze" | "result";
  /** The validated COPY of an outgoing message (envelope included), or null (it is then not sent). Only the copy is encoded. */
  validateOut: (message: unknown) => (Record<string, unknown> & { id: string }) | null;
  /**
   * Optional sliced form of `validateOut` for the service-worker send path (CIB-26): the same copy, produced in slices so a cancel
   * can run between them. `stop` turns true when the message is cancelled; the result is then "aborted" and nothing is sent.
   * When present it replaces `validateOut` in `send`; `validateOut` stays the contract it must agree with.
   */
  validateOutSliced?: (
    message: unknown,
    stop: () => boolean,
  ) => Promise<(Record<string, unknown> & { id: string }) | null | "aborted">;
};

export interface RuntimePort extends AnalyzerPort {
  /**
   * `opts.id` is the id the caller already knows: it makes `abort(id)` reach a send that is still validating (sliced), before any
   * frame exists. Without it a send can be aborted only once validation is done.
   */
  send(message: unknown, opts?: { id?: string }): Promise<void>;
  /** Stop sending the remaining frames of the message with this id (it was cancelled). */
  abort(id: string): void;
  /** Drop a message with this id that is still being reassembled. True if there was one. */
  dropAssembling(id: string): boolean;
}

export function createRuntimePort(o: RuntimePortOptions): RuntimePort {
  const handlers = new Set<(m: unknown, s: MessageSender) => void>();
  const sending = new Map<string, { aborted: boolean }>();
  const assembler = createAssembler((m) => fanOut(m, undefined), o.poison);
  // The sender of an assembled message is the one that passed the check for its frames.
  let current: MessageSender | undefined;

  function fanOut(message: unknown, sender: MessageSender | undefined): void {
    const s = sender ?? current;
    if (s === undefined) return;
    for (const h of [...handlers]) {
      try {
        h(message, s);
      } catch {
        // one failing subscriber must not starve the others
      }
    }
  }

  const listener: MessageListener = (message, sender) => {
    if (!o.acceptSender(sender)) return undefined; // forged or foreign: not parsed, not buffered, not answered
    current = sender;
    const channel = (message as { channel?: unknown } | null)?.channel;
    if (channel === CHANNEL) fanOut(message, sender);
    else if (channel === WIRE_CHANNEL) assembler.accept(message);
    current = undefined;
    return undefined;
  };

  return {
    async send(message, opts) {
      const state = { aborted: false };
      const early = opts?.id;
      if (early !== undefined) sending.set(early, state);
      let registered = early;
      try {
        // A getter on `message` cannot differ between this check and the encoding below.
        const v =
          o.validateOutSliced === undefined
            ? o.validateOut(message)
            : await o.validateOutSliced(message, () => state.aborted);
        if (v === "aborted") return;
        if (v === null) throw new Error("refusing to send an invalid analyzer message");
        if (state.aborted) return;
        if (registered !== v.id) {
          if (registered !== undefined && sending.get(registered) === state) sending.delete(registered);
          sending.set(v.id, state);
          registered = v.id;
        }
        for (const frame of encodeMessage(v)) {
          if (state.aborted) return;
          await o.runtime.sendMessage(frame);
        }
      } finally {
        if (registered !== undefined && sending.get(registered) === state) sending.delete(registered);
      }
    },
    subscribe(handler) {
      if (handlers.size === 0) o.runtime.onMessage.addListener(listener);
      handlers.add(handler);
      return () => {
        if (!handlers.delete(handler) || handlers.size > 0) return;
        o.runtime.onMessage.removeListener(listener);
        assembler.reset();
      };
    },
    abort(id) {
      const s = sending.get(id);
      if (s !== undefined) s.aborted = true;
    },
    dropAssembling: (id) => assembler.drop(id),
  };
}
