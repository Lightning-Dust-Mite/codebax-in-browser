// Read side of publish v2 (CIB-31, ADR-0012 sections 5a and 10): the CBXR of one declaring file and the coverage record of one snapshot,
// for an EXACT snapshot key. Nothing calls this yet (no message carries refs, ADR-0012 section 11), so it is behaviour-free until the
// `refsShard` request lands; it exists so the store contract (exact key, strict validation, fail closed) is fixed and tested first.
//
// Fail closed, never throws: every problem reads as "absent". An absent coverage record or an absent shard is `unknown` to the consumer
// (`usagesState`), never "no usages", so a corrupt, refused, missing or racing read can only make an answer weaker, never wrong.
//  - A key with another schema version is absent: a version 1 snapshot was written before CBXR existed and carries none.
//  - The store answers only for the exact key (`getShard` checks the manifest key field by field); this module adds no lookup of its own.
//  - The CBXR must decode for ITS declaring path (`paths[0]`), so a shard stored under the wrong name is refused, and the coverage
//    record must pass the wire validator.
//  - The two reads are two transactions. Shards of a key are immutable, so the worst a concurrent delete can do is make one of them
//    absent; that degrades to `unknown`.

import { isSafePath } from "../analyzer/protocol";
import type { RefCoverage } from "../analyzer/refCoverage";
import { decodeRefShard, type RefDecoded, type RefShard } from "../refShard";
import { SNAPSHOT_SCHEMA_VERSION, type SnapshotKey } from "../snapshot";
import type { DecodeVia } from "../sw/decodedCache";
import { decodeCoverage, REF_COVERAGE_NAME, refShardName } from "./refBundle";
import type { ShardStore } from "./shardStore";

export type RefRead = { shard: RefShard | undefined; coverage: RefCoverage | undefined };

const ABSENT: RefRead = { shard: undefined, coverage: undefined };

export async function readRefs(
  store: Pick<ShardStore, "getShard">,
  key: SnapshotKey,
  declaringPath: string,
  decodeVia?: DecodeVia,
): Promise<RefRead> {
  if (key.schemaVersion !== SNAPSHOT_SCHEMA_VERSION || !isSafePath(declaringPath)) return ABSENT;
  try {
    const [refs, cov] = await Promise.all([
      store.getShard(key, refShardName(declaringPath)),
      store.getShard(key, REF_COVERAGE_NAME),
    ]);
    const decode = (bytes: Uint8Array): RefDecoded => decodeRefShard(bytes, declaringPath);
    const decoded = !refs.ok
      ? undefined
      : decodeVia === undefined
        ? decode(refs.bytes)
        : decodeVia("ref", key, refShardName(declaringPath), refs.bytes, () => decode(refs.bytes));
    return {
      shard: decoded?.ok === true ? decoded.shard : undefined,
      coverage: cov.ok ? (decodeCoverage(cov.bytes) ?? undefined) : undefined,
    };
  } catch {
    return ABSENT;
  }
}
