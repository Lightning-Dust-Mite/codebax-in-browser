// Snapshot identity (threat model T3, CIB-25). Every shard and every query is bound to
// host + repository id + commit SHA + config fingerprint + analyzer id/version + schema version, and a query is answered only
// from a shard whose key equals the key the page resolves to. Pure and dependency-free.
//
// The commit comes ONLY from the page URL path (checked against the repository by the service worker) or from the service
// worker's own resolution of a branch name. No function here accepts a page-observed SHA: the hint the page sends is compared by the
// caller with the commit this module returns and can only make it refuse (CIB-25), so a spoofed DOM SHA cannot select a commit:
// callers hand over the parsed route and the service worker's verdict, nothing else.

import type { BlobRoute } from "./route";

/**
 * `SnapshotKey.schemaVersion` written by this build (ADR-0012 section 2.4 and its publish-v2 addendum). 2 = a snapshot may carry CBXR
 * shards (`/r/<declaring path>`) and a coverage record beside its CBXS shards. It is NOT the CBXS codec byte (`defShard.VERSION`, still
 * 1): a version 1 snapshot is simply never matched by a version 2 reader and ages out through LRU eviction, so no migration exists.
 */
export const SNAPSHOT_SCHEMA_VERSION = 2;

export type SnapshotKey = {
  host: "github.com";
  /** Numeric repository id from the API: survives renames and transfers, unlike owner/repo. */
  repoId: number;
  sha: string;
  /** Hash of the analyzer-relevant config (pyproject/tsconfig/...) the index was built with. */
  configFingerprint: string;
  analyzer: { id: string; version: string };
  schemaVersion: number;
};

/** What the service worker learned about the first path segment (or a branch prefix) by asking the repository. */
export type RefResolution =
  | { kind: "commit"; sha: string }
  | { kind: "branch"; name: string; sha: string }
  | { kind: "missing" };

export type CommitIdentity = { sha: string; path: string; branch?: string };
export type Refusal = { ok: false; reason: "unverified" | "ambiguous-ref" | "ref-mismatch" | "missing" };

const SHA = /^[0-9a-f]{40}$/;

/**
 * Bind a route to the commit it really denotes, or refuse.
 *
 * Caller contract (CIB-26, the service worker): for a branch URL the resolution MUST carry the LONGEST branch name that is a
 * prefix of `refAndPath` (`feature/x` over `feature` when both exist) and its tip SHA from the repository API. This function
 * only checks that the name is a path-segment prefix; it cannot tell which of several matching branches is the real one, and
 * it trusts the name and SHA it is given. Bind the wrong branch and the wrong commit is answered: test that in the SW.
 */
export function identifyCommit(route: BlobRoute, resolution: RefResolution): ({ ok: true } & CommitIdentity) | Refusal {
  if (resolution.kind === "missing") return { ok: false, reason: "missing" };
  if (!SHA.test(resolution.sha)) return { ok: false, reason: "unverified" };
  if (route.sha !== undefined) {
    // The URL claims a commit. A branch can be NAMED like a SHA, so the claim only holds if the repository says it is a commit.
    if (resolution.kind === "branch") return { ok: false, reason: "ambiguous-ref" };
    if (resolution.sha !== route.sha || route.path === undefined) return { ok: false, reason: "ref-mismatch" };
    return { ok: true, sha: route.sha, path: route.path };
  }
  if (resolution.kind !== "branch") return { ok: false, reason: "unverified" };
  const { name } = resolution;
  if (route.refAndPath === name || !route.refAndPath.startsWith(`${name}/`))
    return { ok: false, reason: "ref-mismatch" };
  const path = route.refAndPath.slice(name.length + 1); // never empty: route segments are non-empty and the name is a strict prefix
  return { ok: true, sha: resolution.sha, path, branch: name };
}

export type KeyField = "key" | "repoId" | "sha" | "configFingerprint" | "analyzer" | "schemaVersion";
export type ShardVerdict =
  | { ok: true }
  /** `refuse`: the shard describes another snapshot and must never answer. `reindex`: same source, stale tooling. */
  | { ok: false; action: "refuse" | "reindex"; mismatched: KeyField[] };

/** A key is well formed when every field is usable as an identity (checked at runtime: the types only constrain callers). */
export function isWellFormedKey(key: SnapshotKey): boolean {
  return (
    (key.host as string) === "github.com" &&
    Number.isSafeInteger(key.repoId) &&
    key.repoId > 0 &&
    SHA.test(key.sha) &&
    key.configFingerprint !== "" &&
    key.analyzer.id !== "" &&
    key.analyzer.version !== "" &&
    Number.isSafeInteger(key.schemaVersion) &&
    key.schemaVersion >= 0
  );
}

/**
 * May a shard stored under `stored` answer a query for the snapshot `wanted`? Exact equality on every field. A malformed key
 * on either side never answers (fail closed), so NaN ids, short or upper-case SHAs and empty fingerprints cannot match.
 */
export function checkShard(wanted: SnapshotKey, stored: SnapshotKey): ShardVerdict {
  if (!isWellFormedKey(wanted) || !isWellFormedKey(stored)) return { ok: false, action: "refuse", mismatched: ["key"] };
  const mismatched: KeyField[] = [];
  if (wanted.repoId !== stored.repoId) mismatched.push("repoId");
  if (wanted.sha !== stored.sha) mismatched.push("sha");
  const source = mismatched.length > 0;
  if (wanted.configFingerprint !== stored.configFingerprint) mismatched.push("configFingerprint");
  if (wanted.analyzer.id !== stored.analyzer.id || wanted.analyzer.version !== stored.analyzer.version)
    mismatched.push("analyzer");
  if (wanted.schemaVersion !== stored.schemaVersion) mismatched.push("schemaVersion");
  if (mismatched.length === 0) return { ok: true };
  return { ok: false, action: source ? "refuse" : "reindex", mismatched };
}

/**
 * Canonical storage key. Components are length-prefixed, so no value can forge a neighbouring component. Throws on a
 * malformed key: a storage lookup must never be built from a NaN id, a short SHA or an empty field.
 */
export function keyString(key: SnapshotKey): string {
  if (!isWellFormedKey(key)) throw new RangeError("malformed snapshot key");
  const parts = [
    key.host,
    String(key.repoId),
    key.sha,
    key.configFingerprint,
    key.analyzer.id,
    key.analyzer.version,
    String(key.schemaVersion),
  ];
  return parts.map((p) => `${String(p.length)}:${p}`).join("|");
}
