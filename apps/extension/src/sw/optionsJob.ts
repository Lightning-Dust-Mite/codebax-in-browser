// Options-page job channel, worker side (CIB-227, ADR-0011 addendum). Four messages, `optionsJob` (read the current job),
// `optionsJobCancel` and, CIB-230, `optionsStats` / `optionsStatsReset` (diagnostic counters, sw/cacheStats.ts), answered ONLY to the extension's own options page: our runtime id, top frame, and a sender url that is exactly
// `runtime.getURL("options.html")` once the fragment is removed (a content script's url is the host page's, a subframe is not frame 0,
// a query string or another path is not the page). The sender's tab is NOT part of the rule: an `open_in_tab` options page has one.
// Anything else answers `forbidden`, before the message body is even parsed, and touches nothing. The reply is the job object only
// (jobWire.ts): no job id, repository, sha, path or file counts.

import type { Sender } from "../messages";
import {
  isOptionsJobMessage,
  type JobState,
  type OptionsJob,
  type OptionsJobReply,
  parseOptionsJobReply,
  parseOptionsJobRequest,
} from "../options/jobWire";
import type { CacheStats } from "./cacheStats";
import type { JobStatus } from "./indexMessages";
import type { IndexJobs } from "./indexRegistry";

export { isOptionsJobMessage };

export type OptionsJobDeps = {
  runtimeId: string;
  /** `runtime.getURL("options.html")`; empty when unknown, which answers every sender `forbidden`. */
  optionsUrl: string;
  jobs: IndexJobs;
  /** CIB-230 diagnostics counters; absent (never in the shipped worker) answers `bad-request` to the two stats kinds. */
  stats?: CacheStats;
};

const forbidden: OptionsJobReply = { ok: false, reason: "forbidden" };

/** The extension's own options page, top frame (the tab is not examined). */
export function isOptionsPageSender(sender: Sender, runtimeId: string, optionsUrl: string): boolean {
  if (runtimeId === "" || optionsUrl === "" || sender.id !== runtimeId || sender.frameId !== 0) return false;
  return typeof sender.url === "string" && sender.url.split("#")[0] === optionsUrl;
}

const STATE_OF: Record<JobStatus["phase"], JobState> = {
  downloading: "indexing",
  extracting: "indexing",
  indexing: "indexing",
  complete: "ready",
  partial: "partial",
  cancelled: "cancelled",
  failed: "failed",
};

/** The job object of a registry status: `indexed`/`skipped` are dropped, `reason` is kept for a failed job only. */
export function toOptionsJob(status: JobStatus): OptionsJob {
  const job: OptionsJob = { state: STATE_OF[status.phase], unit: status.unit };
  if (status.done !== undefined) job.done = status.done;
  if (status.total !== undefined) job.total = status.total;
  if (status.phase === "failed" && status.reason !== undefined) job.reason = status.reason;
  return job;
}

/** Never rejects. Every reply passes the strict reply parser. */
export async function handleOptionsJob(
  deps: OptionsJobDeps,
  message: unknown,
  sender: Sender,
): Promise<OptionsJobReply> {
  try {
    if (!isOptionsPageSender(sender, deps.runtimeId, deps.optionsUrl)) return forbidden;
    const req = parseOptionsJobRequest(message);
    if (req === null) return { ok: false, reason: "bad-request" };
    if (req.kind === "optionsStats" || req.kind === "optionsStatsReset") {
      if (deps.stats === undefined) return { ok: false, reason: "bad-request" };
      if (req.kind === "optionsStatsReset") deps.stats.reset(); // counters only: no stored data is touched
      return parseOptionsJobReply({ ok: true, v: 1, stats: deps.stats.snapshot() }) ?? forbidden;
    }
    if (req.kind === "optionsJobCancel")
      return parseOptionsJobReply({ ok: true, v: 1, outcome: await deps.jobs.cancelCurrent() }) ?? forbidden;
    const current = deps.jobs.current();
    return (
      parseOptionsJobReply({ ok: true, v: 1, job: current === undefined ? null : toOptionsJob(current) }) ?? forbidden
    );
  } catch {
    return forbidden;
  }
}
