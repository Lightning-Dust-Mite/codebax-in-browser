// Pure helpers of the `cancelLoad` phase of tierATiming.mjs (CIB-26): cancel latency of a real index job while the tarball is DOWNLOADING and
// while it is EXTRACTING, in a real Chrome with the built extension. Kept apart from the driver so they can be tested without a browser.
// Tooling only; it imports nothing from the extension (tool-boundaries).
//
// What is measured: the cancel-to-ACK time (`indexCancel` sent until the worker's acknowledgement, and due-to-ack from when the timer was due),
// with a SEPARATELY checked fact that the job then ended `cancelled`. It is NOT a cancel-to-stopped time: the moment the download or the
// extraction actually ceased is not stamped. A run counts as measured only when its cancel was due inside the INTENDED phase (download offsets while
// `downloading`, extract offsets while `extracting`) and its job ended `cancelled`; any other run is kept in the report as out of phase.
import { tarGz } from "./tarball.mjs";
import { summary } from "./timingStats.mjs";

/** The cancel-ack budget of ADR-0002 (the registry's `ACK_MS`); the report states it, it is never an assertion of this driver. */
export const BUDGET_MS = 250;

/** A fixed-seed generator (mulberry32) so the same inputs always give the same archive bytes. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * `count` small TypeScript files of exactly `bytesPerFile` ASCII bytes each, `src/d<NN>/f<NNNNN>.ts`, with pseudo-random identifiers so the
 * archive does not compress past the extractor's inflate ratio (200). Deterministic in (count, bytesPerFile, seed).
 */
export function makeFiles({ count, bytesPerFile, seed = 1 }) {
  if (!Number.isInteger(count) || count < 1) throw new Error("count must be a positive integer");
  if (!Number.isInteger(bytesPerFile) || bytesPerFile < 16) throw new Error("bytesPerFile must be an integer >= 16");
  const next = rng(seed);
  const word = () => Math.floor(next() * 0xffffffff).toString(36);
  const files = {};
  for (let i = 0; i < count; i++) {
    const name = `src/d${String(i % 100).padStart(2, "0")}/f${String(i).padStart(5, "0")}.ts`;
    let text = "";
    let line = 0;
    while (text.length < bytesPerFile) text += `export const v${word()}_${line++} = "${word()}${word()}";\n`;
    files[name] = `${text.slice(0, bytesPerFile - 1).replace(/\n/g, " ")}\n`;
  }
  return files;
}

/** The gzipped codeload-shaped tarball of `makeFiles(...)` under the wrapper directory `root` (`<repo>-<40 hex>`). */
export function manyFilesTarball({ root, count, bytesPerFile, seed = 1 }) {
  return tarGz(root, makeFiles({ count, bytesPerFile, seed }));
}

export const PHASES = ["download", "extract"];
/** The job phase each driver phase must be in when its cancel fires. */
export const INTENDED_PHASE = { download: "downloading", extract: "extracting" };
export const DEFAULT_OFFSETS = { download: [100, 250, 500, 1000, 2000], extract: [150, 300, 500, 750, 1000] };

/**
 * The process exit code of a driver run whose report is `incomplete` (for any reason: an offset that cannot be measured because every
 * run was out of phase, in-phase runs that did not end cancelled, too few measured runs). Distinct from 0 (complete) and 1 (crash) so a
 * lane's max-failures stops re-queueing the same slice instead of looping on an outcome the done-check will not accept.
 */
export const EXIT_INCOMPLETE = 3;

/** "100,250" -> [100, 250]; an empty or missing text is the fallback; anything that is not a non-negative integer list is refused. */
export function parseOffsets(text, fallback) {
  if (text === undefined || text === "") return [...fallback];
  const list = text.split(",").map((s) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : Number.NaN));
  if (list.some((n) => !Number.isSafeInteger(n))) throw new Error(`bad cancel offsets: ${text}`);
  return list;
}

/** Every (phase, offset, rep) in run order: download first, then extract; offsets ascending within a phase; reps innermost. */
export function offsetSchedule({ offsets, reps }) {
  if (!Number.isInteger(reps) || reps < 1) throw new Error("reps must be a positive integer");
  const out = [];
  for (const phase of PHASES)
    for (const afterMs of [...(offsets[phase] ?? [])].sort((a, b) => a - b))
      for (let rep = 0; rep < reps; rep++) out.push({ phase, afterMs, rep });
  return out;
}

