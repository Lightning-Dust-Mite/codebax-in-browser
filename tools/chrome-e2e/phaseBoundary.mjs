// CIB-42 phase-boundary observer and recorder (offline, dependency-injected, no browser, no process control, no file system).
//
// Why it exists: acceptance 4 ("cancel acknowledged within 250 ms at EACH boundary") and acceptance 1/5 (kill at the service-worker,
// offscreen and analyzer boundaries) need an action fired at a KNOWN phase of ONE job, with the phase bracketed by real observations
// taken before and after the action. productPathRun.mjs sends its cancel at one fixed delay after each job starts, which does not say
// which phase the job was in. This module is the producer side of that contract: a driver feeds it status observations from one
// injected clock, fires an injected action when the observed phase is the wanted boundary, and gets back one self-describing record.
//
// Fail closed: an observation for another job or navigation, a clock that runs backwards, a phase that goes backwards, an observation
// after a terminal status, an action with no earlier observation, or an action fired twice makes the record carry a problem and it
// can never be PASS. A bracket whose two sides disagree about the phase is AMBIGUOUS (NOT_VERIFIED), never a PASS for either side.
// Nothing here launches Chrome, signals a process or touches a runner. A PASS here is a statement about a RECORD, not a real run: the
// real 100-cycle, 250 ms and 30 s acceptance and Decision N are separate and are not implied.

export const PHASE_RECORD_SCHEMA = "cbx-phase-boundary/1";
/** The running phases of an index job, in order (apps/extension/src/lazy/indexClient.ts IndexPhase; the SW reports downloading,
 * extracting, then the analysis itself). A tripwire test reads that source as text, so a new phase cannot be added silently. */
export const BOUNDARY_PHASES = Object.freeze(["downloading", "extracting", "indexing"]);
export const TERMINAL_PHASES = Object.freeze(["complete", "partial", "failed", "cancelled"]);
export const ACTION_KINDS = Object.freeze(["cancel", "sw-terminate", "offscreen-close", "analyzer-kill"]);
export const DEFAULTS = Object.freeze({ ackLimitMs: 250, maxBeforeGapMs: 200 });

const RUNNING = new Set(BOUNDARY_PHASES);
const TERMINAL = new Set(TERMINAL_PHASES);
const rank = (p) => BOUNDARY_PHASES.indexOf(p);
const finite = (x) => typeof x === "number" && Number.isFinite(x) && x >= 0;
const text = (x) => (typeof x === "string" ? x : x === null ? "null" : typeof x);

/**
 * One observer per job. `identity` ({ jobId, navIndex }) is bound at creation and every observation and action must carry it again,
 * so evidence for one job can never be attributed to another. Pure state machine: no timers, no I/O.
 */
