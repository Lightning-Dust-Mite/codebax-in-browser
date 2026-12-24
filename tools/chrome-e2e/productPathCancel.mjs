// Pure summary of a product-path CANCEL-arm session (productPathRun.mjs --cancel). No browser, no I/O.
//
// A navigation counts as a real cancellation only when ALL of these were observed: the product replied `acked` to indexCancel, the job
// then reached the terminal phase `cancelled`, the ack came within ackLimitMs, and the offscreen document (if the analyzer ever started
// one) was destroyed within releaseLimitMs of the terminal status. Everything is fail-closed: a missing record, an unseen terminal status,
// no offscreen document, or a job that had already finished is NOT_VERIFIED, never PASS; a measured violation is FAIL and wins over a gap.
// Parameters are PROPOSED and unratified (CIB-42 acceptance 3 and 4; founder item 17 for the growth side). The latency is what the driver
// measured around the CDP round trip, so it includes the harness hop: an upper bound on the product's own ack time.
import { CANCEL_PARAMS, navIdentity, PARAMS } from "./productPathLib.mjs";

export const CANCEL_LABEL =
  "proposed parameters (ack <= 250 ms, release <= 30 s after the terminal status), unratified; ack latency includes the CDP round trip; release is judged by bounds (poll-relative lower bound, send-time upper bound), NOT_VERIFIED when they straddle the limit";

const TERMINAL_OTHER = new Set(["complete", "partial", "failed"]);

/** A usable threshold is a finite non-negative number. Anything else is not used to judge: a string, NaN, an object or a negative would
 * either make a comparison silently false (so a late release or ack could pass) or compare as nonsense, so a check that needs it is a gap
 * (NOT_VERIFIED). Nullish values never get here: the caller falls back to the default first, and 0 is a valid limit. */
const validLimit = (x) => typeof x === "number" && Number.isFinite(x) && x >= 0;
/** Names an unusable limit for a reason string WITHOUT coercing it: String() on an object with a null or throwing toString would throw
 * before any verdict and hide a measured violation. Numbers print as themselves (NaN, Infinity, -5 are safe); everything else by type. */
const describeLimit = (x) =>
  typeof x === "number" ? String(x) : x === null ? "null" : Array.isArray(x) ? "array" : `${typeof x} value`;
/** Names any record field in a reason string WITHOUT coercing an object: String() on {"toString":null} or an object whose toString throws
 * would throw a TypeError before any verdict and lose a definite FAIL. Primitives (numbers, strings, booleans, null, undefined) print as
 * before, so reasons for valid data are unchanged; an object, array or function is named by its type. */
const describe = (x) =>
  x !== null && (typeof x === "object" || typeof x === "function")
    ? Array.isArray(x)
      ? "array"
      : `${typeof x} value`
    : String(x);

/** True only for a self-consistent never-released record: `released` is the boolean false, the document was created inside the session
 * (finite, not before the origin) and no destruction, release or lifetime data is present. Pure; reads nothing else. */
const isMeasuredNonRelease = (o) => {
  if (o === null || typeof o !== "object" || o.released !== false) return false;
  const present = (x) => x !== null && x !== undefined;
  const createdOk = typeof o.createdMs === "number" && Number.isFinite(o.createdMs) && o.createdMs >= 0;
  return createdOk && !present(o.destroyedMs) && !present(o.releaseMs) && !present(o.lifetimeMs);
};

/** True when an ack latency cannot be used: not a finite non-negative number. Never coerced. */
const ackLatencyUnusable = (x) => typeof x !== "number" || !Number.isFinite(x) || x < 0;

/** True when the record explicitly says the index request was not started (refused, skipped, any other status, or a non-object reply).
 * runSession builds `cancel` and `terminal` only after a started reply, so such a record cannot be a real cancellation. A missing
 * indexReply, or one with no status, is not a contradiction (older and hand-built records omit it). Pure; never coerces. */
const indexReplyContradicts = (nav) => {
  const ir = nav?.indexReply;
  if (ir === undefined || ir === null) return false;
  if (typeof ir !== "object") return true;
  return ir.status !== undefined && ir.status !== null && ir.status !== "started";
};

/** True when the harness attached an error to this navigation record. It does that only when the navigation went wrong (an index request
 * that did not start, or no terminal status within the timeout), so an error beside a cancel, a terminal status and a release is
 * contradictory evidence. undefined, null and the empty string mean no error (every clean run and the sparse legacy fixtures). */
