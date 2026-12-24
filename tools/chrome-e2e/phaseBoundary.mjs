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

import { isDeepStrictEqual } from "node:util";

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
/** Runs `fn`; a throw (a getter, a revoked proxy, a hostile value) becomes `fallback`, so hostile input fails closed instead of throwing. */
const safely = (fn, fallback) => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};
/** A limit is usable only when it is a finite non-negative number at or below the acceptance default: a record or caller can tighten
 * the policy but never loosen it past the 250 ms / 200 ms defaults. */
const withinCeiling = (x, ceiling) => finite(x) && x <= ceiling;
/** How many passing records a boundary needs (`minPerBoundary`, default 1 for compatibility; a run states its planned repetitions).
 * Anything but a whole number from 1 to 100 is unusable and no boundary can then pass. */
const minRecords = (options) => {
  const n = options?.minPerBoundary === undefined ? 1 : options.minPerBoundary;
  return { ok: Number.isInteger(n) && n >= 1 && n <= 100, n };
};
const deepFreeze = (o) => {
  if (o !== null && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
};

/**
 * One observer per job. `identity` ({ jobId, navIndex }) is bound at creation and every observation and action must carry it again,
 * so evidence for one job can never be attributed to another. Pure state machine: no timers, no I/O.
 */
export function createPhaseObserver(identity, { maxBeforeGapMs = DEFAULTS.maxBeforeGapMs } = {}) {
  if (!withinCeiling(maxBeforeGapMs, DEFAULTS.maxBeforeGapMs))
    throw new TypeError(
      `maxBeforeGapMs must be a finite non-negative number no larger than ${DEFAULTS.maxBeforeGapMs}`,
    );
  const jobId = identity?.jobId;
  const navIndex = identity?.navIndex;
  if (typeof jobId !== "string" || jobId === "" || !Number.isInteger(navIndex) || navIndex < 1)
    throw new TypeError("identity needs a non-empty string jobId and an integer navIndex >= 1");
  const observations = [];
  const witnesses = [];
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
      if (action !== null && o.tMs < action.sentMs)
        return refuse(`clock went backwards across the send (observation at ${o.tMs}, send at ${action.sentMs})`);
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
      action = { kind, sentMs, before, beforeIndex: observations.length - 1 };
      return true;
    },
    /** Records a problem found by the driver (an injected effect threw). The record can then never be PASS. */
    note(message) {
      return refuse(`driver: ${typeof message === "string" ? message : "non-string problem"}`);
    },
    /** What the action returned: `ok` true and `error` null, or the error text. A swallowed failure is never recorded as ok. */
    result(res) {
      const { ok, error = null, ackMs = null } = res !== null && typeof res === "object" ? res : {};
      if (action === null) return refuse("a result with no action");
      if (ack !== null) return refuse("a second result for the same action");
      if (typeof ok !== "boolean") return refuse(`result ok is ${text(ok)}, not a boolean`);
      if (ok === true && error !== null && error !== undefined)
        return refuse("a successful result that also carries an error");
      // The first sample after the send is read WHILE the action is in flight, so it can legitimately show the effect (a terminal
      // status) before the reply arrives; only later samples must not predate the ack.
      const terminal = observations.slice(action.beforeIndex + 2).find((x) => TERMINAL.has(x.phase));
      if (ackMs !== null && finite(ackMs) && terminal !== undefined && terminal.tMs < ackMs)
        return refuse(
          `ack at ${ackMs} is later than the terminal status ${terminal.phase} observed at ${terminal.tMs}`,
        );
      if (ackMs !== null && (!finite(ackMs) || ackMs < action.sentMs))
        return refuse(`ack time ${text(ackMs)} is before the send at ${action.sentMs}`);
      ack = {
        ok,
        error: error === null || error === undefined ? null : text(error),
        ackMs,
      };
      return true;
    },
    /**
     * Independent evidence that the job was in `phase` for the whole interval [fromMs, toMs] on the SAME clock, from a source other than
     * the status polls (for example the fixture server holding the tarball request open: the download phase cannot end before the server
     * has sent the last byte). Used only to bind an action whose after sample shows a changed phase (a cancel takes effect at once, so
     * the next status read already says cancelled).
     */
    witness(w) {
      if (w === null || typeof w !== "object") return refuse("witness is not an object");
      if (typeof w.source !== "string" || w.source === "") return refuse("witness has no source");
      if (!RUNNING.has(w.phase)) return refuse(`witness phase ${text(w.phase)} is not a running phase`);
      if (!finite(w.fromMs) || !finite(w.toMs) || w.toMs < w.fromMs)
        return refuse("witness interval is not a finite ordered pair");
      witnesses.push(Object.freeze({ source: w.source, phase: w.phase, fromMs: w.fromMs, toMs: w.toMs }));
      return true;
    },
    /** What was observed about the target after the action (alive/absent, document count, ...). Any plain object; judged by the summary. */
    probeAfter(state) {
      if (action === null) return refuse("an after-probe with no action");
      if (state === undefined || state === null) {
        afterProbe = null;
        return true;
      }
      try {
        afterProbe = deepFreeze(structuredClone(state));
      } catch {
        return refuse("the after-state cannot be copied, so it is not recorded");
      }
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
        witnesses: [...witnesses],
        problems: [...problems],
      };
      if (action === null) return deepFreeze({ ...rec, action: null });
      // The first sample accepted AFTER the act call, never the before sample itself (equal clock readings must not blur them).
      const after = observations[action.beforeIndex + 1] ?? null;
      return deepFreeze({
        ...rec,
        action: {
          kind: action.kind,
          sentMs: action.sentMs,
          before: action.before,
          beforeIndex: action.beforeIndex,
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
  const bp = a.before.phase;
  const aft = a.after;
  // An independent witness that the job was in `bp` throughout an interval covering the send pins the phase at the send by itself: it
  // does not depend on how old the before sample is (the witness IS the evidence of the phase then), nor on any status read after the
  // send (a cancel takes effect before the next read; a killed worker has no next read at all). It is dropped when the record's own
  // observations contradict it: a running-phase sample inside its interval that shows a different phase (a terminal sample is not a
  // contradiction: a cancel ends the job inside the interval it just aborted).
  const contradicted = (x) =>
    (Array.isArray(rec.observations) ? rec.observations : []).some(
      (o) =>
        o !== null &&
        typeof o === "object" &&
        RUNNING.has(o.phase) &&
        o.phase !== x.phase &&
        o.tMs >= x.fromMs &&
        o.tMs <= x.toMs,
    );
  const w = (Array.isArray(rec.witnesses) ? rec.witnesses : []).find(
    (x) =>
      x !== null &&
      typeof x === "object" &&
      x.phase === bp &&
      finite(x.fromMs) &&
      finite(x.toMs) &&
      x.fromMs <= a.sentMs &&
      a.sentMs <= x.toMs &&
      !contradicted(x),
  );
  if (w !== undefined)
    return { exact: true, phase: bp, why: `witnessed in ${bp} by ${text(w.source)} across the send` };
  const limit = rec.maxBeforeGapMs;
  const gap = a.sentMs - a.before.tMs;
  // The stale-sample policy must be a usable number and the gap a computable one: a NaN comparison is false and would let a stale
  // sample through, so anything unusable is "not exact". A smaller limit chosen at construction is kept as it is.
  if (!withinCeiling(limit, DEFAULTS.maxBeforeGapMs) || !finite(gap))
    return {
      exact: false,
      phase: null,
      why: "the stale-sample limit (finite, 0..200) or the send-to-sample gap is not a usable number",
    };
  if (gap > limit)
    return {
      exact: false,
      phase: null,
      why: `the last observation before the send is ${gap} ms old`,
    };
  if (aft === null || aft === undefined || typeof aft !== "object")
    return {
      exact: false,
      phase: null,
      why: "no sample was taken after the send, so the phase at the send is not bracketed",
    };
  if (aft.phase === bp) return { exact: true, phase: bp, why: "same phase before and after the send" };
  // Nothing follows the last running phase except a terminal status, so a before sample in it and a later sample that is the same
  // phase or terminal cannot hide a phase change.
  if (bp === BOUNDARY_PHASES[BOUNDARY_PHASES.length - 1] && TERMINAL.has(aft.phase))
    return { exact: true, phase: bp, why: "last running phase, then a terminal status" };
  return { exact: false, phase: null, why: `the job moved from ${bp} to ${text(aft.phase)} around the send` };
}

/** Problems with a serialized record, found by reconciling its action against its own observations. Never throws. */
function shapeProblems(rec) {
  const out = [];
  const obs = rec.observations;
  let prev = null;
  for (let i = 0; i < obs.length; i += 1) {
    const o = obs[i];
    if (o === null || typeof o !== "object" || !finite(o.tMs) || !(RUNNING.has(o.phase) || TERMINAL.has(o.phase))) {
      out.push(`observation ${i} is malformed`);
      continue;
    }
    if (prev !== null) {
      if (o.tMs < prev.tMs) out.push(`observation ${i} runs the clock backwards`);
      if (TERMINAL.has(prev.phase)) out.push(`observation ${i} follows a terminal status`);
      else if (RUNNING.has(o.phase) && rank(o.phase) < rank(prev.phase))
        out.push(`observation ${i} runs the phase backwards`);
    }
    prev = o;
  }
  const a = rec.action;
  if (a === null || a === undefined) return out;
  if (typeof a !== "object") return [...out, "action is not an object"];
  if (!finite(a.sentMs)) out.push("send time is not a finite non-negative number");
  const bi = a.beforeIndex;
  if (!Number.isInteger(bi) || bi < 0 || bi >= obs.length) out.push("action has no valid before-sample index");
  else {
    if (!isDeepStrictEqual(a.before, obs[bi])) out.push("the before sample is not the observation at its index");
    if (finite(a.sentMs) && finite(obs[bi]?.tMs) && a.sentMs < obs[bi].tMs)
      out.push("the send is earlier than its before sample");
    if (a.after !== null && a.after !== undefined && !isDeepStrictEqual(a.after, obs[bi + 1]))
      out.push("the after sample is not the observation that follows the before sample");
    if ((a.after === null || a.after === undefined) && obs[bi + 1] !== undefined)
      out.push("the after sample is missing though one was recorded");
    if (finite(a.sentMs) && finite(obs[bi + 1]?.tMs) && obs[bi + 1].tMs < a.sentMs)
      out.push("the after sample is earlier than the send");
  }
  if (finite(a.ackMs) && Number.isInteger(bi) && bi >= 0) {
    // The sample right after the send is concurrent with the action (see the recorder), so it is exempt; later ones are not.
    const t = obs.slice(bi + 2).find((x) => x !== null && typeof x === "object" && TERMINAL.has(x.phase));
    if (t !== undefined && finite(t.tMs) && t.tMs < a.ackMs)
      out.push("the ack is later than the terminal status observed after the send");
  }
  if (a.ok !== null && typeof a.ok !== "boolean") out.push("result ok is not a boolean");
  if (a.ok === true && a.error !== null && a.error !== undefined) out.push("a successful result carries an error");
  if (a.ackMs !== null && a.ackMs !== undefined) {
    if (!finite(a.ackMs) || (finite(a.sentMs) && a.ackMs < a.sentMs))
      out.push("ack time is unusable or before the send");
    else if (a.ackLatencyMs !== a.ackMs - a.sentMs) out.push("ack latency does not equal ack time minus send time");
  } else if (a.ackLatencyMs !== null && a.ackLatencyMs !== undefined) out.push("an ack latency without an ack time");
  return out;
}

function recordProblems(rec, kind) {
  const out = [];
  if (rec === null || typeof rec !== "object" || rec.schema !== PHASE_RECORD_SCHEMA)
    return ["not a phase-boundary record"];
  if (!Array.isArray(rec.observations) || !Array.isArray(rec.problems))
    return ["record has no observations or problems list"];
  if (typeof rec.jobId !== "string" || rec.jobId === "") out.push("record has no jobId");
  if (!Number.isInteger(rec.navIndex) || rec.navIndex < 1) out.push("record has no valid navIndex");
  if (!withinCeiling(rec.maxBeforeGapMs, DEFAULTS.maxBeforeGapMs)) out.push("record has no usable maxBeforeGapMs");
  if (rec.witnesses !== undefined) {
    if (!Array.isArray(rec.witnesses)) out.push("witnesses is not a list");
    else
      rec.witnesses.forEach((w, i) => {
        const okShape =
          w !== null &&
          typeof w === "object" &&
          typeof w.source === "string" &&
          w.source !== "" &&
          RUNNING.has(w.phase) &&
          finite(w.fromMs) &&
          finite(w.toMs) &&
          w.toMs >= w.fromMs;
        if (!okShape) out.push(`witness ${i} is malformed`);
      });
  }
  for (const p of rec.problems)
    out.push(`recorder refused evidence: ${typeof p === "string" ? p : "(non-string problem)"}`);
  if (rec.action === null || rec.action === undefined) out.push("no action was fired");
  else if (rec.action.kind !== kind) out.push(`action kind ${text(rec.action.kind)} is not ${kind}`);
  try {
    out.push(...shapeProblems(rec));
  } catch {
    out.push("record could not be validated");
  }
  return out;
}

/**
 * Cancel acknowledgement per boundary. Every boundary in BOUNDARY_PHASES needs at least one record whose action is a cancel, bound
 * EXACTLY to that phase, acknowledged within ackLimitMs of the send, and followed by an observed `cancelled` terminal status. A
 * measured late ack, an ack-timeout or a terminal status other than `cancelled` after an ack is FAIL for that boundary and wins over
 * any gap. An unbound, unacknowledged or unterminated record is NOT_VERIFIED. Returns one verdict per boundary plus the overall one.
 */
export function summariseBoundaryCancel(records, options) {
  const { ok: minOk, n: minN } = minRecords(options);
  const ackLimitMs = options?.ackLimitMs === undefined ? DEFAULTS.ackLimitMs : options.ackLimitMs;
  // The acceptance limit is 250 ms: a caller may tighten it but a looser one is unusable, never a PASS against a custom limit.
  const limitOk = withinCeiling(ackLimitMs, DEFAULTS.ackLimitMs);
  const list = Array.isArray(records) ? records : [];
  const perPhase = Object.fromEntries(BOUNDARY_PHASES.map((p) => [p, { passes: [], failures: [], gaps: [] }]));
  const stray = [];
  const seen = new Set();
  for (const rec of list) {
    try {
      const probs = safely(() => recordProblems(rec, "cancel"), ["record could not be validated"]);
      const key = safely(
        () =>
          `${typeof rec?.jobId === "string" ? rec.jobId : "?"}#${Number.isInteger(rec?.navIndex) ? rec.navIndex : "?"}`,
        "?#?",
      );
      if (safely(() => rec?.schema === PHASE_RECORD_SCHEMA, false) && seen.has(key))
        probs.push(`job ${key} appears twice`);
      seen.add(key);
      const b = safely(() => bindPhase(rec), { exact: false, phase: null, why: "the record could not be bound" });
      const slot = b.exact ? perPhase[b.phase] : null;
      if (probs.length > 0 || !b.exact) {
        const why = [...probs, ...(b.exact ? [] : [b.why])];
        (slot ?? { gaps: stray }).gaps.push(`${key}: ${why.join("; ")}`);
        continue;
      }
      const a = rec.action;
      const term = rec.observations.length > a.beforeIndex + 1 ? rec.observations.at(-1) : undefined;
      if (a.ok === null || a.ok === undefined) {
        slot.gaps.push(`${key}: no result was recorded for the cancel`);
        continue;
      }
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
    } catch {
      stray.push("a record could not be judged");
    }
  }
  const boundaries = {};
  for (const p of BOUNDARY_PHASES) {
    const s = perPhase[p];
    const enough = minOk && s.passes.length >= minN;
    const verdict = s.failures.length > 0 ? "FAIL" : enough && s.gaps.length === 0 ? "PASS" : "NOT_VERIFIED";
    const gaps = [...s.gaps];
    if (s.failures.length === 0 && s.passes.length === 0 && gaps.length === 0) gaps.push("no record for this boundary");
    if (!minOk) gaps.push("the required record count per boundary is not a usable number");
    else if (s.passes.length > 0 && s.passes.length < minN)
      gaps.push(`only ${s.passes.length} of the ${minN} required records for this boundary`);
    boundaries[p] = { verdict, passes: s.passes, failures: s.failures, gaps };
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
export function summariseBoundaryActions(records, kind, options) {
  const { ok: minOk, n: minN } = minRecords(options);
  const expectAfter = options?.expectAfter;
  if (!ACTION_KINDS.includes(kind) || kind === "cancel")
    throw new TypeError(`kind must be one of ${ACTION_KINDS.filter((k) => k !== "cancel").join(", ")}`);
  const list = Array.isArray(records) ? records : [];
  const per = Object.fromEntries(BOUNDARY_PHASES.map((p) => [p, { passes: [], failures: [], gaps: [] }]));
  const stray = [];
  const seen = new Set();
  for (const rec of list) {
    try {
      const probs = safely(() => recordProblems(rec, kind), ["record could not be validated"]);
      const key = safely(
        () =>
          `${typeof rec?.jobId === "string" ? rec.jobId : "?"}#${Number.isInteger(rec?.navIndex) ? rec.navIndex : "?"}`,
        "?#?",
      );
      if (safely(() => rec?.schema === PHASE_RECORD_SCHEMA, false) && seen.has(key))
        probs.push(`job ${key} appears twice`);
      seen.add(key);
      const b = safely(() => bindPhase(rec), { exact: false, phase: null, why: "the record could not be bound" });
      const slot = b.exact ? per[b.phase] : null;
      if (probs.length > 0 || !b.exact) {
        (slot ?? { gaps: stray }).gaps.push(`${key}: ${[...probs, ...(b.exact ? [] : [b.why])].join("; ")}`);
        continue;
      }
      const a = rec.action;
      if (a.ok === null || a.ok === undefined) slot.gaps.push(`${key}: no result was recorded for the ${kind}`);
      else if (a.ok !== true || a.error !== null)
        slot.failures.push(`${key}: ${kind} reported ${a.error ?? "no success"}`);
      else if (a.afterProbe === null || a.afterProbe === undefined)
        slot.gaps.push(`${key}: no after-state was recorded`);
      else if (typeof expectAfter !== "function") slot.gaps.push(`${key}: no expectAfter judge supplied`);
      else {
        let verdict;
        try {
          verdict = expectAfter(structuredClone(a.afterProbe));
        } catch {
          slot.gaps.push(`${key}: the expectAfter judge threw on the recorded after-state`);
          continue;
        }
        if (verdict !== true) {
          let shown;
          try {
            shown = JSON.stringify(a.afterProbe);
          } catch {
            shown = "(unserializable)";
          }
          slot.failures.push(`${key}: after-state ${shown} is not the expected one`);
        } else slot.passes.push(key);
      }
    } catch {
      stray.push("a record could not be judged");
    }
  }
  const boundaries = {};
  for (const p of BOUNDARY_PHASES) {
    const s = per[p];
    const enough = minOk && s.passes.length >= minN;
    const verdict = s.failures.length > 0 ? "FAIL" : enough && s.gaps.length === 0 ? "PASS" : "NOT_VERIFIED";
    const gaps = [...s.gaps];
    if (s.failures.length === 0 && s.passes.length === 0 && gaps.length === 0) gaps.push("no record for this boundary");
    if (!minOk) gaps.push("the required record count per boundary is not a usable number");
    else if (s.passes.length > 0 && s.passes.length < minN)
      gaps.push(`only ${s.passes.length} of the ${minN} required records for this boundary`);
    boundaries[p] = { verdict, passes: s.passes, failures: s.failures, gaps };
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
/** The explicit acknowledgement contract: the action must resolve to `{ acknowledged: true }` (and, when it echoes a job id, the same
 * one). A resolved undefined, `true`, `{ ok: true }`, `{ acknowledged: false }` or a reply for another job is NOT an acknowledgement. */
const errText = (e) =>
  safely(
    () => (e instanceof Error ? e.message : typeof e === "string" ? e : "non-error rejection"),
    "unreadable error",
  );

class TimedOut extends Error {
  constructor(label, ms) {
    super(`${label} did not settle within ${ms} ms`);
  }
}

function acknowledgement(reply, jobId, now) {
  if (reply === null || typeof reply !== "object")
    return { ok: false, error: `no explicit acknowledgement (reply was ${text(reply)})` };
  if (reply.acknowledged !== true)
    return { ok: false, error: `action did not acknowledge (acknowledged is ${text(reply.acknowledged)})` };
  // A reply that acknowledges AND carries a rejection (ok other than true, or any error) is a conflict, never a success.
  if (reply.ok !== undefined && reply.ok !== true)
    return { ok: false, error: `acknowledged reply is contradicted by ok ${text(reply.ok)}` };
  if (reply.error !== undefined && reply.error !== null)
    return { ok: false, error: `acknowledged reply carries an error (${text(reply.error)})` };
  if (reply.jobId !== undefined && reply.jobId !== jobId)
    return { ok: false, error: `acknowledgement is for job ${text(reply.jobId)}, not ${jobId}` };
  return { ok: true, ackMs: now() };
}

export async function runBoundaryCase({
  jobId,
  navIndex,
  phase,
  kind,
  poll,
  act,
  probeAfter,
  witnesses,
  ready,
  now,
  sleep,
  pollMs = 10,
  maxPolls = 1000,
  after = () => new Promise(() => {}),
  effectTimeoutMs = 5000,
  deadlineMs = 120_000,
}) {
  if (!RUNNING.has(phase)) throw new TypeError(`phase must be one of ${BOUNDARY_PHASES.join(", ")}`);
  // Producer timeouts: how long ONE injected effect may take, and how long the whole case may take. These bound the PRODUCER only; they
  // are unrelated to the measured acceptance cap on the cancel acknowledgement (summariseBoundaryCancel's ackLimitMs).
  for (const [n, v] of [
    ["effectTimeoutMs", effectTimeoutMs],
    ["deadlineMs", deadlineMs],
  ])
    if (!Number.isFinite(v) || v <= 0 || v > 600_000)
      throw new TypeError(`${n} must be a finite number in (0, 600000]`);
  /** Runs one injected effect with a timeout, measured by the injected `after(ms)` (a promise that settles after ms; this module keeps no timer
   * of its own, so without one no timeout is enforced: the real runner always supplies one). A never-settling effect loses the race and becomes a TimedOut; a late settlement is
   * ignored because nothing reads the effect's own promise again. */
  const bounded = (label, fn) =>
    Promise.race([
      Promise.resolve().then(fn),
      Promise.resolve()
        .then(() => after(effectTimeoutMs))
        .then(() => {
          throw new TimedOut(label, effectTimeoutMs);
        }),
    ]);
  const startedMs = now();
  const id = { jobId, navIndex };
  const obs = createPhaseObserver(id);
  let fired = false;
  let finished = false;
  try {
    for (let i = 0; i < maxPolls; i += 1) {
      if (now() - startedMs > deadlineMs) {
        obs.note(`timeout: the case exceeded its overall deadline of ${deadlineMs} ms`);
        break;
      }
      // The sample time is when the poll STARTED: the status was read some time between the start and the reply, so the start is the
      // conservative choice for how old a before sample is, and (for the re-read after the send, which starts after the send) still a
      // time at or after the send.
      const tMs = now();
      const seen = await bounded("poll", poll);
      if (seen !== null && seen !== undefined) {
        const accepted = obs.observe({ ...id, phase: seen, tMs });
        // `ready` is an extra condition of the driver (for example: an independent signal that pins the phase) that must hold as well.
        if (
          accepted &&
          !fired &&
          seen === phase &&
          (typeof ready !== "function" || (await bounded("ready", ready)) === true)
        ) {
          fired = true;
          const sentMs = now();
          if (obs.act(kind, sentMs, id)) {
            // Start the action, then read the status again BEFORE waiting for its reply: that read is the "after" side of the bracket, so
            // it is taken while the action is still in flight rather than after the job has already moved on because of it.
            const pending = (async () => act())().then(
              (reply) =>
                safely(() => acknowledgement(reply, jobId, now), { ok: false, error: "the reply could not be read" }),
              (e) => ({ ok: false, error: errText(e) }),
            );
            const againStartedMs = now();
            const again = await bounded("poll", poll);
            if (
              again !== null &&
              again !== undefined &&
              obs.observe({ ...id, phase: again, tMs: againStartedMs }) &&
              TERMINAL.has(again)
            )
              finished = true;
            // The reply may never come: a timeout is a FAILED action result (never an acknowledgement); a reply arriving later changes
            // nothing, because nothing reads `pending` again.
            obs.result(
              await bounded("action reply", () => pending).catch((e) =>
                e instanceof TimedOut
                  ? { ok: false, error: `timeout: ${e.message}` }
                  : { ok: false, error: errText(e) },
              ),
            );
            obs.probeAfter(await bounded("probeAfter", probeAfter));
          }
        }
        if (finished || (accepted && TERMINAL.has(seen))) break;
      }
      await bounded("sleep", () => sleep(pollMs));
    }
  } catch (e) {
    // An injected effect (poll, now, sleep, probeAfter) threw or timed out: keep the evidence gathered so far and mark the record, never PASS.
    obs.note(e instanceof TimedOut ? `timeout: ${e.message}` : `an injected effect failed (${errText(e)})`);
  }
  if (typeof witnesses === "function") {
    try {
      const sentMs = obs.record().action?.sentMs ?? null;
      for (const w of await bounded("witnesses", () => witnesses({ sentMs }))) obs.witness(w);
    } catch (e) {
      obs.note(e instanceof TimedOut ? `timeout: ${e.message}` : `the witness source failed (${errText(e)})`);
    }
  }
  return obs.record();
}
