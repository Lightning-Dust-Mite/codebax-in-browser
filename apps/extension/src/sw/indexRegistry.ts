// Index job registry (CIB-26 P3; service-worker side only, no client yet): a per-worker-lifetime registry of at most MAX_IN_FLIGHT job.
//
// Scope. Every job belongs to the tab (frame 0) that started it: status and cancel from another tab answer `undefined` / `not-running`.
// The one exception is the Options page (CIB-227): `current` / `cancelCurrent` ignore the tab and are reachable only through sw/optionsJob.ts.
// `onTabRemoved` (called from the `tabs.onRemoved` listener `background.ts` already has) aborts that tab's job and forgets its records.
// State is in memory for ONE worker lifetime: after Chrome restarts the worker the registry is fresh, so `status` answers `undefined`
// (`unknown` on the wire) for a job that was running. A UI must show that as "interrupted" (it never means complete); the job's offscreen
// document and the download died with the worker.
//
// Resources. The in-flight slot (AbortController, files, listeners) is freed after complete, cancel and failure; only a bounded memo of the
// terminal status (job id, tab, phase and counts: no files, no controller) is kept so a finished job is not mistaken for an interrupted one.
//
// Cancel. `cancel` aborts the job's signal and answers `acked` only when the job stopped AND every offscreen cancel it triggered was
// acknowledged, all within `ackMs` (250 ms, the analyzer client's own bound); otherwise `ack-timeout`. The job keeps its slot until it
// really ends (the client's 30 s release bound applies to the offscreen side), so a later `index` is `busy` until then.

import type { CancelResult, JobStatus } from "./indexMessages";

/** One job at a time: the extracted files, their payload and the analyzer's reply are each held in memory for the job's whole run. */
export const MAX_IN_FLIGHT = 1;
/** The cancel acknowledgement bound, the same as the analyzer client's `cancelAckMs`. Release (30 s) stays the client's. */
export const ACK_MS = 250;
/** Terminal statuses remembered after a job ends. */
export const SETTLED_MEMORY = 8;

/** What a running job may do to its own record. */
export type JobControl = {
  signal: AbortSignal;
  /** Replace the live status (ignored once the job is over). */
  set: (status: JobStatus) => void;
  /** Hand over the analyzer client's cancel outcome (`AnalysisJob.onCancel`). */
  onCancel: (outcome: Promise<"acked" | "ack-timeout" | "not-running">) => void;
};

export type IndexJobsOptions = {
  newId?: () => string;
  ackMs?: number;
  /** Starts a timer and returns its cancel function; injected so tests move time without real timers. */
  schedule?: (ms: number, fire: () => void) => () => void;
};

export interface IndexJobs {
  /** Start `run` for `tab`; the job id, or `undefined` when a job is already running (nothing was started). */
  start(tab: number, run: (control: JobControl) => Promise<JobStatus>): string | undefined;
  busy(): boolean;
  /** The status of the job `tab` started; `undefined` for an unknown job or another tab's job. */
  status(tab: number, jobId: string): JobStatus | undefined;
  /** Abort the job `tab` started and report whether it stopped within the ack bound; another tab's job is `not-running`. */
  cancel(tab: number, jobId: string): Promise<CancelResult>;
  /**
   * The Options page's read (CIB-227, ADR-0011 addendum): the active job's status, else the most recent settled one. No tab check: the
   * caller (sw/optionsJob.ts) has already proven the sender is the extension's own options page. `undefined` when nothing is known.
   */
  current(): JobStatus | undefined;
  /** `cancel` for the active job whatever tab started it (Options page only); `not-running` when no job is active. */
  cancelCurrent(): Promise<CancelResult>;
  /** Abort that tab's job and forget its records. */
  onTabRemoved(tabId: number): void;
  /** Jobs currently holding resources (0 or 1). */
  inFlight(): number;
}

type Active = {
  id: string;
  tab: number;
  controller: AbortController;
  status: JobStatus;
  outcomes: Promise<"acked" | "ack-timeout" | "not-running">[];
  cancelRequested: boolean;
  tabGone: boolean;
  done: Promise<void>;
};

