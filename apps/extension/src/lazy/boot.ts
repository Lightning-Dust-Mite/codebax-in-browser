// Real-browser wiring of the lazy chunk. Layout-dependent (caretPositionFromPoint): NOT verifiable under happy-dom.
// Loading this chunk IS the user's intent (the bootstrap loads it on the first modifier key / pointer over the code lines), so the
// one shard request for the current route is started here. A soft navigation drops the shard at once and arms a fresh intent
// trigger for the new route; clicks are answered from the in-memory shard and send nothing.

import { isCodeRegionTarget } from "../githubDom";
import { createIntentTrigger, type IntentTrigger } from "../intent";
import { watchRoute } from "../routeWatch";
import { type Chunk, createChunk } from "./chunk";
import type { CaretResolver } from "./domHit";
import { createShardClient } from "./lookup";
import { readPageHint } from "./pageHint";
import { type RuntimePort, requestShard } from "./transport";

const browserResolver: CaretResolver = {
  caretAt(x, y) {
    const pos = document.caretPositionFromPoint(x, y);
    return pos === null ? null : { node: pos.offsetNode, offset: pos.offset };
  },
};

/**
 * TEMPORARY CONTAINMENT (CIB-27): re-enable via narrow lintChunk allowance, ADR-0009 T-L3.
 * The chunk has no extension messaging until the lint gate allows the one approved shard-request call, so every shard request
 * fails closed: the transport maps this rejection to `unavailable`, navigation is refused and no answer is ever given.
 */
const runtimePort: RuntimePort = {
  sendMessage: () => Promise.reject(new Error("runtime messaging is contained (CIB-27)")),
};

export function bootChunk(): Chunk {
  const client = createShardClient(
    (href, hint) => requestShard(runtimePort, href, hint ?? null),
    (href) => readPageHint(document, href),
  );
  let trigger: IntentTrigger | null = null;
  let first = true;
  const nav = (window as unknown as { navigation?: Parameters<typeof watchRoute>[0] }).navigation;
  watchRoute(
    nav,
    () => location.href,
    (route) => {
      trigger?.setRoute(null);
      trigger = null;
      if (first) {
        first = false;
        if (route !== null) client.prime(location.href);
        return;
      }
      client.drop();
      if (route === null) return;
      trigger = createIntentTrigger({
        target: document,
        isCodeRegion: isCodeRegionTarget,
        loadChunk: () => {
          client.prime(location.href);
          return Promise.resolve();
        },
      });
      trigger.setRoute(route);
    },
  );
  return createChunk({ root: document, resolver: browserResolver, client, getHref: () => location.href });
}
