// Indexing client (CIB-26 P5; MOCK/UNIT ONLY, NOT wired: nothing imports this file, so no bundle, the lazy chunk included, contains it).
// The wire shapes below are the REAL ones of the service worker (sw/indexMessages.ts), re-stated here on purpose (no service-worker or
// analyzer code is imported, so the lazy chunk does not gain any; only route.ts and defShard.ts, already in the chunk, are). Requests: `index` {kind, href, observed}, `indexStatus` {kind, jobId},
// `indexCancel` {kind, jobId}. Replies carry `ok`: start `{ok:true,status:"started",jobId,sha,path}`, status `{ok:true,status:"job",
// jobId,phase,unit,...}` or `{ok:true,status:"unknown",jobId}`, cancel `{ok:true,status:"cancel",jobId,outcome}`, and any refusal
// `{ok:false,reason}`. A job that ended is a status whose `phase` is complete, partial, cancelled or failed. sw/indexClientContract.test.ts
// checks this file against the real parsers.
//
// The service worker is not trusted: a reply is used only after strict validation (exact keys, integers, bounded, done <= total, a
// known unit that matches the phase). A malformed or foreign reply is `unavailable` and never produces progress.
//
// Honesty rule: `percent` exists ONLY when both `done` and `total` are known and done <= total. It is
// never computed from time or guessed. Any phase that reports real done AND total counts has one (indexing; downloading once the
// total is known; extracting only if the worker ever reports a total); without both counts (unit `none`, e.g. Python) there is none.
// A reply must echo the identity it answers for: `jobId` always, and `sha` and `path` for a start; anything else is not ours.
//
// Job ids: once a job id is known it is KEPT until the job is known to be over (completed, failed, cancelled, interrupted) or a newer
// start replaces it. A transient poll failure shows `unavailable` but keeps the id, so a later `cancel()` or `destroy()` still reaches
// the job; an unconfirmed cancel likewise stays retryable. A new `start()` or `destroy()` sends a best-effort indexCancel for a held id,
// and never a second one while a cancel for that id is already in flight.
//
// No timers, observers or storage here. Polling is the caller's: the future controller arms a 500 ms `poll()` timer only while a job
// is shown and clears it on destroy. Replies that arrive after `destroy()` or after a newer job started are dropped.

import { MAX_PATH_BYTES } from "../defShard";
import { parseGithubUrl } from "../route";

export type IndexRequest =
  | { kind: "index"; href: string; observed: string }
  | { kind: "indexStatus"; jobId: string }
  | { kind: "indexCancel"; jobId: string };

export interface IndexPort {
  sendMessage(m: IndexRequest): Promise<unknown>;
}

export type IndexPhase = "downloading" | "extracting" | "indexing";
export type IndexUnit = "bytes" | "entries" | "files" | "none";
export type IndexStatus =
  | "idle"
  | "starting"
  | "running"
  | "cancelling"
  | "cancelled"
  | "completed"
  | "failed"
  | "interrupted"
  | "busy"
  | "stale"
  | "needs-reload"
  | "unavailable";

export type IndexState = {
  status: IndexStatus;
  phase?: IndexPhase;
  done?: number;
  total?: number;
  unit?: IndexUnit;
  /** Whole percent 0..100; present only when done and total are both real (see the honesty rule). */
  percent?: number;
  /** completed only: the index is partial (a bound was hit, a file was skipped or a config was approximated). */
  partial?: boolean;
  /** cancelling only: the worker did not confirm the cancel request. */
  cancelUnconfirmed?: boolean;
};

export type IndexArgs = { href: string; observed: string };

export interface IndexClient {
  readonly state: IndexState;
  start(args: IndexArgs): Promise<IndexState>;
  poll(): Promise<IndexState>;
  cancel(): Promise<IndexState>;
  destroy(): void;
}

