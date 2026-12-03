// Service-worker side of the runtime transport (CIB-28): an AnalyzerPort for the #100 client over chrome.runtime. Requests are
// validated by the protocol parser before anything is sent; an `analyze` first takes a lease on the offscreen document (it is
// created if absent) and the lease is dropped when the offscreen side answers with a terminal message, when the send fails, or
// when the lifecycle is recycled. WIRING REQUIREMENTS (follow-up, not wired in this PR): the SW must pass a stable payload
// reference per snapshot (the client's duplicate check compares distinct buffers only up to SAME_FILES_COMPARE_BUDGET, 4 MiB), and
// the client's `forceRelease` must be `() => void lifecycle.recycle()`, or a cancelled job that never releases keeps the document.
// Replies are accepted only from this extension's own offscreen document (#100 predicate).

import type { Lease, LeaseSource } from "./offscreenLifecycle";
import { parseSwToOffscreen, peekId, senderIsOffscreen, wrap } from "./protocol";
import { createRuntimePort, OFFSCREEN_PATH, type RuntimeLike, type RuntimePort } from "./runtimePort";

export type SwPortOptions = { runtime: RuntimeLike; offscreen: LeaseSource };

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
  });
  const release = (id: string): void => {
    const lease = leases.get(id);
    leases.delete(id);
    lease?.release();
  };

  return {
    ...core,
    async send(message) {
      const p = parseSwToOffscreen(message);
      if (!p.ok) throw new Error("refusing to send an invalid analyzer message");
      const { id } = p.value;
      if (p.value.type === "cancel") {
        core.abort(id);
        return core.send(wrap(p.value));
      }
      release(id);
      leases.set(id, await opts.offscreen.acquire());
      try {
        await core.send(wrap(p.value)); // the validated copy, never the caller's object
      } catch (e) {
        release(id);
        throw e;
      }
    },
    subscribe(handler) {
      return core.subscribe((message, sender) => {
        const m = message as { type?: unknown } | null;
        if (TERMINAL.has(m?.type)) {
          const id = peekId(message);
          if (id !== null) release(id);
        }
        handler(message, sender);
      });
    },
  };
}
