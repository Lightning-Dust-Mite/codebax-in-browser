// Offscreen side of the runtime transport (CIB-28): an AnalyzerPort for `startOffscreenHandler` over chrome.runtime. It imports
// the protocol and the wire framing only, never the analyzer, the fetcher or the snapshot loader. Requests are accepted only from
// this extension's own service worker (#100 predicate), and a cancel that arrives while an analyze is still being reassembled is
// answered here (the handler never saw that job). Not bundled into entrypoints/offscreen/main.ts yet: that waits for the lazy
// TypeScript lib delivery (founder decision B2, ADR-0009).

import { parseOffscreenToSw, parseSwToOffscreen, senderIsServiceWorker, wrap } from "./protocol";
import { createRuntimePort, type RuntimeLike, type RuntimePort, SW_PATH } from "./runtimePort";

export const swUrlOf = (runtime: RuntimeLike): string => runtime.getURL(SW_PATH);

export function createOffscreenPort(opts: { runtime: RuntimeLike }): RuntimePort {
  const { runtime } = opts;
  const url = swUrlOf(runtime);
  const core = createRuntimePort({
    runtime,
    acceptSender: (s) => senderIsServiceWorker(s, runtime.id, url),
    poison: "analyze",
    validateOut: (m) => {
      const p = parseOffscreenToSw(m);
      return p.ok ? { id: p.value.id, type: p.value.type } : null;
    },
  });
  return {
    ...core,
    subscribe(handler) {
      return core.subscribe((message, sender) => {
        const p = parseSwToOffscreen(message);
        if (p.ok && p.value.type === "cancel" && core.dropAssembling(p.value.id)) {
          void core.send(wrap({ type: "cancel-ack", id: p.value.id })).catch(() => undefined);
          return;
        }
        handler(message, sender);
      });
    },
  };
}
