// Cloud definition query (CIB-228), content script <-> service worker. `{kind: "cloudDef", href, observed, line, col}` asks whether the
// signed-in Cloud can answer ONE click in a file this device has no local index for. Like the shard query it carries the page href, the
// page-observed commit (required: an untrusted hint that can only make the worker refuse) and the token position, never a path or a key;
// the worker takes the path and the repository from its own resolution of the href.
//
// Reply, one of:
//   { ok: true, status: "cloud", sha, path, target: {path, line, column} }  a Cloud answer for the file `path` at commit `sha` (both echo
//        what the worker verified against the page hint). OFFER-ONLY on the client: labelled "not checked on this device", never cached.
//   { ok: true, status: "unindexed" }  no Cloud answer, for whatever reason (off, signed out, not pinned, a miss, a failure): the local
//        `unindexed` stands. The reason is deliberately not sent.
//   { ok: false, reason: "bad-href" | "forbidden" }

import { isSafeReplyPath } from "./messages";
import { type BlobRoute, parseGithubUrl, SHA40 } from "./route";

/**
 * Line and column base of the Cloud wire AND of the local definition target (a 1-based line, a 0-based UTF-16 column: definitionController.ts
 * accepts token.line >= 1 and token.start >= 0). NOT_VERIFIED against the server, whose base is undocumented (its fixture query line=2 col=19
 * answers line 1 column 13, which fits either). If the server turns out to differ, this is the one place to change, with the mapping.
 */
export const CLOUD_POSITION_BASE = { line: 1, column: 0 } as const;

const MAX_HREF = 2048;
const MAX_POSITION = 1_000_000;

export type CloudDefRequest = { kind: "cloudDef"; href: string; observed: string; line: number; col: number };
export type CloudDefTarget = { path: string; line: number; column: number };
export type CloudDefReply =
  | { ok: true; status: "cloud"; sha: string; path: string; target: CloudDefTarget }
  | { ok: true; status: "unindexed" }
  | { ok: false; reason: "bad-href" | "forbidden" };

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const hasExactKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(o).length === keys.length && keys.every((k) => k in o);
const inRange = (n: unknown, min: number): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= MAX_POSITION;

/** True when the message names this query (so the worker routes it here even when it is malformed). */
export const isCloudDefQuery = (x: unknown): boolean => isObject(x) && x["kind"] === "cloudDef";

/** Accept exactly `{kind, href, observed, line, col}` for a supported blob URL; anything else is null. */
export function parseCloudDefRequest(x: unknown): { request: CloudDefRequest; route: BlobRoute } | null {
  if (!isObject(x) || !hasExactKeys(x, ["kind", "href", "observed", "line", "col"]) || x["kind"] !== "cloudDef")
    return null;
  const { href, observed, line, col } = x;
  if (typeof href !== "string" || href.length > MAX_HREF) return null;
  if (typeof observed !== "string" || !SHA40.test(observed)) return null;
  if (!inRange(line, CLOUD_POSITION_BASE.line) || !inRange(col, CLOUD_POSITION_BASE.column)) return null;
  const route = parseGithubUrl(href);
  return route === null ? null : { request: { kind: "cloudDef", href, observed, line, col }, route };
}

/** Strict check of a reply on the receiving side: exactly the documented shapes; anything else is null. */
export function parseCloudDefReply(x: unknown): CloudDefReply | null {
  if (!isObject(x)) return null;
  if (x["ok"] === false)
    return hasExactKeys(x, ["ok", "reason"]) && (x["reason"] === "bad-href" || x["reason"] === "forbidden")
      ? { ok: false, reason: x["reason"] }
      : null;
  if (x["ok"] !== true) return null;
  if (x["status"] === "unindexed") return hasExactKeys(x, ["ok", "status"]) ? { ok: true, status: "unindexed" } : null;
  if (x["status"] !== "cloud" || !hasExactKeys(x, ["ok", "status", "sha", "path", "target"])) return null;
  const { sha, path, target } = x;
  if (typeof sha !== "string" || !SHA40.test(sha) || typeof path !== "string" || !isSafeReplyPath(path)) return null;
  if (!isObject(target) || !hasExactKeys(target, ["path", "line", "column"])) return null;
  const { path: tp, line, column } = target;
  if (typeof tp !== "string" || !isSafeReplyPath(tp)) return null;
  if (!inRange(line, CLOUD_POSITION_BASE.line) || !inRange(column, CLOUD_POSITION_BASE.column)) return null;
  return { ok: true, status: "cloud", sha, path, target: { path: tp, line, column } };
}