export const MAX_COUNT = 2 ** 31 - 1; // the service worker's bound
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA40 = /^[0-9a-f]{40}$/;
// The worker's path rules (isSafePath in analyzer/protocol.ts), restated: nothing of the analyzer is imported into this file.
const utf8 = new TextEncoder();
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const FORMAT_CHARS = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;
const DRIVE_LETTER = /^[A-Za-z]:/;
const isSafePath = (x: unknown): x is string => {
  if (typeof x !== "string" || x.length === 0 || x.length > MAX_PATH_BYTES) return false;
  if (utf8.encode(x).length > MAX_PATH_BYTES || x !== x.normalize("NFC") || x !== x.toWellFormed()) return false;
  if (x.startsWith("/") || x.includes("\\") || CONTROL.test(x) || FORMAT_CHARS.test(x) || DRIVE_LETTER.test(x))
    return false;
  return x.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
};
// Each phase allows one measurable unit, and `none` (then no counts). Terminal phases are `ended`.
const UNITS: Record<string, readonly string[]> = {
  downloading: ["bytes", "none"],
  extracting: ["entries", "none"],
  indexing: ["files", "none"],
  complete: ["none"],
  partial: ["none"],
  cancelled: ["none"],
  failed: ["none"],
};
// Every start refusal the service worker can send (too-large is not one of them) and the state it shows.
const REFUSALS: Record<string, IndexStatus> = {
  busy: "busy",
  stale: "stale",
  "identity-unverifiable": "needs-reload",
  "bad-href": "unavailable",
  forbidden: "unavailable",
  "unsupported-language": "unavailable",
  "rate-limited": "unavailable",
  "too-many-requests": "unavailable",
  unavailable: "unavailable",
};

const own = (o: object, k: string): boolean => Object.hasOwn(o, k);
const plain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));
const exact = (o: Record<string, unknown>, required: string[], optional: string[] = []): boolean =>
  Object.keys(o).every((k) => required.includes(k) || optional.includes(k)) && required.every((k) => own(o, k));
const isCount = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= MAX_COUNT && !Object.is(n, -0);
/** One own-enumerable copy of a reply, read once, so a getter or Proxy cannot answer differently between checks; null if it throws. */
const snap = (raw: unknown): Record<string, unknown> | null => {
  try {
    if (!plain(raw)) return null;
    return Object.fromEntries(Object.keys(raw).map((k) => [k, raw[k]]));
  } catch {
    return null;
  }
};

/** The refusal of a status or cancel request: `{ok:false, reason}` with one of the two reasons the worker uses for them. */
const jobRefusal = (v: Record<string, unknown>): boolean =>
  exact(v, ["ok", "reason"]) && (v.reason === "bad-href" || v.reason === "forbidden");

type StatusReply =
  | { ok: true; status: "unknown"; jobId: string }
  | { ok: true; status: "job"; jobId: string; phase: string; unit: IndexUnit; done?: number; total?: number }
  | { ok: false };
const REASON = /^[a-z][a-z0-9-]{0,39}$/;

/** Strict validation of an `indexStatus` reply (the wire shape of sw/indexMessages.ts); null when anything is off. */
export function parseStatusReply(raw: unknown): StatusReply | null {
  const v = snap(raw);
  if (v === null) return null;
  if (v.ok === false) return jobRefusal(v) ? { ok: false } : null;
  if (v.ok !== true || typeof v.jobId !== "string" || !JOB_ID.test(v.jobId)) return null;
  const jobId = v.jobId;
  if (v.status === "unknown")
    return exact(v, ["ok", "status", "jobId"]) ? { ok: true, status: "unknown", jobId } : null;
  const { phase, unit, done, total } = v;
  if (v.status !== "job" || typeof phase !== "string" || !own(UNITS, phase) || typeof unit !== "string") return null;
  if (!(UNITS[phase] as readonly string[]).includes(unit)) return null;
  const ended = phase === "complete" || phase === "partial";
  const optional = [
    "done",
    "total",
    ...(ended ? ["indexed", "skipped"] : []),
    ...(phase === "failed" ? ["reason"] : []),
  ];
  if (!exact(v, ["ok", "status", "jobId", "phase", "unit"], optional)) return null;
  for (const k of ["done", "total"]) if (own(v, k) && (unit === "none" || !isCount(v[k]))) return null;
  if (typeof done === "number" && typeof total === "number" && done > total) return null;
  const counted = own(v, "indexed");
  if (counted !== own(v, "skipped") || (counted && !(isCount(v.indexed) && isCount(v.skipped)))) return null;
  if (own(v, "reason") && !(typeof v.reason === "string" && REASON.test(v.reason))) return null;
  const out: StatusReply = { ok: true, status: "job", jobId, phase, unit: unit as IndexUnit };
  if (typeof done === "number") out.done = done;
  if (typeof total === "number") out.total = total;
  return out;
}