export function createPhaseObserver(identity, { maxBeforeGapMs = DEFAULTS.maxBeforeGapMs } = {}) {
  const jobId = identity?.jobId;
  const navIndex = identity?.navIndex;
  if (typeof jobId !== "string" || jobId === "" || !Number.isInteger(navIndex) || navIndex < 1)
    throw new TypeError("identity needs a non-empty string jobId and an integer navIndex >= 1");
  const observations = [];
  const problems = [];
  let action = null;
  let ack = null;
  let afterProbe = null;
  let terminalSeen = false;

  const refuse = (m) => {
    problems.push(m);
    return false;
  };
  const mine = (o) => o?.jobId === jobId && o?.navIndex === navIndex;

  return {
    /** A status the driver read for this job at `tMs` (the injected clock). Returns true when it was accepted as evidence. */
    observe(o) {
      if (o === null || typeof o !== "object") return refuse("observation is not an object");
      if (!mine(o))
        return refuse(`observation for job ${text(o.jobId)} nav ${text(o.navIndex)}, not ${jobId} nav ${navIndex}`);
      if (!finite(o.tMs)) return refuse(`observation time ${text(o.tMs)} is not a finite non-negative number`);
      if (!RUNNING.has(o.phase) && !TERMINAL.has(o.phase)) return refuse(`unknown phase ${text(o.phase)}`);
      if (terminalSeen) return refuse(`observation of ${o.phase} after a terminal status`);
      const last = observations[observations.length - 1];
      if (last !== undefined && o.tMs < last.tMs) return refuse(`clock went backwards (${o.tMs} after ${last.tMs})`);
      if (last !== undefined && RUNNING.has(o.phase) && RUNNING.has(last.phase) && rank(o.phase) < rank(last.phase))
        return refuse(`phase went backwards (${o.phase} after ${last.phase})`);
      observations.push(Object.freeze({ phase: o.phase, tMs: o.tMs }));
      if (TERMINAL.has(o.phase)) terminalSeen = true;
      return true;
    },
    /** The injected action was sent at `sentMs`. Binds to the last accepted observation; one action per job. */
    act(kind, sentMs, o) {
      if (!mine(o)) return refuse(`action for another job or navigation`);
      if (!ACTION_KINDS.includes(kind)) return refuse(`unknown action kind ${text(kind)}`);
      if (action !== null) return refuse("a second action for the same job");
      if (!finite(sentMs)) return refuse(`send time ${text(sentMs)} is not a finite non-negative number`);
      const before = observations[observations.length - 1];
      if (before === undefined) return refuse("action with no earlier observation");
      if (TERMINAL.has(before.phase)) return refuse(`action after the terminal status ${before.phase}`);
      if (sentMs < before.tMs) return refuse(`action sent at ${sentMs}, before its last observation at ${before.tMs}`);
      action = { kind, sentMs, before };
      return true;
    },
    /** What the action returned: `ok` true and `error` null, or the error text. A swallowed failure is never recorded as ok. */
    result({ ok, error = null, ackMs = null } = {}) {
      if (action === null) return refuse("a result with no action");
      if (ack !== null) return refuse("a second result for the same action");
      if (ackMs !== null && (!finite(ackMs) || ackMs < action.sentMs))
        return refuse(`ack time ${text(ackMs)} is before the send at ${action.sentMs}`);
      ack = {
        ok: ok === true,
        error: error === null || error === undefined ? null : text(error),
        ackMs,
      };
      return true;
    },
    /** What was observed about the target after the action (alive/absent, document count, ...). Any plain object; judged by the summary. */
    probeAfter(state) {
      if (action === null) return refuse("an after-probe with no action");
      afterProbe = state === undefined ? null : state;
      return true;
    },
    /** The immutable record. Built from accepted evidence only; `problems` lists every refused item. */
    record() {
      const rec = {
        schema: PHASE_RECORD_SCHEMA,
        jobId,
        navIndex,
        maxBeforeGapMs,
        observations: [...observations],
        problems: [...problems],
      };
      if (action === null) return Object.freeze({ ...rec, action: null });
      const after = observations.find((x) => x.tMs >= action.sentMs) ?? null;
      return Object.freeze({
        ...rec,
        action: {
          kind: action.kind,
          sentMs: action.sentMs,
          before: action.before,
          after,
          ok: ack?.ok ?? null,
          error: ack?.error ?? null,
          ackMs: ack?.ackMs ?? null,
          ackLatencyMs: ack?.ackMs === null || ack === null ? null : ack.ackMs - action.sentMs,
          afterProbe,
        },
      });
    },
  };
}

/**
 * Which phase the action hit, from the bracket alone. `exact` only when no phase change can have happened between the last
 * observation before the send and the first observation at or after it (same running phase on both sides), or the job was already in
 * the last running phase (it cannot go further). Anything else is `ambiguous` and names why. Pure; reads the record only.
 */
export function bindPhase(rec) {
  const a = rec?.action;
  if (a === null || a === undefined) return { exact: false, phase: null, why: "no action was fired" };
  if (!RUNNING.has(a.before?.phase))
    return {
      exact: false,
      phase: null,
      why: `the last observation before the send was ${text(a.before?.phase)}`,
    };
  const gap = a.sentMs - a.before.tMs;
  if (gap > (rec.maxBeforeGapMs ?? DEFAULTS.maxBeforeGapMs))
    return {
      exact: false,
      phase: null,
      why: `the last observation before the send is ${gap} ms old`,
    };
  const bp = a.before.phase;
  if (bp === BOUNDARY_PHASES[BOUNDARY_PHASES.length - 1]) return { exact: true, phase: bp, why: "last running phase" };
  if (a.after === null)
    return {
      exact: false,
      phase: null,
      why: "no observation at or after the send",
    };
  if (a.after.phase === bp)
    return {
      exact: true,
      phase: bp,
      why: "same phase before and after the send",
    };
  return {
    exact: false,
    phase: null,
    why: `the job moved from ${bp} to ${a.after.phase} around the send`,
  };
}