export const cancelled: JobStatus = { phase: "cancelled", unit: "none" };
export const failed = (reason: string): JobStatus => ({ phase: "failed", unit: "none", reason });

const defaultSchedule = (ms: number, fire: () => void): (() => void) => {
  const t = setTimeout(fire, ms);
  return () => clearTimeout(t);
};

export function createIndexJobs(options: IndexJobsOptions = {}): IndexJobs {
  const newId = options.newId ?? ((): string => crypto.randomUUID());
  const ackMs = options.ackMs ?? ACK_MS;
  const schedule = options.schedule ?? defaultSchedule;
  let active: Active | undefined;
  const settled = new Map<string, { tab: number; status: JobStatus }>();

  const mine = (tab: number, id: string): Active | undefined =>
    active !== undefined && active.id === id && active.tab === tab ? active : undefined;

  async function stop(job: Active): Promise<CancelResult> {
    job.cancelRequested = true;
    job.controller.abort();
    // `acked`: the job stopped AND every offscreen cancel it triggered was acknowledged, all within the ack bound.
    const stopped = (async (): Promise<CancelResult> => {
      await job.done;
      const outs = await Promise.all(job.outcomes.map((p) => p.catch(() => "ack-timeout" as const)));
      return outs.every((o) => o !== "ack-timeout") ? "acked" : "ack-timeout";
    })();
    let clear = (): void => undefined;
    const late = new Promise<CancelResult>((resolve) => {
      clear = schedule(ackMs, () => resolve("ack-timeout"));
    });
    try {
      return await Promise.race([stopped, late]);
    } finally {
      clear();
    }
  }

  return {
    start(tab, run) {
      if (active !== undefined) return undefined;
      const job: Active = {
        id: newId(),
        tab,
        controller: new AbortController(),
        status: { phase: "downloading", unit: "none" },
        outcomes: [],
        cancelRequested: false,
        tabGone: false,
        done: Promise.resolve(),
      };
      active = job;
      const control: JobControl = {
        signal: job.controller.signal,
        set: (status) => {
          if (active === job) job.status = status;
        },
        onCancel: (outcome) => {
          // No cancel may ever be requested, so nothing else would observe a rejection: keep it from going unhandled.
          outcome.catch(() => undefined);
          job.outcomes.push(outcome);
        },
      };
      job.done = (async () => {
        let final: JobStatus;
        try {
          final = await run(control);
        } catch {
          final = failed("internal-error");
        }
        if (job.cancelRequested && final.phase !== "complete" && final.phase !== "partial") final = cancelled;
        // Release first, record after: the slot, the controller and every listener hanging off its signal.
        active = undefined;
        job.controller.abort();
        if (!job.tabGone) {
          settled.set(job.id, { tab: job.tab, status: final });
          while (settled.size > SETTLED_MEMORY) settled.delete(settled.keys().next().value as string);
        }
      })();
      return job.id;
    },
    busy: () => active !== undefined,
    inFlight: () => (active === undefined ? 0 : 1),
    status(tab, jobId) {
      const live = mine(tab, jobId);
      if (live !== undefined) return { ...live.status };
      const done = settled.get(jobId);
      return done !== undefined && done.tab === tab ? { ...done.status } : undefined;
    },
    async cancel(tab, jobId) {
      const job = mine(tab, jobId);
      return job === undefined ? "not-running" : stop(job);
    },
    current() {
      if (active !== undefined) return { ...active.status };
      let last: JobStatus | undefined;
      for (const s of settled.values()) last = s.status; // insertion order: the last entry is the most recent
      return last === undefined ? undefined : { ...last };
    },
    async cancelCurrent() {
      // Race, by design (addendum section 1): a job started after the caller's last read is the one stopped. One job at a time.
      return active === undefined ? "not-running" : stop(active);
    },
    onTabRemoved(tabId) {
      for (const [id, s] of settled) if (s.tab === tabId) settled.delete(id);
      if (active !== undefined && active.tab === tabId) {
        active.tabGone = true;
        active.cancelRequested = true;
        active.controller.abort();
      }
    },
  };
}
