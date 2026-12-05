// Index-job protocol (CIB-26 P3; behaviour only in the service worker, NO client yet and not imported by the lazy chunk). Three
// message kinds, each parsed strictly (exact key set, bounded values, no extra keys), modelled on `usagesMessages.ts`:
//   `{kind: "index", href, observed}`   start one index job for the page the user is on (a consent click). `observed` is the hint of
//        ADR-0013: untrusted, it can only make the worker refuse. A request valid in every field but with NO `observed` key is an
//        unhinted request (`parseUnhintedIndexRequest`): answered `identity-unverifiable` after the sender check, with no API call.
//   `{kind: "indexStatus", jobId}`      ask how that job is doing.
//   `{kind: "indexCancel", jobId}`      stop that job.
// Replies are checked by the strict parsers below and echo the identity they answer for (`jobId`, and `sha` and `path` for a start), so a
// client accepts only an exact echo. Progress is REAL or absent: `done` and `total` appear only when the worker measured them, and
// `unit` says what they count. A percentage is never sent and never invented; a client must not derive one unless both are present.

import { isSafePath } from "../analyzer/protocol";
import { FAILURES, MAX_HREF, SHA40 } from "../messages";
import { type BlobRoute, parseGithubUrl } from "../route";

export type IndexRequest = { kind: "index"; href: string; observed: string };
export type ParsedIndexRequest = { request: IndexRequest; route: BlobRoute };
export type ParsedUnhintedIndexRequest = { request: Omit<IndexRequest, "observed">; route: BlobRoute };
export type JobRequest = { kind: "indexStatus" | "indexCancel"; jobId: string };

/** `crypto.randomUUID()` output: lower-case, hyphenated. Anything else is not a job id this worker issued. */
export const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_COUNT = 2 ** 31 - 1;
const KINDS: readonly string[] = ["index", "indexStatus", "indexCancel"];

/** True when the message names one of the three kinds (so the service worker routes it here even when it is malformed). */
export function isIndexMessage(x: unknown): boolean {
  return (
    typeof x === "object" && x !== null && !Array.isArray(x) && KINDS.includes((x as { kind?: unknown }).kind as string)
  );
}

const isInt = (x: unknown, hi: number): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && !Object.is(x, -0) && x >= 0 && x <= hi;

function exactKeys(x: unknown, names: readonly string[]): x is Record<string, unknown> {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  const keys = Object.keys(x);
  return keys.length === names.length && names.every((n) => keys.includes(n));
}

function parseIndex(x: unknown, hinted: boolean): ParsedIndexRequest | ParsedUnhintedIndexRequest | null {
  if (!exactKeys(x, hinted ? ["kind", "href", "observed"] : ["kind", "href"])) return null;
  const { kind, href, observed } = x;
  if (kind !== "index" || typeof href !== "string" || href.length > MAX_HREF) return null;
  if (hinted && (typeof observed !== "string" || !SHA40.test(observed))) return null;
  const route = parseGithubUrl(href);
  if (route === null) return null;
  return hinted
    ? { request: { kind: "index", href, observed: observed as string }, route }
    : { request: { kind: "index", href }, route };
}

/** Accept exactly `{kind, href, observed}` with a 40 lower-case hex `observed`; anything else is null. */
export const parseIndexRequest = (x: unknown): ParsedIndexRequest | null =>
  parseIndex(x, true) as ParsedIndexRequest | null;

/** Accept exactly `{kind, href}` (valid href, no `observed` key); anything else is null. */
export const parseUnhintedIndexRequest = (x: unknown): ParsedUnhintedIndexRequest | null =>
  parseIndex(x, false) as ParsedUnhintedIndexRequest | null;

/** Accept exactly `{kind: "indexStatus" | "indexCancel", jobId}` with a well-formed job id; anything else is null. */
export function parseJobRequest(x: unknown): JobRequest | null {
  if (!exactKeys(x, ["kind", "jobId"])) return null;
  const { kind, jobId } = x;
  if ((kind !== "indexStatus" && kind !== "indexCancel") || typeof jobId !== "string" || !JOB_ID.test(jobId))
    return null;
  return { kind, jobId };
}

export const ACTIVE_PHASES = ["downloading", "extracting", "indexing"] as const;
export const TERMINAL_PHASES = ["complete", "partial", "cancelled", "failed"] as const;
export type ActivePhase = (typeof ACTIVE_PHASES)[number];
export type TerminalPhase = (typeof TERMINAL_PHASES)[number];
export type JobPhase = ActivePhase | TerminalPhase;
/** What `done` and `total` count; `none` carries neither. Each phase allows one measurable unit (see `UNITS`). */
export type ProgressUnit = "bytes" | "entries" | "files" | "none";

const UNITS: Record<JobPhase, readonly ProgressUnit[]> = {
  downloading: ["bytes", "none"],
  extracting: ["entries", "none"],
  indexing: ["files", "none"],
  complete: ["none"],
  partial: ["none"],
  cancelled: ["none"],
  failed: ["none"],
};

export type JobStatus = {
  phase: JobPhase;
  unit: ProgressUnit;
  /** Measured units finished so far; absent when not measurable. */
  done?: number;
  /** Measured total; absent when not known (e.g. a download without Content-Length). */
  total?: number;
  /** Files indexed and skipped; only for `complete` and `partial`. */
  indexed?: number;
  skipped?: number;
  /** Short machine reason; only for `failed`. */
  reason?: string;
};

