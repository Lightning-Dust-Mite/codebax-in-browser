// Content-script to service-worker messages (threat model T2). The content script sends the page href and, for the shard query, ONE
// optional hint: the commit SHA the page itself displays (`observed`). The service worker parses the href, resolves the commit itself
// and builds the snapshot key itself. A request that carries a key, an analyzer, a path or any other field is rejected, so a
// compromised page cannot choose which snapshot is answered. The hint is untrusted and can only make the worker REFUSE: it never
// selects the commit (CIB-25). Pure and dependency-light.

import { type BlobRoute, parseGithubUrl, SHA40 } from "./route";

export type DefShardRequest = { kind: "defShard"; href: string };
export type ParsedRequest = { request: DefShardRequest; route: BlobRoute };

export const MAX_HREF = 2048;

export { SHA40 };

type ParsedHref = { href: string; route: BlobRoute; observed?: string };

/**
 * The key set is exact: `{kind, href}`, or `{kind, href, observed}` only when `allowObserved` (the shard query). `observed` must be a
 * full lower-case SHA; a present but malformed `observed` makes the whole request unparseable, it is never treated as absent.
 */
function parseHrefRequest(x: unknown, wanted: string, allowObserved: boolean): ParsedHref | null {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return null;
  const keys = Object.keys(x);
  const hasObserved = allowObserved && keys.includes("observed");
  if (keys.length !== (hasObserved ? 3 : 2) || !keys.includes("kind") || !keys.includes("href")) return null;
  const { kind, href, observed } = x as Record<string, unknown>;
  if (kind !== wanted || typeof href !== "string" || href.length > MAX_HREF) return null;
  if (hasObserved && (typeof observed !== "string" || !SHA40.test(observed))) return null;
  const route = parseGithubUrl(href);
  if (route === null) return null;
  return hasObserved ? { href, route, observed: observed as string } : { href, route };
}

/** Accept exactly `{kind: "defShard", href}` where `href` is a supported GitHub blob URL; anything else is null. */
export function parseRequest(x: unknown): ParsedRequest | null {
  const parsed = parseHrefRequest(x, "defShard", false);
  return parsed === null ? null : { request: { kind: "defShard", href: parsed.href }, route: parsed.route };
}

