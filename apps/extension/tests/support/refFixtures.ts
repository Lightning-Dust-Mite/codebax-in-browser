// Fixtures for the reference-publish tests (CIB-31): a CBXR for one declaring file, its coverage record and a complete verdict.
import type { ClientVerdict } from "../../src/analyzer/client";
import type { RefCoverage } from "../../src/analyzer/refCoverage";
import { encodeRefShard, SYM_PARTIAL } from "../../src/refShard";

/** A CBXR for `declaring` with one symbol at 1:0 and one usage row in each of `users` (pass them sorted by path string). */
export function refShardOf(declaring: string, users: readonly string[], partial = false): Uint8Array {
  const rows = users.flatMap((_, i) => [i + 1, 2, 3, 5]);
  return encodeRefShard({
    paths: [declaring, ...users],
    syms: Uint32Array.from([1, 0, users.length]),
    symFlags: Uint8Array.from([partial ? SYM_PARTIAL : 0]),
    rows: Uint32Array.from(rows),
  });
}

export function coverageOf(over: Partial<RefCoverage> = {}): RefCoverage {
  return {
    shardsComplete: 1,
    shardsPartial: 0,
    shardsOmittedCap: 0,
    shardsOmittedCodec: 0,
    symbols: 1,
    symbolsPartial: 0,
    abstained: 0,
    multi: 0,
    ...over,
  };
}

type Complete = Extract<ClientVerdict, { status: "complete" }>;

type Override = {
  shards?: Complete["shards"];
  refs?: Complete["shards"] | undefined;
  refCoverage?: RefCoverage | undefined;
};

/** `a.ts` and `b.ts` have CBXS; `a.ts` declares one symbol used from `b.ts`. An override may set `refs` or `refCoverage` to undefined. */
export function verdictWithRefs(over: Override = {}): Complete {
  const out: Complete = {
    status: "complete",
    shards: over.shards ?? [
      { path: "a.ts", bytes: Uint8Array.of(1, 1, 1, 1) },
      { path: "b.ts", bytes: Uint8Array.of(2, 2, 2, 2) },
    ],
    coverage: { indexed: 2, skipped: 0 },
  };
  const refs = "refs" in over ? over.refs : [{ path: "a.ts", bytes: refShardOf("a.ts", ["b.ts"]) }];
  const refCoverage = "refCoverage" in over ? over.refCoverage : coverageOf();
  if (refs !== undefined) out.refs = refs;
  if (refCoverage !== undefined) out.refCoverage = refCoverage;
  return out;
}
