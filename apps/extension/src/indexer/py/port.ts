// Python analyzer port (CIB-29 phase 1). The engine that resolves Python names is an OPEN decision (ADR-0003 is PROVISIONAL:
// pyright browser build vs ty_wasm vs a hand-written resolver; the first two need a dependency approval that is not granted).
// This module fixes everything that does NOT depend on that choice: the contract an engine must satisfy, the bounds, the
// coverage/abstention schema, and the outcome shape. The outcome and coverage shapes deliberately mirror the TypeScript indexer
// (indexer/ts/indexSnapshot.ts, PR #81) WITHOUT importing it, so the two analyzers stay independent and either can merge first.
//
// Conventions fixed here (founder decisions of 2026-12-03, ADR-0004):
//  - an unresolved import ABSTAINS (`import-unresolved`); there is no lexical-name fallback, ever;
//  - a constructor call maps to the CLASS (the `constructor` target below can only ever record its class);
//  - aliases (`from m import f as g`) resolve THROUGH to the original declaration: the engine must return the final target;
//  - target positions are range-checked and checked to lie in a snapshot file only: that the position exists in the target file's
//    text is ENGINE-TRUSTED and NOT_VERIFIED (a wrong position can only mis-navigate inside the same snapshot).
//  - lines are split on `\n` only (a lone `\r` is part of the line); this must match the DOM line model, NOT_VERIFIED against GitHub.
//    A file containing a lone `\r` (a `\r` not followed by `\n`) is NOT SERVED: the VFS counts it as skipped (`lone-cr`) and `has()` is false for
//    it, so no engine sees it and no target position can point into it. Pyright's tokenizer ends a line at a lone `\r`
//    (pinned checkout 1.1.415 sha 1205312, packages/pyright-internal/src/parser/tokenizer.ts:964-969), so its line numbers would
//    disagree with this model, in that file and in any file that resolves a name into it.

/** Read-only view of the repository snapshot an engine may consult. Nothing else exists for it: no disk, no network. */
export type PySnapshotVfs = {
  /** Snapshot keys of the Python files that passed the bounds, sorted. */
  readonly paths: readonly string[];
  has(key: string): boolean;
  /** Decoded text (BOM stripped) of a visible key, or undefined if absent, refused or not valid UTF-8. */
  readText(key: string): string | undefined;
};

export type CancellationToken = { isCancellationRequested(): boolean };

export type PyLimits = {
  maxFiles: number;
  /** Sum of the bytes of all files served; further files are skipped (`total-bytes-limit`). */
  maxTotalBytes: number;
  /** Occurrences one file may return; more skips the file (`occurrence-limit`) before anything is copied. */
  maxOccurrencesPerFile: number;
  /** Largest file read, in bytes (ADR-0006: 4 MiB). Larger files are skipped and the outcome is partial. */
  maxFileBytes: number;
  /** Work steps one file may spend in `ctx.step`. */
  maxStepsPerFile: number;
  /** Work steps the whole snapshot may spend. */
  maxStepsTotal: number;
  /** Deepest `ctx.enter()` nesting (recursion / syntactic nesting) the engine may reach. */
  maxDepth: number;
};

export const DEFAULT_PY_LIMITS: PyLimits = {
  maxFiles: 50_000,
  maxTotalBytes: 256 * 1024 * 1024,
  maxOccurrencesPerFile: 2_000_000,
  maxFileBytes: 4 * 1024 * 1024,
  maxStepsPerFile: 5_000_000,
  maxStepsTotal: 200_000_000,
  maxDepth: 200,
};

/** Position of a declaration: snapshot key, 1-based line, 0-based UTF-16 column (ADR-0004). */
export type PyPosition = { path: string; line: number; col: number };

export const PY_ABSTAIN_REASONS = [
  "import-unresolved",
  "dynamic",
  "no-symbol",
  "no-declaration",
  "target-outside-snapshot",
  "path-table-full",
] as const;
export type PyAbstainReason = (typeof PY_ABSTAIN_REASONS)[number];

export type PyTarget =
  | { kind: "definition"; at: PyPosition; multi?: boolean }
  /** `C(...)`: the class is the definition target; the optional `__init__` is informational and never recorded as the target. */
  | { kind: "constructor"; cls: PyPosition; init?: PyPosition }
  /** Declared outside the snapshot (stdlib, third-party): the UI may label it, never navigates. */
  | { kind: "external" }
  | { kind: "abstain"; reason: PyAbstainReason };

/** One identifier occurrence: 1-based line, UTF-16 columns `[start, end)`. Occurrences of one file must not overlap. */
export type PyOccurrence = { line: number; start: number; end: number; target: PyTarget };

export type PyAnalysisContext = {
  readonly vfs: PySnapshotVfs;
  /** Spend `n` work steps. Throws when the per-file or total budget is exhausted or cancellation was requested. */
  step(n?: number): void;
  /** Enter one nesting level; throws past `maxDepth`. Pair with `leave()` (use try/finally). */
  enter(): void;
  leave(): void;
};

export type PyEngine = {
  readonly id: string;
  readonly version: string;
  /**
   * Analyse one file. Must be pure with respect to the snapshot (deterministic, no I/O besides `ctx.vfs`), never execute
   * repository code, and call `ctx.step` regularly so bounds and cancellation are honoured. A throw skips the file.
   */
  analyzeFile(file: { path: string; text: string }, ctx: PyAnalysisContext): readonly PyOccurrence[];
};

/** Thrown by the context when a bound is hit. */
export class PyLimitError extends Error {
  constructor(readonly reason: "step-budget" | "total-step-budget" | "depth-limit") {
    super(reason);
    this.name = "PyLimitError";
  }
}

/** Thrown by the context when cancellation was requested. */
export class PyCancelled extends Error {
  constructor() {
    super("cancelled");
    this.name = "PyCancelled";
  }
}

export type PyFileSkip =
  | "invalid-path"
  | "reserved-path"
  | "not-utf8"
  | "lone-cr"
  | "too-large"
  | "total-bytes-limit"
  | "file-limit"
  | "occurrence-limit"
  | "step-budget"
  | "depth-limit"
  | "engine-error"
  | "contract-violation"
  | "shard-invalid"
  | "not-analyzed";

export type PyCoverage = {
  engine: { id: string; version: string };
  files: {
    indexed: number;
    skipped: number;
    skippedByReason: Partial<Record<PyFileSkip, number>>;
    /** Snapshot entries that are not Python sources (never a reason for `partial`). */
    ignored: number;
  };
  occurrences: {
    total: number;
    answered: number;
    /** Constructor calls recorded with the class as target (subset of `answered`). */
    constructorToClass: number;
    external: number;
    abstained: number;
    abstainedByReason: Partial<Record<PyAbstainReason, number>>;
    multiDeclaration: number;
  };
  /** Bounds hit; `aborted`: an unexpected exception ended the job early (the outcome is then `partial`). */
  limits: { filesDropped: number; totalStepsExhausted: boolean; aborted: boolean };
  cancelled: boolean;
};

export type PyIndexOutcome =
  | { status: "complete"; shards: Map<string, Uint8Array>; coverage: PyCoverage }
  | { status: "cancelled"; coverage: PyCoverage }
  /** A bound was hit or a file was skipped: `shards` holds what was built. Never publish as complete. */
  | { status: "partial"; shards: Map<string, Uint8Array>; coverage: PyCoverage };
