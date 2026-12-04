// Publish a verdict's shards (CIB-28). The only verdict that may reach the store is `complete`: a `partial` or `unavailable` one is
// never cached under the snapshot key, so a later lookup cannot take a cut-short index for the whole snapshot. This mirrors
// `cacheVerdict` in src/indexer/ts/analyzerHost.ts, which the service worker cannot import (it pulls the compiler in), over the
// client's wire-level verdict.
//
// CBXS, CBXR and the coverage record of a snapshot go to the store in ONE `putSnapshot` call (ADR-0012 publish v2, store/refBundle.ts), so
// they commit or vanish together. Refs are optional: when the whole set does not fit the store, the snapshot is published again with its
// CBXS and an `omitted` coverage record, so go-to-definition does not depend on how large the references are.

import type { SnapshotKey } from "../snapshot";
import { buildSnapshotShards } from "../store/refBundle";
import type { PutResult, ShardStore } from "../store/shardStore";
import type { ClientVerdict } from "./client";

const DOES_NOT_FIT: ReadonlySet<string> = new Set(["too-large", "over-budget", "quota"]);

export type CacheOutcome = PutResult | { ok: false; reason: "not-cacheable" };

export async function cacheClientVerdict(
  store: Pick<ShardStore, "putSnapshot">,
  key: SnapshotKey,
  verdict: ClientVerdict,
): Promise<CacheOutcome> {
  if (verdict.status !== "complete") return { ok: false, reason: "not-cacheable" };
  const built = buildSnapshotShards(verdict);
  const put = await store.putSnapshot(key, built.shards);
  if (put.ok || built.refs !== "stored" || !DOES_NOT_FIT.has(put.reason)) return put;
  return store.putSnapshot(key, built.withheld);
}