// ---- Store-only shard query (CIB-27 S1) ------------------------------------------------------------------------------
//
// `{kind: "shard", href, observed?}` asks the service worker for the definition shard of the page's own file. It is answered from the
// shard store ONLY: it never downloads, never analyses and never starts the offscreen document (an unindexed snapshot is `unindexed`;
// indexing stays the `defShard` request's job). It resolves the commit at most once per request. The request carries the href and the
// optional `observed` hint: no key, analyzer or path, so the page cannot choose which snapshot or which shard is answered.
//
// `observed` is the full lower-case commit SHA the page displays, read by the content script from the page (untrusted, forgeable by
// the page). It can only make the service worker refuse: an answer requires `observed` to equal the commit the service worker itself
// resolved from the repository API (never a remembered or cached tip), so a stale or forged hint yields `stale`, never another commit.
// A request without the hint is `identity-unverifiable`. A hint that is present but not exactly 40 lower-case hex characters is a
// parse failure (`bad-href`), not a missing hint.
//
// Reply, one of:
//   { ok: true, status: "indexed", sha, path, size, data }  the shard of `path` (the file in the href) from a COMPLETE snapshot of the
//                                                        commit `sha`, which equals the request's `observed`. The client accepts it
//                                                        only if `sha` equals the SHA it displayed and `path` equals the path it
//                                                        displayed exactly. `data` is the shard's `size` bytes as standard base64
//                                                        (Chromium JSON-serialises extension messages, so a Uint8Array cannot
//                                                        travel). Decode with `decodeShardData`; the bytes are a defShard.ts shard and
//                                                        must still go through `decodeShard(bytes, path)`.
//   { ok: true, status: "unindexed" }                  no complete snapshot for this commit and analyzer, or none holds this
//                                                        file. Not an error: the caller may ask for indexing (`defShard`) if the user
//                                                        did.
//   { ok: true, status: "incomplete", sha, path }       the snapshot of commit `sha` is stored as an explicitly PARTIAL index (ADR-0007
//                                                        addendum of 2026-12-07): it is never served as a hit, and a miss in it proves
//                                                        nothing. Not `unindexed` (so no re-offer) and never "no definition". `sha` and
//                                                        `path` echo the verified identity and the client checks both exactly as for
//                                                        `indexed`. A client that predates this status refuses the reply (strict parser)
//                                                        and maps it to `unavailable`.
//   { ok: true, status: "partial", sha, path, size, data } the shard of `path` from an entry stored as a PARTIAL index that carries the
//                                                        current serving tag (ADR-0016 section 6), sent ONLY by a build whose
//                                                        SERVE_PARTIAL_TIER_A switch is on (developer preview, default off) and only when
//                                                        the decoded shard holds no external occurrence. Same shape and checks as `indexed`;
//                                                        the client labels every hit from it as partial, and a miss in it is `incomplete`.
//   { ok: false, reason }                              a typed refusal; never a URL, path or free text.
//     "bad-href"              the request is not `{kind: "shard", href}` or `{kind: "shard", href, observed}` with a supported GitHub blob
//                             URL and, when present, a 40 lower-case hex `observed`
//     "forbidden"             the sender is not this extension's top-frame content script on the page the href names
//     "identity-unverifiable" the request carries no `observed` hint, so the answer cannot be tied to the displayed commit
//     "stale"                 the displayed commit differs from the commit the service worker resolved (the page is out of date, or
//                             the hint is wrong); a client maps it to "page out of date, reload to navigate" and does not retry per click
//     "unsupported-language"  the file is not TypeScript/JavaScript (Python while PYTHON_ANALYSIS_ENABLED is false)
//     "too-large"             the stored shard exceeds MAX_SHARD_BYTES and is not sent
//     "rate-limited"          the repository API refused the commit resolution; retry later, not per click
//     "too-many-requests"     the service worker's per-route bound refused: too many distinct routes from this tab or worker in the
//                             current window; a client maps it to `unavailable` and does not retry per click
//     "unavailable"           anything else (unresolvable ref, store unreadable, corrupt shard, unexpected failure)

/** Longest repository path a reply may name (UTF-16 units), the same bound as navTarget's MAX_PATH. */
const MAX_REPLY_PATH = 4096;

/** A displayed-file path a reply may name: non-empty, bounded, and free of C0 control characters and DEL. */
export function isSafeReplyPath(path: string): boolean {
  if (path === "" || path.length > MAX_REPLY_PATH) return false;
  for (let i = 0; i < path.length; i++) {
    const c = path.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
  }
  return true;
}

/** Largest shard the query will send (2 MiB). A bigger one is `too-large`: it is never truncated. */
export const MAX_SHARD_BYTES = 2 * 1024 * 1024;

/** Longest `data` a reply may carry: the base64 length of MAX_SHARD_BYTES (checked before any decoding). */
const MAX_SHARD_DATA_CHARS = 4 * Math.ceil(MAX_SHARD_BYTES / 3);

export type ShardRequest = { kind: "shard"; href: string; observed?: string };
export type ParsedShardRequest = { request: ShardRequest; route: BlobRoute };

export type ShardQueryFailure =
  | "bad-href"
  | "forbidden"
  | "identity-unverifiable"
  | "stale"
  | "unsupported-language"
  | "too-large"
  | "rate-limited"
  | "too-many-requests"
  | "unavailable";
export type ShardReply =
  | { ok: true; status: "indexed"; sha: string; path: string; size: number; data: string }
  | { ok: true; status: "partial"; sha: string; path: string; size: number; data: string }
  | { ok: true; status: "unindexed" }
  | { ok: true; status: "incomplete"; sha: string; path: string }
  | { ok: false; reason: ShardQueryFailure };

