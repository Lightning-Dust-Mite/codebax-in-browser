// Adapter from the Pyright overlay's navigation API (tools/pyright-browser/overlay/codebaxEngine.ts, CIB-75) to the product's `PyEngine`
// (port.ts). Worker side only: it is imported by the Python worker entry, never by the offscreen document or the service worker.
// The overlay is built separately and shipped code must not import outside this package, so the overlay's result shapes are mirrored
// below structurally (they carry no behaviour) and pinned by the tests.
//
// What the overlay does NOT give us, handled explicitly and never silently:
//  - occurrences are identifier (`Name`) nodes only: string-literal and other non-Name positions are never listed, so a file's shard
//    has no entry for them. This is a coverage gap of the engine, listed in `PY_OVERLAY_GAPS`, not a per-file count.
//  - a constructor target carries the class only: `PyTarget.constructor.init` stays absent (it is informational in the product).
//  - an `external` target has an extra `marker: "stdlib"` field. It is dropped here: the product external target carries no path or
//    label, and the marker must never become a navigable position.
//  - `occurrences(path)` throws for a path that is not a snapshot file and for any internal failure. The throw is NOT caught here: the
//    driver (indexSnapshot.ts) counts it as a skipped file with reason `engine-error` and the outcome becomes `partial`.
//  - a target that is not one of the four overlay kinds, or an abstain reason outside the product vocabulary, is a contract
//    violation: this adapter throws, so the file is skipped and counted the same way, never mapped to a guess.
// Columns are UTF-16 code units on both sides (Pyright positions are JS string offsets), so nothing is converted.

import type { PyAbstainReason, PyEngine, PyOccurrence, PyPosition, PyTarget } from "./port";

export type NavPositionLike = { path: string; line: number; col: number };

/** Mirror of `NavTarget` in overlay/paths.ts. */
export type NavTargetLike =
  | { kind: "definition"; at: NavPositionLike; multi?: true }
  | { kind: "constructor"; cls: NavPositionLike }
  | { kind: "external"; marker: "stdlib" }
  | { kind: "abstain"; reason: "import-unresolved" | "no-declaration" | "no-symbol" | "target-outside-snapshot" };

/** Mirror of `CodebaxOccurrence` in overlay/codebaxEngine.ts. */
export type NavOccurrenceLike = { line: number; start: number; end: number; target: NavTargetLike };

/** The one overlay method the product engine needs. */
export type CodebaxOccurrencesSource = { occurrences(path: string): readonly NavOccurrenceLike[] };

/** Known engine-side gaps (see the header), exported so docs and consumers cannot mistake the shards for exhaustive. */
export const PY_OVERLAY_GAPS = [
  "occurrences-name-nodes-only",
  "constructor-init-position-missing",
  "external-marker-dropped",
  "per-file-throw-skips-file",
] as const;

const ABSTAIN: ReadonlySet<string> = new Set<PyAbstainReason>([
  "import-unresolved",
  "no-declaration",
  "no-symbol",
  "target-outside-snapshot",
]);

/** A shape the product contract cannot represent. The driver counts the file as skipped (`engine-error`). */
export class PyAdapterError extends Error {
  constructor(detail: string) {
    super(`overlay result outside the contract: ${detail}`);
    this.name = "PyAdapterError";
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function toPosition(p: unknown): PyPosition {
  if (!isObject(p) || typeof p["path"] !== "string" || typeof p["line"] !== "number" || typeof p["col"] !== "number")
    throw new PyAdapterError("position");
  return { path: p["path"], line: p["line"], col: p["col"] };
}

/** Maps one overlay target to the product target. Throws `PyAdapterError` for anything outside the documented shapes. */
export function toPyTarget(t: unknown): PyTarget {
  if (!isObject(t)) throw new PyAdapterError("target");
  switch (t["kind"]) {
    case "definition":
      return t["multi"] === true
        ? { kind: "definition", at: toPosition(t["at"]), multi: true }
        : { kind: "definition", at: toPosition(t["at"]) };
    case "constructor":
      return { kind: "constructor", cls: toPosition(t["cls"]) };
    case "external":
      return { kind: "external" };
    case "abstain":
      if (typeof t["reason"] !== "string" || !ABSTAIN.has(t["reason"])) throw new PyAdapterError("abstain reason");
      return { kind: "abstain", reason: t["reason"] as PyAbstainReason };
    default:
      throw new PyAdapterError("target kind");
  }
}

/**
 * A `PyEngine` over the overlay. `analyzeFile` spends one step per file plus one per occurrence AFTER the overlay returned (the
 * overlay call itself is synchronous and cannot be interrupted: the host terminates the worker instead, ADR-0003 addendum).
 */
export function createCodebaxPyEngine(
  source: CodebaxOccurrencesSource,
  info: { id: string; version: string },
): PyEngine {
  return {
    id: info.id,
    version: info.version,
    analyzeFile(file, ctx): readonly PyOccurrence[] {
      const found = source.occurrences(file.path);
      ctx.step(1 + found.length);
      return found.map((o) => ({ line: o.line, start: o.start, end: o.end, target: toPyTarget(o.target) }));
    },
  };
}
