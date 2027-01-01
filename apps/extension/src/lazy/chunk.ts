// Lazy chunk core (CIB-27): token under a point -> lookup request -> typed outcome. Declarations only, no top-level effects:
// the bootstrap may run this module's code at page load, so everything happens inside the functions below.

import { parseGithubUrl } from "../route";
import { type CaretResolver, hitTestPoint, type UnsupportedReason } from "./domHit";
import type { DefinitionTarget, LookupClient } from "./lookup";
import type { ShardIdentity } from "./transport";

export type ChunkDeps = {
  root: ParentNode;
  resolver: CaretResolver;
  client: LookupClient;
  getHref: () => string;
};

export type ChunkOutcome =
  | {
      kind: "answer";
      token: { line: number; start: number; end: number; text: string };
      target: DefinitionTarget | null;
      /** The {sha, path} the worker's reply named; the controller compares it with the page before it acts. */
      identity: ShardIdentity;
      /** The target comes from a tagged partial index: the controller labels it and never navigates without an explicit Open. */
      partial?: true;
      /** The target was computed by the signed-in Cloud: the controller only offers it. */
      cloud?: true;
    }
  | { kind: "no-token" }
  | { kind: "not-a-blob-route" }
  | { kind: "unsupported-dom"; reason: UnsupportedReason }
  | { kind: "refused" }
  | { kind: "stale" } // the page shows a commit that is no longer current: say "page out of date", never navigate
  | { kind: "unavailable" }
  | { kind: "external"; identity?: ShardIdentity } // the definition is outside the snapshot (library, stdlib): never navigate
  | { kind: "abstain"; identity?: ShardIdentity } // the indexer knows the token but gives no answer (dynamic, unresolved)
  | { kind: "unindexed" } // no complete snapshot of this commit: nothing was asked for indexing
  | { kind: "no-symbol"; identity?: ShardIdentity }
  | { kind: "incomplete"; identity?: ShardIdentity }; // a partial index cannot answer: never a definitive absence // the shard has no occurrence under the token

export type Chunk = { lookupAt(x: number, y: number): Promise<ChunkOutcome> };

export function createChunk(deps: ChunkDeps): Chunk {
  return {
    async lookupAt(x, y) {
      const href = deps.getHref();
      if (parseGithubUrl(href) === null) return { kind: "not-a-blob-route" };
      const hit = hitTestPoint(deps.root, deps.resolver, x, y);
      if (hit.kind !== "token") return hit;
      try {
        // Only the href and the position go into the lookup request. The one DOM-derived value, the page-observed commit hint, is read
        // by the transport (pageHint.ts) as an untrusted hint that can only make the service worker refuse.
        const reply = await deps.client.lookup({ href, line: hit.line, start: hit.start, end: hit.end });
        if (!reply.ok) return { kind: reply.reason };
        if ("status" in reply)
          return reply.identity === undefined
            ? { kind: reply.status }
            : { kind: reply.status, identity: reply.identity };
        return {
          kind: "answer",
          token: { line: hit.line, start: hit.start, end: hit.end, text: hit.text },
          target: reply.target,
          identity: reply.identity,
          ...(reply.partial === true ? { partial: true as const } : {}),
          ...(reply.cloud === true ? { cloud: true as const } : {}),
        };
      } catch {
        return { kind: "unavailable" }; // a closed port or a failed transport is never an answer
      }
    },
  };
}
