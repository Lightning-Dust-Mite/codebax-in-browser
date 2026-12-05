// Find-usages protocol (CIB-31, ADR-0012 section 11; PROPOSED, behaviour only in the service worker, the client is lazy/usagesClient.ts). It lives beside
// `messages.ts` and not in it because `messages.ts` is imported by the lazy chunk (`lazy/transport.ts`), whose gzip budget has no room
// for a new import (`isSafePath` now lives in pathSafety.ts). Pure; imported by the service worker and, since CIB-27, by the lazy chunk's usages client.
//
// Request `{kind: "usages", href, observed, path, line, start, page}`: exactly these seven keys. `observed` is the hint of ADR-0013
// (untrusted, only able to make the worker refuse). `path`, `line` and `start` select a symbol (the declaring file and the position of
// its name) INSIDE the snapshot the worker itself resolves: the page chooses no key, analyzer or snapshot. A present but malformed
// field makes the request unparseable (`bad-href`). A request that is valid in every field but has NO `observed` key is an unhinted
// request (`parseUnhintedUsagesRequest`): the worker answers it `identity-unverifiable` after the sender check, with no API call.
//
// Reply, strict (`parseUsagesReply`; anything else is null):
//   { ok: true, status: "usages", sha, path, state, total, page, rows }  `sha` is the commit answered for (equal to `observed`), `path`
//        the declaring file asked for; the client accepts only an exact echo of both. `state` is computed in the worker by
//        `usagesState` (ADR-0012 section 5a); raw counters never cross the wire. Only `none` may be shown as "no usages found". `rows`
//        holds at most USAGES_PAGE_SIZE rows `{path, line, start, end}` (paths and positions only, never source text) in the CBXR
//        order; `total` is the symbol's row count for `usages` and `partial` and 0 for `none` and `unknown` (rows are then empty).
//   { ok: true, status: "unindexed" }
//   { ok: false, reason }  the shard reasons except `too-large`, which this query never produces.

import { isSafePath } from "./pathSafety";
import type { UsagesState } from "./analyzer/refCoverage";
import { MAX_COLUMN, MAX_LINE } from "./defShard";
import { FAILURES, MAX_HREF, SHA40, type ShardQueryFailure } from "./messages";
import { type BlobRoute, parseGithubUrl } from "./route";

export const USAGES_PAGE_SIZE = 20;
/** Provisional bound of the page index (ADR-0012 section 11). */
export const MAX_USAGES_PAGE = 4095;
const MAX_TOTAL = 2 ** 31 - 1;

export type UsagesRequest = {
  kind: "usages";
  href: string;
  observed: string;
  path: string;
  line: number;
  start: number;
  page: number;
};
export type ParsedUsagesRequest = { request: UsagesRequest; route: BlobRoute };
/** The request of an unhinted page: valid in every field and carrying no `observed` key. */
export type ParsedUnhintedUsagesRequest = { request: Omit<UsagesRequest, "observed">; route: BlobRoute };

const WITH_OBSERVED = ["kind", "href", "observed", "path", "line", "start", "page"] as const;
const WITHOUT_OBSERVED = WITH_OBSERVED.filter((k) => k !== "observed");

/** True when the message names the usages query (so the service worker routes it here even when it is malformed). */
export function isUsagesQuery(x: unknown): boolean {
  return typeof x === "object" && x !== null && !Array.isArray(x) && (x as { kind?: unknown }).kind === "usages";
}

const isInt = (x: unknown, lo: number, hi: number): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && !Object.is(x, -0) && x >= lo && x <= hi;

function exactKeys(x: unknown, names: readonly string[]): x is Record<string, unknown> {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  const keys = Object.keys(x);
  return keys.length === names.length && names.every((n) => keys.includes(n));
}

