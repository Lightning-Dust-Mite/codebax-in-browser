// Shard names and publishing rules for the reference data of one snapshot (CIB-31 "publish v2", ADR-0012 section 2.4 and its addendum).
//
// A snapshot's shard map holds three kinds of names, all in ONE `putSnapshot` call and therefore in one transaction behind one
// completion marker (shardStore.ts), so CBXS and CBXR of a snapshot are never visible apart:
//  - `<path>`           a CBXS definition shard (a safe relative path, never starting with "/");
//  - `/r/<path>`        the CBXR of the declaring file `<path>` (the leading "/" cannot collide with a CBXS name: no safe path has an empty
//                       first segment);
//  - `/c/refs`          the RefCoverage record (JSON, counters only), present exactly when the producer made a coverage statement.
// No `/h/` (CBXH hover) name is ever produced here: hover strings are source-derived text and stay unpublished (DATA-RETENTION.md 5).
//
// Everything here is fail closed. Refs are an optional extra: a verdict whose `refs` and `refCoverage` do not tell one consistent story
// is published as CBXS only (the reader then says "unknown", never "no usages"), and a snapshot whose refs do not fit the store is
// published with its CBXS and an `omitted` coverage record. Go-to-definition is never lost because of refs. Pure: no storage access.

import { type FileEntry, parseRefCoverage } from "../analyzer/protocol";
import type { RefCoverage, RefsOmitted } from "../analyzer/refCoverage";
import { decodeRefShard, SYM_PARTIAL } from "../refShard";

export const REF_SHARD_PREFIX = "/r/";
export const REF_COVERAGE_NAME = "/c/refs";
/** A coverage record is nine small integers and one short word: anything larger is refused before it is parsed. */
export const MAX_COVERAGE_BYTES = 512;

export const refShardName = (declaringPath: string): string => `${REF_SHARD_PREFIX}${declaringPath}`;

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** An `omitted` record always carries all-zero counters (ADR-0012 section 5a): a withheld set never reports a size-dependent number. */
const withheldRecord = (omitted: RefsOmitted): RefCoverage => ({
  shardsComplete: 0,
  shardsPartial: 0,
  shardsOmittedCap: 0,
  shardsOmittedCodec: 0,
  symbols: 0,
  symbolsPartial: 0,
  abstained: 0,
  multi: 0,
  omitted,
});

/** Deterministic JSON of a validated record: counters in a fixed order, then `omitted` when present. */
export function encodeCoverage(c: RefCoverage): Uint8Array {
  const counters = {
    shardsComplete: c.shardsComplete,
    shardsPartial: c.shardsPartial,
    shardsOmittedCap: c.shardsOmittedCap,
    shardsOmittedCodec: c.shardsOmittedCodec,
    symbols: c.symbols,
    symbolsPartial: c.symbolsPartial,
    abstained: c.abstained,
    multi: c.multi,
  };
  return enc.encode(JSON.stringify(c.omitted === undefined ? counters : { ...counters, omitted: c.omitted }));
}

/** The stored record, or null when it is oversize, not UTF-8, not JSON or not a valid coverage record (same validator as the wire). */
export function decodeCoverage(bytes: Uint8Array): RefCoverage | null {
  if (bytes.byteLength > MAX_COVERAGE_BYTES) return null;
  try {
    return parseRefCoverage(JSON.parse(dec.decode(bytes)));
  } catch {
    return null;
  }
}

/** `stored`: CBXR and coverage published. `omitted`: only an `omitted` coverage record. `none`: the producer made no refs. `invalid`: refs dropped. */
export type RefsPublish = "stored" | "omitted" | "none" | "invalid";

export type SnapshotShards = {
  /** Everything to publish: CBXS, plus CBXR and coverage when `refs` is `stored` or `omitted`. */
  shards: Map<string, Uint8Array>;
  /** CBXS plus an `omitted` coverage record: the fallback when `shards` does not fit the store. */
  withheld: Map<string, Uint8Array>;
  refs: RefsPublish;
};

type Verdict = { shards: readonly FileEntry[]; refs?: readonly FileEntry[]; refCoverage?: RefCoverage };

/** Do the delivered CBXR shards say what the coverage counters say? Every refused shard, stray path or miscount makes the set invalid. */
function consistent(defPaths: ReadonlySet<string>, refs: readonly FileEntry[], coverage: RefCoverage): boolean {
  if (coverage.omitted !== undefined || refs.length !== coverage.shardsComplete + coverage.shardsPartial) return false;
  const seen = new Set<string>();
  let symbols = 0;
  let symbolsPartial = 0;
  let shardsPartial = 0;
  for (const { path, bytes } of refs) {
    if (seen.has(path) || !defPaths.has(path)) return false; // a CBXR describes a declaring file that has a CBXS in this snapshot
    seen.add(path);
    const decoded = decodeRefShard(bytes, path);
    if (!decoded.ok) return false;
    const flags = decoded.shard.symFlags;
    const partial = flags.filter((f) => (f & SYM_PARTIAL) !== 0).length;
    symbols += flags.length;
    symbolsPartial += partial;
    if (partial > 0) shardsPartial += 1;
  }
  return (
    symbols === coverage.symbols &&
    symbolsPartial === coverage.symbolsPartial &&
    shardsPartial === coverage.shardsPartial &&
    refs.length - shardsPartial === coverage.shardsComplete
  );
}

/** The shard map to publish for a complete verdict. Never throws on a hostile verdict: an unusable refs set is `invalid`. */
export function buildSnapshotShards(verdict: Verdict): SnapshotShards {
  const defs = new Map<string, Uint8Array>(verdict.shards.map((s): [string, Uint8Array] => [s.path, s.bytes]));
  const defsOnly = (refs: RefsPublish): SnapshotShards => ({ shards: defs, withheld: defs, refs });
  const { refs, refCoverage } = verdict;
  if (refs === undefined && refCoverage === undefined) return defsOnly("none");
  const coverage = refCoverage === undefined ? null : parseRefCoverage(refCoverage);
  if (coverage === null) return defsOnly("invalid");
  const withheld = new Map(defs).set(REF_COVERAGE_NAME, encodeCoverage(withheldRecord("over-budget")));
  if (refs === undefined) {
    // An `omitted` record means "refs were not delivered": that is the only coverage a verdict without refs may carry.
    return coverage.omitted === undefined
      ? defsOnly("invalid")
      : {
          shards: new Map(defs).set(REF_COVERAGE_NAME, encodeCoverage(withheldRecord(coverage.omitted))),
          withheld,
          refs: "omitted",
        };
  }
  if (!consistent(new Set(defs.keys()), refs, coverage)) return defsOnly("invalid");
  const shards = new Map(defs);
  for (const r of refs) shards.set(refShardName(r.path), r.bytes);
  shards.set(REF_COVERAGE_NAME, encodeCoverage(coverage));
  return { shards, withheld, refs: "stored" };
}