export type IndexFailure =
  | "bad-href"
  | "forbidden"
  | "identity-unverifiable"
  | "stale"
  | "unsupported-language"
  | "rate-limited"
  | "too-many-requests"
  | "unavailable"
  | "busy";
const INDEX_FAILURES: readonly string[] = [...FAILURES.filter((f) => f !== "too-large"), "busy"];
const JOB_FAILURES: readonly string[] = ["bad-href", "forbidden"];
const OUTCOMES: readonly string[] = ["acked", "not-running", "ack-timeout"];
export type CancelResult = "acked" | "not-running" | "ack-timeout";

export type IndexReply =
  | { ok: true; status: "started"; jobId: string; sha: string; path: string }
  | { ok: false; reason: IndexFailure };
export type StatusReply =
  | ({ ok: true; status: "job"; jobId: string } & JobStatus)
  | { ok: true; status: "unknown"; jobId: string }
  | { ok: false; reason: "bad-href" | "forbidden" };
export type CancelReply =
  | { ok: true; status: "cancel"; jobId: string; outcome: CancelResult }
  | { ok: false; reason: "bad-href" | "forbidden" };

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const failure = (o: Record<string, unknown>, allowed: readonly string[]): boolean =>
  exactKeys(o, ["ok", "reason"]) && typeof o.reason === "string" && allowed.includes(o.reason);

/** Strict check of the start reply; the client accepts only an exact echo of `sha` and `path` it is displaying. */
export function parseIndexReply(x: unknown): IndexReply | null {
  if (!isObject(x)) return null;
  if (x.ok === false) return failure(x, INDEX_FAILURES) ? { ok: false, reason: x.reason as IndexFailure } : null;
  if (x.ok !== true || x.status !== "started" || !exactKeys(x, ["ok", "status", "jobId", "sha", "path"])) return null;
  const { jobId, sha, path } = x;
  if (typeof jobId !== "string" || !JOB_ID.test(jobId) || typeof sha !== "string" || !SHA40.test(sha)) return null;
  if (!isSafePath(path)) return null;
  return { ok: true, status: "started", jobId, sha, path };
}

const STATUS_KEYS = ["ok", "status", "jobId", "phase", "unit"];

/** Strict check of the status reply: phase and unit must agree, counts only with a measurable unit and `done <= total`. */
export function parseStatusReply(x: unknown): StatusReply | null {
  if (!isObject(x)) return null;
  if (x.ok === false)
    return failure(x, JOB_FAILURES) ? { ok: false, reason: x.reason as "bad-href" | "forbidden" } : null;
  if (x.ok !== true) return null;
  if (typeof x.jobId !== "string" || !JOB_ID.test(x.jobId)) return null;
  const jobId = x.jobId;
  if (x.status === "unknown")
    return exactKeys(x, ["ok", "status", "jobId"]) ? { ok: true, status: "unknown", jobId } : null;
  if (x.status !== "job") return null;
  const { phase, unit } = x;
  if (typeof phase !== "string" || !Object.hasOwn(UNITS, phase) || typeof unit !== "string") return null;
  if (!UNITS[phase as JobPhase].includes(unit as ProgressUnit)) return null;
  const optional = Object.keys(x).filter((k) => !STATUS_KEYS.includes(k));
  const allowedOptional = [
    "done",
    "total",
    ...(phase === "complete" || phase === "partial" ? ["indexed", "skipped"] : []),
  ];
  if (phase === "failed") allowedOptional.push("reason");
  if (STATUS_KEYS.some((k) => !(k in x)) || optional.some((k) => !allowedOptional.includes(k))) return null;
  const out: JobStatus = { phase: phase as JobPhase, unit: unit as ProgressUnit };
  for (const k of ["done", "total"] as const) {
    if (!(k in x)) continue;
    if (unit === "none" || !isInt(x[k], MAX_COUNT)) return null;
    out[k] = x[k] as number;
  }
  if (out.done !== undefined && out.total !== undefined && out.done > out.total) return null;
  if ("indexed" in x || "skipped" in x) {
    if (!isInt(x.indexed, MAX_COUNT) || !isInt(x.skipped, MAX_COUNT)) return null; // both or neither
    out.indexed = x.indexed;
    out.skipped = x.skipped;
  }
  if ("reason" in x) {
    if (typeof x.reason !== "string" || !/^[a-z][a-z0-9-]{0,39}$/.test(x.reason)) return null;
    out.reason = x.reason;
  }
  return { ok: true, status: "job", jobId, ...out };
}

/** Strict check of the cancel reply (echoes `jobId`). */
export function parseCancelReply(x: unknown): CancelReply | null {
  if (!isObject(x)) return null;
  if (x.ok === false)
    return failure(x, JOB_FAILURES) ? { ok: false, reason: x.reason as "bad-href" | "forbidden" } : null;
  if (x.ok !== true || x.status !== "cancel" || !exactKeys(x, ["ok", "status", "jobId", "outcome"])) return null;
  const { jobId, outcome } = x;
  if (typeof jobId !== "string" || !JOB_ID.test(jobId) || typeof outcome !== "string" || !OUTCOMES.includes(outcome))
    return null;
  return { ok: true, status: "cancel", jobId, outcome: outcome as CancelResult };
}
