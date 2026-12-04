// Per-phase time budgets of the snapshot pipeline (CIB-26). One typed set, one injectable clock, so every phase has an explicit
// ceiling and a test can drive it without a real timer. Pure: no network, no browser API, no dependency.
//
//  - downloadMillis   the download phase of `loadSnapshot` (headers to last body byte).
//  - extractMillis    decompress + untar: the whole `extractSnapshot` run.
//  - fileScanMillis   the content verdict of ONE kept file (binary / long-line scan), measured per file.
//  - indexBuildMillis the whole TypeScript index build (`indexSnapshot`), checked at the cooperative cancel points.
//
// Each budget is a ceiling, not a target: the check is "elapsed > budget", so an elapsed time equal to the budget is admitted.
// NOT_VERIFIED: that these values suit real repositories or devices (docs/engineering/SNAPSHOT-CAPS.md).

/** A monotonic millisecond clock. Production uses `performance.now`; tests inject a deterministic one. */
export type Clock = () => number;

export type PhaseBudgets = {
  downloadMillis: number;
  extractMillis: number;
  fileScanMillis: number;
  indexBuildMillis: number;
};

export const DEFAULT_PHASE_BUDGETS: PhaseBudgets = {
  downloadMillis: 120_000,
  extractMillis: 120_000,
  fileScanMillis: 2_000,
  indexBuildMillis: 300_000,
};

export const defaultClock: Clock = () => performance.now();

/** `value` when it is a finite positive number, else `fallback`: a bad override never disables a budget. */
export function usableMillis(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}
