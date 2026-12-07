// Shard transport (CIB-27 S2): ONE `{kind: "shard", href, observed?}` message per route, and a strict validation of whatever comes back. The
// service worker is not trusted: a reply is used only after parseShardReply (exact shape), decodeShardData (exactly `size` bytes of
// base64), a check that the reply names the commit (sha) and the file (exact path) the page displays, and decodeShard (bounds-checked, wrong-file refused).
// Every failure, including a rejected, throwing or malformed channel, is `unavailable`: no retry, no timer. A channel that never
// settles stays pending (no timeout: timers are forbidden); the caller's click then stays pending, never answered.

import { type DefShard, decodeShard } from "../defShard";
import { decodeShardData, parseShardReply, type ShardRequest } from "../messages";
import { parseGithubUrl } from "../route";
import type { PageHint } from "./pageHint";

/** The only extension capability the chunk uses: a one-shot request to the service worker. Injected so tests use a fake. */
export interface RuntimePort {
  sendMessage(message: unknown): Promise<unknown>;
}

/** The commit and file a reply named, accepted only after it equalled the page's own hint exactly. Exact keys, never anything else. */
export type ShardIdentity = { readonly sha: string; readonly path: string };

export type ShardResult =
  | { status: "indexed"; shard: DefShard; identity: ShardIdentity }
  | { status: "partial"; shard: DefShard; identity: ShardIdentity } // a Tier A hit from a tagged partial index (build switch on): always labelled
  | { status: "incomplete"; identity: ShardIdentity } // a partial index: stored, never a hit, never a definitive absence
  | { status: "unindexed" }
  | { status: "stale" }
  | { status: "unavailable" };

const UNAVAILABLE: ShardResult = { status: "unavailable" };

/**
 * `hint` is the page-observed commit (pageHint.ts), read by the caller for THIS request; null when the page gave none (for example
 * after an in-app navigation, where the page's embedded data no longer describes the URL), in which case NOTHING is sent: no reply
 * could be bound to the displayed commit, so the worker is not asked at all. An indexed, partial or incomplete reply is accepted only if it names exactly the commit the
 * page displays (`sha` equals the hint) and exactly the path the page displays (`path` equals the hint path, no suffix match).
 */
export async function requestShard(port: RuntimePort, href: string, hint: PageHint | null): Promise<ShardResult> {
  const route = parseGithubUrl(href);
  if (route === null) return UNAVAILABLE; // nothing is sent for a page that is not a blob route
  if (hint === null) return UNAVAILABLE; // no page hint: nothing is sent, no answer could be bound to the displayed commit
  try {
    const request: ShardRequest = { kind: "shard", href, observed: hint.sha };
    const reply = parseShardReply(await port.sendMessage(request));
    if (reply === null) return UNAVAILABLE;
    if (!reply.ok) return { status: reply.reason === "stale" ? "stale" : "unavailable" }; // stale: page out of date, no answer
    if (reply.status === "unindexed") return { status: "unindexed" };
    if (reply.sha !== hint.sha || reply.path !== hint.path) return UNAVAILABLE;
    if (reply.status === "incomplete")
      return { status: "incomplete", identity: Object.freeze({ sha: reply.sha, path: reply.path }) };
    const bytes = decodeShardData(reply);
    if (bytes === null) return UNAVAILABLE;
    const decoded = decodeShard(bytes, reply.path);
    return decoded.ok
      ? { status: reply.status, shard: decoded.shard, identity: Object.freeze({ sha: reply.sha, path: reply.path }) }
      : UNAVAILABLE;
  } catch {
    return UNAVAILABLE; // closed channel, invalidated extension context, or a synchronous throw
  }
}
