// Shard transport (CIB-27 S2): ONE `{kind: "shard", href}` message per route, and a strict validation of whatever comes back. The
// service worker is not trusted: a reply is used only after parseShardReply (exact shape), decodeShardData (exactly `size` bytes of
// base64), a check that the reply's file is the file in the page's own URL, and decodeShard (bounds-checked, wrong-file refused).
// Every failure, including a rejected, throwing or malformed channel, is `unavailable`: no retry, no timer. A channel that never
// settles stays pending (no timeout: timers are forbidden); the caller's click then stays pending, never answered.

import { type DefShard, decodeShard } from "../defShard";
import { decodeShardData, parseShardReply, type ShardRequest } from "../messages";
import { type BlobRoute, parseGithubUrl } from "../route";

/** The only extension capability the chunk uses: a one-shot request to the service worker. Injected so tests use a fake. */
export interface RuntimePort {
  sendMessage(message: unknown): Promise<unknown>;
}

export type ShardResult =
  | { status: "indexed"; shard: DefShard }
  | { status: "unindexed" }
  | { status: "unavailable" };

const UNAVAILABLE: ShardResult = { status: "unavailable" };

/** Is `path` the file the page URL names? A SHA route states its path; a branch route can only be matched by suffix. */
function pathMatches(route: BlobRoute, path: string): boolean {
  if (route.sha !== undefined) return route.path === path;
  return route.refAndPath.endsWith(`/${path}`);
}

export async function requestShard(port: RuntimePort, href: string): Promise<ShardResult> {
  const route = parseGithubUrl(href);
  if (route === null) return UNAVAILABLE; // nothing is sent for a page that is not a blob route
  try {
    const request: ShardRequest = { kind: "shard", href };
    const reply = parseShardReply(await port.sendMessage(request));
    if (reply === null || !reply.ok) return UNAVAILABLE;
    if (reply.status === "unindexed") return { status: "unindexed" };
    if (!pathMatches(route, reply.path)) return UNAVAILABLE;
    const bytes = decodeShardData(reply);
    if (bytes === null) return UNAVAILABLE;
    const decoded = decodeShard(bytes, reply.path);
    return decoded.ok ? { status: "indexed", shard: decoded.shard } : UNAVAILABLE;
  } catch {
    return UNAVAILABLE; // closed channel, invalidated extension context, or a synchronous throw
  }
}
