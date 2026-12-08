// Event-page side of the Worker transport (CIB-152 B2): an AnalyzerPort for the #100 client over the dedicated Worker the lifecycle
// owns, the Firefox counterpart of swPort.ts. Requests are validated by the protocol parser and only the validated copy is posted; an
// `analyze` first takes a lease (the Worker is spawned if absent) and the lease is dropped on a terminal reply, a failed post, or a
// recycle. No framing: postMessage uses structured clone, so a message is one message (the `wire` chunking exists for
// runtime.sendMessage only).
//
// Sender identity: a reply can only come from the Worker object this event page created (a dedicated Worker has no other channel to
// it), and the lifecycle forwards messages from the current Worker only. The client's reply check (`senderIsOffscreen`) is therefore
// handed a sender synthesized from that fact: this extension's id and `workerUrl`, the URL the client is given as its reply origin.

import { type AnalyzerPort, CHANNEL, type MessageSender, parseSwToOffscreen, peekId, wrap } from "./protocol";
import type { WorkerLifecycle } from "./workerLifecycle";

/** Published path of the Firefox analyzer Worker bundle (relative to the extension root). */
export const ANALYZER_WORKER_PATH = "analyzerWorker.js";

const TERMINAL: ReadonlySet<unknown> = new Set(["result", "error", "cancel-ack"]);

export function createWorkerPort(opts: {
  lifecycle: WorkerLifecycle;
  runtimeId: string;
  workerUrl: string;
}): AnalyzerPort {
  const { lifecycle } = opts;
  const sender: MessageSender = { id: opts.runtimeId, url: opts.workerUrl };
  const leases = new Map<string, { release(): void }>();
  const release = (id: string): void => {
    const lease = leases.get(id);
    leases.delete(id);
    lease?.release();
  };

  return {
    async send(message) {
      const p = parseSwToOffscreen(message);
      if (!p.ok) throw new Error("refusing to send an invalid analyzer message");
      const { id } = p.value;
      if (p.value.type === "cancel") {
        lifecycle.post(wrap(p.value));
        return;
      }
      release(id);
      leases.set(id, await lifecycle.acquire());
      try {
        lifecycle.post(wrap(p.value)); // the validated copy, never the caller's object
      } catch (e) {
        release(id);
        throw e;
      }
    },
    subscribe(handler) {
      return lifecycle.subscribe((message) => {
        if ((message as { channel?: unknown } | null)?.channel !== CHANNEL) return; // not protocol traffic: dropped
        if (TERMINAL.has((message as { type?: unknown }).type)) {
          const id = peekId(message);
          if (id !== null) release(id);
        }
        handler(message, sender);
      });
    },
  };
}
