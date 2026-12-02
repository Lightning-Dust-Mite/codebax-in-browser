// Content-script to service-worker messages (threat model T2). The content script sends ONLY the page href; the service worker
// parses it, resolves the commit itself and builds the snapshot key itself. A request that carries a key, a SHA or any
// other field is rejected, so a compromised page cannot choose which snapshot is answered. Pure and dependency-light.

import { type BlobRoute, parseGithubUrl } from "./route";

export type DefShardRequest = { kind: "defShard"; href: string };
export type ParsedRequest = { request: DefShardRequest; route: BlobRoute };

const MAX_HREF = 2048;

/** Accept exactly `{kind: "defShard", href}` where `href` is a supported GitHub blob URL; anything else is null. */
export function parseRequest(x: unknown): ParsedRequest | null {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return null;
  const keys = Object.keys(x);
  if (keys.length !== 2 || !keys.includes("kind") || !keys.includes("href")) return null;
  const { kind, href } = x as Record<string, unknown>;
  if (kind !== "defShard" || typeof href !== "string" || href.length > MAX_HREF) return null;
  const route = parseGithubUrl(href);
  return route === null ? null : { request: { kind, href }, route };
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
