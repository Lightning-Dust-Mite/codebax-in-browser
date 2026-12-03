// Hold inbound messages until the receiver is ready (CIB-28). The offscreen document registers its runtime listener synchronously (a
// request sent right after the document loads must not find no receiver) but needs a moment to unpack its lib files; requests that
// arrive in between are delivered, in order, when `ready` settles. Whether it fulfils or rejects, they are delivered: the handler then
// answers honestly (`libs-unavailable`) instead of the request being lost.

import type { AnalyzerPort } from "./protocol";

export function gatePort(port: AnalyzerPort, ready: Promise<unknown>): AnalyzerPort {
  const settled = ready.then(
    () => undefined,
    () => undefined,
  );
  return {
    send: (message) => port.send(message),
    subscribe(handler) {
      let active = true;
      const unsubscribe = port.subscribe((message, sender) => {
        void settled.then(() => {
          if (active) handler(message, sender);
        });
      });
      return () => {
        active = false;
        unsubscribe();
      };
    },
  };
}
