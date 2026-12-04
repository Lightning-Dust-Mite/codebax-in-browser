// Content-script to service-worker messages (threat model T2). The content script sends ONLY the page href; the service worker
// parses it, resolves the commit itself and builds the snapshot key itself. A request that carries a key, a SHA or any
// other field is rejected, so a compromised page cannot choose which snapshot is answered. Pure and dependency-light.

import { type BlobRoute, parseGithubUrl } from "./route";

export type DefShardRequest = { kind: "defShard"; href: string };
export type ParsedRequest = { request: DefShardRequest; route: BlobRoute };

const MAX_HREF = 2048;

function parseHrefRequest(x: unknown, wanted: string): { href: string; route: BlobRoute } | null {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return null;
  const keys = Object.keys(x);
  if (keys.length !== 2 || !keys.includes("kind") || !keys.includes("href")) return null;
  const { kind, href } = x as Record<string, unknown>;
  if (kind !== wanted || typeof href !== "string" || href.length > MAX_HREF) return null;
  const route = parseGithubUrl(href);
  return route === null ? null : { href, route };
}

/** Accept exactly `{kind: "defShard", href}` where `href` is a supported GitHub blob URL; anything else is null. */
export function parseRequest(x: unknown): ParsedRequest | null {
  const parsed = parseHrefRequest(x, "defShard");
  return parsed === null ? null : { request: { kind: "defShard", href: parsed.href }, route: parsed.route };
}

// ---- Store-only shard query (CIB-27 S1) ------------------------------------------------------------------------------
//
// `{kind: "shard", href}` asks the service worker for the definition shard of the page's own file. It is answered from the shard
// store ONLY: it never downloads, never analyses and never starts the offscreen document (an unindexed snapshot is `unindexed`; indexing
// stays the `defShard` request's job). It resolves the commit at most once per request. The request carries only the href, like
// `defShard`: no key, SHA, analyzer or path, so the page cannot choose which snapshot or which shard is answered.
//
// Reply, one of:
//   { ok: true, status: "indexed", path, size, data }  the shard of `path` (the file in the href) from a COMPLETE snapshot of the
//                                                        commit the service worker resolved. `data` is the shard's `size` bytes as
//                                                        standard base64 (Chromium JSON-serialises extension messages, so a
//                                                        Uint8Array cannot travel). Decode with `decodeShardData`; the bytes are a
//                                                        defShard.ts shard and must still go through `decodeShard(bytes, path)`.
//   { ok: true, status: "unindexed" }                  no complete snapshot for this commit and analyzer, or none holds this
//                                                        file. Not an error: the caller may ask for indexing (`defShard`) if the user
//                                                        did.
//   { ok: false, reason }                              a typed refusal; never a URL, path or free text.
//     "bad-href"              the request is not exactly `{kind: "shard", href}` for a supported GitHub blob URL
//     "forbidden"             the sender is not this extension's top-frame content script on the page the href names
//     "unsupported-language"  the file is not TypeScript/JavaScript (Python while PYTHON_ANALYSIS_ENABLED is false)
//     "too-large"             the stored shard exceeds MAX_SHARD_BYTES and is not sent
//     "rate-limited"          the repository API refused the commit resolution; retry later, not per click
//     "too-many-requests"     the service worker's per-route bound refused: too many distinct routes from this tab or worker in the
//                             current window; a client maps it to `unavailable` and does not retry per click
//     "unavailable"           anything else (unresolvable ref, store unreadable, corrupt shard, unexpected failure)

/** Largest shard the query will send (2 MiB). A bigger one is `too-large`: it is never truncated. */
export const MAX_SHARD_BYTES = 2 * 1024 * 1024;

/** Longest `data` a reply may carry: the base64 length of MAX_SHARD_BYTES (checked before any decoding). */
const MAX_SHARD_DATA_CHARS = 4 * Math.ceil(MAX_SHARD_BYTES / 3);

export type ShardRequest = { kind: "shard"; href: string };
export type ParsedShardRequest = { request: ShardRequest; route: BlobRoute };

export type ShardQueryFailure =
  | "bad-href"
  | "forbidden"
  | "unsupported-language"
  | "too-large"
  | "rate-limited"
  | "too-many-requests"
  | "unavailable";
export type ShardReply =
  | { ok: true; status: "indexed"; path: string; size: number; data: string }
  | { ok: true; status: "unindexed" }
  | { ok: false; reason: ShardQueryFailure };

/** True when the message names the shard query (so the service worker routes it here even when it is malformed). */
export function isShardQuery(x: unknown): boolean {
  return typeof x === "object" && x !== null && !Array.isArray(x) && (x as { kind?: unknown }).kind === "shard";
}

/** Accept exactly `{kind: "shard", href}` where `href` is a supported GitHub blob URL; anything else is null. */
export function parseShardRequest(x: unknown): ParsedShardRequest | null {
  const parsed = parseHrefRequest(x, "shard");
  return parsed === null ? null : { request: { kind: "shard", href: parsed.href }, route: parsed.route };
}

const FAILURES: readonly string[] = [
  "bad-href",
  "forbidden",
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
  if (
    o.status === "indexed" &&
    only("ok", "status", "path", "size", "data") &&
    typeof o.path === "string" &&
    o.path !== "" &&
    typeof o.size === "number" &&
    Number.isSafeInteger(o.size) &&
    o.size >= 0 &&
    o.size <= MAX_SHARD_BYTES &&
    typeof o.data === "string" &&
    o.data.length <= MAX_SHARD_DATA_CHARS
  )
    return { ok: true, status: "indexed", path: o.path, size: o.size, data: o.data };
  return null;
}

/** The shard bytes of an `indexed` reply, or null when `data` is not base64 of exactly `size` bytes. */
export function decodeShardData(reply: Extract<ShardReply, { status: "indexed" }>): Uint8Array | null {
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
