// Options-page job channel, wire shape (CIB-227, ADR-0011 addendum "Options job channel"). Pure and import-free: the options page and the
// service worker both load it, and the page must stay a self-contained bundle. Two strictly parsed requests (exact key set, `v: 1`,
// no job id) and replies that carry the job object only: the LocalDashboardV1 job words (docs/campaign/CAMPAIGN_STATE.md, interface
// note), never a job id, repository, sha, path or file counts. `reason` is the worker's existing short machine code.

export const JOB_STATES = [
  "ready",
  "partial",
  "stale",
  "failed",
  "interrupted",
  "indexing",
  "cancelled",
  "unknown",
] as const;
export type JobState = (typeof JOB_STATES)[number];
export type JobUnit = "bytes" | "entries" | "files" | "none";
export type CancelOutcome = "acked" | "not-running" | "ack-timeout";

export type OptionsJob = { state: JobState; unit: JobUnit; done?: number; total?: number; reason?: string };
/** Cache diagnostics (CIB-230): fixed counters and the last finished build, either its duration or its failure code, never both. */
export type CacheStatsView = {
  hits: number;
  misses: number;
  evictions: number;
  lastBuildMs: number | null;
  lastFailure: string | null;
};
export type OptionsJobRequest = {
  kind: "optionsJob" | "optionsJobCancel" | "optionsStats" | "optionsStatsReset";
  v: 1;
};
export type OptionsJobReply =
  | { ok: true; v: 1; job: OptionsJob | null }
  | { ok: true; v: 1; stats: CacheStatsView }
  | { ok: true; v: 1; outcome: CancelOutcome }
  | { ok: false; reason: "forbidden" | "bad-request" };

const MAX_COUNT = 2 ** 31 - 1;
const REASON = /^[a-z][a-z0-9-]{0,39}$/;
const UNITS: readonly string[] = ["bytes", "entries", "files", "none"];
const OUTCOMES: readonly string[] = ["acked", "not-running", "ack-timeout"];

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isCount = (x: unknown): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && !Object.is(x, -0) && x >= 0 && x <= MAX_COUNT;
const onlyKeys = (o: Record<string, unknown>, allowed: readonly string[]): boolean =>
  Object.keys(o).every((k) => allowed.includes(k));

const REQUEST_KINDS: readonly string[] = ["optionsJob", "optionsJobCancel", "optionsStats", "optionsStatsReset"];

/** True when the message names one of this channel's kinds (so the worker routes it here even when it is malformed). */
export const isOptionsJobMessage = (x: unknown): boolean =>
  isObject(x) && typeof x["kind"] === "string" && REQUEST_KINDS.includes(x["kind"]);

/** Accept exactly `{kind, v: 1}`; anything else (extra key such as `jobId`, other `v`, other kind) is null. */
export function parseOptionsJobRequest(x: unknown): OptionsJobRequest | null {
  if (!isObject(x) || Object.keys(x).length !== 2 || x["v"] !== 1) return null;
  const kind = x["kind"];
  return kind === "optionsJob" || kind === "optionsJobCancel" || kind === "optionsStats" || kind === "optionsStatsReset"
    ? { kind, v: 1 }
    : null;
}

/** Strict check of the diagnostics object: exact key set, counts are bounded integers, `lastBuildMs` and `lastFailure` are never both set. */
export function parseCacheStats(x: unknown): CacheStatsView | null {
  if (!isObject(x) || Object.keys(x).length !== 5) return null;
  const { hits, misses, evictions, lastBuildMs, lastFailure } = x;
  if (!isCount(hits) || !isCount(misses) || !isCount(evictions)) return null;
  if (lastBuildMs !== null && !isCount(lastBuildMs)) return null;
  if (lastFailure !== null && (typeof lastFailure !== "string" || !REASON.test(lastFailure))) return null;
  if (lastBuildMs !== null && lastFailure !== null) return null;
  return { hits, misses, evictions, lastBuildMs, lastFailure };
}

/** Strict check of a job object: known state, unit, counts only with a measurable unit and `done <= total`, `reason` only when failed. */
export function parseOptionsJob(x: unknown): OptionsJob | null {
  if (!isObject(x) || !onlyKeys(x, ["state", "unit", "done", "total", "reason"])) return null;
  const { state, unit, done, total, reason } = x;
  if (typeof state !== "string" || !(JOB_STATES as readonly string[]).includes(state)) return null;
  if (typeof unit !== "string" || !UNITS.includes(unit)) return null;
  // Counts belong to an indexing job only; every other state reads `unit: "none"`.
  if (state !== "indexing" && unit !== "none") return null;
  const job: OptionsJob = { state: state as JobState, unit: unit as JobUnit };
  for (const [k, v] of [
    ["done", done],
    ["total", total],
  ] as const) {
    if (v === undefined) continue;
    if (unit === "none" || !isCount(v)) return null;
    job[k] = v;
  }
  if (job.done !== undefined && job.total !== undefined && job.done > job.total) return null;
  if (reason !== undefined) {
    if (state !== "failed" || typeof reason !== "string" || !REASON.test(reason)) return null;
    job.reason = reason;
  }
  return job;
}

/** Strict check of any reply of this channel; null for anything else (extra keys, wrong `v`, unknown outcome). */
export function parseOptionsJobReply(x: unknown): OptionsJobReply | null {
  if (!isObject(x)) return null;
  if (x["ok"] === false) {
    const reason = x["reason"];
    return Object.keys(x).length === 2 && (reason === "forbidden" || reason === "bad-request")
      ? { ok: false, reason }
      : null;
  }
  if (x["ok"] !== true || x["v"] !== 1) return null;
  if (Object.keys(x).length !== 3) return null;
  if ("outcome" in x)
    return typeof x["outcome"] === "string" && OUTCOMES.includes(x["outcome"])
      ? { ok: true, v: 1, outcome: x["outcome"] as CancelOutcome }
      : null;
  if ("stats" in x) {
    const stats = parseCacheStats(x["stats"]);
    return stats === null ? null : { ok: true, v: 1, stats };
  }
  if (!("job" in x)) return null;
  if (x["job"] === null) return { ok: true, v: 1, job: null };
  const job = parseOptionsJob(x["job"]);
  return job === null ? null : { ok: true, v: 1, job };
}