type StartReply = { jobId: string; sha: string; path: string } | { refusal: IndexStatus };
/** Strict validation of an `index` reply; the caller still compares the echoed `sha` and `path` with what it asked for. */
export function parseStartReply(raw: unknown): StartReply | null {
  const v = snap(raw);
  if (v === null) return null;
  if (v.ok === false)
    return exact(v, ["ok", "reason"]) && typeof v.reason === "string" && own(REFUSALS, v.reason)
      ? { refusal: REFUSALS[v.reason] as IndexStatus }
      : null;
  if (v.ok !== true || v.status !== "started" || !exact(v, ["ok", "status", "jobId", "sha", "path"])) return null;
  const { jobId, sha, path } = v;
  if (typeof jobId !== "string" || !JOB_ID.test(jobId) || typeof sha !== "string" || !SHA40.test(sha)) return null;
  if (!isSafePath(path)) return null;
  return { jobId, sha, path };
}

/**
 * Exact echo of the page's path. A URL whose first segment is a 40-hex commit gives the path exactly (same parser as the page code),
 * so the reply must be equal to it. For a branch URL the worker splits the ref off, which only it can do (a branch name may hold
 * slashes): the reply must then be a tail of "<ref>/<path>" that leaves at least one segment for the ref.
 */
const echoesPath = (href: string, path: string): boolean => {
  const route = parseGithubUrl(href);
  if (route === null) return false;
  return route.path !== undefined ? route.path === path : route.refAndPath.endsWith(`/${path}`);
};

type CancelReply = { ok: true; jobId: string; outcome: "acked" | "not-running" | "ack-timeout" } | { ok: false };
/** Strict validation of an `indexCancel` reply. */
export function parseCancelReply(raw: unknown): CancelReply | null {
  const v = snap(raw);
  if (v === null) return null;
  if (v.ok === false) return jobRefusal(v) ? { ok: false } : null;
  if (v.ok !== true || v.status !== "cancel" || !exact(v, ["ok", "status", "jobId", "outcome"])) return null;
  const { jobId, outcome } = v;
  if (typeof jobId !== "string" || !JOB_ID.test(jobId)) return null;
  const known = outcome === "acked" || outcome === "not-running" || outcome === "ack-timeout";
  return known ? { ok: true, jobId, outcome } : null;
}

const percentOf = (done?: number, total?: number): number | undefined =>
  done !== undefined && total !== undefined && total > 0 && done <= total
    ? Math.floor((done * 100) / total)
    : undefined;
const ACTIVE: IndexStatus[] = ["starting", "running", "cancelling"];