function parseFields(x: unknown, withObserved: boolean): ParsedUsagesRequest | ParsedUnhintedUsagesRequest | null {
  if (!exactKeys(x, withObserved ? WITH_OBSERVED : WITHOUT_OBSERVED)) return null;
  const { kind, href, observed, path, line, start, page } = x;
  if (kind !== "usages" || typeof href !== "string" || href.length > MAX_HREF) return null;
  if (withObserved && (typeof observed !== "string" || !SHA40.test(observed))) return null;
  if (
    !isSafePath(path) ||
    !isInt(line, 1, MAX_LINE) ||
    !isInt(start, 0, MAX_COLUMN) ||
    !isInt(page, 0, MAX_USAGES_PAGE)
  )
    return null;
  const route = parseGithubUrl(href);
  if (route === null) return null;
  const base = { kind: "usages" as const, href, path, line, start, page };
  return withObserved ? { request: { ...base, observed: observed as string }, route } : { request: base, route };
}

/** Accept exactly the seven-key request with a 40 lower-case hex `observed`; anything else is null. */
export function parseUsagesRequest(x: unknown): ParsedUsagesRequest | null {
  return parseFields(x, true) as ParsedUsagesRequest | null;
}

/** Accept exactly the six-key request (every field valid, no `observed` key); anything else is null. */
export function parseUnhintedUsagesRequest(x: unknown): ParsedUnhintedUsagesRequest | null {
  return parseFields(x, false) as ParsedUnhintedUsagesRequest | null;
}

export type UsageRow = { path: string; line: number; start: number; end: number };
export type UsagesFailure = Exclude<ShardQueryFailure, "too-large">;
export type UsagesReply =
  | {
      ok: true;
      status: "usages";
      sha: string;
      path: string;
      state: UsagesState;
      total: number;
      page: number;
      rows: UsageRow[];
    }
  | { ok: true; status: "unindexed" }
  | { ok: false; reason: UsagesFailure };

const STATES: readonly string[] = ["usages", "none", "partial", "unknown"];

function parseRow(x: unknown): UsageRow | null {
  if (!exactKeys(x, ["path", "line", "start", "end"])) return null;
  const { path, line, start, end } = x;
  if (!isSafePath(path) || !isInt(line, 1, MAX_LINE) || !isInt(start, 0, MAX_COLUMN) || !isInt(end, 0, MAX_COLUMN))
    return null;
  if (end < start) return null;
  return { path, line, start, end };
}

/** Strict check of a reply on the receiving side: exactly the documented shapes and invariants, nothing else; anything else is null. */
export function parseUsagesReply(x: unknown): UsagesReply | null {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return null;
  const o = x as Record<string, unknown>;
  if (o.ok === false)
    return exactKeys(o, ["ok", "reason"]) &&
      typeof o.reason === "string" &&
      o.reason !== "too-large" &&
      FAILURES.includes(o.reason)
      ? { ok: false, reason: o.reason as UsagesFailure }
      : null;
  if (o.ok !== true) return null;
  if (o.status === "unindexed") return exactKeys(o, ["ok", "status"]) ? { ok: true, status: "unindexed" } : null;
  if (o.status !== "usages" || !exactKeys(o, ["ok", "status", "sha", "path", "state", "total", "page", "rows"]))
    return null;
  const { sha, path, state, total, page, rows } = o;
  if (typeof sha !== "string" || !SHA40.test(sha) || !isSafePath(path)) return null;
  if (typeof state !== "string" || !STATES.includes(state)) return null;
  if (!isInt(total, 0, MAX_TOTAL) || !isInt(page, 0, MAX_USAGES_PAGE) || !Array.isArray(rows)) return null;
  const withRows = state === "usages" || state === "partial";
  // The page is exactly the slice of `total` the page index names; `none` and `unknown` carry no rows and no count.
  const expected = withRows ? Math.min(USAGES_PAGE_SIZE, Math.max(0, total - page * USAGES_PAGE_SIZE)) : 0;
  if (rows.length !== expected || (!withRows && total !== 0)) return null;
  if (state === "usages" && total === 0) return null; // only `none` may mean "no usages"
  const parsed: UsageRow[] = [];
  for (const r of rows) {
    const row = parseRow(r);
    if (row === null) return null;
    parsed.push(row);
  }
  return { ok: true, status: "usages", sha, path, state: state as UsagesState, total, page, rows: parsed };
}