const finite = (x) => typeof x === "number" && Number.isFinite(x);

/**
 * Derive the three latencies of one run from its epoch-millisecond stamps (all taken from `performance.timeOrigin + performance.now()`,
 * one clock for the service worker and the content script world): `fireLateMs` = the worker's timer fired minus when it was due,
 * `cancelCallMs` = the content script's `indexCancel` call until its acknowledgement, `dueToAckMs` = due until the acknowledgement.
 * A missing stamp gives null for what depends on it.
 */
export function latenciesOf({ dueAt, firedAt, rxAt, ackAt }) {
  const d = (a, b) => (finite(a) && finite(b) ? Math.round((b - a) * 100) / 100 : null);
  return { fireLateMs: d(dueAt, firedAt), cancelCallMs: d(rxAt, ackAt), dueToAckMs: d(dueAt, ackAt) };
}

const round2 = (x) => Math.round(x * 100) / 100;

/**
 * The inbound / unwind / outbound split of one run (DATA ONLY: never used to judge a run, a budget or the outcome; see abortStamps.mjs for
 * the stamps and their NOT_VERIFIED heuristic). `abortAts` are the worker-clock epoch stamps of the first distinct AbortController aborts after
 * the harness timer fired, in call order:
 *   inboundMs   first abort - the worker timer's fire (the cancel reaching the busy worker's handler; INCLUDES the harness relay: worker
 *               tabs.query + tabs.sendMessage to the content script and its `indexCancel` back, which a real user would not pay);
 *   unwindMs    second abort - first abort (the job unwinding);
 *   outboundMs  the content script's ack time - the last of those two stamps (second if present, else first; `outboundFrom` says which);
 *               it may be negative when the ack was seen before the second abort.
 * Each value is null with a reason in `reasons` when a stamp is missing or impossible (an abort before the fire).
 */
export function splitOf({ firedAt, abortAts, ackAt }) {
  const stamps = Array.isArray(abortAts) ? abortAts.filter(finite) : [];
  const first = stamps[0];
  const second = stamps[1];
  const reasons = { inboundMs: null, unwindMs: null, outboundMs: null };
  let inboundMs = null;
  let unwindMs = null;
  let outboundMs = null;
  if (!finite(firedAt)) reasons.inboundMs = "no fire stamp";
  else if (first === undefined) reasons.inboundMs = "no abort stamped after the fire";
  else if (first < firedAt) reasons.inboundMs = "first abort stamped before the fire";
  else inboundMs = round2(first - firedAt);
  if (first === undefined) reasons.unwindMs = "no abort stamped after the fire";
  else if (second === undefined) reasons.unwindMs = "no second abort stamped";
  else if (second < first) reasons.unwindMs = "second abort stamped before the first";
  else unwindMs = round2(second - first);
  const last = second ?? first;
  if (last === undefined) reasons.outboundMs = "no abort stamped after the fire";
  else if (!finite(ackAt)) reasons.outboundMs = "no ack stamp";
  else outboundMs = round2(ackAt - last);
  return {
    inboundMs,
    unwindMs,
    outboundMs,
    reasons,
    abortCount: stamps.length,
    outboundFrom: last === undefined ? null : second === undefined ? "abort1" : "abort2",
  };
}

const PROBE_TYPES = ["undefined", "object", "function", "boolean", "number", "string", "symbol", "bigint"];

