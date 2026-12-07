// Publish a verdict's shards (CIB-28). A `complete` verdict is published as a complete snapshot. A TypeScript or JavaScript `partial`
// verdict is published as an explicitly PARTIAL entry (ADR-0007 addendum of 2026-12-07, A5): CBXS only, `completeness: "partial"`, no
// CBXR and no coverage record, and no reason string (they can embed repository text). A partial entry is never visible as complete and
// is not served under the default policy. Python stays not cacheable when partial (ADR-0010, ADR-0012 section 5a), and an
// `unavailable` or `cancelled` verdict never reaches the store. This mirrors `cacheVerdict` in src/indexer/ts/analyzerHost.ts, which the
// service worker cannot import (it pulls the compiler in), over the client's wire-level verdict; the two change together.
//
// CBXS, CBXR and the coverage record of a snapshot go to the store in ONE `putSnapshot` call (ADR-0012 publish v2, store/refBundle.ts), so
// they commit or vanish together. Refs are optional: when the whole set does not fit the store, the snapshot is published again with its
// CBXS and an `omitted` coverage record, so go-to-definition does not depend on how large the references are.

import type { SnapshotKey } from "../snapshot";
import { buildSnapshotShards } from "../store/refBundle";
import { type PutResult, SERVING_TAG, type ShardStore } from "../store/shardStore";
import { TS_ANALYZER } from "./analysisKey";
import type { ClientVerdict } from "./client";

const DOES_NOT_FIT: ReadonlySet<string> = new Set(["too-large", "over-budget", "quota"]);

export type CacheOutcome = PutResult | { ok: false; reason: "not-cacheable" };

export async function cacheClientVerdict(
  store: Pick<ShardStore, "putSnapshot">,
  key: SnapshotKey,
  verdict: ClientVerdict,
): Promise<CacheOutcome> {
  if (verdict.status === "partial") {
    if (key.analyzer.id !== TS_ANALYZER.id) return { ok: false, reason: "not-cacheable" }; // Python stays not cacheable when partial
    return store.putSnapshot(key, new Map(verdict.shards.map((s): [string, Uint8Array] => [s.path, s.bytes])), {
      completeness: "partial",
      ...(verdict.serving === SERVING_TAG ? { serving: SERVING_TAG } : {}),
    });
  }
  if (verdict.status !== "complete") return { ok: false, reason: "not-cacheable" };
  const built = buildSnapshotShards(verdict);
  const put = await store.putSnapshot(key, built.shards);
  if (put.ok || built.refs !== "stored" || !DOES_NOT_FIT.has(put.reason)) return put;
  return store.putSnapshot(key, built.withheld);
}
