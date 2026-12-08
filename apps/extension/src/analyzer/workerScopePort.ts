// Worker side of the Worker transport (CIB-152 B2): an AnalyzerPort for `startOffscreenHandler` inside the Firefox analyzer Worker,
// the counterpart of offscreenPort.ts. Outbound replies are validated by the protocol parser and only the validated copy is posted.
// Inbound: only protocol-channel messages reach the handler.
//
// Sender identity: a dedicated Worker receives messages only from the page that constructed it (it is not reachable by URL, tab or
// runtime messaging), so every inbound message is from the event page that owns it. A Worker has no `runtime` API in Firefox and so
// no extension id; the handler's sender check (`senderIsServiceWorker`) is handed the fixed `PARENT_SENDER` built here, and the entry
// passes the same constants as `runtimeId` and `swUrl`. They name the channel, not a URL anything can be loaded from.

import { type AnalyzerPort, CHANNEL, type MessageSender, parseOffscreenToSw, wrap } from "./protocol";

/** The sender every inbound message is attributed to: the event page that owns this Worker. Both fields are non-empty. */
export const PARENT_SENDER = Object.freeze({ id: "codebax-analyzer-parent", url: "codebax-analyzer-parent:" });

/** The part of a DedicatedWorkerGlobalScope this port uses. */
export interface WorkerScopeLike {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data?: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { data?: unknown }) => void): void;
}

export function createWorkerScopePort(opts: { scope: WorkerScopeLike }): AnalyzerPort {
  const { scope } = opts;
  const sender: MessageSender = { id: PARENT_SENDER.id, url: PARENT_SENDER.url };
  return {
    async send(message) {
      const p = parseOffscreenToSw(message);
      if (!p.ok) throw new Error("refusing to send an invalid analyzer message");
      scope.postMessage(wrap(p.value));
    },
    subscribe(handler) {
      const listener = (event: { data?: unknown }): void => {
        const message = event.data;
        if ((message as { channel?: unknown } | null)?.channel !== CHANNEL) return;
        handler(message, sender);
      };
      scope.addEventListener("message", listener);
      return () => scope.removeEventListener("message", listener);
    },
  };
}