/** Problems with one run's `split` (empty when well formed; an absent split is accepted: older reports). Never affects phase or outcome rules. */
export function splitProblems(split) {
  if (split === undefined) return [];
  if (split === null || typeof split !== "object" || Array.isArray(split)) return ["split must be an object"];
  const p = [];
  const reasons = split.reasons;
  if (reasons === null || typeof reasons !== "object") p.push("split.reasons must be an object");
  for (const k of ["inboundMs", "unwindMs", "outboundMs"]) {
    const v = split[k];
    if (v !== null && !finite(v)) p.push(`split.${k} must be a finite number or null`);
    else if (v !== null && k !== "outboundMs" && v < 0) p.push(`split.${k} must not be negative`);
    const why = reasons?.[k];
    if (v === null && !(typeof why === "string" && why.length > 0)) p.push(`split.${k} is null without a reason`);
    if (v !== null && finite(v) && why !== null && why !== undefined) p.push(`split.${k} has a value and a reason`);
  }
  if (!Number.isInteger(split.abortCount) || split.abortCount < 0)
    p.push("split.abortCount must be a non-negative integer");
  if (![null, "abort1", "abort2"].includes(split.outboundFrom))
    p.push("split.outboundFrom must be null, abort1 or abort2");
  return p;
}

/** Problems with a scheduler probe (null is accepted: not probed). */
export function schedulerProbeProblems(probe) {
  if (probe === undefined || probe === null) return [];
  if (typeof probe !== "object" || Array.isArray(probe)) return ["schedulerProbe must be an object or null"];
  return ["scheduler", "postTask", "yield"]
    .filter((k) => !PROBE_TYPES.includes(probe[k]))
    .map((k) => `schedulerProbe.${k} must be a typeof string`);
}

/** Counts of each `typeof` seen per probed member over all runs (data for "does the MV3 service worker have `scheduler`"). */
export function summarizeSchedulerProbe(runs) {
  const out = { runsProbed: 0, runsNotProbed: 0, scheduler: {}, postTask: {}, yield: {} };
  for (const r of runs) {
    const pr = r.schedulerProbe;
    if (pr === null || pr === undefined || schedulerProbeProblems(pr).length > 0) {
      out.runsNotProbed++;
      continue;
    }
    out.runsProbed++;
    for (const k of ["scheduler", "postTask", "yield"]) out[k][pr[k]] = (out[k][pr[k]] ?? 0) + 1;
  }
  return out;
}

/**
 * The phase fields of one run. The worker's phase marks (phaseMarks.mjs) are read INSIDE the worker in the timer callback, so they carry
 * `source: "worker-at-fire"`, the only source that may judge a run in phase; any other source is `none`.
 *   `atDue`      the phase at `dueAt`, when the cancel was INTENDED (the judged phase; see `judgeRun`);
 *   `atFire`     the phase at the instant the timer ran (a starved worker fires late, so this can be a later phase; data and the
 *                disagreement check, not the judgement);
 *   `roundtrip`  the phase the status handler answered AFTER the fire, via the content script (data only);
 *   `polled`     the last phase the page's 25 ms poll saw at or before the fire (data only).
 * `phaseDisagrees` is true when the worker's phase at the fire and the poll are both known and differ.
 */
export function phaseFields({ polled, atDue, atFire, roundtrip, source }) {
  const str = (x) => (typeof x === "string" ? x : null);
  const at = str(atFire);
  const p = str(polled);
  return {
    phaseAtDue: str(atDue),
    phaseAtFire: at,
    phaseAtFirePolled: p,
    phaseRoundtrip: str(roundtrip),
    phaseSource: source === "worker-at-fire" ? "worker-at-fire" : "none",
    phaseDisagrees: at !== null && p !== null && at !== p,
  };
}

/**
 * Settle the slot proof of the LAST run: one more start that was not `busy` (its reply `started`) proves the slot free. A missing or
 * failed probe (null, undefined or any other reply) is `false`, never left `null`. Returns a new array; earlier runs are untouched.
 */
export function withFinalSlot(runs, probeStartReply) {
  if (runs.length === 0) return [];
  const last = runs.at(-1);
  return [...runs.slice(0, -1), { ...last, slotFree: probeStartReply === "started" }];
}

/**
 * Is one run a usable measurement, and did it keep the invariants? A run is `measured` when the cancel was delivered to a job that was
 * still running (not already terminal), an acknowledgement time exists, the cancel was due inside the INTENDED phase of `run.phase`
 * (a null or other `phaseAtDue`, or one whose `phaseSource` is not `worker-at-fire`, is out of phase; see `phaseFields`), and the job ended `cancelled`.
 * The phase is judged AT `dueAt`, the cancel intent (`dueToAckMs` is measured from `dueAt` too), not at `firedAt`: a build that blocks the
 * worker's event loop fires its timer late, after the job has moved on, so judging at the fire would make such a build exit 3 by
 * construction instead of showing its latency. `phaseAtFire`, the poll and the round trip are kept as data. The other invariants (registry slot free again,
 * offscreen document never created: in-phase runs only, from `run.offscreenCreateCalls`) are separate evidence. `outOfPhaseReason` is null when in phase, else says why not.
 */
