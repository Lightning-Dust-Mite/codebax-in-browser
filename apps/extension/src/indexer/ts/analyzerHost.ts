// Offscreen analyzer host core (CIB-27, ADR-0002 decision 4). Pure: it receives the snapshot files the service worker already
// downloaded and verified (bytes arrive by message; this module never fetches and imports nothing from the network layer) and
// answers with an explicit verdict. Three rules shape every outcome:
//  - An unsupported language is `unavailable`, never an empty result that could be read as "no definitions".
//  - A shard set is `cacheable` only when BOTH the input snapshot was read completely AND the indexer finished without hitting
//    a bound. Anything else is `partial` and must never be published under the complete snapshot key.
//  - "definition not found" is answered only when the snapshot is complete; otherwise the miss is `incomplete`.
// A verdict carries no snapshot identity: it is not bound to a key or SHA. The caller (the service worker) must pair each verdict
// with the verified key it requested, and pass that same key to `cacheVerdict`.
// Not wired into the offscreen entry yet: bundling the compiler is a separate, measured step.

import { decodeShard, type Hit, lookup } from "../../defShard";
import type { SnapshotKey } from "../../snapshot";
import type { PutResult, ShardStore } from "../../store/shardStore";
import type { LibFiles, SnapshotBytes } from "./host";
import { type CancellationToken, type IndexCoverage, indexSnapshot } from "./indexSnapshot";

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
  | { status: "complete"; cacheable: true; shards: Map<string, Uint8Array>; coverage: IndexCoverage }
  | {
      status: "partial";
      cacheable: false;
      reasons: PartialReason[];
      shards: Map<string, Uint8Array>;
      coverage: IndexCoverage;
    };

const TS_LANGUAGES: ReadonlySet<string> = new Set(["typescript", "javascript"]);

/** Never throws. Only TypeScript and JavaScript are supported; every other language is an explicit `unavailable`. */
export function analyze(request: AnalyzeRequest): AnalyzeVerdict {
  if (!TS_LANGUAGES.has(request.language)) return { status: "unavailable", reason: "unsupported-language" };
  try {
    const out = indexSnapshot(request.files, {
      libFiles: request.libFiles,
      ...(request.inferredLib === undefined ? {} : { inferredLib: request.inferredLib }),
      ...(request.cancel === undefined ? {} : { cancel: request.cancel }),
      ...(request.onProgress === undefined ? {} : { onProgress: request.onProgress }),
    });
    if (out.status === "cancelled") return { status: "cancelled" };
    const reasons: PartialReason[] = [];
    if (!request.inputComplete) reasons.push("input-incomplete");
    if (out.status === "partial") reasons.push("index-partial");
    // A "complete" indexer outcome can still list skipped files; such a shard set must not be published as the whole snapshot.
    if (out.coverage.files.skipped > 0) reasons.push("files-skipped");
    if (reasons.length === 0)
      return { status: "complete", cacheable: true, shards: out.shards, coverage: out.coverage };
    return { status: "partial", cacheable: false, reasons, shards: out.shards, coverage: out.coverage };
  } catch {
    return { status: "unavailable", reason: "analyzer-error" };
  }
}

export type CacheResult = PutResult | { ok: false; reason: "not-cacheable" };

/** Publish the shards under the snapshot key only for a cacheable verdict; any other verdict never reaches the store. */
export async function cacheVerdict(
  store: Pick<ShardStore, "putSnapshot">,
  key: SnapshotKey,
  verdict: AnalyzeVerdict,
): Promise<CacheResult> {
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
