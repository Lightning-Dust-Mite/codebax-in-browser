// Indexing client (CIB-26 P5; MOCK/UNIT ONLY, NOT wired: nothing imports this file, so no bundle, the lazy chunk included, contains it).
// The message types below are LOCAL TYPES that mirror the contract agreed for the service-worker slice (P3), which defines the real
// messages in parallel; they must be reconciled with it when both land. Requests: `index` {kind, href, observed}, `indexStatus`
// {kind, jobId}, `indexCancel` {kind, jobId}. The reply envelopes (`status` / `state` fields) are this file's assumption.
//
// The service worker is not trusted: a reply is used only after strict validation (exact keys, integers, bounded, done <= total, a
// known unit that matches the phase). A malformed or foreign reply is `unavailable` and never produces progress.
//
// Honesty rule: `percent` exists ONLY when both `done` and `total` are known and done <= total. It is
// never computed from time or guessed. Any phase with real done AND total counts (indexing, and downloading once the total is known)
// has one; downloading without a known total, extracting and Python indexing never do.
//
// No timers, observers or storage here. Polling is the caller's: the future controller arms a 500 ms `poll()` timer only while a job
// is shown and clears it on destroy. Replies that arrive after `destroy()` or after a newer job started are dropped.

export type IndexRequest =
  | { kind: "index"; href: string; observed: string }
  | { kind: "indexStatus"; jobId: string }
  | { kind: "indexCancel"; jobId: string };

export interface IndexPort {
  sendMessage(m: IndexRequest): Promise<unknown>;
}

export type IndexPhase = "downloading" | "extracting" | "indexing" | "python";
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
  /** completed only: some files were skipped. */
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
export const MAX_JOB_ID = 128;
const UNIT_OF: Record<IndexPhase, IndexUnit> = {
  downloading: "bytes",
  extracting: "entries",
  indexing: "files",
  python: "none",
};
const REFUSALS: Record<string, IndexStatus> = {
  busy: "busy",
  stale: "stale",
  "identity-unverifiable": "needs-reload",
  "too-many-requests": "unavailable",
  forbidden: "unavailable",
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

type StatusReply =
  | { state: "running"; phase: IndexPhase; unit: IndexUnit; done?: number; total?: number }
  | { state: "completed"; partial: boolean }
  | { state: "failed" }
  | { state: "cancelled" }
  | { state: "unknown" };

/** Strict validation of an `indexStatus` reply; null when anything is off. */
export function parseStatusReply(raw: unknown): StatusReply | null {
  const v = snap(raw);
  if (v === null || typeof v.state !== "string") return null;
  if (v.state === "failed" || v.state === "cancelled" || v.state === "unknown")
    return exact(v, ["state"]) ? ({ state: v.state } as StatusReply) : null;
  if (v.state === "completed") {
    if (!exact(v, ["state"], ["partial"]) || (own(v, "partial") && typeof v.partial !== "boolean")) return null;
    return { state: "completed", partial: v.partial === true };
  }
  if (v.state !== "running" || !exact(v, ["state", "phase", "unit"], ["done", "total"])) return null;
  const { phase, unit, done, total } = v;
  if (typeof phase !== "string" || !own(UNIT_OF, phase) || unit !== UNIT_OF[phase as IndexPhase]) return null;
  if (own(v, "done") && !isCount(done)) return null;
  if (own(v, "total") && !isCount(total)) return null;
  if (typeof done === "number" && typeof total === "number" && done > total) return null;
  if (phase === "python" && (own(v, "done") || own(v, "total"))) return null;
  const out: StatusReply = { state: "running", phase: phase as IndexPhase, unit: unit as IndexUnit };
  if (typeof done === "number") out.done = done;
  if (typeof total === "number") out.total = total;
  return out;
}

type StartReply = { jobId: string } | { refusal: IndexStatus };
function parseStartReply(raw: unknown): StartReply | null {
  const v = snap(raw);
  if (v === null) return null;
  if (v.status === "started")
    return exact(v, ["status", "jobId"]) &&
      typeof v.jobId === "string" &&
      v.jobId.length > 0 &&
      v.jobId.length <= MAX_JOB_ID
      ? { jobId: v.jobId }
      : null;
  if (typeof v.status === "string" && own(REFUSALS, v.status) && exact(v, ["status"]))
    return { refusal: REFUSALS[v.status] as IndexStatus };
  return null;
}

type CancelReply = "acked" | "not-running" | "ack-timeout";
function parseCancelReply(raw: unknown): CancelReply | null {
  const v = snap(raw);
  if (v === null || !exact(v, ["status"])) return null;
  return v.status === "acked" || v.status === "not-running" || v.status === "ack-timeout" ? v.status : null;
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

  const applyStatus = (r: StatusReply | null): IndexState => {
    if (r === null) return fail("unavailable");
    if (r.state === "unknown") return fail("interrupted");
    if (r.state === "failed" || r.state === "cancelled") return fail(r.state);
    if (r.state === "completed") {
      jobId = null;
      return set({ status: "completed", partial: r.partial });
    }
    const p = percentOf(r.done, r.total);
    const s: IndexState = {
      status: state.status === "cancelling" ? "cancelling" : "running",
      phase: r.phase,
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
    const reply = parseCancelReply(await send({ kind: "indexCancel", jobId: id }));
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
      const mine = ++gen;
      jobId = null;
      cancelRequested = false;
      set({ status: "starting" });
      const reply = parseStartReply(await send({ kind: "index", href: args.href, observed: args.observed }));
      if (mine !== gen) {
        // Abandoned (destroyed or superseded) while starting: a job that did start is cancelled best-effort, never shown.
        if (reply !== null && "jobId" in reply) void send({ kind: "indexCancel", jobId: reply.jobId });
        return state;
      }
      if (reply === null) return fail("unavailable");
      if ("refusal" in reply) return fail(reply.refusal);
      jobId = reply.jobId;
      if (cancelRequested) return sendCancel(reply.jobId, mine);
      return set({ status: "running" });
    },
    poll() {
      if (polling !== null) return polling;
      const id = jobId;
      if ((state.status !== "running" && state.status !== "cancelling") || id === null) return Promise.resolve(state);
      const mine = gen;
      const run = (async () => {
        const reply = parseStatusReply(await send({ kind: "indexStatus", jobId: id }));
        if (mine !== gen || jobId !== id) return state;
        return applyStatus(reply);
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
      // Retryable: only while running, or cancelling with an unconfirmed (and no in-flight) request.
      if (state.status === "running" || (state.status === "cancelling" && state.cancelUnconfirmed === true))
        return sendCancel(id, gen);
      return Promise.resolve(state);
    },
    destroy() {
      if (jobId !== null) void send({ kind: "indexCancel", jobId });
      gen++;
      jobId = null;
      cancelRequested = false;
      polling = null;
      state = Object.freeze({ status: "idle" as const });
    },
  };
}
