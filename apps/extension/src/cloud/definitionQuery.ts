// Request targets and strict reply parsers of the Cloud definition lookup (CIB-228; Cloud bearer allowlist GET /w/*/repos/*/provider and
// GET /w/*/repos/*/query). Pure: no network, no storage. The reply shapes are NOT_VERIFIED against the real server (taken from the
// server contract as relayed): every parser is exact on purpose, so a reply that differs fails closed to "no answer".

import { CLOUD_POSITION_BASE, type CloudDefTarget } from "../cloudDefMessages";
import { isSafeReplyPath } from "../messages";
import { SHA40 } from "../route";

/** A page of candidates this client asks for; a single location is the only answer it uses. */
export const QUERY_LIMIT = 10;

const MAX_POSITION = 1_000_000;
const KEY_DIGEST = /^[\x21-\x7e]{1,256}$/;

export type Provider = { provider: "local" | "cloud"; pinned?: { sha: string; keyDigest: string } };

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const keysAre = (
  o: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean => {
  const keys = Object.keys(o);
  return required.every((k) => keys.includes(k)) && keys.every((k) => required.includes(k) || optional.includes(k));
};

export const providerTarget = (workspaceId: string, repoId: number): string =>
  `/w/${workspaceId}/repos/${repoId}/provider`;

export function definitionTarget(q: {
  workspaceId: string;
  repoId: number;
  keyDigest: string;
  path: string;
  line: number;
  col: number;
  rid: string;
}): string {
  const e = encodeURIComponent;
  return (
    `/w/${q.workspaceId}/repos/${q.repoId}/query?v=1&kind=definition&key=${e(q.keyDigest)}&path=${e(q.path)}` +
    `&line=${q.line}&col=${q.col}&rid=${e(q.rid)}&limit=${QUERY_LIMIT}`
  );
}

/** `{provider, disclosureVersion, pinned?}` exactly; `pinned` (commit and key) is present only when the server can answer now. */
export function parseProviderBody(body: unknown): Provider | null {
  if (!isObject(body) || !keysAre(body, ["provider", "disclosureVersion"], ["pinned"])) return null;
  const { provider, disclosureVersion, pinned } = body;
  if (provider !== "local" && provider !== "cloud") return null;
  if (
    !Number.isSafeInteger(disclosureVersion) &&
    !(typeof disclosureVersion === "string" && disclosureVersion.length <= 64)
  )
    return null;
  if (!("pinned" in body)) return { provider };
  if (!isObject(pinned) || !keysAre(pinned, ["sha", "keyDigest"])) return null;
  const { sha, keyDigest } = pinned;
  if (typeof sha !== "string" || !SHA40.test(sha) || typeof keyDigest !== "string" || !KEY_DIGEST.test(keyDigest))
    return null;
  return { provider, pinned: { sha, keyDigest } };
}

const position = (n: unknown, min: number): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= MAX_POSITION;

/**
 * The one location of a complete, untruncated `ok` answer for the commit and file that were asked. Anything else is null: a different commit or
 * file, another kind, an `ambiguous` state, a partial or truncated answer, no location or several.
 */
export function parseDefinitionBody(body: unknown, want: { sha: string; path: string }): CloudDefTarget | null {
  if (!isObject(body) || !keysAre(body, ["state", "locations", "truncated", "completeness", "sha", "path", "kind"]))
    return null;
  if (body.state !== "ok" || body.truncated !== false || body.completeness !== "complete") return null;
  if (body.sha !== want.sha || body.path !== want.path || body.kind !== "definition") return null;
  const { locations } = body;
  if (!Array.isArray(locations) || locations.length !== 1 || locations.length > QUERY_LIMIT) return null;
  const loc: unknown = locations[0];
  if (!isObject(loc) || !keysAre(loc, ["path", "line", "column"])) return null;
  const { path, line, column } = loc;
  if (typeof path !== "string" || !isSafeReplyPath(path)) return null;
  if (!position(line, CLOUD_POSITION_BASE.line) || !position(column, CLOUD_POSITION_BASE.column)) return null;
  return { path, line, column };
}

/** The commit the page shows and the file and token position of one click; `repoId` is the numeric GitHub repository id the worker resolved. */
export type CloudDefQuery = { repoId: number; sha: string; path: string; line: number; col: number };

export interface CloudDefinition {
  /** The cheap gate, before any GitHub call is spent: Cloud is on (opt-in AND host permission) and a session token exists. */
  ready(): Promise<boolean>;
  /** Never rejects: null for every reason there is no usable answer (the reason is deliberately not reported). */
  find(query: CloudDefQuery): Promise<CloudDefTarget | null>;
}
