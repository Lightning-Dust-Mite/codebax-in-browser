import { lookup as shardLookup } from "../defShard";
import { parseGithubUrl } from "../route";
import { routeKey } from "../routeWatch";
import type { CloudSource } from "./cloudDefClient";
import type { PageHint } from "./pageHint";
import type { ShardIdentity, ShardResult } from "./transport";

// Lookup contract between the lazy chunk and the shard client below (the transport is transport.ts).
// A request carries the page href and the token POSITION only: never a key, a path or text read from the page (threat model T2/T3).
// The one authorized exception is the shard query's `observed` field, the commit SHA the page displays: an untrusted hint that can
// only make the service worker refuse (see messages.ts). The service worker re-parses the href and resolves the commit itself.

export type LookupRequest = {
  readonly href: string;
  readonly line: number;
  readonly start: number;
  readonly end: number;
};

export type DefinitionTarget = { readonly path: string; readonly line: number; readonly start: number };

/** Answers that are not a definition: no navigation target, but the UI may say why. */
export type LookupStatus = "external" | "abstain" | "unindexed" | "no-symbol" | "incomplete";

/**
 * An answer from a held shard names the {sha, path} that shard was validated for (transport.ts); `unindexed` has no shard and so no
 * identity. The caller compares the identity with the page before acting on the answer.
 */
export type LookupReply =
  | {
      readonly ok: true;
      readonly target: DefinitionTarget | null;
      readonly identity: ShardIdentity;
      /** Served from a tagged partial index: the caller labels it; it never stands for a complete answer. */
      readonly partial?: true;
      /** Computed by the signed-in Cloud, not checked on this device: the caller only OFFERS it and never navigates on its own. */
      readonly cloud?: true;
    }
  | { readonly ok: true; readonly status: LookupStatus; readonly identity?: ShardIdentity }
  | { readonly ok: false; readonly reason: "unavailable" | "refused" | "stale" };

export interface LookupClient {
  /** May reject or never settle (closed port, killed worker). The caller maps both to `unavailable`, never to an answer. */
  lookup(request: LookupRequest): Promise<LookupReply>;
}

/** Placeholder until the transport exists: every lookup is `unavailable`. */
export const unavailableClient: LookupClient = {
  lookup: () => Promise.resolve({ ok: false, reason: "unavailable" }),
};

/** Where the shard of a page comes from: asked once per route. Never rejects in practice; a rejection is treated as `unavailable`. */
export type ShardSource = (href: string, hint: PageHint | null) => Promise<ShardResult>;

/** Reads the page-observed hint NOW (every lookup): the held shard is valid only for the (route, hint) it was requested with. */
export type HintReader = (href: string) => PageHint | null;

export interface ShardClient extends LookupClient {
  /** Starts the one request for the route of `href` (user intent). A no-op when this route already has a request or a shard. */
  prime(href: string): void;
  /** Releases the held shard and forgets the route (called on navigation). */
  drop(): void;
}

const UNAVAILABLE: LookupReply = { ok: false, reason: "unavailable" };

/**
 * In-memory shard client: ONE source call per route; every lookup after that is a local binary search with no message. The shard
 * is keyed by the route (owner/repo/ref-and-path, fragment ignored); a lookup for another route drops it first. A reply that
 * arrives after its route was dropped is never used for another route. Failure and `unindexed` are held for the route too, so
 * a failed channel is not retried per click.
 *
 * `cloud` (only in a build with a Cloud origin) is asked on each click whose held answer is `unindexed`, never for any other answer. Its answer is
 * never held: a miss, a failure or a drifted route leaves the local `unindexed`.
 */
export function createShardClient(source: ShardSource, readHint: HintReader, cloud?: CloudSource): ShardClient {
  type Held = { readonly key: string; readonly result: Promise<ShardResult> };
  let held: Held | null = null;

  async function ask(href: string, hint: PageHint | null): Promise<ShardResult> {
    try {
      return await source(href, hint);
    } catch {
      return { status: "unavailable" };
    }
  }

  function ensure(href: string): Held | null {
    const key = routeKey(parseGithubUrl(href));
    if (key === null) {
      held = null;
      return null;
    }
    // The hint is re-read on every call. The held entry is keyed by (route, observed sha, displayed path): when the page re-renders the
    // same URL at another commit (a push, then a same-URL navigation) the old shard is dropped and the page is asked again, so a shard
    // is never answered for a commit the page no longer shows. A hint that is now absent or inconsistent is a key of its own.
    const hint = readHint(href);
    const full = `${key}\n${hint?.sha}\n${hint?.path}`;
    if (held?.key !== full) held = { key: full, result: ask(href, hint) };
    return held;
  }

  return {
    prime(href) {
      ensure(href);
    },
    drop() {
      held = null;
    },
    async lookup(request) {
      const mine = ensure(request.href);
      if (mine === null) return UNAVAILABLE;
      const r = await mine.result;
      if (held !== mine) return UNAVAILABLE; // the route changed while this click waited: never answer from another page
      if (r.status === "incomplete") return { ok: true, status: "incomplete", identity: r.identity };
      if (r.status === "unindexed" && cloud !== undefined) {
        const hint = readHint(request.href);
        const hit =
          hint === null ? null : await cloud(request.href, hint, request.line, request.start).catch(() => null);
        if (held !== mine) return UNAVAILABLE;
        if (hit !== null) return { ok: true, target: hit.target, identity: hit.identity, cloud: true };
      }
      if (r.status !== "indexed" && r.status !== "partial")
        return r.status === "unindexed" ? { ok: true, status: r.status } : { ok: false, reason: r.status };
      const hit = shardLookup(r.shard, request.line, request.start);
      const identity = r.identity;
      // A miss, an abstain or an external occurrence in a partial shard proves nothing: `incomplete`, never absence.
      if (r.status === "partial") {
        if (hit?.kind !== "definition") return { ok: true, status: "incomplete", identity };
        return { ok: true, target: { path: hit.path, line: hit.line, start: hit.start }, identity, partial: true };
      }
      if (hit === null) return { ok: true, status: "no-symbol", identity };
      if (hit.kind === "definition")
        return { ok: true, target: { path: hit.path, line: hit.line, start: hit.start }, identity };
      return { ok: true, status: hit.kind, identity };
    },
  };
}
