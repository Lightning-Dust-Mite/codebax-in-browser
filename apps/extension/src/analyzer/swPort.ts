// Service-worker side of the runtime transport (CIB-28): an AnalyzerPort for the #100 client over chrome.runtime. Requests are
// validated by the protocol parser before anything is sent; an `analyze` first takes a lease on the offscreen document (it is
// created if absent) and the lease is dropped when the offscreen side answers with a terminal message, when the send fails, or
// when the lifecycle is recycled. WIRING REQUIREMENTS (follow-up, not wired in this PR): the SW must pass a stable payload
// reference per snapshot (the client's duplicate check compares distinct buffers only up to SAME_FILES_COMPARE_BUDGET, 4 MiB), and
// the client's `forceRelease` must be `() => void lifecycle.recycle()`, or a cancelled job that never releases keeps the document.
// Replies are accepted only from this extension's own offscreen document (#100 predicate).

import type { Cooperative } from "../sw/cooperative";
import type { Lease, LeaseSource } from "./offscreenLifecycle";
import {
  type MessageSender,
  parseSwToOffscreen,
  parseSwToOffscreenSliced,
  peekId,
  senderIsOffscreen,
  wrap,
} from "./protocol";
import { createRuntimePort, OFFSCREEN_PATH, type RuntimeLike, type RuntimePort } from "./runtimePort";

export type SwPortOptions = {
  runtime: RuntimeLike;
  offscreen: LeaseSource;
  /**
   * CIB-26: builds the slicing helper for one send, given the predicate that turns true when that job is cancelled. With it both
   * entry validations of an `analyze` run in slices (a cancel can then run between them); both still run. Without it they are
   * the synchronous parsers, as before.
   */
  cooperative?: (stop: () => boolean) => Cooperative;
};

/** The URL replies must come from; the client takes the same value as `offscreenUrl`. */
export const offscreenUrlOf = (runtime: RuntimeLike): string => runtime.getURL(OFFSCREEN_PATH);

const TERMINAL: ReadonlySet<unknown> = new Set(["result", "error", "cancel-ack"]);

export function createSwPort(opts: SwPortOptions): RuntimePort {
  const { runtime } = opts;
  const url = offscreenUrlOf(runtime);
  const leases = new Map<string, Lease>();
  const core = createRuntimePort({
    runtime,
    acceptSender: (s) => senderIsOffscreen(s, runtime.id, url),
    poison: "result",
    validateOut: (m) => {
      const p = parseSwToOffscreen(m);
      return p.ok ? wrap(p.value) : null;
    },
    ...(opts.cooperative === undefined
      ? {}
      : {
          validateOutSliced: async (m: unknown, stop: () => boolean) => {
            const p = await parseSwToOffscreenSliced(
              m,
              (opts.cooperative as NonNullable<typeof opts.cooperative>)(stop),
            );
            return p === "aborted" ? ("aborted" as const) : p.ok ? wrap(p.value) : null;
          },
        }),
  });
  // Analyze requests still waiting for their offscreen lease: nothing of them has reached the offscreen side yet.
  const unsent = new Map<string, { cancelled: boolean }>();
  const acks = new Set<(m: unknown, s: MessageSender) => void>();
  const release = (id: string): void => {
    const lease = leases.get(id);
    leases.delete(id);
    lease?.release();
  };

  return {
    ...core,
    async send(message) {
      // With the slicing helper the first validation can yield, so the request is already "waiting" (cancellable locally) while it runs.
      const early = { cancelled: false };
      const isAnalyze = (message as { type?: unknown } | null)?.type === "analyze"; // a cancel shares its analyze's id
      const hint = opts.cooperative === undefined || !isAnalyze ? null : peekId(message);
      if (hint !== null) unsent.set(hint, early);
      let p: ReturnType<typeof parseSwToOffscreen> | "aborted";
      try {
        p =
          opts.cooperative === undefined
            ? parseSwToOffscreen(message)
            : await parseSwToOffscreenSliced(
                message,
                opts.cooperative(() => early.cancelled),
              );
      } finally {
        if (hint !== null && unsent.get(hint) === early) unsent.delete(hint);
      }
      if (p === "aborted") return; // cancelled while validating: the local acknowledgement was already answered, nothing was leased
      if (!p.ok) throw new Error("refusing to send an invalid analyzer message");
      const { id } = p.value;
      if (p.value.type === "cancel") {
        const waiting = unsent.get(id);
        if (waiting !== undefined) {
          // The offscreen side has not seen this job (its document may not even exist yet): there is nothing to cancel there, and a
          // send would find no receiver and report ack-timeout. Answer the acknowledgement locally and never send the payload.
          waiting.cancelled = true;
          const ack = wrap({ type: "cancel-ack", id });
          for (const h of [...acks]) h(ack, { id: runtime.id, url });
          return;
        }
        core.abort(id);
        return core.send(wrap(p.value));
      }
      release(id);
      const pending = early;
      if (pending.cancelled) return; // cancelled while validating, before any lease
      unsent.set(id, pending);
      let lease: Lease;
      try {
        lease = await opts.offscreen.acquire();
      } finally {
        unsent.delete(id);
      }
      if (pending.cancelled) {
        lease.release(); // the job was cancelled before anything was sent: return the document
        return;
      }
      leases.set(id, lease);
      try {
        await core.send(wrap(p.value), { id }); // the validated copy, never the caller's object
      } catch (e) {
        release(id);
        throw e;
      }
    },
    subscribe(handler) {
      acks.add(handler);
      const off = core.subscribe((message, sender) => {
        const m = message as { type?: unknown } | null;
        if (TERMINAL.has(m?.type)) {
          const id = peekId(message);
          if (id !== null) release(id);
        }
        handler(message, sender);
      });
      return () => {
        acks.delete(handler);
        off();
      };
    },
  };
}