const errorPresent = (e) => e !== undefined && e !== null && e !== "";
const navErrorPresent = (nav) => errorPresent(nav?.error);

/** terminal.earliestMs is the harness's lower bound on when the job could have finished. productPathLib emits it only when it is a finite
 * number in 0..tMs (never after the observation itself), and omits it otherwise, so an absent field (undefined: every legacy fixture and
 * every run without a usable bound) is compatible, while a present value outside that range or of another type is contradictory evidence. */
const earliestMsInvalid = (terminal) => {
  if (terminal === undefined || terminal === null || typeof terminal !== "object") return false;
  const e = terminal.earliestMs;
  if (e === undefined) return false;
  return typeof e !== "number" || !Number.isFinite(e) || e < 0 || e > terminal.tMs;
};

/** Classifies one navigation record. Returns { cls, ... } with cls in cancelled | violation | gap. Pure. A record that would count as a
 * proven cancellation but whose indexReply contradicts a started job, or that carries a harness error, is a gap (NOT_VERIFIED, invalid
 * evidence), never a pass; every measured violation and every other gap keeps its verdict. */
export function classifyNav(nav, limits) {
  const r = classifyNavRecord(nav, limits);
  // A cancelled job with an unusable ack latency can only be judged by measured violations that do not use the latency (a never-released
  // document, a release proven late by its lower bound). Anything short of such a violation, including a would-be pass, is a gap.
  if (
    r.cls !== "violation" &&
    nav?.cancel?.outcome === "acked" &&
    nav?.terminal?.phase === "cancelled" &&
    ackLatencyUnusable(nav.cancel.ackLatencyMs)
  )
    return { cls: "gap", invalid: true, why: `invalid ack latency ${describe(nav.cancel.ackLatencyMs)}` };
  if (r.cls === "cancelled" && indexReplyContradicts(nav)) {
    const ir = nav.indexReply;
    return {
      cls: "gap",
      invalid: true,
      why: `index reply ${typeof ir === "object" ? describe(ir.status) : describe(ir)} contradicts a started job, yet the record carries a cancel and a terminal status`,
    };
  }
  if (r.cls === "cancelled" && navErrorPresent(nav))
    return {
      cls: "gap",
      invalid: true,
      why: `nav error ${describe(nav.error)} contradicts a record that carries a cancel, a terminal status and a release`,
    };
  if (r.cls === "cancelled" && earliestMsInvalid(nav?.terminal)) {
    const t = nav.terminal;
    return {
      cls: "gap",
      invalid: true,
      why: `terminal earliestMs ${describe(t.earliestMs)} is not a finite number within 0..${describe(t.tMs)} (the observation), so the record contradicts itself`,
    };
  }
  return r;
}