export function judgeRun(run) {
  const want = INTENDED_PHASE[run.phase];
  const fromWorker = run.phaseSource === "worker-at-fire";
  const inPhase = want !== undefined && fromWorker && run.phaseAtDue === want;
  const outOfPhaseReason = inPhase
    ? null
    : want === undefined
      ? `unknown phase ${run.phase}`
      : run.phaseAtDue === null || run.phaseAtDue === undefined
        ? `phase at due unknown (wanted ${want})`
        : !fromWorker
          ? `phase ${run.phaseAtDue} not read at fire (source ${run.phaseSource ?? "none"}, wanted ${want})`
          : `due while ${run.phaseAtDue} (wanted ${want})`;
  const endedCancelled = run.endedPhase === "cancelled";
  // The "never created" invariant is only meaningful for a run that cancelled inside its intended phase, i.e. before analysis started
  // (analysis legitimately creates the offscreen document). An out-of-phase run is not a violation: null = not applicable. A new
  // createDocument call during the run is the violation; a context left by an earlier run is recorded (`offscreenContexts`), not judged.
  const offscreenNeverCreated = inPhase ? run.offscreenCreateCalls === 0 : null;
  const measured =
    run.cancelDelivered === true &&
    run.finishedBeforeCancel !== true &&
    finite(run.dueToAckMs) &&
    run.dueToAckMs >= 0 &&
    inPhase &&
    endedCancelled;
  return {
    measured,
    inPhase,
    outOfPhaseReason,
    endedCancelled,
    slotFree: run.slotFree === true,
    offscreenNeverCreated,
    phaseDisagrees:
      typeof run.phaseAtFire === "string" &&
      typeof run.phaseAtFirePolled === "string" &&
      run.phaseAtFire !== run.phaseAtFirePolled,
  };
}

/** Per (phase, offset): runs scheduled / measured / out of phase (`out_of_phase`, never dropped from `scheduled`) and the max and P95 of each latency (nearest rank; with n < 20 the P95 is the max). */
export function summarizeOffsets(runs) {
  const keys = [];
  for (const r of runs) if (!keys.some((k) => k.phase === r.phase && k.afterMs === r.afterMs)) keys.push(r);
  return keys.map(({ phase, afterMs }) => {
    const at = runs.filter((r) => r.phase === phase && r.afterMs === afterMs);
    const good = at.filter((r) => judgeRun(r).measured);
    const of = (k) => summary(good.map((r) => r[k]).filter(finite));
    return {
      phase,
      afterMs,
      scheduled: at.length,
      measured: good.length,
      out_of_phase: at.filter((r) => !judgeRun(r).inPhase).length,
      dueToAckMs: of("dueToAckMs"),
      fireLateMs: of("fireLateMs"),
      cancelCallMs: of("cancelCallMs"),
      overBudget: good.filter((r) => r.dueToAckMs > BUDGET_MS).length,
    };
  });
}

/**
 * The JSON report. `outcome` is `complete` only when every planned run was executed and EVERY planned offset has at least `params.reps`
 * measured runs (in the intended phase, ended `cancelled`); anything else is `incomplete`. The other invariants never change the outcome:
 * a run that kept none of them is still data, reported as `invariants.ok === false`. Every run is kept, with `outOfPhase` and
 * `outOfPhaseReason` added; out-of-phase runs are counted per offset as `out_of_phase`.
 */
