export interface SettleOptions {
  /** Minimum observation time before a verdict. */
  readonly minMs: number;
  /** Give up (report not settled) after this long. */
  readonly capMs: number;
  /** Number of trailing samples that must agree. */
  readonly window: number;
  /** Max relative spread (max-min)/max across the window. */
  readonly tolerance: number;
}

export const DEFAULT_SETTLE: SettleOptions = { minMs: 30_000, capMs: 150_000, window: 3, tolerance: 0.01 };

/** Pure decision: have the last `window` readings agreed within `tolerance`, after at least `minMs`? */
export function isSettled(history: readonly number[], elapsedMs: number, opts: SettleOptions): boolean {
  if (elapsedMs < opts.minMs || history.length < opts.window) return false;
  const tail = history.slice(-opts.window);
  const max = Math.max(...tail);
  if (max <= 0) return false;
  return (max - Math.min(...tail)) / max < opts.tolerance;
}

export interface SettleDeps {
  /** Returns the current reading, or null when the sample is unreliable (failed measurements). */
  sample(): number | null;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface SettleResult {
  readonly settled: boolean;
  readonly readings: readonly number[];
  readonly unreliableSamples: number;
}

/** Samples until settled or capped. Unreliable samples are counted and excluded, never treated as zero. */
export async function waitSettled(deps: SettleDeps, opts: SettleOptions, intervalMs: number): Promise<SettleResult> {
  const start = deps.now();
  const readings: number[] = [];
  let unreliable = 0;
  for (;;) {
    const v = deps.sample();
    if (v === null) {
      unreliable += 1;
      readings.length = 0; // an unreliable sample breaks the window: agreement must be among consecutive reliable readings
    } else readings.push(v);
    const elapsed = deps.now() - start;
    if (isSettled(readings, elapsed, opts)) return { settled: true, readings, unreliableSamples: unreliable };
    if (elapsed > opts.capMs) return { settled: false, readings, unreliableSamples: unreliable };
    await deps.sleep(intervalMs);
  }
}