function classifyNavRecord(nav, { ackLimitMs, releaseLimitMs }) {
  const ackLimitOk = validLimit(ackLimitMs);
  const releaseLimitOk = validLimit(releaseLimitMs);
  const c = nav?.cancel;
  if (c === undefined || c === null)
    return { cls: "gap", why: "no cancel record (the arm did not run for this navigation)" };
  const phase = nav.terminal?.phase ?? null;
  if (c.outcome === "ack-timeout")
    return { cls: "violation", why: "ack-timeout: the product did not acknowledge the cancel" };
  if (c.outcome === "not-running")
    return {
      cls: "gap",
      why: "not-running: the job had already ended, so no cancellation was exercised",
      completedFirst: true,
    };
  if (c.outcome !== "acked")
    return { cls: "gap", why: `cancel outcome ${describe(c.outcome)}: no acknowledgement observed` };
  // Measured violations first: a known late ack is a FAIL even when the terminal status was never seen (a gap must not hide it). A job
  // that was acked and then ended complete, partial or failed contradicts cancellation whatever the latency record says, so an unusable
  // latency is a gap only when no such terminal contradiction was observed.
  const latencyBad = ackLatencyUnusable(c.ackLatencyMs);
  // A measured non-release (a cancelled job whose offscreen document was created and never released) does not use the ack latency
  // either, so an unusable latency does not turn it into a gap. Anything short of that exact, self-consistent record stays a gap.
  if (latencyBad && !TERMINAL_OTHER.has(phase) && phase !== "cancelled")
    return { cls: "gap", invalid: true, why: `invalid ack latency ${describe(c.ackLatencyMs)}` };
  if (!latencyBad && ackLimitOk && c.ackLatencyMs > ackLimitMs)
    return { cls: "violation", why: `ack took ${c.ackLatencyMs} ms, above ${ackLimitMs} ms`, late: true };
  if (TERMINAL_OTHER.has(phase))
    return {
      cls: "violation",
      why: `acked but the job ended ${phase}, not cancelled${latencyBad ? ` (ack latency ${describe(c.ackLatencyMs)} is also unusable)` : ""}`,
    };
  if (phase === null) return { cls: "gap", why: "acked but no terminal status observed" };
  if (phase !== "cancelled") return { cls: "gap", why: `acked, unrecognised terminal phase ${describe(phase)}` };
  const o = nav.offscreen ?? {};
  if (o.createdMs === null || o.createdMs === undefined)
    return { cls: "gap", why: "no offscreen document observed, so release was not measured" };
  // offscreenOf always emits a boolean `released` (allDestroyed && releaseMs !== null). Anything else is a malformed record, not a measured
  // non-release: a gap. A true never-released record has released === false with destroyedMs, releaseMs and lifetimeMs all null (not every
  // document destroyed), and a createdMs inside this session (not before the origin); a record that says false yet carries destruction
  // data, or whose document predates the session, contradicts itself and is a gap too.
  if (typeof o.released !== "boolean")
    return {
      cls: "gap",
      invalid: true,
      why: `invalid released flag (${describe(o.released)}): release cannot be judged`,
    };
  if (o.released === false) {
    if (!isMeasuredNonRelease(o))
      return {
        cls: "gap",
        invalid: true,
        why: `inconsistent never-released evidence (created ${describe(o.createdMs)}, destroyed ${describe(o.destroyedMs)}, release ${describe(o.releaseMs)}, lifetime ${describe(o.lifetimeMs)})`,
      };
    return {
      cls: "violation",
      why: `offscreen document created and never seen released after cancel${latencyBad ? ` (ack latency ${describe(c.ackLatencyMs)} is also unusable)` : ""}`,
      notReleased: true,
    };
  }
  // The terminal status is only seen when a 500 ms poll returns, after the job really ended. The true terminal moment T lies between the
  // moment the cancel was SENT and the first OBSERVATION of the terminal status, so the true release R = destroyed - T is bounded:
  //   lower = destroyed - observation (the poll-relative figure releaseMs records; negative when destroyed before the poll saw it),
  //   upper = destroyed - sentMs (conservative: the job cannot have ended before the cancel was sent).
  // lower > limit is a definite FAIL, upper <= limit is proven within the limit, anything between straddles and is NOT_VERIFIED.
  const finite = (x) => typeof x === "number" && Number.isFinite(x);
  const sent = c.sentMs;
  const seen = nav.terminal?.tMs;
  const destroyed = o.destroyedMs;
  const created = o.createdMs;
  // Time coherence: the status poll starts only after the acknowledgement, so the first terminal observation cannot precede
  // sentMs + ackLatencyMs (0.001 ms for float noise only); and a document cannot be destroyed before it was created. Session times are
  // relative to the session origin, which is taken before the first navigation begins and before any document can be attributed, so a
  // document created (hence destroyed) before the origin, a negative createdMs, cannot have happened in this session. A recorded lifetime
  // must also equal destroyed minus created (1 ms for rounding), because offscreenOf derives it from exactly those two times, and
  // it can never be negative whatever the rounding tolerance (with equal endpoints a lifetime of -1 is still within 1 ms of 0). A record
  // that cannot all be true is a gap (NOT_VERIFIED), never a pass and never a measured violation. Negative releaseMs is NOT checked here:
  // it is legitimate (the document was destroyed before the 500 ms poll first saw the terminal status).
  const lifetime = o.lifetimeMs;
  const lifetimeBad =
    lifetime !== undefined &&
    lifetime !== null &&
    finite(created) &&
    finite(destroyed) &&
    created <= destroyed &&
    (!finite(lifetime) || lifetime < 0 || Math.abs(lifetime - (destroyed - created)) > 1);
  if (
    !finite(sent) ||
    sent < 0 ||
    !finite(seen) ||
    !finite(destroyed) ||
    !finite(created) ||
    sent > seen ||
    (!latencyBad && seen < sent + c.ackLatencyMs - 0.001) ||
    created < 0 ||
    created > destroyed ||
    lifetimeBad
  )
    return {
      cls: "gap",
      invalid: true,
      why: `invalid release evidence (cancel sent ${describe(sent)} acked after ${describe(c.ackLatencyMs)} ms, terminal observed ${describe(seen)}, offscreen created ${describe(created)}, destroyed ${describe(destroyed)}${lifetimeBad ? `, lifetime ${describe(lifetime)}` : ""})`,
    };
  const lowerMs = destroyed - seen;
  const upperMs = destroyed - sent;
  if (!finite(o.releaseMs) || Math.abs(o.releaseMs - lowerMs) > 1)
    return {
      cls: "gap",
      invalid: true,
      why: `release time ${describe(o.releaseMs)} does not match destroyed minus the terminal observation (${lowerMs})`,
    };
  const bounds = { lowerMs, upperMs };
  // A measured violation against a usable limit still wins; without a usable limit the release cannot be judged at all.
  if (!releaseLimitOk)
    return {
      cls: "gap",
      invalid: true,
      why: `invalid release limit (${describeLimit(releaseLimitMs)}): release cannot be judged`,
      ...bounds,
    };
  if (lowerMs > releaseLimitMs)
    return {
      cls: "violation",
      why: `offscreen released at least ${lowerMs} ms after the terminal status, above ${releaseLimitMs} ms${latencyBad ? ` (ack latency ${describe(c.ackLatencyMs)} is also unusable)` : ""}`,
      lateRelease: true,
      ...bounds,
    };
  if (upperMs > releaseLimitMs)
    return {
      cls: "gap",
      straddle: true,
      why: `release straddles the ${releaseLimitMs} ms limit: ${lowerMs} ms after the first terminal observation, up to ${upperMs} ms after the cancel was sent`,
      ...bounds,
    };
  if (!ackLimitOk)
    return {
      cls: "gap",
      invalid: true,
      why: `invalid ack limit (${describeLimit(ackLimitMs)}): ack latency cannot be judged`,
      ...bounds,
    };
  return { cls: "cancelled", ...bounds };
}