export function buildReport({ build, params, runs, planned, env, startedAt, finishedAt }) {
  const offsets = summarizeOffsets(runs);
  const judged = runs.map(judgeRun);
  const reps = params?.reps;
  const complete =
    planned > 0 &&
    runs.length === planned &&
    Number.isInteger(reps) &&
    reps >= 1 &&
    offsets.length > 0 &&
    offsets.every((o) => o.measured >= reps) &&
    plannedOffsetsPresent(params, offsets);
  const invariants = {
    allEndedCancelled: judged.every((j) => j.endedCancelled),
    allSlotsFree: judged.every((j) => j.slotFree),
    offscreenNeverCreated: judged.every((j) => j.offscreenNeverCreated !== false),
  };
  invariants.ok = runs.length > 0 && Object.values(invariants).every((v) => v === true);
  return {
    schema: 1,
    kind: "cancelLoad",
    outcome: complete ? "complete" : "incomplete",
    startedAt,
    finishedAt,
    budgetMs: BUDGET_MS,
    build,
    params,
    env,
    planned,
    executed: runs.length,
    offsets,
    invariants,
    outOfPhaseRuns: judged.filter((j) => !j.inPhase).length,
    phaseDisagreementRuns: judged.filter((j) => j.phaseDisagrees).length,
    unmeasurableOffsets: unmeasurableOffsets(offsets),
    schedulerProbe: summarizeSchedulerProbe(runs),
    runs: runs.map((r, i) => ({ ...r, outOfPhase: !judged[i].inPhase, outOfPhaseReason: judged[i].outOfPhaseReason })),
  };
}

/** Planned offsets with scheduled runs, none measured and every run out of phase: they cannot be measured by repeating the plan. */
export function unmeasurableOffsets(offsets) {
  return offsets
    .filter((o) => o.scheduled > 0 && o.measured === 0 && o.out_of_phase === o.scheduled)
    .map((o) => ({ phase: o.phase, afterMs: o.afterMs, scheduled: o.scheduled }));
}

/** Process exit code for a finished report: 0 only for `complete`, else EXIT_INCOMPLETE. */
export function exitCodeFor(report) {
  return report.outcome === "complete" ? 0 : EXIT_INCOMPLETE;
}

/** True unless `params.offsets` names a (phase, offset) that no summarized offset covers. */
function plannedOffsetsPresent(params, offsets) {
  if (params?.offsets === undefined) return true;
  return PHASES.every((phase) =>
    (params.offsets[phase] ?? []).every((afterMs) => offsets.some((o) => o.phase === phase && o.afterMs === afterMs)),
  );
}

/** Problems with a report's shape (empty when well formed): the contract a done-check or a reader can rely on. */
export function reportProblems(r) {
  if (r === null || typeof r !== "object") return ["not an object"];
  const p = [];
  if (r.schema !== 1) p.push("schema must be 1");
  if (r.kind !== "cancelLoad") p.push("kind must be cancelLoad");
  if (r.outcome !== "complete" && r.outcome !== "incomplete") p.push("outcome must be complete or incomplete");
  if (!Array.isArray(r.offsets) || !Array.isArray(r.runs)) return [...p, "offsets and runs must be arrays"];
  if (r.budgetMs !== BUDGET_MS) p.push("budgetMs must be 250");
  for (const o of r.offsets) {
    if (!PHASES.includes(o.phase)) p.push(`offset phase ${o.phase}`);
    if (!Number.isSafeInteger(o.afterMs)) p.push("offset afterMs");
    if (o.measured > 0 && !(finite(o.dueToAckMs?.max) && finite(o.dueToAckMs?.p95)))
      p.push("measured offset lacks max/p95");
  }
  r.runs.forEach((run, i) => {
    if (run?.slotFree === null) p.push(`run ${i} slotFree unresolved (null)`);
    for (const m of splitProblems(run?.split)) p.push(`run ${i} ${m}`);
    const se = run?.stampErrors;
    if (se !== undefined && se !== null && !(Number.isInteger(se) && se >= 0))
      p.push(`run ${i} stampErrors must be a non-negative integer or null`);
    for (const m of schedulerProbeProblems(run?.schedulerProbe)) p.push(`run ${i} ${m}`);
  });
  const reps = r.params?.reps;
  if (
    r.outcome === "complete" &&
    !(r.executed === r.planned && Number.isInteger(reps) && reps >= 1 && r.offsets.every((o) => o.measured >= reps))
  )
    p.push("complete outcome without the planned in-phase measured runs for every offset");
  return p;
}
