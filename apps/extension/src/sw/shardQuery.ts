// Store-only shard query (CIB-27 S1). Answers `{kind: "shard", href, observed?}` from the shard store and nothing else: this module has no
// dependency on the snapshot loader, the analyzer or the offscreen document, so it cannot download, analyse or start anything. Order is
// fixed and every step fails closed (CIB-25 Option A):
//   1 parse (a malformed `observed` is `bad-href`), 2 sender check (the same one `defShard` uses),
//   3 no `observed` hint -> `identity-unverifiable` (any route type; no API call),
//   4 SHA URL whose `observed` is not the URL's SHA -> `stale` (no API call),
//   5 the per-route request bound and ONE commit resolution through the budgeted repository API (every API call is charged to the
//     tab and the worker in call units, and none is made during a rate-limit cool-down, see callBudget.ts; a branch tip is read fresh for
//     every request, never remembered, see routeBound.ts and refMemo.ts),
//   6 `identifyCommit`, 7 the resolved commit is not `observed` -> `stale`,
//   8 language, then a store lookup bound to that commit (which equals `observed`) and the analyzer chosen from the file path,
//   9 the reply echoes the commit `sha` and the `path`.
// The hint only ever makes this module REFUSE: it never selects the commit. An answer needs the displayed commit to equal the commit
// the repository reports now, so a page loaded before a push, a force-pushed branch and a forged hint all end in `stale`.
//
// The store is opened for the request and closed after it; nothing is kept between calls and nothing runs on a timer.
//
// The configuration fingerprint is part of the stored key but is only known after a download, so it is not matched here. Instead the
// lookup requires an exact match on host, repository id, commit, analyzer id and version and schema version, and refuses to guess when
// more than one complete snapshot matches (different fingerprints for one commit): that answer is `unindexed`.
//
// A snapshot stored as an explicitly PARTIAL index (ADR-0007 addendum of 2026-12-07) is found by the same exact identity but is never
// served under the default policy (A6, A8): the reply is `incomplete`, whatever the file, and its shard is not even read. Only a build with
// the Tier A switch on (ADR-0016 section 6.2) serves a hit from it, as `partial`, and only from an entry carrying the CURRENT serving tag.

import { type AnalyzerLanguage, languageOfPath, PY_ANALYZER, TS_ANALYZER } from "../analyzer/analysisKey";
import { decodeShard, FLAG_EXTERNAL } from "../defShard";
import {
  MAX_SHARD_BYTES,
  parseShardRequest,
  type Sender,
  type ShardQueryFailure,
  type ShardReply,
  validateSender,
} from "../messages";
import { type GithubApi, resolveRoute } from "../refResolver";
import type { BlobRoute } from "../route";
import { identifyCommit, SNAPSHOT_SCHEMA_VERSION } from "../snapshot";
import { SERVING_TAG, type ShardStore } from "../store/shardStore";
import type { CacheStats } from "./cacheStats";
import { type CallBudget, type CallRefusal, tabBucket } from "./callBudget";
import type { DecodedCache } from "./decodedCache";
import type { RefMemo } from "./refMemo";
import type { RouteBound } from "./routeBound";
import { type CallGate, coalescedApi, type TipCoalescer } from "./tipReads";

export type ShardQueryDeps = {
  /** Fresh adapter per resolution: its repository-id pin must not outlive one request. */
  createApi: () => GithubApi;
  /** Opens the shard store for this request. The query closes it. */
  openStore: () => Promise<Pick<ShardStore, "list" | "getShard" | "close">>;
  runtimeId: string;
  /** Per-route request bound; ONE instance for the worker lifetime (see routeBound.ts). Applied after the sender check. */
  bound: RouteBound;
  /** Window memo of the repository id and tag names of a branch route (never a tip); ONE instance for the worker lifetime. */
  refMemo: RefMemo;
  /** Per-tab and aggregate call budgets and the rate-limit cool-down; ONE instance for the worker lifetime (see callBudget.ts). */
  budget: CallBudget;
  /** Single flight of branch-tip reads across requests and tabs; ONE instance for the worker lifetime (see tipReads.ts). */
  tips: TipCoalescer;
  /** Bounded cache of decoded immutable shards (decodedCache.ts); ONE instance for the worker lifetime. Absent: every request decodes. */
  decoded?: DecodedCache;
  /** Diagnostic counters (cacheStats.ts); a read of the store that finds or misses the displayed commit is counted. Absent: nothing counted. */
  stats?: CacheStats;
  /**
   * Build-time switch (swWiring.ts SERVE_PARTIAL_TIER_A, ADR-0016 section 6.2): off (absent or false) never answers `partial`. On, a partial entry
   * that carries the current serving tag answers `partial` for a shard that exists and holds no external occurrence; every other partial case
   * stays `incomplete`.
   */
  servePartialTierA?: boolean;
  /** Same switch as `SwDeps.pythonEnabled`: off (absent or false) answers a Python file `unsupported-language`. */
  pythonEnabled?: boolean;
};