function recordProblems(rec, kind) {
  const out = [];
  if (rec === null || typeof rec !== "object" || rec.schema !== PHASE_RECORD_SCHEMA)
    return ["not a phase-boundary record"];
  if (!Array.isArray(rec.observations) || !Array.isArray(rec.problems))
    return ["record has no observations or problems list"];
  for (const p of rec.problems) out.push(`recorder refused evidence: ${p}`);
  if (rec.action === null || rec.action === undefined) out.push("no action was fired");
  else if (rec.action.kind !== kind) out.push(`action kind ${text(rec.action.kind)} is not ${kind}`);
  return out;
}

/**
 * Cancel acknowledgement per boundary. Every boundary in BOUNDARY_PHASES needs at least one record whose action is a cancel, bound
 * EXACTLY to that phase, acknowledged within ackLimitMs of the send, and followed by an observed `cancelled` terminal status. A
 * measured late ack, an ack-timeout or a terminal status other than `cancelled` after an ack is FAIL for that boundary and wins over
 * any gap. An unbound, unacknowledged or unterminated record is NOT_VERIFIED. Returns one verdict per boundary plus the overall one.
 */
export function summariseBoundaryCancel(records, { ackLimitMs = DEFAULTS.ackLimitMs } = {}) {
  const limitOk = finite(ackLimitMs);
  const list = Array.isArray(records) ? records : [];
  const perPhase = Object.fromEntries(BOUNDARY_PHASES.map((p) => [p, { passes: [], failures: [], gaps: [] }]));
  const stray = [];
  const seen = new Set();
  for (const rec of list) {
    const probs = recordProblems(rec, "cancel");
    const key = `${rec?.jobId}#${rec?.navIndex}`;
    if (rec?.schema === PHASE_RECORD_SCHEMA && seen.has(key)) probs.push(`job ${key} appears twice`);
    seen.add(key);
    const b = bindPhase(rec);
    const slot = b.exact ? perPhase[b.phase] : null;
    if (probs.length > 0 || !b.exact) {
      const why = [...probs, ...(b.exact ? [] : [b.why])];
      (slot ?? { gaps: stray }).gaps.push(`${key}: ${why.join("; ")}`);
      continue;
    }
    const a = rec.action;
    const term = rec.observations.at(-1);
    if (a.ok !== true) {
      slot.failures.push(`${key}: cancel not acknowledged (${a.error ?? "no result"})`);
      continue;
    }
    if (a.ackLatencyMs === null || !finite(a.ackLatencyMs)) slot.gaps.push(`${key}: no usable ack time`);
    else if (!limitOk) slot.gaps.push(`${key}: unusable limit`);
    else if (a.ackLatencyMs > ackLimitMs)
      slot.failures.push(`${key}: ack took ${a.ackLatencyMs} ms, above ${ackLimitMs} ms`);
    else if (TERMINAL.has(term?.phase) && term.phase !== "cancelled")
      slot.failures.push(`${key}: acked but the job ended ${term.phase}, not cancelled`);
    else if (term?.phase !== "cancelled") slot.gaps.push(`${key}: no cancelled status was observed after the ack`);
    else slot.passes.push(`${key}: ${a.ackLatencyMs} ms`);
  }
  const boundaries = {};
  for (const p of BOUNDARY_PHASES) {
    const s = perPhase[p];
    const verdict =
      s.failures.length > 0 ? "FAIL" : s.passes.length > 0 && s.gaps.length === 0 ? "PASS" : "NOT_VERIFIED";
    boundaries[p] = {
      verdict,
      passes: s.passes,
      failures: s.failures,
      gaps: s.gaps.length > 0 || s.passes.length > 0 ? s.gaps : ["no record for this boundary"],
    };
  }
  const vs = BOUNDARY_PHASES.map((p) => boundaries[p].verdict);
  const verdict = vs.includes("FAIL")
    ? "FAIL"
    : vs.every((v) => v === "PASS") && stray.length === 0
      ? "PASS"
      : "NOT_VERIFIED";
  return { verdict, ackLimitMs, boundaries, stray };
}

/**
 * Kill-like actions (service-worker terminate, offscreen close, analyzer kill) per boundary. A boundary passes only when its record
 * is bound exactly, the action reported ok with no error, an after-probe was recorded, and `expectAfter(probe)` (supplied by the
 * caller, because only the caller knows what the right after-state is) is true. An action that reported an error, or an after-state
 * that fails `expectAfter`, is FAIL; missing evidence is NOT_VERIFIED. A missing `expectAfter` never defaults to true.
 */