export function createIndexClient(opts: { port: IndexPort; now?: () => number }): IndexClient {
  const { port } = opts;
  let state: IndexState = { status: "idle" };
  let gen = 0;
  let jobId: string | null = null;
  // A cancel asked for while `starting` (no jobId yet): sent as soon as the jobId arrives.
  let cancelRequested = false;
  let polling: Promise<IndexState> | null = null;
  const inflight = new Set<string>(); // job ids with an indexCancel message in flight
  const status = (): IndexStatus => state.status;
  const set = (s: IndexState): IndexState => {
    state = Object.freeze(s);
    return state;
  };
  const fail = (s: IndexStatus): IndexState => {
    jobId = null;
    return set({ status: s });
  };
  const send = async (m: IndexRequest): Promise<unknown> => {
    try {
      return await port.sendMessage(m);
    } catch {
      return undefined;
    }
  };

  const bestEffortCancel = (id: string): void => {
    if (inflight.has(id)) return;
    inflight.add(id);
    void send({ kind: "indexCancel", jobId: id }).finally(() => inflight.delete(id));
  };

  const applyStatus = (r: StatusReply | null, id: string): IndexState => {
    // Transient (malformed, refused or not an echo of this job): the job id is kept. While a cancel is pending the state stays
    // `cancelling`, so that the cancel's own answer is still applied.
    if (r === null || !r.ok || r.jobId !== id)
      return state.status === "cancelling" ? state : set({ status: "unavailable" });
    if (r.status === "unknown") return fail("interrupted");
    if (r.phase === "failed" || r.phase === "cancelled") return fail(r.phase);
    if (r.phase === "complete" || r.phase === "partial") {
      jobId = null;
      return set({ status: "completed", partial: r.phase === "partial" });
    }
    const p = percentOf(r.done, r.total);
    const s: IndexState = {
      status: state.status === "cancelling" ? "cancelling" : "running",
      phase: r.phase as IndexPhase,
      unit: r.unit,
    };
    if (r.done !== undefined) s.done = r.done;
    if (r.total !== undefined) s.total = r.total;
    if (p !== undefined) s.percent = p;
    if (s.status === "cancelling" && state.cancelUnconfirmed) s.cancelUnconfirmed = true;
    return set(s);
  };

  // Shows `cancelling` (without the unconfirmed flag while a request is in flight) and sends one indexCancel for `id`.
  const sendCancel = async (id: string, mine: number): Promise<IndexState> => {
    const next: IndexState = { ...state, status: "cancelling" };
    delete next.cancelUnconfirmed;
    set(next);
    inflight.add(id);
    const parsed = parseCancelReply(await send({ kind: "indexCancel", jobId: id }).finally(() => inflight.delete(id)));
    // Only an echo of this job counts.
    const reply = parsed?.ok && parsed.jobId === id ? parsed.outcome : null;
    if (mine !== gen || status() !== "cancelling") return state;
    if (reply === "acked") return fail("cancelled");
    if (reply === "not-running") return fail("interrupted");
    return set({ ...state, cancelUnconfirmed: true });
  };

  return {
    get state() {
      return state;
    },
    async start(args) {
      if (ACTIVE.includes(state.status)) return state;
      let request: IndexRequest;
      try {
        request = { kind: "index", href: args.href, observed: args.observed };
      } catch {
        return fail("unavailable"); // unreadable arguments: nothing was sent and the client stays usable
      }
      if (jobId !== null) bestEffortCancel(jobId); // a job still held (after a transient failure) is not abandoned silently
      const mine = ++gen;
      jobId = null;
      cancelRequested = false;
      set({ status: "starting" });
      const reply = parseStartReply(await send(request));
      if (mine !== gen) {
        // Abandoned (destroyed or superseded) while starting: a job that did start is cancelled best-effort, never shown.
        if (reply !== null && "jobId" in reply) bestEffortCancel(reply.jobId);
        return state;
      }
      if (reply === null) return fail("unavailable");
      if ("refusal" in reply) return fail(reply.refusal);
      if (reply.sha !== request.observed || !echoesPath(request.href, reply.path)) {
        bestEffortCancel(reply.jobId); // a job started for something else than this page: never shown, stopped
        return fail("unavailable");
      }
      jobId = reply.jobId;
      if (cancelRequested) return sendCancel(reply.jobId, mine);
      return set({ status: "running" });
    },
    poll() {
      if (polling !== null) return polling;
      const id = jobId;
      // `unavailable` with a held id is a transient failure: polling it again is how the client recovers. The caller owns the
      // retry budget: it must stop polling after a bounded number of failed polls in a row while `unavailable` (this client keeps no count).
      if (!["running", "cancelling", "unavailable"].includes(state.status) || id === null)
        return Promise.resolve(state);
      const mine = gen;
      const run = (async () => {
        const reply = parseStatusReply(await send({ kind: "indexStatus", jobId: id }));
        if (mine !== gen || jobId !== id) return state;
        return applyStatus(reply, id);
      })();
      polling = run;
      const clear = (): void => {
        if (polling === run) polling = null;
      };
      run.then(clear, clear);
      return run;
    },
    cancel() {
      if (state.status === "starting") {
        cancelRequested = true;
        return Promise.resolve(set({ status: "cancelling" }));
      }
      const id = jobId;
      if (id === null) return Promise.resolve(state);
      // Retryable: while running, after a transient failure that kept the id, or cancelling with an unconfirmed (no in-flight) request.
      const s = state.status;
      if (s === "running" || s === "unavailable" || (s === "cancelling" && state.cancelUnconfirmed === true))
        return sendCancel(id, gen);
      return Promise.resolve(state);
    },
    destroy() {
      if (jobId !== null) bestEffortCancel(jobId);
      gen++;
      jobId = null;
      cancelRequested = false;
      polling = null;
      state = Object.freeze({ status: "idle" as const });
    },
  };
}