const fail = (reason: ShardQueryFailure): ShardReply => ({ ok: false, reason });

/** Standard base64 of `bytes`, in chunks so a 2 MiB shard does not overflow the argument limit. */
export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function analyzerFor(language: AnalyzerLanguage): { id: string; version: string } {
  return language === "python" ? PY_ANALYZER : TS_ANALYZER;
}

/**
 * One resolution. A branch route reads its tip fresh and may reuse the remembered repository id and tag names; a SHA route resolves
 * from scratch (its outcome is remembered by the route bound).
 */
function resolveFresh(
  deps: ShardQueryDeps,
  route: BlobRoute,
  ticket: number,
  gate: CallGate,
): ReturnType<typeof resolveRoute> {
  const api = coalescedApi(deps.createApi(), deps.tips, ticket, gate);
  if (route.sha !== undefined) {
    const idRead = deps.refMemo.beginRepoId(route);
    return resolveRoute(route, api, undefined, undefined, idRead);
  }
  const read = deps.refMemo.begin(route);
  return resolveRoute(route, api, read.known, read.save);
}

type Displayed =
  | { ok: true; repoId: number; identity: { sha: string; path: string } }
  | { ok: false; reason: Exclude<ShardQueryFailure, "too-large"> };

/**
 * Steps 4 to 7 of the order above, shared with the `usages` query (usagesQuery.ts): a SHA URL whose `observed` is not the URL's SHA is
 * `stale` with no API call; then the per-route bound and ONE budgeted commit resolution (a branch tip is read fresh, after `ticket`
 * was taken); then `identifyCommit`; a resolved commit that is not `observed` is `stale`. The hint only ever makes this refuse.
 */
export async function resolveDisplayed(
  deps: ShardQueryDeps,
  route: BlobRoute,
  observed: string,
  sender: Sender,
  ticket: number,
): Promise<Displayed> {
  if (route.sha !== undefined && observed !== route.sha) return { ok: false, reason: "stale" };
  const rawTab = (sender.tab as { id?: unknown } | undefined)?.id;
  const tabId = typeof rawTab === "number" ? rawTab : undefined;
  let refusal: CallRefusal | undefined;
  const gate: CallGate = {
    budget: deps.budget,
    tab: tabBucket(tabId),
    refused: (reason) => {
      refusal = reason;
    },
  };
  const resolved = await deps.bound.resolve(tabId, route, async () => {
    const result = await resolveFresh(deps, route, ticket, gate);
    // A call refused by the budget reaches the resolver as `rate-limited`; the real reason is kept here.
    return refusal === "too-many-requests" ? { ok: false as const, reason: "too-many-requests" as const } : result;
  });
  if (!resolved.ok) {
    if (resolved.reason === "too-many-requests") return { ok: false, reason: "too-many-requests" };
    return { ok: false, reason: resolved.reason === "rate-limited" ? "rate-limited" : "unavailable" };
  }
  const identity = identifyCommit(route, resolved.resolution);
  if (!identity.ok) return { ok: false, reason: "unavailable" };
  if (identity.sha !== observed) return { ok: false, reason: "stale" };
  return { ok: true, repoId: resolved.repoId, identity };
}