export function summariseBoundaryActions(records, kind, { expectAfter } = {}) {
  if (!ACTION_KINDS.includes(kind) || kind === "cancel")
    throw new TypeError(`kind must be one of ${ACTION_KINDS.filter((k) => k !== "cancel").join(", ")}`);
  const list = Array.isArray(records) ? records : [];
  const per = Object.fromEntries(BOUNDARY_PHASES.map((p) => [p, { passes: [], failures: [], gaps: [] }]));
  const stray = [];
  const seen = new Set();
  for (const rec of list) {
    const probs = recordProblems(rec, kind);
    const key = `${rec?.jobId}#${rec?.navIndex}`;
    if (rec?.schema === PHASE_RECORD_SCHEMA && seen.has(key)) probs.push(`job ${key} appears twice`);
    seen.add(key);
    const b = bindPhase(rec);
    const slot = b.exact ? per[b.phase] : null;
    if (probs.length > 0 || !b.exact) {
      (slot ?? { gaps: stray }).gaps.push(`${key}: ${[...probs, ...(b.exact ? [] : [b.why])].join("; ")}`);
      continue;
    }
    const a = rec.action;
    if (a.ok !== true || a.error !== null) slot.failures.push(`${key}: ${kind} reported ${a.error ?? "no success"}`);
    else if (a.afterProbe === null) slot.gaps.push(`${key}: no after-state was recorded`);
    else if (typeof expectAfter !== "function") slot.gaps.push(`${key}: no expectAfter judge supplied`);
    else if (expectAfter(a.afterProbe) !== true)
      slot.failures.push(`${key}: after-state ${JSON.stringify(a.afterProbe)} is not the expected one`);
    else slot.passes.push(key);
  }
  const boundaries = {};
  for (const p of BOUNDARY_PHASES) {
    const s = per[p];
    const verdict =
      s.failures.length > 0 ? "FAIL" : s.passes.length > 0 && s.gaps.length === 0 ? "PASS" : "NOT_VERIFIED";
    boundaries[p] = {
      verdict,
      passes: s.passes,
      failures: s.failures,
      gaps: s.gaps.length > 0 || s.passes.length > 0 ? s.gaps : ["no record for this boundary"],
    };
  }
  const vs = BOUNDARY_PHASES.map((p) => boundaries[p].verdict);
  const verdict = vs.includes("FAIL")
    ? "FAIL"
    : vs.every((v) => v === "PASS") && stray.length === 0
      ? "PASS"
      : "NOT_VERIFIED";
  return { verdict, kind, boundaries, stray };
}

/**
 * Drives ONE case with every effect injected: `poll()` returns the job's current phase (or null), `act()` fires the action, `probeAfter()`
 * reads the after-state, `now()` is the single clock, `sleep(ms)` waits. Fires `act` once, at the first observation of `phase`; if the
 * job passes that phase unobserved the action is never fired and the record says so (no action, so never PASS). Stops at a terminal
 * status or after `maxPolls`. An exception from `act` is recorded as a failed result, never swallowed.
 */
export async function runBoundaryCase({
  jobId,
  navIndex,
  phase,
  kind,
  poll,
  act,
  probeAfter,
  now,
  sleep,
  pollMs = 10,
  maxPolls = 1000,
}) {
  if (!RUNNING.has(phase)) throw new TypeError(`phase must be one of ${BOUNDARY_PHASES.join(", ")}`);
  const id = { jobId, navIndex };
  const obs = createPhaseObserver(id);
  let fired = false;
  let finished = false;
  for (let i = 0; i < maxPolls; i += 1) {
    const seen = await poll();
    const tMs = now();
    if (seen !== null && seen !== undefined) {
      const accepted = obs.observe({ ...id, phase: seen, tMs });
      if (accepted && !fired && seen === phase) {
        fired = true;
        const sentMs = now();
        if (obs.act(kind, sentMs, id)) {
          // Start the action, then read the status again BEFORE waiting for its reply: that read is the "after" side of the bracket, so
          // it is taken while the action is still in flight rather than after the job has already moved on because of it.
          const pending = (async () => act())().then(
            () => ({ ok: true, ackMs: now() }),
            (e) => ({
              ok: false,
              error: e instanceof Error ? e.message : String(e),
            }),
          );
          const again = await poll();
          if (
            again !== null &&
            again !== undefined &&
            obs.observe({ ...id, phase: again, tMs: now() }) &&
            TERMINAL.has(again)
          )
            finished = true;
          obs.result(await pending);
          obs.probeAfter(await probeAfter());
        }
      }
      if (finished || (accepted && TERMINAL.has(seen))) break;
    }
    await sleep(pollMs);
  }
  return obs.record();
}
