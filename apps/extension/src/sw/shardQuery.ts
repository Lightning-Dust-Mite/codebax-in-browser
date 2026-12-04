// Store-only shard query (CIB-27 S1). Answers `{kind: "shard", href}` from the shard store and nothing else: this module has no
// dependency on the snapshot loader, the analyzer or the offscreen document, so it cannot download, analyse or start anything. Order is
// fixed and every step fails closed: parse, sender check (the same one `defShard` uses), the per-route request bound, ONE commit
// resolution (at most one per tab and route per window, see routeBound.ts) through the rate-limit aware repository API, then a store lookup bound to that commit and the analyzer chosen from the file path.
//
// The store is opened for the request and closed after it; nothing is kept between calls and nothing runs on a timer.
//
// The configuration fingerprint is part of the stored key but is only known after a download, so it is not matched here. Instead the
// lookup requires an exact match on host, repository id, commit, analyzer id and version and schema version, and refuses to guess when
// more than one complete snapshot matches (different fingerprints for one commit): that answer is `unindexed`.

import { type AnalyzerLanguage, languageOfPath, PY_ANALYZER, TS_ANALYZER } from "../analyzer/analysisKey";
import { decodeShard, VERSION as SHARD_SCHEMA_VERSION } from "../defShard";
import {
  MAX_SHARD_BYTES,
  parseShardRequest,
  type Sender,
  type ShardQueryFailure,
  type ShardReply,
  validateSender,
} from "../messages";
import { type GithubApi, resolveRoute } from "../refResolver";
import { identifyCommit } from "../snapshot";
import type { ShardStore } from "../store/shardStore";
import type { RouteBound } from "./routeBound";

export type ShardQueryDeps = {
  /** Fresh adapter per resolution: its repository-id pin must not outlive one request. */
  createApi: () => GithubApi;
  /** Opens the shard store for this request. The query closes it. */
  openStore: () => Promise<Pick<ShardStore, "list" | "getShard" | "close">>;
  runtimeId: string;
  /** Per-route request bound; ONE instance for the worker lifetime (see routeBound.ts). Applied after the sender check. */
  bound: RouteBound;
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

function analyzerFor(language: AnalyzerLanguage): { id: string; version: string } {
  return language === "python" ? PY_ANALYZER : TS_ANALYZER;
}

/** Never rejects: an unexpected failure of any dependency is `unavailable`. */
export async function handleShardQuery(deps: ShardQueryDeps, message: unknown, sender: Sender): Promise<ShardReply> {
  try {
    const parsed = parseShardRequest(message);
    if (parsed === null) return fail("bad-href");
    if (!validateSender(sender, deps.runtimeId, parsed.request.href)) return fail("forbidden");
    const { route } = parsed;
    const tabId = (sender.tab as { id?: unknown } | undefined)?.id;
    const resolved = await deps.bound.resolve(typeof tabId === "number" ? tabId : undefined, route, () =>
      resolveRoute(route, deps.createApi()),
    );
    if (!resolved.ok) {
      if (resolved.reason === "too-many-requests") return fail("too-many-requests");
      return fail(resolved.reason === "rate-limited" ? "rate-limited" : "unavailable");
    }
    const identity = identifyCommit(route, resolved.resolution);
    if (!identity.ok) return fail("unavailable");
    const language = languageOfPath(identity.path);
    if (language === null || (language === "python" && deps.pythonEnabled !== true))
      return fail("unsupported-language");
    const analyzer = analyzerFor(language);
    const store = await deps.openStore();
    try {
      const matches = (await store.list()).filter(
        (e) =>
          e.key.host === "github.com" &&
          e.key.repoId === resolved.repoId &&
          e.key.sha === identity.sha &&
          e.key.analyzer.id === analyzer.id &&
          e.key.analyzer.version === analyzer.version &&
          e.key.schemaVersion === SHARD_SCHEMA_VERSION,
      );
      const [entry] = matches;
      if (entry === undefined || matches.length > 1) return { ok: true, status: "unindexed" };
      const got = await store.getShard(entry.key, identity.path);
      if (!got.ok) return got.reason === "missing" ? { ok: true, status: "unindexed" } : fail("unavailable");
      if (got.bytes.byteLength > MAX_SHARD_BYTES) return fail("too-large");
      if (!decodeShard(got.bytes, identity.path).ok) return fail("unavailable");
      return {
        ok: true,
        status: "indexed",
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
