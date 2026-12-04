// Wire-facing types and mapping of the Python analyzer (CIB-29). Kept free of the driver, the worker runner and the shard codec on
// purpose: the offscreen handler imports this module only, so those modules are not in the offscreen chunk's import graph.

import type { PartialReason, UnavailableReason, WireVerdict } from "../../analyzer/protocol";
import type { PyCoverage } from "./port";

export type PyAnalyzeRequest = {
  files: ReadonlyMap<string, Uint8Array>;
  /** The loader's `coverage.complete`. */
  inputComplete: boolean;
};

export type PyAnalyzeVerdict =
  /** `busy` is local (one job at a time) and has no wire code; see `toWirePyVerdict`. */
  | { status: "unavailable"; reason: UnavailableReason | "busy" }
  | { status: "cancelled" }
  /**
   * `refs` is the CBXR set (ADR-0012), keyed by declaring path, derived from `shards` and never part of them. Only a `complete` verdict
   * carries it: on a partial snapshot a symbol with no rows would read as "no usages". Absent when it was not produced (over a size cap).
   */
  | {
      status: "complete";
      cacheable: true;
      shards: Map<string, Uint8Array>;
      refs?: Map<string, Uint8Array>;
      coverage: PyCoverage;
    }
  | {
      status: "partial";
      cacheable: false;
      reasons: PartialReason[];
      shards: Map<string, Uint8Array>;
      coverage: PyCoverage;
    };

export type PyAnalyzer = {
  /** Never throws. `id` must match `LIMITS.idPattern` (the protocol id) or the job is refused as `files-unavailable`. */
  analyze(id: string, request: PyAnalyzeRequest, signal?: AbortSignal): Promise<PyAnalyzeVerdict>;
  /** Terminate the job in flight; false when `id` is not that job. The verdict is settled as `cancelled` before this returns. */
  cancel(id: string): boolean;
  dispose(): void;
};

/** The wire form of a non-cancelled verdict; `busy` has no wire code and is reported as `analyzer-error`. */
export function toWirePyVerdict(v: Exclude<PyAnalyzeVerdict, { status: "cancelled" }>): WireVerdict {
  if (v.status === "unavailable")
    return { status: "unavailable", reason: v.reason === "busy" ? "analyzer-error" : v.reason };
  const entries = (m: ReadonlyMap<string, Uint8Array>) => [...m].map(([path, bytes]) => ({ path, bytes }));
  const shards = entries(v.shards);
  const refs = v.status === "complete" && v.refs !== undefined ? { refs: entries(v.refs) } : {};
  const coverage = { indexed: v.coverage.files.indexed, skipped: v.coverage.files.skipped };
  return v.status === "complete"
    ? { status: "complete", shards, ...refs, coverage }
    : { status: "partial", reasons: v.reasons, shards, coverage };
}
