// Cooperative slicing for the extraction-to-analysis handoff on the service-worker thread (CIB-26). After the last tar yield the
// handoff runs a chain of O(files) passes (sort, payload, fingerprint, two entry validations); a cancel is a queued runtime message
// and only runs at a real task boundary, so each pass would delay the cancel acknowledgement by its whole duration. This helper
// bounds every synchronous stretch: work between yields is limited by `budgetMs` on an injected clock, the yield is an injected
// function (production: the background `scheduler.postTask` yield of tar.ts), and `stop()` is polled at every checkpoint and again
// after every yield, because only a yield can let the message that flips it run. Nothing here touches the clock, a timer or the
// event loop except through its two injected functions.

/** Longest synchronous stretch between yields, independent of the extraction yield interval. */
export const HANDOFF_BUDGET_MS = 15;

export type CooperativeOptions = {
  now: () => number;
  yieldFn: () => Promise<void>;
  /** True once the work must stop (the job was cancelled). */
  stop: () => boolean;
  budgetMs?: number;
};

export type Cooperative = {
  /** Yields once if the budget since the last yield is spent. Resolves false when `stop()` is true (before or after the yield). */
  checkpoint(): Promise<boolean>;
  /**
   * Calls `fn` for every item in order with a checkpoint before each. `fn` returns true to end the walk early.
   * Resolves "done", "stopped" (fn asked) or "aborted" (`stop()` was true at a checkpoint).
   */
  eachSliced<T>(
    items: ArrayLike<T>,
    fn: (item: T, index: number) => boolean | undefined,
  ): Promise<"done" | "stopped" | "aborted">;
  /** The items in `cmp` order (stable, a new array; the input is not modified), or null when `stop()` aborted the sort. */
  sorted<T>(items: readonly T[], cmp: (a: T, b: T) => number): Promise<T[] | null>;
};

const SORT_RUN = 1024;
const MERGE_STRIDE = 256;

export function createCooperative(o: CooperativeOptions): Cooperative {
  const budget = o.budgetMs ?? HANDOFF_BUDGET_MS;
  let sliceStart = o.now();

  async function checkpoint(): Promise<boolean> {
    if (o.stop()) return false;
    if (o.now() - sliceStart < budget) return true;
    await o.yieldFn();
    sliceStart = o.now();
    return !o.stop();
  }

  return {
    checkpoint,
    async eachSliced(items, fn) {
      const n = items.length;
      for (let i = 0; i < n; i++) {
        if (o.stop() || (o.now() - sliceStart >= budget && !(await checkpoint()))) return "aborted";
        if (fn(items[i] as never, i) === true) return "stopped";
      }
      return "done";
    },
    async sorted<T>(items: readonly T[], cmp: (a: T, b: T) => number): Promise<T[] | null> {
      const n = items.length;
      let src: T[] = new Array<T>(n);
      for (let start = 0; start < n; start += SORT_RUN) {
        if (!(await checkpoint())) return null;
        const run = items.slice(start, start + SORT_RUN).sort(cmp);
        for (let k = 0; k < run.length; k++) src[start + k] = run[k] as T;
      }
      let dst: T[] = new Array<T>(n);
      for (let width = SORT_RUN; width < n; width *= 2) {
        for (let lo = 0; lo < n; lo += 2 * width) {
          const mid = Math.min(lo + width, n);
          const hi = Math.min(lo + 2 * width, n);
          let a = lo;
          let b = mid;
          let out = lo;
          while (out < hi) {
            if (!(await checkpoint())) return null;
            for (const end = Math.min(out + MERGE_STRIDE, hi); out < end; out++) {
              dst[out] = (b >= hi || (a < mid && cmp(src[a] as T, src[b] as T) <= 0) ? src[a++] : src[b++]) as T;
            }
          }
        }
        [src, dst] = [dst, src];
      }
      return src;
    },
  };
}
