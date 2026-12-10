// Offscreen analyzer host core (CIB-27, ADR-0002 decision 4). Pure: it receives the snapshot files the service worker already
// downloaded and verified (bytes arrive by message; this module never fetches and imports nothing from the network layer) and
// answers with an explicit verdict. Three rules shape every outcome:
//  - An unsupported language is `unavailable`, never an empty result that could be read as "no definitions".
//  - A shard set is `cacheable` (as a COMPLETE snapshot) only when BOTH the input snapshot was read completely AND the indexer
//    finished without hitting a bound. Anything else is `partial`: it is published only as an explicitly PARTIAL entry
//    (`completeness: "partial"`, ADR-0007 addendum of 2026-12-07 A5), never as a complete one.
//  - "definition not found" is answered only when the snapshot is complete; otherwise the miss is `incomplete`.
// A verdict carries no snapshot identity: it is not bound to a key or SHA. The caller (the service worker) must pair each verdict
// with the verified key it requested, and pass that same key to `cacheVerdict`.
// Not wired into the offscreen entry yet: bundling the compiler is a separate, measured step.

import { TS_ANALYZER } from "../../analyzer/analysisKey";
import type { RefCoverage } from "../../analyzer/refCoverage";
import { type DefShard, decodeShard, type Hit, lookup } from "../../defShard";
import type { SnapshotKey } from "../../snapshot";
import { type PutResult, SERVING_TAG, type ShardStore } from "../../store/shardStore";
import { refsOf } from "../refsOf";
import type { LibFiles, SnapshotBytes } from "./host";
import {
  type CancellationToken,
  type IndexCoverage,
  type IndexOptions,
  type IndexOutcome,
  indexSnapshot,
  indexSnapshotYielding,
  type YieldOptions,
} from "./indexSnapshot";

export type AnalyzeRequest = {
  language: string;
  files: SnapshotBytes;
  /** The loader's `coverage.complete`: true only when the whole archive was read and no source file was dropped. */
  inputComplete: boolean;
  libFiles: LibFiles;
  /** Lib files for files no config owns; defaults to the indexer's own default. */
  inferredLib?: readonly string[];
  cancel?: CancellationToken;
  /** Forwarded to the indexer (`IndexOptions.onProgress`): real file counts, called per file. */
  onProgress?: (done: number, total: number) => void;
};

export type PartialReason = "input-incomplete" | "index-partial" | "files-skipped";

export type AnalyzeVerdict =
  | { status: "unavailable"; reason: "unsupported-language" | "analyzer-error" }
  | { status: "cancelled" }
  /**
   * `refs` (CBXR) and `refCoverage` (ADR-0012 sections 5a, 12) are derived from `shards` for a complete verdict only; both are absent
   * when the shards did not decode (a reader then says unknown), and `refs` alone is absent when `refCoverage.omitted` is set.
   */
  | {
      status: "complete";
      cacheable: true;
      shards: Map<string, Uint8Array>;
      refs?: Map<string, Uint8Array>;
      refCoverage?: RefCoverage;
      coverage: IndexCoverage;
    }
  | {
      status: "partial";
      cacheable: false;
      reasons: PartialReason[];
      shards: Map<string, Uint8Array>;
      coverage: IndexCoverage;
      /** True only when the build is eligible for Tier A serving (`IndexOutcome.partial.tierA`) and nothing else made it partial. Absent for Python. */
      tierA?: boolean;
    };

/** The language ids the TypeScript analyzer serves; the offscreen handler refuses any other id before loading compiler assets. */
export const TS_LANGUAGES: ReadonlySet<string> = new Set(["typescript", "javascript"]);

/**
 * The CBXR set and coverage of a complete shard set, or nothing when a shard does not decode (fail closed: the reader says unknown).
 * Not cancellable on purpose: it runs once, after the indexer finished, and is bounded by the CBXS it reads plus the CBXR caps
 * (`DEFAULT_REF_CAPS`) and the wire limits `refsOf` enforces; the cancel token covers the (much larger) indexing phase.
 */
function derivedRefs(
  shards: ReadonlyMap<string, Uint8Array>,
  multi: number,
): { refs?: Map<string, Uint8Array>; refCoverage: RefCoverage } | Record<string, never> {
  const defs = new Map<string, DefShard>();
  for (const [path, bytes] of shards) {
    const decoded = decodeShard(bytes, path);
    if (!decoded.ok) return {};
    defs.set(path, decoded.shard);
  }
  const { refs, coverage } = refsOf(defs, shards, multi);
  return { ...(refs === undefined ? {} : { refs }), refCoverage: coverage };
}

function indexOptionsOf(request: AnalyzeRequest): IndexOptions {
  return {
    libFiles: request.libFiles,
    inputComplete: request.inputComplete,
    ...(request.inferredLib === undefined ? {} : { inferredLib: request.inferredLib }),
    ...(request.cancel === undefined ? {} : { cancel: request.cancel }),
    ...(request.onProgress === undefined ? {} : { onProgress: request.onProgress }),
  };
}

