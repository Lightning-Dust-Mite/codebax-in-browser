// Message port of the lazy chunk for the two page-to-worker queries (CIB-31, ADR-0012 section 11). TYPES ONLY: no runtime code, so
// it adds no byte to any bundle. Nothing imports it yet; the chunk's own `RuntimePort` (transport.ts) is unchanged.

import type { ShardRequest } from "../messages";
import type { UsagesRequest } from "../usagesMessages";

/** Every request the chunk may send to the service worker. */
export type ChunkRequest = ShardRequest | UsagesRequest;

/** One-shot request to the service worker, typed by the requests above. Injected, so tests pass a fake. */
export interface ChunkPort {
  sendMessage(m: ChunkRequest): Promise<unknown>;
}
