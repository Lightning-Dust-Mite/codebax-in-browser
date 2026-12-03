// Real-browser wiring of the lazy chunk. Layout-dependent (caretPositionFromPoint): NOT verifiable under happy-dom.
// The service-worker transport is a later task: until then every lookup is `unavailable` and no message is sent.

import { type Chunk, createChunk } from "./chunk";
import type { CaretResolver } from "./domHit";
import { unavailableClient } from "./lookup";

const browserResolver: CaretResolver = {
  caretAt(x, y) {
    const pos = document.caretPositionFromPoint(x, y);
    return pos === null ? null : { node: pos.offsetNode, offset: pos.offset };
  },
};

export function bootChunk(): Chunk {
  return createChunk({
    root: document,
    resolver: browserResolver,
    client: unavailableClient,
    getHref: () => location.href,
  });
}