function verdictOf(request: AnalyzeRequest, out: IndexOutcome): AnalyzeVerdict {
  if (out.status === "cancelled") return { status: "cancelled" };
  const reasons: PartialReason[] = [];
  if (!request.inputComplete) reasons.push("input-incomplete");
  if (out.status === "partial") reasons.push("index-partial");
  // A "complete" indexer outcome can still list skipped files; such a shard set must not be published as the whole snapshot.
  if (out.coverage.files.skipped > 0) reasons.push("files-skipped");
  if (reasons.length === 0) {
    const derived = derivedRefs(out.shards, out.coverage.occurrences.multiDeclaration);
    return { status: "complete", cacheable: true, shards: out.shards, ...derived, coverage: out.coverage };
  }
  // Eligible only when the sole reason is the index itself (complete input, nothing skipped): the same condition the wire parser enforces.
  const tierA = out.status === "partial" && out.tierA && reasons.length === 1;
  return { status: "partial", cacheable: false, reasons, shards: out.shards, coverage: out.coverage, tierA };
}

/** Never throws. Only TypeScript and JavaScript are supported; every other language is an explicit `unavailable`. */
export function analyze(request: AnalyzeRequest): AnalyzeVerdict {
  if (!TS_LANGUAGES.has(request.language)) return { status: "unavailable", reason: "unsupported-language" };
  try {
    return verdictOf(request, indexSnapshot(request.files, indexOptionsOf(request)));
  } catch {
    return { status: "unavailable", reason: "analyzer-error" };
  }
}

/**
 * `analyze` that yields to the event loop while it indexes (CIB-154), so a message queued meanwhile is handled within about one
 * slice. Same verdict as `analyze` for every input. Never rejects.
 */
export async function analyzeYielding(request: AnalyzeRequest, yieldOptions?: YieldOptions): Promise<AnalyzeVerdict> {
  if (!TS_LANGUAGES.has(request.language)) return { status: "unavailable", reason: "unsupported-language" };
  try {
    return verdictOf(request, await indexSnapshotYielding(request.files, indexOptionsOf(request), yieldOptions));
  } catch {
    return { status: "unavailable", reason: "analyzer-error" };
  }
}

export type CacheResult = PutResult | { ok: false; reason: "not-cacheable" };

/**
 * Publish a complete verdict's shards as a complete snapshot and a TypeScript/JavaScript partial verdict's shards as an explicitly
 * partial one (CBXS only); Python stays not cacheable when partial, and an unavailable or cancelled verdict never reaches the store.
 * Mirrored by `cacheClientVerdict` in src/analyzer/analysisCache.ts: change both together.
 */
export async function cacheVerdict(
  store: Pick<ShardStore, "putSnapshot">,
  key: SnapshotKey,
  verdict: AnalyzeVerdict,
): Promise<CacheResult> {
  if (verdict.status === "partial") {
    if (key.analyzer.id !== TS_ANALYZER.id) return { ok: false, reason: "not-cacheable" }; // Python stays not cacheable when partial
    return store.putSnapshot(key, verdict.shards, {
      completeness: "partial",
      ...(verdict.tierA === true ? { serving: SERVING_TAG } : {}),
    });
  }
  if (verdict.status !== "complete" || !verdict.cacheable) return { ok: false, reason: "not-cacheable" };
  return store.putSnapshot(key, verdict.shards);
}

export type DefinitionAnswer =
  | Hit
  /** Complete snapshot, no definition for this token. The only verdict that may be shown as "definition not found". */
  | { kind: "not-found" }
  /** The snapshot is incomplete or the analyzer was cut short: the miss proves nothing. */
  | { kind: "incomplete" }
  | { kind: "unavailable"; reason: string };

/** Answer one token. A positive answer is returned as is; a miss is `not-found` only when the verdict is complete. */
export function answerDefinition(verdict: AnalyzeVerdict, path: string, line: number, col: number): DefinitionAnswer {
  if (verdict.status === "unavailable") return { kind: "unavailable", reason: verdict.reason };
  if (verdict.status === "cancelled") return { kind: "incomplete" };
  const bytes = verdict.shards.get(path);
  // No shard for this file: a complete verdict skipped nothing, so the file is genuinely absent.
  if (bytes === undefined) return verdict.status === "complete" ? { kind: "not-found" } : { kind: "incomplete" };
  const decoded = decodeShard(bytes, path);
  if (!decoded.ok) return { kind: "incomplete" }; // a shard that does not decode proves nothing
  const hit = lookup(decoded.shard, line, col);
  if (hit !== null) return hit;
  return verdict.status === "complete" ? { kind: "not-found" } : { kind: "incomplete" };
}
