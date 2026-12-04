// Coverage and omission record for a set of reference shards (CIB-31, ADR-0012 section 5a). Pure and import-free so the service worker
// can share it: it is a plain record of counters (no telemetry, no log), carried beside the CBXR set and NEVER inside a CBXR (CBXR v1 is
// unchanged: its per-symbol SYM_PARTIAL flag already says "rows were dropped for this symbol"; everything else is a per-shard or
// per-snapshot fact and lives here).
//
// What each state looks like to a consumer (the full table is ADR-0012 section 5a):
//  - genuine empty result: coverage present with abstained 0, symbol present in its declaring file's CBXR, rowCount 0, no SYM_PARTIAL;
//  - resource omission: SYM_PARTIAL on the symbol (row or path cap), `shardsOmittedCap` (a shard that cannot fit), or `omitted`
//    "over-budget" (the whole set did not fit the message);
//  - derivation failure: `shardsOmittedCodec` (the codec refused one shard) or `omitted` "derivation-failed" (deriving threw);
//  - incomplete analysis / unavailable data: no `refCoverage` (a partial verdict, or a producer that makes no CBXR) or no CBXR for the file.
// Absence of this record is never "no usages". Abstained occurrences cannot be tied to a symbol, so they cannot mark one partial; the
// snapshot-wide count `abstained` is carried instead, and likewise `multi` (multi-declaration bindings); a consumer proves "no usages"
// only when both are 0. Even then `none` means "no answered usages, no abstentions, no multi": it is NOT a proof against engine recall
// (silent misses such as untyped receivers or dynamic attributes the engine answers instead of abstaining are invisible here).

/** Why the whole CBXR set was not delivered although the analysis completed. */
export type RefsOmitted = "derivation-failed" | "over-budget";

/** Counters of one derivation. `shardsComplete + shardsPartial` is the number of CBXR emitted for the snapshot. */
export type RefCounts = {
  /** Emitted shards in which no symbol carries SYM_PARTIAL. */
  shardsComplete: number;
  /** Emitted shards with at least one SYM_PARTIAL symbol (a cap dropped rows). */
  shardsPartial: number;
  /** Declaring files with no shard because even a rowless shard would not fit under the size cap. */
  shardsOmittedCap: number;
  /** Declaring files with no shard because the codec refused to encode it. */
  shardsOmittedCodec: number;
  /** Symbols in the emitted shards. */
  symbols: number;
  /** Symbols in the emitted shards that carry SYM_PARTIAL. */
  symbolsPartial: number;
  /**
   * Abstained occurrences of the whole snapshot (unresolved import, dynamic, ...), counted from the CBXS flags. An abstained occurrence
   * cannot be tied to a symbol, so ANY symbol's usages may sit in one: "no usages" is provable only when this is 0.
   */
  abstained: number;
};

/** `omitted` set means `refs` was not delivered at all (the counters then describe what the derivation produced, if anything). */
export type RefCoverage = RefCounts & {
  /**
   * Occurrences the indexer bound to ONE of several declarations (the Python engine's `multiDeclaration`). CBXS has no flag for it (its
   * flags are abstain and external only), so the count comes from the analyzer's own coverage, not from the shards. The usages of the
   * other declarations are undercounted and flagged nowhere else, so "no usages" is provable only when this is 0.
   */
  multi: number;
  omitted?: RefsOmitted;
};

export const REF_OMITTED: ReadonlySet<string> = new Set<RefsOmitted>(["derivation-failed", "over-budget"]);

export type RefLookup = { shard: false } | { shard: true; symbol: null | { rowCount: number; partial: boolean } };

/** What a consumer may say about one symbol. `none` is the ONLY state that may be shown as "no usages". */
export type UsagesState = "usages" | "none" | "partial" | "unknown";

/**
 * The consumer rule, fail closed. `coverage` is the verdict's `refCoverage` (undefined when absent); `lookup` is what the declaring
 * file's CBXR says about the symbol. Missing coverage, a missing shard, an unknown symbol and an omitted set are `unknown`, never `none`.
 * Rows found without coverage are true positives but cannot be proven complete, so they are `partial`. A snapshot with abstentions
 * (`abstained` or `multi` not exactly 0, or absent at run time) cannot prove a symbol has no usages: zero rows is `unknown`, rows are `partial`.
 */
export function usagesState(coverage: RefCoverage | undefined, lookup: RefLookup): UsagesState {
  if (!lookup.shard || lookup.symbol === null) return "unknown";
  const { rowCount, partial } = lookup.symbol;
  if (coverage === undefined) return rowCount > 0 ? "partial" : "unknown";
  if (coverage.omitted !== undefined) return "unknown";
  if (partial) return "partial";
  if (coverage.abstained !== 0 || coverage.multi !== 0) return rowCount > 0 ? "partial" : "unknown";
  return rowCount > 0 ? "usages" : "none";
}