/**
 * Aggregates a whole session. `expected` (default: the session plan's navigation count) must be a positive integer, and the records must
 * cover exactly navigations 1..expected, each once: a missing, duplicate, out-of-range or non-integer navigation id is NOT_VERIFIED, so 99
 * distinct observations can never stand in for 100. A short or aborted session is NOT_VERIFIED too.
 * Returns { verdict, reasons, counts, label, parametersRatified: false }.
 */
export function summariseCancel(session, params = {}) {
  const ackLimitMs = params.ackLimitMs ?? CANCEL_PARAMS.ackLimitMs;
  const releaseLimitMs = params.releaseLimitMs ?? session?.plan?.releaseLimitMs ?? PARAMS.releaseLimitMs;
  // No fallback to a default count: a missing or null planned count must not let any number of records pass.
  const expected = params.expected ?? session?.plan?.navigations;
  const navs = Array.isArray(session?.navs) ? session.navs : [];
  const counts = {
    expected,
    navigations: navs.length,
    missing: 0,
    duplicate: 0,
    outOfRange: 0,
    invalidTiming: 0,
    releaseStraddling: 0,
    cancelled: 0,
    completedBeforeCancel: 0,
    ackTimeout: 0,
    ackLate: 0,
    endedNotCancelled: 0,
    notReleased: 0,
    releasedLate: 0,
    unobserved: 0,
    maxAckLatencyMs: null,
  };
  const violations = [];
  const gaps = [];
  if (!validLimit(ackLimitMs)) gaps.push(`invalid ack limit (${describeLimit(ackLimitMs)})`);
  if (!validLimit(releaseLimitMs)) gaps.push(`invalid release limit (${describeLimit(releaseLimitMs)})`);
  let observedMax = null;
  let upperMax = null;
  const plannedOk = Number.isInteger(expected) && expected >= 1;
  if (!plannedOk) gaps.push(`invalid planned navigation count ${describe(expected)}`);
  // Out-of-range ids are excluded and reported. Every other record is classified and grouped by navigation id, and each id is counted once, by
  // its worst record (violation over gap over cancelled; the earliest wins a tie). A repeated id is still a gap of its own (exact-once
  // coverage), but it can neither hide a measured violation nor be counted twice, and the verdict does not depend on the order of the records.
  const rank = { violation: 2, gap: 1, cancelled: 0 };
  const byId = new Map();
  for (const n of navs) {
    const id = n?.nav;
    if (!plannedOk || !Number.isInteger(id) || id < 1 || id > expected) {
      counts.outOfRange += 1;
      gaps.push(`navigation id ${describe(id)} is not an integer in 1..${describe(expected)}`);
      continue;
    }
    const r = classifyNav(n, { ackLimitMs, releaseLimitMs });
    const prior = byId.get(id);
    if (prior === undefined) byId.set(id, { n, r });
    else {
      counts.duplicate += 1;
      gaps.push(`navigation ${id} appears more than once`);
      if (rank[r.cls] > rank[prior.r.cls]) byId.set(id, { n, r });
    }
  }
  const seen = new Set(byId.keys());
  for (const [id, { n, r }] of byId) {
    const lat = n?.cancel?.ackLatencyMs;
    if (typeof lat === "number" && Number.isFinite(lat) && lat >= 0)
      counts.maxAckLatencyMs = counts.maxAckLatencyMs === null ? lat : Math.max(counts.maxAckLatencyMs, lat);
    if (typeof r.lowerMs === "number") {
      observedMax = observedMax === null ? r.lowerMs : Math.max(observedMax, r.lowerMs);
      upperMax = upperMax === null ? r.upperMs : Math.max(upperMax, r.upperMs);
    }
    if (r.cls === "cancelled") counts.cancelled += 1;
    else if (r.cls === "violation") {
      violations.push(`nav ${id}: ${r.why}`);
      if (n?.cancel?.outcome === "ack-timeout") counts.ackTimeout += 1;
      else if (r.late) counts.ackLate += 1;
      else if (r.notReleased) counts.notReleased += 1;
      else if (r.lateRelease) counts.releasedLate += 1;
      else counts.endedNotCancelled += 1;
    } else {
      gaps.push(`nav ${id}: ${r.why}`);
      if (r.completedFirst) counts.completedBeforeCancel += 1;
      else if (r.invalid) counts.invalidTiming += 1;
      else if (r.straddle) counts.releaseStraddling += 1;
      else counts.unobserved += 1;
    }
  }
  if (plannedOk) {
    counts.missing = expected - seen.size;
    if (counts.missing > 0) gaps.push(`${counts.missing} of ${expected} planned navigations have no valid record`);
  }
  if (session?.outcome !== "complete") gaps.push(`session outcome ${describe(session?.outcome)}, not complete`);
  // productPathLib puts an error on the session only when it did not finish cleanly: an interrupted snapshot is outcome "aborted" with
  // "session in progress or interrupted", a thrown failure is outcome "error". A session that claims "complete" and also carries an error
  // contradicts itself. (Any other outcome already has its own gap above, so the reasons of those sessions are unchanged.)
  else if (errorPresent(session.error))
    gaps.push(`session error ${describe(session.error)} contradicts a session that reports outcome complete`);
  // LifecycleTracker attributes every offscreen-document target to exactly one navigation and the runner records the tracker's total as
  // offscreenDocumentsSeen, so the total can never be below the number of distinct navigations whose record shows an observed document
  // (several documents for one navigation are fine, hence only a lower bound). A missing field (legacy and sparse sessions) is not judged;
  // a present value that is not a non-negative integer, or is below that bound, is contradictory evidence.
  // productPathLib gives navigation i the deterministic identity navIdentity(i) (a commit sha that exists nowhere else) and writes it into
  // the record, so in a session the runner wrote every valid record must carry exactly the sha of its own id. A record copied under another
  // id, a swapped or duplicated sha, or a missing or malformed one is contradictory evidence about WHICH navigation was measured. Only a
  // session the runner wrote (kind "product-path-session") is judged; hand-built analyzer inputs carry no such identity.
  if (session?.kind === "product-path-session") {
    for (const id of [...byId.keys()].sort((a, b) => a - b)) {
      const { n } = byId.get(id);
      const want = navIdentity(id).sha;
      if (n?.sha !== want)
        gaps.push(
          `navigation ${id} carries sha ${describe(n?.sha)}, not the deterministic identity of navigation ${id} (${want}); the record may belong to another navigation`,
        );
    }
  }
  // productPathLib runs the navigations one after another on one clock: it awaits a navigation's terminal poll and its post samples before
  // the next navigation starts, so a navigation's terminal observation can never be later than a LATER navigation's cancel send. Rows are
  // taken in navigation-id order (never record order), each compared with the latest terminal observation of every earlier id; equality is
  // allowed (no minimum delay is assumed), and a row without a finite send or terminal time is skipped here (it has its own gap). Only a
  // session the runner wrote (kind "product-path-session") is judged: hand-built analyzer inputs often reuse one set of times for every
  // navigation and say nothing about the harness clock.
  if (session?.kind === "product-path-session") {
    const finite = (x) => typeof x === "number" && Number.isFinite(x);
    let latest = null;
    for (const id of [...byId.keys()].sort((a, b) => a - b)) {
      const { n } = byId.get(id);
      const sent = n?.cancel?.sentMs;
      const term = n?.terminal?.tMs;
      if (latest !== null && finite(sent) && sent < latest.tMs)
        gaps.push(
          `navigation ${id} cancel was sent at ${sent} ms, before navigation ${latest.id} was last observed terminal at ${latest.tMs} ms, but the harness runs navigations one after another`,
        );
      if (finite(term) && (latest === null || term > latest.tMs)) latest = { id, tMs: term };
    }
  }
  if (session?.offscreenDocumentsSeen !== undefined) {
    const seenDocs = session.offscreenDocumentsSeen;
    let observed = 0;
    let releasedNavs = 0;
    for (const { n } of byId.values()) {
      if (typeof n?.offscreen?.createdMs === "number" && Number.isFinite(n.offscreen.createdMs)) {
        observed += 1;
        if (n.offscreen.released === true) releasedNavs += 1;
      }
    }
    if (!Number.isInteger(seenDocs) || seenDocs < 0)
      gaps.push(`offscreenDocumentsSeen ${describe(seenDocs)} is not a non-negative integer`);
    else if (seenDocs < observed)
      gaps.push(
        `offscreenDocumentsSeen ${seenDocs} is below the ${observed} navigations that each record an observed offscreen document (every document belongs to exactly one navigation)`,
      );
    // The runner records offscreenAliveAtEnd (documents never destroyed) right after the navigation records are derived, and a destruction
    // is never undone, so the documents destroyed at that point (seen minus alive) can only be at least the documents of the navigations
    // recorded as released (a released navigation has every one of its documents destroyed). Extra or unassigned documents only raise the
    // total, so this too is a lower bound. Judged only when both counts are present and the total is itself valid.
    const alive = session.offscreenAliveAtEnd;
    if (alive !== undefined) {
      if (!Number.isInteger(alive) || alive < 0)
        gaps.push(`offscreenAliveAtEnd ${describe(alive)} is not a non-negative integer`);
      else if (Number.isInteger(seenDocs) && seenDocs >= observed && seenDocs - alive < releasedNavs)
        gaps.push(
          `offscreenDocumentsSeen ${seenDocs} with ${alive} still alive leaves ${seenDocs - alive} destroyed documents, below the ${releasedNavs} navigations recorded as released (a released navigation has all of its documents destroyed)`,
        );
    }
  }
  if (session?.provenance?.cancel !== true) gaps.push("not a cancel-arm session (provenance.cancel is not true)");
  else {
    // productPathLib refuses cancel together with control or extensionIdle and sends no index request in those modes, so a record that
    // claims both is contradictory evidence. The lib records each mode flag as `=== true`, so only an exact true counts here.
    const modes = ["control", "extensionIdle"].filter((k) => session.provenance[k] === true);
    if (modes.length > 0)
      gaps.push(
        `contradictory mode provenance: cancel is true together with ${modes.join(" and ")} (the harness refuses that combination and sends no index request in those modes)`,
      );
  }
  const verdict = violations.length > 0 ? "FAIL" : gaps.length > 0 ? "NOT_VERIFIED" : "PASS";
  const cap = (xs) => (xs.length > 10 ? [...xs.slice(0, 10), `... and ${xs.length - 10} more`] : xs);
  return {
    verdict,
    reasons: cap([...violations, ...gaps]),
    counts,
    label: CANCEL_LABEL,
    parametersRatified: false,
    limits: { ackLimitMs, releaseLimitMs },
    // Two different things, kept apart: the poll-relative time the harness observed, and the conservative bound that can prove the limit.
    release: {
      observedPollRelativeMaxMs: observedMax,
      provenUpperBoundMaxMs: upperMax,
      limitMs: releaseLimitMs,
      note: "observed = destroyed minus the first terminal observation (a lower bound); proven = destroyed minus the cancel send time (an upper bound); only the upper bound proves the limit",
    },
  };
}