/**
 * The ONE snapshot whose key equals host, repository id, commit, analyzer id and version and schema version. Zero or several
 * matches (different fingerprints for one commit) are `undefined`: never a guess. A complete match wins; a partial entry is considered
 * only when no complete match exists, and several matches of the same completeness are still `undefined` (ADR-0007 A3). The caller must
 * look at `completeness`: a partial entry is never a source of hits under the default policy.
 */
export async function exactSnapshot(
  store: Pick<ShardStore, "list">,
  repoId: number,
  sha: string,
  analyzer: { id: string; version: string },
): Promise<Awaited<ReturnType<ShardStore["list"]>>[number] | undefined> {
  const all = (await store.list({ includePartial: true })).filter(
    (e) =>
      e.key.host === "github.com" &&
      e.key.repoId === repoId &&
      e.key.sha === sha &&
      e.key.analyzer.id === analyzer.id &&
      e.key.analyzer.version === analyzer.version &&
      e.key.schemaVersion === SNAPSHOT_SCHEMA_VERSION,
  );
  const complete = all.filter((e) => e.completeness === "complete");
  const matches = complete.length > 0 ? complete : all;
  return matches.length === 1 ? matches[0] : undefined;
}

/** Never rejects: an unexpected failure of any dependency is `unavailable`. */
export async function handleShardQuery(deps: ShardQueryDeps, message: unknown, sender: Sender): Promise<ShardReply> {
  try {
    const ticket = deps.tips.arrive(); // arrival order for the tip single flight: before any await
    const parsed = parseShardRequest(message);
    if (parsed === null) return fail("bad-href");
    if (!validateSender(sender, deps.runtimeId, parsed.request.href)) return fail("forbidden");
    const { route } = parsed;
    const observed = parsed.request.observed;
    if (observed === undefined) return fail("identity-unverifiable");
    const displayed = await resolveDisplayed(deps, route, observed, sender, ticket);
    if (!displayed.ok) return fail(displayed.reason);
    const { repoId, identity } = displayed;
    const language = languageOfPath(identity.path);
    if (language === null || (language === "python" && deps.pythonEnabled !== true))
      return fail("unsupported-language");
    const analyzer = analyzerFor(language);
    const store = await deps.openStore();
    try {
      const entry = await exactSnapshot(store, repoId, identity.sha, analyzer);
      if (entry === undefined) {
        deps.stats?.miss();
        return { ok: true, status: "unindexed" };
      }
      // A6/A8: a partial entry is never served by default; a miss in it proves nothing, so `incomplete`, never `unindexed` or "not found".
      const partial = entry.completeness === "partial";
      const incomplete: ShardReply = { ok: true, status: "incomplete", sha: identity.sha, path: identity.path };
      if (partial && !(deps.servePartialTierA === true && entry.serving === SERVING_TAG)) return incomplete;
      const got = await store.getShard(entry.key, identity.path, partial ? { acceptPartial: true } : undefined);
      // Serving a partial entry fails closed to `incomplete` at every step: no shard, an oversized or undecodable one, or any external occurrence.
      if (partial && (!got.ok || got.serving !== SERVING_TAG)) return incomplete;
      if (!got.ok) {
        if (got.reason === "missing") deps.stats?.miss();
        return got.reason === "missing" ? { ok: true, status: "unindexed" } : fail("unavailable");
      }
      deps.stats?.hit();
      if (got.bytes.byteLength > MAX_SHARD_BYTES) return partial ? incomplete : fail("too-large");
      const bytes = got.bytes;
      const decoded =
        deps.decoded === undefined
          ? decodeShard(bytes, identity.path)
          : deps.decoded.decode("def", entry.key, identity.path, bytes, () => decodeShard(bytes, identity.path));
      if (!decoded.ok) return partial ? incomplete : fail("unavailable");
      if (partial && decoded.shard.flags.some((f) => (f & FLAG_EXTERNAL) !== 0)) return incomplete;
      return {
        ok: true,
        status: partial ? "partial" : "indexed",
        sha: identity.sha,
        path: identity.path,
        size: got.bytes.byteLength,
        data: toBase64(got.bytes),
      };
    } finally {
      store.close();
    }
  } catch {
    return fail("unavailable");
  }
}
