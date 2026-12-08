// Event-page keep-alive for the part of an index job that runs BEFORE the analyzer Worker exists (CIB-152 follow-up, ADR-0008 section
// 13). The Worker lease (workerLifecycle.ts) keeps the Firefox event page alive only while a Worker job holds it, i.e. during
// indexing; the snapshot download and extraction happen before that, and a fetch is not an extension event, so a download longer than
// about 30 s would let the event page unload mid-job (spike E1). This holds the same bounded ping (`KeepAlive`, at most every 10 s)
// for as long as any wrapped call is pending, no Worker involved, and stops the moment the last one settles (fulfilled, rejected or
// cancelled). Idle, nothing runs. A second timer next to the lifecycle's own is harmless: both only call the same cheap API.

import { type KeepAlive, keepAliveIntervalMs } from "./workerLifecycle";

export interface KeepAliveHold {
  /** The same function, but the keep-alive runs from the call until the returned promise settles. */
  wrap<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R>;
  /** Number of pending wrapped calls (diagnostics and tests). */
  readonly active: number;
}

export function createKeepAliveHold(ka: KeepAlive): KeepAliveHold {
  const intervalMs = keepAliveIntervalMs(ka.intervalMs);
  const startTimer = ka.setInterval ?? ((run: () => void, ms: number): unknown => setInterval(run, ms));
  const stopTimer = ka.clearInterval ?? ((h: unknown): void => clearInterval(h as ReturnType<typeof setInterval>));
  let pending = 0;
  let timer: { handle: unknown } | undefined;

  const ping = (): void => {
    try {
      const r = ka.ping();
      if (r instanceof Promise) r.catch(() => undefined);
    } catch {
      // A failing ping must not fail the job; the event page may then be unloaded, which fails the job closed.
    }
  };
  const enter = (): void => {
    pending++;
    if (timer !== undefined) return;
    timer = { handle: startTimer(ping, intervalMs) };
    ping();
  };
  const leave = (): void => {
    pending--;
    if (pending > 0 || timer === undefined) return;
    stopTimer(timer.handle);
    timer = undefined;
  };

  return {
    get active() {
      return pending;
    },
    wrap:
      (fn) =>
      async (...args) => {
        enter();
        try {
          return await fn(...args);
        } finally {
          leave();
        }
      },
  };
}
