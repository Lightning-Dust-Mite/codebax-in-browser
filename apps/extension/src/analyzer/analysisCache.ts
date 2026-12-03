// Publish a verdict's shards (CIB-28). The only verdict that may reach the store is `complete`: a `partial` or `unavailable` one is
// never cached under the snapshot key, so a later lookup cannot take a cut-short index for the whole snapshot. This mirrors
// `cacheVerdict` in src/indexer/ts/analyzerHost.ts, which the service worker cannot import (it pulls the compiler in), over the
// client's wire-level verdict.

import type { SnapshotKey } from "../snapshot";
import type { PutResult, ShardStore } from "../store/shardStore";
import type { ClientVerdict } from "./client";

export type CacheOutcome = PutResult | { ok: false; reason: "not-cacheable" };

export async function cacheClientVerdict(
  store: Pick<ShardStore, "putSnapshot">,
  key: SnapshotKey,
  verdict: ClientVerdict,
): Promise<CacheOutcome> {
  if (verdict.status !== "complete") return { ok: false, reason: "not-cacheable" };
  return store.putSnapshot(key, new Map(verdict.shards.map((s): [string, Uint8Array] => [s.path, s.bytes])));
}