/** True when the message names the shard query (so the service worker routes it here even when it is malformed). */
export function isShardQuery(x: unknown): boolean {
  return typeof x === "object" && x !== null && !Array.isArray(x) && (x as { kind?: unknown }).kind === "shard";
}

/**
 * Accept exactly `{kind: "shard", href}` or `{kind: "shard", href, observed}` where `href` is a supported GitHub blob URL and
 * `observed` is a 40 lower-case hex SHA; anything else is null.
 */
export function parseShardRequest(x: unknown): ParsedShardRequest | null {
  const parsed = parseHrefRequest(x, "shard", true);
  if (parsed === null) return null;
  const request: ShardRequest =
    parsed.observed === undefined
      ? { kind: "shard", href: parsed.href }
      : { kind: "shard", href: parsed.href, observed: parsed.observed };
  return { request, route: parsed.route };
}

export const FAILURES: readonly string[] = [
  "bad-href",
  "forbidden",
  "identity-unverifiable",
  "stale",
  "unsupported-language",
  "too-large",
  "rate-limited",
  "too-many-requests",
  "unavailable",
];

/** Strict check of a reply on the receiving side: exactly the documented shapes, nothing else; anything else is null. */
export function parseShardReply(x: unknown): ShardReply | null {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return null;
  const o = x as Record<string, unknown>;
  const keys = Object.keys(o);
  const only = (...names: string[]): boolean => keys.length === names.length && names.every((n) => keys.includes(n));
  if (o.ok === false)
    return only("ok", "reason") && typeof o.reason === "string" && FAILURES.includes(o.reason)
      ? { ok: false, reason: o.reason as ShardQueryFailure }
      : null;
  if (o.ok !== true) return null;
  if (o.status === "unindexed") return only("ok", "status") ? { ok: true, status: "unindexed" } : null;
  if (o.status === "incomplete")
    return only("ok", "status", "sha", "path") &&
      typeof o.sha === "string" &&
      SHA40.test(o.sha) &&
      typeof o.path === "string" &&
      isSafeReplyPath(o.path)
      ? { ok: true, status: "incomplete", sha: o.sha, path: o.path }
      : null;
  if (
    (o.status === "indexed" || o.status === "partial") &&
    only("ok", "status", "sha", "path", "size", "data") &&
    typeof o.sha === "string" &&
    SHA40.test(o.sha) &&
    typeof o.path === "string" &&
    isSafeReplyPath(o.path) &&
    typeof o.size === "number" &&
    Number.isSafeInteger(o.size) &&
    o.size >= 0 &&
    o.size <= MAX_SHARD_BYTES &&
    typeof o.data === "string" &&
    o.data.length <= MAX_SHARD_DATA_CHARS
  )
    return { ok: true, status: o.status, sha: o.sha, path: o.path, size: o.size, data: o.data };
  return null;
}

/** The shard bytes of an `indexed` or `partial` reply, or null when `data` is not base64 of exactly `size` bytes. */
export function decodeShardData(reply: Extract<ShardReply, { status: "indexed" | "partial" }>): Uint8Array | null {
  try {
    const bin = atob(reply.data);
    if (bin.length !== reply.size) return null;
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export type Sender = { id?: string | undefined; url?: string | undefined; frameId?: number | undefined; tab?: unknown };

function withoutHash(href: string): string | null {
  try {
    const u = new URL(href);
    u.hash = "";
    return u.href;
  } catch {
    return null;
  }
}

/**
 * A message is answered only when it comes from this extension's own content script, in the top frame of a github.com page,
 * and the href it names is the page it was sent from (ignoring the fragment): a content script cannot be used to ask about
 * another repository's snapshot while running on this page.
 */
export function validateSender(sender: Sender, runtimeId: string, href: string): boolean {
  if (runtimeId === "" || sender.id !== runtimeId || sender.frameId !== 0 || sender.tab === undefined) return false;
  if (typeof sender.url !== "string") return false;
  const a = withoutHash(sender.url);
  const b = withoutHash(href);
  return a !== null && a === b && new URL(sender.url).origin === "https://github.com";
}
