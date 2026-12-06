// Whole-snapshot reference derivation shared by the TypeScript and Python analyzers (CIB-31, ADR-0012 sections 5a, 12). Kept apart from
// both drivers so the offscreen TypeScript path does not import the Python worker runner.

import { LIMITS } from "../analyzer/protocol";
import type { RefCoverage, RefsOmitted } from "../analyzer/refCoverage";
import type { DefShard } from "../defShard";
import { buildRefShards, DEFAULT_REF_CAPS } from "./usages";

/**
 * The CBXR set of a sound complete reply plus its coverage record (ADR-0012 section 5a). `refs` is undefined when it would not fit the
 * message's byte budget together with the shards (`coverage.omitted` "over-budget") or when producing it throws (`coverage.omitted`
 * "derivation-failed", counters zero): the analysis itself never fails because of them, and the omission is never silent. The shards are
 * never altered. The derivation runs
 * synchronously after the job timer is cleared; its cost is bounded by the CBXR caps, acceptable while routing is off.
 */
export function refsOf(
  defs: ReadonlyMap<string, DefShard>,
  shards: ReadonlyMap<string, Uint8Array>,
  multi: number,
  maxTotal: number = LIMITS.maxTotalBytes,
): { refs?: Map<string, Uint8Array>; coverage: RefCoverage } {
  // A withheld set carries all-zero counters: they never exceed the wire caps, whatever the derivation produced, so a size or
  // derivation path can never make the verdict unparseable. A consumer ignores the counters when `omitted` is set.
  const withheld = (omitted: RefsOmitted): { coverage: RefCoverage } => ({
    coverage: {
      shardsComplete: 0,
      shardsPartial: 0,
      shardsOmittedCap: 0,
      shardsOmittedCodec: 0,
      symbols: 0,
      symbolsPartial: 0,
      abstained: 0,
      multi: 0,
      omitted,
    },
  });
  try {
    const built = buildRefShards(defs, DEFAULT_REF_CAPS);
    const c = built.coverage;
    const declaring = c.shardsComplete + c.shardsPartial + c.shardsOmittedCap + c.shardsOmittedCodec;
    let total = 0;
    for (const b of shards.values()) total += b.byteLength;
    for (const b of built.shards.values()) total += b.byteLength;
    const fitsWire =
      declaring <= LIMITS.maxFiles &&
      c.symbols <= LIMITS.maxCount &&
      c.symbolsPartial <= LIMITS.maxCount &&
      c.abstained <= LIMITS.maxCount &&
      multi <= LIMITS.maxCount;
    return built.shards.size <= LIMITS.maxFiles && total <= maxTotal && fitsWire
      ? { refs: built.shards, coverage: { ...c, multi } }
      : withheld("over-budget");
  } catch {
    return withheld("derivation-failed");
  }
}
