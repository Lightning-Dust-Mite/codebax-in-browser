// Worker analyzer host lifecycle, event-page side (CIB-152 B2, ADR-0008 sections 12.6 and 13): the Firefox counterpart of
// offscreenLifecycle.ts. Firefox has no offscreen API, so the event page owns one dedicated Worker that runs the same analyzer
// handler the offscreen document runs in Chromium. Same lease semantics: the Worker is spawned on the first acquire, terminated as
// soon as the last lease is released or on `recycle`, never kept warm. Spawning is injected (`spawn`), so this module names no
// Worker constructor and is unit-testable with a fake.
//
// KEEP-ALIVE (deliberate difference from 12.6, which said "no timers"; ADR-0008 section 13, "What this changes", item 1). Spike E1
// measured on Firefox 161 that an event page is unloaded about 30 s after the last extension event or API call even while its Worker
// runs; a pending reply, an open port and Worker messages do not prevent it, while an event-page timer making an extension API call
// every 10 s did (65 s job). So while at least one lease is held, and only then, a timer calls `keepAlive.ping` (production:
// `runtime.getPlatformInfo()`, no permission) once at the first lease and then every `KEEP_ALIVE_INTERVAL_MS`. It is stopped when
// the lease count returns to zero, on `recycle` and on a Worker crash. When idle, nothing runs. If the event page is unloaded anyway,
// the Worker dies with it: the pending request is never answered and the caller fails closed (`unavailable`); the next request runs
// in a fresh event page and spawns a fresh Worker.

import type { Lease, LeaseSource } from "./offscreenLifecycle";

/** The part of a dedicated `Worker` the host uses (the DOM `Worker` satisfies it). */
export interface HostWorker {
  postMessage(message: unknown): void;
  terminate(): void;
  addEventListener(type: "message" | "error" | "messageerror", listener: (event: { data?: unknown }) => void): void;
}

/** E1 tested exactly 10 s (ADR-0008 section 13 item 8); intervals above it are NOT_VERIFIED, so this is the upper bound. */
export const KEEP_ALIVE_INTERVAL_MS = 10_000;
/** Lower bound for a configured interval: a smaller finite value is raised to it, so a mistake cannot become a busy loop. */
export const MIN_KEEP_ALIVE_INTERVAL_MS = 1_000;

/**
 * The interval actually used: absent, non-finite or below 1 ms means the default 10 s; otherwise clamped to [1 s, 10 s]. The upper
 * bound is the only value spike E1 tested; nothing longer is ever used.
 */
export function keepAliveIntervalMs(configured: number | undefined): number {
  if (configured === undefined || !Number.isFinite(configured) || configured < 1) return KEEP_ALIVE_INTERVAL_MS;
  return Math.min(Math.max(configured, MIN_KEEP_ALIVE_INTERVAL_MS), KEEP_ALIVE_INTERVAL_MS);
}

export type KeepAlive = {
  /** One bounded extension API call that resets the event-page idle timer. Its result and any rejection are ignored. */
  ping(): unknown;
  /** Clamped by `keepAliveIntervalMs`. */
  intervalMs?: number;
  /** Timer functions, injectable for tests. Default: the global `setInterval` / `clearInterval`. */
  setInterval?: (run: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
};

export interface WorkerLifecycle extends LeaseSource {
  /** Terminate the Worker now and invalidate every lease (a cancelled job did not release in time). */
  recycle(): Promise<void>;
  /** Post to the live Worker; throws when there is none (no lease is held). */
  post(message: unknown): void;
  /** Messages from the Worker this lifecycle spawned most recently; a terminated Worker's late messages are dropped. */
  subscribe(handler: (message: unknown) => void): () => void;
  /** Number of live leases (diagnostics and tests). */
  readonly active: number;
  /** Whether the keep-alive timer is running (diagnostics and tests). */
  readonly keepingAlive: boolean;
}

export function createWorkerLifecycle(opts: { spawn: () => HostWorker; keepAlive: KeepAlive }): WorkerLifecycle {
  const ka = opts.keepAlive;
  const intervalMs = keepAliveIntervalMs(ka.intervalMs);
  const startTimer = ka.setInterval ?? ((run: () => void, ms: number): unknown => setInterval(run, ms));
  const stopTimer = ka.clearInterval ?? ((h: unknown): void => clearInterval(h as ReturnType<typeof setInterval>));
  const handlers = new Set<(message: unknown) => void>();
  let worker: HostWorker | undefined;
  let epoch = 0;
  let leases = 0;
  let timer: { handle: unknown } | undefined;

  const ping = (): void => {
    try {
      const r = ka.ping();
      if (r instanceof Promise) r.catch(() => undefined);
    } catch {
      // A failing ping must not fail the job; the event page may then be unloaded, which fails the job closed.
    }
  };
  // The timer exists BEFORE the first ping: a ping that synchronously ends the lifecycle (recycle, crash) then finds it and stops
  // it, instead of leaving an interval running with no lease.
  const startKeepAlive = (): void => {
    if (timer !== undefined) return;
    timer = { handle: startTimer(ping, intervalMs) };
    ping();
  };
  const stopKeepAlive = (): void => {
    if (timer === undefined) return;
    stopTimer(timer.handle);
    timer = undefined;
  };
  const shutdown = (): void => {
    epoch++;
    leases = 0;
    stopKeepAlive();
    const w = worker;
    worker = undefined;
    try {
      w?.terminate();
    } catch {
      // Already gone.
    }
  };

  function spawn(): HostWorker {
    const w = opts.spawn();
    const mine = epoch;
    const live = (): boolean => worker === w && epoch === mine;
    w.addEventListener("message", (event) => {
      if (!live()) return;
      for (const h of [...handlers]) {
        try {
          h(event.data);
        } catch {
          // one failing subscriber must not starve the others
        }
      }
    });
    // An uncaught error or an undeserialisable message: the Worker is not trusted to finish the job. It is terminated, every lease
    // is invalidated and the keep-alive stops. Either way the job fails closed: if the event page stays loaded the client's timeout
    // (default 120 s) answers `unavailable`; on Firefox the page is more likely unloaded first (about 30 s after the last API call,
    // ADR-0008 section 13), and the caller's pending reply then rejects, which the content script treats as `unavailable`.
    const crash = (): void => {
      if (live()) shutdown();
    };
    w.addEventListener("error", crash);
    w.addEventListener("messageerror", crash);
    return w;
  }

  return {
    get active() {
      return leases;
    },
    get keepingAlive() {
      return timer !== undefined;
    },
    async acquire() {
      if (worker === undefined) worker = spawn();
      leases++;
      // The lease belongs to the epoch it was counted in, read before anything that can end that epoch.
      const mine = epoch;
      startKeepAlive();
      let released = false;
      const lease: Lease = {
        release() {
          if (released) return;
          released = true;
          if (mine !== epoch) return; // recycled or crashed: this lease no longer counts
          leases--;
          if (leases === 0) shutdown();
        },
      };
      return lease;
    },
    async recycle() {
      shutdown();
    },
    post(message) {
      if (worker === undefined) throw new Error("no analyzer worker is running");
      worker.postMessage(message);
    },
    subscribe(handler) {
      handlers.add(handler);
      return () => void handlers.delete(handler);
    },
  };
}
