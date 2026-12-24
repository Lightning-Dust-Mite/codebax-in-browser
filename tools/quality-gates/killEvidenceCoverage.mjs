// CIB-42 kill/cancel/release evidence coverage (offline, pure): which acceptance criterion each KNOWN producer record can support.
// It reads nothing and runs nothing; callers pass already-parsed result objects. It fails closed: a record that is absent is NOT_RUN, a
// record that is malformed, incomplete, inconsistent or not linked to its run is NOT_VERIFIED, an explicit failure in a record stays FAIL,
// and a criterion with no producer can never be PASS. A summary verdict alone is never enough: the per-phase cases, the kill signal, the
// per-case assertions, the limits and the 100-navigation coverage are re-checked from the records themselves.
//
// Producers (verified in the code, 2026-12-24):
//   put-phase-browser-kill        tools/chrome-e2e/recoveryKillRun.mjs ("cbx-recovery-kill-run/1"): for each of the six put phases ONE Chrome,
//                                 SIGKILL of that Chrome, relaunch, eight recovery assertions. Store level only; its `goals` mark the rest NOT_RUN.
//   service-worker-terminate      no producer. productPathRun.mjs recycleWorker stops the worker between navigations to reset a rate budget,
//   offscreen-close               swallows both the stop and the wait errors and records no after-state; it is not a phase-boundary kill.
//   kill-at-analyzer-boundaries   no producer (downloading, extracting, analyzing are not reachable at store level).
//   cancel-ack-250ms-fixed-delay  `productPathRun.mjs --cancel` session plus its productPathCancel summary (.cancel.json). The cancel is sent
//                                 CANCEL_PARAMS.delayMs after each job starts: ONE point, not each analysis boundary.
//   cancel-ack-250ms              acceptance 4 "at each boundary": needs a boundary-specific cancel producer; none exists, so it is at best NOT_VERIFIED.
//   release-30s-and-no-growth     the same session and cancel summary plus the growth report (.growth.json). Growth parameters are proposed,
//                                 not ratified (`parametersRatified: false` in every report today) and no trusted input records an owner decision, so
//                                 this criterion is never PASS (a report's own parametersRatified field is not authority); only FAIL or NOT_VERIFIED.
//   quota-exceeded-eviction       storeQuotaRun.mjs results (a separate producer from the kill harness).
// A pinned runner or a green hosted CI run is not a producer record: only the parsed result of a real run counts.

import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

// Producer constants, copied (a tool must not import another tool's internals, see tool-boundaries.mjs). Tripwire tests read the producer
// sources as text and fail if any of these drifts.
export const PUT_PHASES = Object.freeze([
  "planned",
  "evicted",
  "tx1-writing",
  "tx1-committed",
  "tx2-publishing",
  "published",
]);
export const expectedAfterKill = (phase) => (phase === "published" ? "complete" : "absent");
/** productPathLib.navIdentity(i).sha: the deterministic commit sha of navigation i. */
export const navSha = (i) => createHash("sha256").update(`cbx-product-path-nav-${i}`).digest("hex").slice(0, 40);
const ZERO_COUNTS = [
  "missing",
  "duplicate",
  "outOfRange",
  "invalidTiming",
  "releaseStraddling",
  "completedBeforeCancel",
  "ackTimeout",
  "ackLate",
  "endedNotCancelled",
  "notReleased",
  "releasedLate",
  "unobserved",
];

export const STATUS = Object.freeze({ PASS: "PASS", FAIL: "FAIL", NOT_VERIFIED: "NOT_VERIFIED", NOT_RUN: "NOT_RUN" });

// The assertion ids recoveryKillRun.mjs pushes for every case (`kill-at-<phase>/<id>`). A tripwire test reads the runner source and
// fails if this list drifts from it.
export const REQUIRED_ASSERTIONS = Object.freeze([
  "no-corruption",
  "visibility",
  "baseline-intact",
  "store-usable",
  "rerun-publishes",
  "rerun-byte-identical",
  "exactly-one-snapshot",
  "accounting-matches-clean-run",
]);
export const KILL_SCHEMA = "cbx-recovery-kill-run/1";
export const KILL_SIGNAL = "SIGKILL";
export const REQUIRED_CYCLES = 100; // CIB-42 acceptance 3: 100 navigation cycles
export const ACK_LIMIT_MS = 250; // acceptance 4
export const RELEASE_LIMIT_MS = 30_000; // acceptance 3

export const NO_PRODUCER = Object.freeze([
  "service-worker-terminate",
  "offscreen-close",
  "kill-at-analyzer-boundaries",
]);
export const CRITERIA = Object.freeze([
  "put-phase-browser-kill",
  ...NO_PRODUCER,
  "cancel-ack-250ms-fixed-delay",
  "cancel-ack-250ms",
  "release-30s-and-no-growth",
  "quota-exceeded-eviction",
]);
// Acceptance 1 and 5 of CIB-42 (kill at every phase, real-browser verified) need all four of these together.
export const AC1_PARTS = Object.freeze(["put-phase-browser-kill", ...NO_PRODUCER]);

/** A bounded, never-throwing description of any value (an object with a non-function toString, a hostile getter or a symbol is still safe). */
const show = (x) => {
  try {
    if (typeof x === "string") return JSON.stringify(x.length > 60 ? `${x.slice(0, 60)}...` : x);
    if (typeof x === "object" && x !== null) return Array.isArray(x) ? "[array]" : "[object]";
    if (typeof x === "function") return "[function]";
    if (typeof x === "bigint") return `${x}n`;
    return `${x}`;
  } catch {
    return "[unprintable]";
  }
};
const notRun = (reason) => ({ status: STATUS.NOT_RUN, reason });
const unverified = (reason) => ({ status: STATUS.NOT_VERIFIED, reason });
const failed = (reason) => ({ status: STATUS.FAIL, reason });
const isObj = (x) => typeof x === "object" && x !== null && !Array.isArray(x);
const finite = (x) => typeof x === "number" && Number.isFinite(x);

function safeGet(o, k) {
  try {
    return o[k];
  } catch {
    return undefined;
  }
}
const arr = (o, k) => {
  const v = safeGet(o, k);
  return Array.isArray(v) ? v : undefined;
};
const join = (problems) =>
  problems.slice(0, 4).join("; ") + (problems.length > 4 ? `; and ${problems.length - 4} more` : "");

// ---- put-phase kill (recoveryKillRun) ----------------------------------------------------------------------------------------------
function putPhase(kill) {
  if (kill === undefined || kill === null) return notRun("no recoveryKillRun result supplied");
  if (!isObj(kill)) return unverified("recoveryKillRun result is not an object");
  const cases = arr(kill, "cases");
  const assertions = arr(kill, "assertions");
  // an explicit failure is never hidden by a missing or inconsistent structure
  if (safeGet(kill, "verdict") === "FAIL") return failed("the kill run reports verdict FAIL");
  const badAssertions = (assertions ?? []).filter((a) => isObj(a) && safeGet(a, "status") === "FAIL");
  if (badAssertions.length > 0)
    return failed(
      `assertion(s) failed in the kill run: ${badAssertions
        .map((a) => show(safeGet(a, "id")))
        .slice(0, 4)
        .join(", ")}`,
    );
  const problems = [];
  if (safeGet(kill, "schema") !== KILL_SCHEMA) problems.push(`schema is not ${KILL_SCHEMA}`);
  const pv = safeGet(kill, "phaseVerdicts");
  if (!isObj(pv) || !isDeepStrictEqual(Object.keys(pv).sort(), [...PUT_PHASES].sort()))
    problems.push(`phaseVerdicts does not cover exactly the real phases (${PUT_PHASES.join(", ")})`);
  else for (const p of PUT_PHASES) if (pv[p] !== "PASS") problems.push(`phase ${p} is ${show(pv[p])}`);
  if (safeGet(kill, "verdict") !== "PASS") problems.push(`verdict ${show(safeGet(kill, "verdict"))} is not PASS`);
  if (safeGet(kill, "outcome") !== "complete")
    problems.push(`outcome ${show(safeGet(kill, "outcome"))} is not complete`);
  if (safeGet(kill, "casesNotRun") !== 0) problems.push("casesNotRun is not 0");
  if (safeGet(kill, "casesErrored") !== 0) problems.push("casesErrored is not 0");
  if (!isDeepStrictEqual(safeGet(kill, "phasesNotSelected"), []))
    problems.push("phasesNotSelected is not an empty list");
  if (cases === undefined) problems.push("no cases list");
  else if (cases.length !== PUT_PHASES.length) problems.push(`${cases.length} cases for ${PUT_PHASES.length} phases`);
  if (assertions === undefined) problems.push("no assertions list");
  for (const phase of PUT_PHASES) {
    const caseId = `kill-at-${phase}`;
    const mine = (cases ?? []).filter((c) => isObj(c) && safeGet(c, "phase") === phase);
    if (mine.length !== 1) {
      problems.push(`phase ${phase}: ${mine.length} cases (exactly 1 required)`);
      continue;
    }
    const c = mine[0];
    if (safeGet(c, "id") !== caseId) problems.push(`phase ${phase}: case id is not ${caseId}`);
    if (safeGet(c, "kind") !== "browser-kill") problems.push(`phase ${phase}: case kind is not browser-kill`);
    if (safeGet(c, "status") !== "RAN")
      problems.push(`phase ${phase}: case status ${show(safeGet(c, "status"))} is not RAN`);
    if (safeGet(c, "expected") !== expectedAfterKill(phase))
      problems.push(`phase ${phase}: expected state is not ${expectedAfterKill(phase)}`);
    if (safeGet(c, "killSignal") !== KILL_SIGNAL)
      problems.push(`phase ${phase}: kill signal ${show(safeGet(c, "killSignal"))} is not ${KILL_SIGNAL}`);
    const pid = safeGet(c, "chromePid");
    if (!Number.isInteger(pid) || pid < 1) problems.push(`phase ${phase}: no valid chromePid`);
    for (const id of REQUIRED_ASSERTIONS) {
      const found = (assertions ?? []).filter((a) => isObj(a) && safeGet(a, "id") === `${caseId}/${id}`);
      if (found.length !== 1)
        problems.push(`phase ${phase}: assertion ${id} appears ${found.length} times (exactly 1 required)`);
      else {
        if (safeGet(found[0], "status") !== "PASS")
          problems.push(`phase ${phase}: assertion ${id} is ${show(safeGet(found[0], "status"))}`);
        if (safeGet(found[0], "case") !== caseId)
          problems.push(`phase ${phase}: assertion ${id} belongs to another case`);
      }
    }
  }
  if (problems.length > 0) return unverified(join(problems));
  return {
    status: STATUS.PASS,
    reason:
      "all six put phases killed with SIGKILL, relaunched and recovered, each with its eight assertions PASS (store level, one Chrome per phase)",
  };
}

// ---- cancel / release / growth (productPathRun --cancel) ---------------------------------------------------------------------------
// Producer rules mirrored from productPathCancel.mjs classifyNav (a tripwire checks the markers): a navigation is a proven cancellation
// only when it was acked, within the declared ack limit, ended `cancelled`, carries no contradicting index reply, error or earliestMs, and
// its release timings are coherent and proven within the release limit. A negative releaseMs is legitimate (the document was destroyed
// before the 500 ms poll first saw the terminal status), so it is not a problem on its own.
const TERMINAL_OTHER = new Set(["complete", "partial", "failed"]);
const hasValue = (x) => x !== undefined && x !== null;

/** { cls: "ok" | "violation" | "gap", why, ack?, upper? } for one navigation record, against the declared limits. */
function navVerdict(n, ackLimit, relLimit) {
  const c = safeGet(n, "cancel");
  const t = safeGet(n, "terminal");
  const o = safeGet(n, "offscreen");
  if (!isObj(c)) return { cls: "gap", why: "no cancel record" };
  const outcome = safeGet(c, "outcome");
  if (outcome === "ack-timeout")
    return { cls: "violation", why: "ack-timeout: the product did not acknowledge the cancel" };
  if (outcome === "not-running") return { cls: "gap", why: "not-running: no cancellation was exercised" };
  if (outcome !== "acked") return { cls: "gap", why: `cancel outcome ${show(outcome)} is not acked` };
  const ack = safeGet(c, "ackLatencyMs");
  const ackBad = !finite(ack) || ack < 0;
  const phase = isObj(t) ? (safeGet(t, "phase") ?? null) : null;
  if (!ackBad && ack > ackLimit) return { cls: "violation", why: `ack took ${ack} ms, above ${ackLimit} ms` };
  if (TERMINAL_OTHER.has(phase)) return { cls: "violation", why: `acked but the job ended ${phase}, not cancelled` };
  if (ackBad) return { cls: "gap", why: `unusable ack latency ${show(ack)}` };
  if (phase !== "cancelled") return { cls: "gap", why: `terminal phase ${show(phase)} is not cancelled` };
  const ir = safeGet(n, "indexReply");
  if (hasValue(ir) && (!isObj(ir) || (hasValue(safeGet(ir, "status")) && safeGet(ir, "status") !== "started")))
    return { cls: "gap", why: "the index reply contradicts a started job" };
  const err = safeGet(n, "error");
  if (hasValue(err) && err !== "") return { cls: "gap", why: "the navigation record carries an error" };
  const seen = safeGet(t, "tMs");
  const earliest = safeGet(t, "earliestMs");
  if (earliest !== undefined && (!finite(earliest) || earliest < 0 || earliest > seen))
    return { cls: "gap", why: "terminal earliestMs is outside 0..tMs" };
  if (!isObj(o) || !hasValue(safeGet(o, "createdMs"))) return { cls: "gap", why: "no offscreen document observed" };
  const released = safeGet(o, "released");
  if (released === false) {
    const clean =
      finite(safeGet(o, "createdMs")) &&
      safeGet(o, "createdMs") >= 0 &&
      !hasValue(safeGet(o, "destroyedMs")) &&
      !hasValue(safeGet(o, "releaseMs")) &&
      !hasValue(safeGet(o, "lifetimeMs"));
    return clean
      ? { cls: "violation", why: "the offscreen document was created and never seen released" }
      : { cls: "gap", why: "inconsistent never-released evidence" };
  }
  if (released !== true) return { cls: "gap", why: "the released flag is not a boolean" };
  const sent = safeGet(c, "sentMs");
  const created = safeGet(o, "createdMs");
  const destroyed = safeGet(o, "destroyedMs");
  const lifetime = safeGet(o, "lifetimeMs");
  const lifetimeBad =
    hasValue(lifetime) &&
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
    seen < sent + ack - 0.001 ||
    created < 0 ||
    created > destroyed ||
    lifetimeBad
  )
    return {
      cls: "gap",
      why: "the release timings are not coherent (sent, acked, terminal observed, created, destroyed, lifetime)",
    };
  const releaseMs = safeGet(o, "releaseMs");
  if (!finite(releaseMs) || Math.abs(releaseMs - (destroyed - seen)) > 1)
    return { cls: "gap", why: "releaseMs does not match destroyed minus the terminal observation" };
  if (destroyed - seen > relLimit)
    return {
      cls: "violation",
      why: `offscreen released at least ${destroyed - seen} ms after the terminal status, above ${relLimit} ms`,
    };
  if (destroyed - sent > relLimit)
    return { cls: "gap", why: `release straddles the ${relLimit} ms limit (not proven within it)` };
  return { cls: "ok", ack, upper: destroyed - sent, lower: destroyed - seen };
}

// Mirrors the session-wide checks of productPathCancel's summariseCancel (every one is a gap there, so NOT_VERIFIED here): the harness runs
// navigations one after another on one clock, and the runner's offscreen document totals bound the per-navigation records.
function sessionWideProblems(session, rows) {
  const problems = [];
  const byId = [...rows].sort((a, b) => a.nav - b.nav);
  let latest = null;
  for (const n of byId) {
    const sent = safeGet(safeGet(n, "cancel"), "sentMs");
    const term = safeGet(safeGet(n, "terminal"), "tMs");
    if (latest !== null && finite(sent) && sent < latest.tMs)
      problems.push(
        `navigation ${show(n.nav)} cancel was sent at ${sent} ms, before navigation ${show(latest.id)} was last observed terminal at ${latest.tMs} ms (the harness runs navigations one after another)`,
      );
    if (finite(term) && (latest === null || term > latest.tMs)) latest = { id: n.nav, tMs: term };
  }
  const seenDocs = safeGet(session, "offscreenDocumentsSeen");
  if (seenDocs !== undefined) {
    let observed = 0;
    let releasedNavs = 0;
    for (const n of rows) {
      const created = safeGet(safeGet(n, "offscreen"), "createdMs");
      if (finite(created)) {
        observed += 1;
        if (safeGet(safeGet(n, "offscreen"), "released") === true) releasedNavs += 1;
      }
    }
    if (!Number.isInteger(seenDocs) || seenDocs < 0)
      problems.push(`offscreenDocumentsSeen ${show(seenDocs)} is not a non-negative integer`);
    else if (seenDocs < observed)
      problems.push(
        `offscreenDocumentsSeen ${seenDocs} is below the ${observed} navigations that each record an observed offscreen document`,
      );
    const alive = safeGet(session, "offscreenAliveAtEnd");
    if (alive !== undefined) {
      if (!Number.isInteger(alive) || alive < 0)
        problems.push(`offscreenAliveAtEnd ${show(alive)} is not a non-negative integer`);
      else if (Number.isInteger(seenDocs) && seenDocs >= observed && seenDocs - alive < releasedNavs)
        problems.push(
          `offscreenDocumentsSeen ${seenDocs} with ${alive} still alive leaves fewer destroyed documents than the ${releasedNavs} navigations recorded as released`,
        );
    }
  }
  return problems;
}

// The cancel summary (.cancel.json) has no run id of its own, so it is linked to the session by re-deriving its key numbers from the raw
// per-navigation records: the maximum ack latency, the maximum release upper bound (destroyed minus cancel sent) and the counts.
function cancelEvidence(session, cancel) {
  if ((session === undefined || session === null) && (cancel === undefined || cancel === null))
    return notRun("no session or cancel record supplied");
  if (isObj(cancel) && safeGet(cancel, "verdict") === "FAIL") return failed("the cancel summary reports verdict FAIL");
  if (cancel !== undefined && cancel !== null && !isObj(cancel)) return unverified("cancel summary is not an object");
  if (session !== undefined && session !== null && !isObj(session))
    return unverified("session record is not an object");
  if (!isObj(session))
    return unverified(
      "session record missing: a cancel summary alone cannot establish run identity, limits or 100-navigation coverage",
    );
  const problems = [];
  const navs = arr(session, "navs");
  const rows = (navs ?? []).filter(isObj);
  const plan = safeGet(session, "plan");
  const planLimit = isObj(plan) ? plan.releaseLimitMs : undefined;
  const lim = isObj(cancel) ? safeGet(cancel, "limits") : undefined;
  const declAck = isObj(lim) ? lim.ackLimitMs : undefined;
  const declRel = isObj(lim) ? lim.releaseLimitMs : undefined;
  // the limits every raw row is judged against: the stricter of the acceptance bound and anything the session or the summary declares
  const ackLimit = finite(declAck) && declAck > 0 ? Math.min(declAck, ACK_LIMIT_MS) : ACK_LIMIT_MS;
  const relLimit = Math.min(
    RELEASE_LIMIT_MS,
    finite(planLimit) && planLimit > 0 ? planLimit : RELEASE_LIMIT_MS,
    finite(declRel) && declRel > 0 ? declRel : RELEASE_LIMIT_MS,
  );
  const verdicts = rows.map((n) => ({ n, v: navVerdict(n, ackLimit, relLimit) }));
  const violations = verdicts.filter((x) => x.v.cls === "violation");
  if (violations.length > 0)
    return failed(
      `${violations.length} navigation(s) measured a violation (first: navigation ${show(safeGet(violations[0].n, "nav"))}: ${violations[0].v.why})`,
    );
  if (!isObj(cancel)) problems.push("cancel summary missing");
  const invalid = sessionProblems(session);
  if (invalid.length > 0)
    problems.push(
      `the session fails the producer's validateSession (${invalid.length} problem(s), first: ${invalid[0]})`,
    );
  const prov = safeGet(session, "provenance");
  if (!isObj(prov) || prov.cancel !== true)
    problems.push("session is not a cancel arm (provenance.cancel is not true)");
  else if (prov.control === true || prov.extensionIdle === true)
    problems.push("session is a control or extension-idle arm");
  if (safeGet(session, "outcome") !== "complete")
    problems.push(`session outcome ${show(safeGet(session, "outcome"))} is not complete`);
  const err = safeGet(session, "error");
  if (err !== undefined && err !== null && err !== "") problems.push("session carries an error");
  if (!isObj(plan) || plan.navigations !== REQUIRED_CYCLES)
    problems.push(`planned navigations is not ${REQUIRED_CYCLES}`);
  const ids = new Set(rows.map((n) => safeGet(n, "nav")));
  const coverage =
    navs !== undefined &&
    navs.length === REQUIRED_CYCLES &&
    rows.length === REQUIRED_CYCLES &&
    ids.size === REQUIRED_CYCLES &&
    [...ids].every((i) => Number.isInteger(i) && i >= 1 && i <= REQUIRED_CYCLES);
  if (!coverage) problems.push(`the session does not hold exactly navigations 1..${REQUIRED_CYCLES} once each`);
  else {
    const wrongSha = rows.filter((n) => safeGet(n, "sha") !== navSha(safeGet(n, "nav")));
    if (wrongSha.length > 0)
      problems.push(`${wrongSha.length} navigation(s) carry a sha that is not their deterministic identity`);
  }
  if (coverage) problems.push(...sessionWideProblems(session, rows));
  const gaps = verdicts.filter((x) => x.v.cls === "gap");
  if (gaps.length > 0)
    problems.push(
      `${gaps.length} navigation(s) are not a proven cancellation (first: navigation ${show(safeGet(gaps[0].n, "nav"))}: ${gaps[0].v.why})`,
    );
  if (!(finite(planLimit) && planLimit > 0 && planLimit <= RELEASE_LIMIT_MS))
    problems.push(`session release limit ${show(planLimit)} is not within 0..${RELEASE_LIMIT_MS} ms`);
  if (isObj(cancel)) {
    if (safeGet(cancel, "verdict") !== "PASS")
      problems.push(`cancel verdict ${show(safeGet(cancel, "verdict"))} is not PASS`);
    // the producer's PASS has no violations and no gaps, so its reasons list is empty
    const reasons = safeGet(cancel, "reasons");
    if (!Array.isArray(reasons) || reasons.length !== 0)
      problems.push("the cancel summary carries reasons, which a producer PASS never has");
    if (!(finite(declAck) && declAck > 0 && declAck <= ACK_LIMIT_MS))
      problems.push(`ack limit ${show(declAck)} is not within 0..${ACK_LIMIT_MS} ms`);
    if (!(finite(declRel) && declRel > 0 && declRel <= RELEASE_LIMIT_MS))
      problems.push(`release limit ${show(declRel)} is not within 0..${RELEASE_LIMIT_MS} ms`);
    else if (declRel !== planLimit) problems.push("the cancel summary's release limit differs from the session plan");
    const c = safeGet(cancel, "counts");
    if (!isObj(c)) problems.push("cancel summary has no counts");
    else {
      for (const k of ["expected", "navigations", "cancelled"])
        if (c[k] !== REQUIRED_CYCLES) problems.push(`counts.${k} is ${show(c[k])}, not ${REQUIRED_CYCLES}`);
      for (const k of ZERO_COUNTS) if (c[k] !== 0) problems.push(`counts.${k} is ${show(c[k])}, not 0`);
      if (coverage && gaps.length === 0) {
        const maxAck = Math.max(...verdicts.map((x) => x.v.ack));
        if (c.maxAckLatencyMs !== maxAck)
          problems.push("counts.maxAckLatencyMs does not match the session (a different run, or edited)");
      }
    }
    const rel = safeGet(cancel, "release");
    if (isObj(rel) && rel.limitMs !== planLimit)
      problems.push("the cancel summary's release.limitMs differs from the session plan");
    if (!isObj(rel) || !finite(rel.provenUpperBoundMaxMs))
      problems.push("cancel summary has no proven release upper bound");
    else if (coverage && gaps.length === 0) {
      const lower = Math.max(...verdicts.map((x) => x.v.lower));
      if (rel.observedPollRelativeMaxMs !== lower)
        problems.push("release.observedPollRelativeMaxMs does not match the session (a different run, or edited)");
      const upper = Math.max(...verdicts.map((x) => x.v.upper));
      if (rel.provenUpperBoundMaxMs !== upper)
        problems.push("release.provenUpperBoundMaxMs does not match the session (a different run, or edited)");
      if (rel.provenUpperBoundMaxMs > RELEASE_LIMIT_MS)
        problems.push(`proven release upper bound ${rel.provenUpperBoundMaxMs} ms exceeds ${RELEASE_LIMIT_MS} ms`);
    }
  }
  if (problems.length > 0) return unverified(join(problems));
  return {
    status: STATUS.PASS,
    reason:
      "100 of 100 navigations proven cancelled (ack, state, timings and release re-derived from the session), summary matches the session",
  };
}

// ---- growth (analyze-session.js): linked to the session by re-deriving its series from the session's own samples ------------------
const SERIES_OFFSET = { "ext@post_+0s": 0, "ext@post_+30s": 30 };
const SERIES_SAMPLE = { "ext@pre": "pre", "tree@pre": "pre", "ext@post_+0s": "post_+0s", "ext@post_+30s": "post_+30s" };
// Mirrors bench/src/schema.ts sampleProblems: a sample the analyzer's own validator would refuse is never a measured point.
const validProc = (q) =>
  isObj(q) &&
  finite(safeGet(q, "pid")) &&
  typeof safeGet(q, "kind") === "string" &&
  ((q.status === "ok" && finite(q.mb)) ||
    q.status === "exited" ||
    (q.status === "failed" && typeof q.reason === "string"));
function sampleSound(smp) {
  if (
    !isObj(smp) ||
    typeof safeGet(smp, "name") !== "string" ||
    !finite(safeGet(smp, "cycle")) ||
    !finite(safeGet(smp, "tStartMs")) ||
    !finite(safeGet(smp, "durMs")) ||
    !finite(safeGet(smp, "mb"))
  )
    return false;
  const procs = arr(smp, "procs");
  if (!procs?.every(validProc)) return false;
  const count = (status) => procs.filter((q) => q.status === status).length;
  if (smp.failedCount !== count("failed") || smp.exitedCount !== count("exited") || smp.okCount !== count("ok"))
    return false;
  const sum = Math.round(procs.reduce((a, q) => a + (q.status === "ok" ? q.mb : 0), 0) * 10) / 10;
  if (Math.abs(sum - smp.mb) > 0.11) return false;
  return new Set(procs.map((q) => q.pid)).size === procs.length;
}
export const SESSION_SCHEMA = 1;
/** DEFAULT_PRIMARY of bench/src/session-growth.ts: the two series the acceptance verdict is judged on (a tripwire reads the source). */
export const DEFAULT_PRIMARY = Object.freeze(["tree@pre", "ext@post_+0s"]);
/**
 * Mirrors validateSession() of bench/src/session-growth.ts (which analyze-session runs before it analyses anything) for the session file
 * productPathRun writes. Returns the problems found; an empty list means the producer's own validator would accept the record. Every sample
 * is validated, not only the ones a series uses, and every navigation must carry its index reply.
 */
export function sessionProblems(session) {
  if (!isObj(session)) return ["session is not an object"];
  const errors = [];
  if (safeGet(session, "schemaVersion") !== SESSION_SCHEMA) errors.push(`schemaVersion is not ${SESSION_SCHEMA}`);
  if (safeGet(session, "kind") !== "product-path-session") errors.push("kind is not product-path-session");
  const outcome = safeGet(session, "outcome");
  if (outcome !== "complete" && outcome !== "aborted" && outcome !== "error") errors.push("unknown outcome");
  if (outcome !== "complete" && typeof safeGet(session, "error") !== "string")
    errors.push("an outcome other than complete has no error message");
  const plan = safeGet(session, "plan");
  if (!isObj(plan) || !finite(plan.navigations) || !Array.isArray(plan.offsetsS) || !finite(plan.releaseLimitMs))
    errors.push("plan malformed");
  if (!isObj(safeGet(session, "provenance"))) errors.push("provenance missing");
  if (!Array.isArray(safeGet(session, "perturbations"))) errors.push("perturbations is not an array");
  if (!Array.isArray(safeGet(session, "cleanupFailures"))) errors.push("cleanupFailures is not an array");
  const navs = arr(session, "navs");
  if (navs === undefined) errors.push("navs is not an array");
  else
    navs.forEach((n, i) => {
      if (
        !isObj(n) ||
        !finite(safeGet(n, "nav")) ||
        typeof safeGet(n, "sha") !== "string" ||
        !isObj(safeGet(n, "indexReply")) ||
        !isObj(safeGet(n, "offscreen"))
      )
        errors.push(`navs[${i}] malformed`);
    });
  const samples = arr(session, "samples");
  const maxNav = isObj(plan) && finite(plan.navigations) ? plan.navigations : undefined;
  if (samples === undefined) errors.push("samples is not an array");
  else
    samples.forEach((smp, i) => {
      if (!sampleSound(smp)) errors.push(`samples[${i}] is malformed or inconsistent`);
      else if (maxNav !== undefined && (smp.cycle < 0 || smp.cycle > maxNav))
        errors.push(`samples[${i}].cycle out of range`);
    });
  return errors;
}
// treePoint / extPoint of bench/src/session-growth.ts, on sound samples only; anything else is null (not measured, never 0).
const treeMb = (smp) => (sampleSound(smp) && smp.failedCount === 0 && smp.okCount > 0 ? smp.mb : null);
const extMb = (smp) => {
  if (!sampleSound(smp)) return null;
  const ext = smp.procs.filter((q) => q.kind.includes("+ext"));
  if (ext.some((q) => q.status === "failed")) return null;
  const ok = ext.filter((q) => q.status === "ok");
  if (ok.length === 0) return null;
  return Math.round(ok.reduce((sum, q) => sum + q.mb, 0) * 10) / 10;
};
function derivedSeries(session, name) {
  const want = SERIES_SAMPLE[name];
  const offsets = arr(safeGet(session, "plan"), "offsetsS");
  // the analyzer builds its post-release samples only from plan.offsetsS (a Map keyed by the numeric offset) and reads at(0, n): a plan
  // without the numeric offset cannot measure the series, whatever samples are present
  if (SERIES_OFFSET[name] !== undefined && !(offsets ?? []).some((o) => o === SERIES_OFFSET[name]))
    return Array.from({ length: REQUIRED_CYCLES }, (_, i) => ({ nav: i + 1, mb: null }));
  const by = new Map();
  for (const smp of arr(session, "samples") ?? [])
    if (isObj(smp) && safeGet(smp, "name") === want && finite(safeGet(smp, "cycle")) && smp.cycle >= 1)
      by.set(smp.cycle, smp);
  const pick = name === "tree@pre" ? treeMb : extMb;
  return Array.from({ length: REQUIRED_CYCLES }, (_, i) => ({ nav: i + 1, mb: pick(by.get(i + 1)) }));
}
// bench/src/chunked.ts GROWTH (proposed parameters; a tripwire reads the source) and judgeSeries() of session-growth.ts.
export const GROWTH_PARAMS = Object.freeze({ netBoundMb: 10, maxIncreasingRun: 10, block: 10 });
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
/** The judgement the analyzer would give a complete, fully measured series; null when a point is not measured. */
export function judgeGrowthSeries(series, params = GROWTH_PARAMS) {
  if (!Array.isArray(series) || series.length !== REQUIRED_CYCLES || series.some((pt) => !isObj(pt) || !finite(pt.mb)))
    return null;
  let longest = 0;
  let run = 1;
  let prev = null;
  for (const pt of series) {
    run = prev !== null && pt.mb > prev ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = pt.mb;
  }
  const vals = series.map((pt) => pt.mb);
  const net = mean(vals.slice(-params.block)) - mean(vals.slice(0, params.block));
  const fail = [];
  if (net > params.netBoundMb) fail.push("net growth exceeds the bound");
  if (longest >= params.maxIncreasingRun) fail.push("strictly increasing run reaches the bound");
  return {
    measured: vals.length,
    netMb: net,
    longestIncreasingRun: longest,
    verdict: fail.length > 0 ? "FAIL" : "PASS",
  };
}
function derivedRelease(session) {
  const limit = safeGet(safeGet(session, "plan"), "releaseLimitMs");
  let within = 0;
  let late = 0;
  let not = 0;
  let observed = 0;
  const rows = arr(session, "navs") ?? [];
  for (const n of rows) {
    const o = safeGet(n, "offscreen");
    if (!isObj(o) || safeGet(o, "createdMs") === null || safeGet(o, "createdMs") === undefined) continue;
    observed += 1;
    if (!safeGet(o, "released") || !finite(safeGet(o, "releaseMs"))) not += 1;
    else if (o.releaseMs <= limit) within += 1;
    else late += 1;
  }
  return {
    navigations: rows.length,
    offscreenObserved: observed,
    releasedWithinLimit: within,
    releasedLate: late,
    notReleased: not,
    limitMs: limit,
  };
}

/**
 * Acceptance of the growth criterion needs an owner decision that binds the exact parameter values. No trusted input carries one: the
 * analyzer always emits parametersRatified false, and a body field of a report (true or otherwise) is data the producer or a test wrote,
 * never an authorization. So the criterion is never PASS here, whatever the report claims; only the evidence re-derivation below can fail it.
 */
export const GROWTH_AUTHORITY_REASON =
  "no trusted owner decision ratifies the growth parameters (the report's parametersRatified field is data, not authority, and the analyzer emits false): growth acceptance stays NOT_VERIFIED";

/** Every problem with the growth evidence itself (series, thresholds, release summary, perturbations), without the authority question. */
export function growthEvidenceProblems(session, growth) {
  return growthProblems(session, growth).problems;
}

function growthProblems(session, growth) {
  const problems = [];
  const failedSeries = [];
  if (safeGet(growth, "verdict") !== "PASS")
    problems.push(`growth verdict ${show(safeGet(growth, "verdict"))} is not PASS`);
  if (!isObj(session)) return { problems, failedSeries };
  if (!isDeepStrictEqual(safeGet(growth, "thresholds"), GROWTH_PARAMS))
    problems.push(
      "the growth report's thresholds are not the analyzer's proposed parameters (net bound, run length, block)",
    );
  if (safeGet(growth, "sessionOutcome") !== safeGet(session, "outcome"))
    problems.push("the growth report's session outcome does not match the session");
  if (!isDeepStrictEqual(safeGet(growth, "perturbations") ?? [], safeGet(session, "perturbations") ?? []))
    problems.push("the growth report's perturbations do not match the session (a different run)");
  const rel = safeGet(growth, "release");
  const want = derivedRelease(session);
  if (!isObj(rel)) problems.push("the growth report has no release summary");
  else
    for (const k of Object.keys(want))
      if (rel[k] !== want[k])
        problems.push(`growth release.${k} is ${show(rel[k])}, the session gives ${show(want[k])}`);
  const primary = arr(growth, "primarySeries");
  const judgements = safeGet(growth, "judgements");
  const namesOk =
    Array.isArray(primary) &&
    primary.length === DEFAULT_PRIMARY.length &&
    primary.every((x) => typeof x === "string") &&
    isDeepStrictEqual([...primary].sort(), [...DEFAULT_PRIMARY].sort());
  if (!namesOk) problems.push(`primarySeries is not exactly ${DEFAULT_PRIMARY.join(" and ")}, once each`);
  if (!isObj(judgements)) problems.push("the growth report has no judgements");
  // the acceptance verdict is judged on exactly the analyzer's default pair, each recomputed from the session, whatever the report lists
  else
    for (const nm of DEFAULT_PRIMARY) {
      // recompute first, from the session alone: a failing series is FAIL even when the report lists no judgement for it
      const exp = derivedSeries(session, nm);
      const derived = judgeGrowthSeries(exp);
      if (derived === null) {
        problems.push(`${nm}: the session's samples do not give a measured, sound point for every navigation`);
        continue;
      }
      if (derived.verdict === "FAIL") {
        failedSeries.push(nm);
        continue;
      }
      const j = safeGet(judgements, nm);
      if (!isObj(j)) {
        problems.push(`no judgement for ${nm}`);
        continue;
      }
      const got = arr(j, "series");
      if (!got || !isDeepStrictEqual(got, exp))
        problems.push(`${nm}: the growth series does not match the session's samples (a different run, or edited)`);
      if (j.verdict !== "PASS") problems.push(`${nm} verdict ${show(j.verdict)} is not PASS`);
      if (!isDeepStrictEqual(safeGet(j, "reasons"), [])) problems.push(`${nm} carries reasons (a PASS has none)`);
      if (j.measured !== derived.measured)
        problems.push(`${nm} measured ${show(j.measured)}, the samples give ${derived.measured}`);
      if (!(finite(j.netMb) && Math.abs(j.netMb - derived.netMb) <= 1e-9))
        problems.push(`${nm} netMb ${show(j.netMb)} is not the net growth of its series (${derived.netMb})`);
      if (j.longestIncreasingRun !== derived.longestIncreasingRun)
        problems.push(
          `${nm} longestIncreasingRun ${show(j.longestIncreasingRun)} is not the series' (${derived.longestIncreasingRun})`,
        );
    }
  return { problems, failedSeries };
}

function releaseAndGrowth(session, cancel, growth) {
  const ce = cancelEvidence(session, cancel);
  const gAbsent = growth === undefined || growth === null;
  if (ce.status === STATUS.NOT_RUN && gAbsent) return notRun("no session, cancel or growth record supplied");
  if (ce.status === STATUS.FAIL) return failed(`release failed: ${ce.reason}`);
  if (!gAbsent && !isObj(growth)) return unverified("growth report is not an object");
  if (isObj(growth) && safeGet(growth, "verdict") === "FAIL") return failed("the growth report reports verdict FAIL");
  const problems = [];
  if (ce.status !== STATUS.PASS) problems.push(`cancel and release evidence is ${ce.status}: ${ce.reason}`);
  if (gAbsent) problems.push("growth report missing");
  else {
    const g = growthProblems(session, growth);
    if (g.failedSeries.length > 0)
      return failed(
        `growth derived from the session's own samples fails for ${g.failedSeries.join(", ")} (net growth or increasing run beyond the proposed bound)`,
      );
    problems.push(...g.problems);
  }
  problems.push(GROWTH_AUTHORITY_REASON);
  return unverified(join(problems));
}

// ---- quota (storeQuotaRun) ---------------------------------------------------------------------------------------------------------
export const QUOTA_SCHEMA = "cbx-store-quota-run/1";
export const QUOTA_SCENARIOS = Object.freeze([
  "quota-pressure",
  "budget-lru",
  "two-tab-put",
  "delete-verification",
  "lookup-latency",
]);
// The 26 assertion ids storeQuotaRun.mjs pushes (a tripwire reads the runner source and fails if this list drifts).
export const QUOTA_ASSERTIONS = Object.freeze([
  "quota-override-applied",
  "quota-forces-eviction",
  "eviction-order-lru",
  "active-snapshot-protected",
  "pressure-no-corruption",
  "pressure-survivors-verified",
  "oversize-put-rejected",
  "oversize-put-not-visible",
  "quota-error-no-corruption",
  "quota-error-pinned-intact",
  "store-usable-after-quota-error",
  "quota-error-survivors-verified",
  "budget-eviction-order-lru",
  "budget-respected-pinned-kept",
  "budget-no-corruption",
  "two-tab-both-puts-ok",
  "two-tab-one-stored-copy",
  "two-tab-no-corruption",
  "two-tab-bytes-verified",
  "delete-usage-grew-with-puts",
  "delete-snapshot-verified",
  "delete-repository-verified",
  "delete-all-verified",
  "delete-usage-fell",
  "lookup-store-filled-near-80-percent",
  "lookup-reads-correct",
]);

function quotaRecord(quota) {
  if (quota === undefined || quota === null) return notRun("no storeQuotaRun result supplied");
  if (!isObj(quota)) return unverified("quota result is not an object");
  const assertions = arr(quota, "assertions");
  if (safeGet(quota, "verdict") === "FAIL") return failed("the quota run reports verdict FAIL");
  const bad = (assertions ?? []).filter((a) => isObj(a) && safeGet(a, "status") === "FAIL");
  if (bad.length > 0)
    return failed(
      `quota assertion(s) failed: ${bad
        .map((a) => show(safeGet(a, "id")))
        .slice(0, 4)
        .join(", ")}`,
    );
  const problems = [];
  if (safeGet(quota, "schema") !== QUOTA_SCHEMA) problems.push(`schema is not ${QUOTA_SCHEMA}`);
  if (safeGet(quota, "verdict") !== "PASS") problems.push(`verdict ${show(safeGet(quota, "verdict"))} is not PASS`);
  if (safeGet(quota, "outcome") !== "complete")
    problems.push(`outcome ${show(safeGet(quota, "outcome"))} is not complete`);
  if (!isDeepStrictEqual(safeGet(quota, "scenarioErrors"), [])) problems.push("scenarioErrors is not an empty list");
  const scenarios = safeGet(quota, "scenarios");
  if (!isObj(scenarios) || !isDeepStrictEqual(Object.keys(scenarios).sort(), [...QUOTA_SCENARIOS].sort()))
    problems.push(`scenarios are not exactly ${QUOTA_SCENARIOS.join(", ")}`);
  else
    for (const nm of QUOTA_SCENARIOS)
      if (scenarios[nm] === undefined || scenarios[nm] === null) problems.push(`scenario ${nm} has no result`);
  if (assertions === undefined) problems.push("no assertions list");
  else {
    for (const id of QUOTA_ASSERTIONS) {
      const found = assertions.filter((a) => isObj(a) && safeGet(a, "id") === id);
      if (found.length !== 1) problems.push(`assertion ${id} appears ${found.length} times (exactly 1 required)`);
      else if (safeGet(found[0], "status") !== "PASS")
        problems.push(`assertion ${id} is ${show(safeGet(found[0], "status"))}`);
    }
    const unknown = assertions.filter((a) => !isObj(a) || !QUOTA_ASSERTIONS.includes(safeGet(a, "id")));
    if (unknown.length > 0)
      problems.push(`${unknown.length} assertion(s) are not among the runner's ${QUOTA_ASSERTIONS.length}`);
    if (safeGet(quota, "passed") !== assertions.length || safeGet(quota, "failed") !== 0)
      problems.push("passed and failed do not match the assertions");
  }
  if (problems.length > 0) return unverified(join(problems));
  return {
    status: STATUS.PASS,
    reason: "quota run complete: all 26 assertions PASS across the five scenarios, no scenario errors",
  };
}

function aggregate(parts) {
  const s = parts.map((p) => p.status);
  if (s.includes(STATUS.FAIL)) return STATUS.FAIL;
  if (s.every((x) => x === STATUS.PASS)) return STATUS.PASS;
  if (s.some((x) => x === STATUS.PASS || x === STATUS.NOT_VERIFIED)) return STATUS.NOT_VERIFIED;
  return STATUS.NOT_RUN;
}

const WORKER_STOPPED = /service worker stopped/i;
const goalStatus = (g) =>
  isObj(g) ? safeGet(g, "status") : typeof g === "string" ? (g.startsWith("NOT_RUN") ? "NOT_RUN" : g) : undefined;

/**
 * @param {{kill?: object, session?: object, cancel?: object, growth?: object, quota?: object}} records already-parsed results
 * @returns {{criteria: Record<string, {status: string, reason: string}>, ac1: string, overall: string, flags: string[]}}
 */
const guard = (fn) => {
  try {
    return fn();
  } catch {
    return {
      status: STATUS.NOT_VERIFIED,
      reason: "the record could not be analysed (a malformed or hostile nested value); nothing is claimed",
    };
  }
};

export function classifyKillCoverage(records = {}) {
  const r = isObj(records) ? records : {};
  const flags = [];
  const kill = safeGet(r, "kill");
  const session = safeGet(r, "session");
  const cancel = safeGet(r, "cancel");
  const fixed = guard(() => cancelEvidence(session, cancel));
  const strip = ({ status, reason }) => ({ status, reason });
  const eachBoundary =
    fixed.status === STATUS.PASS
      ? unverified(
          "the cancel is sent at one point (CANCEL_PARAMS.delayMs after each job starts), not at each analysis boundary, and no boundary-specific cancel producer exists",
        )
      : strip(fixed);
  const criteria = {
    "put-phase-browser-kill": guard(() => putPhase(kill)),
    "service-worker-terminate": notRun(
      "no producer exists: worker recycle is not a phase-boundary kill and records no after-state",
    ),
    "offscreen-close": notRun("no producer exists"),
    "kill-at-analyzer-boundaries": notRun("no producer exists (not reachable at store level)"),
    "cancel-ack-250ms-fixed-delay": strip(fixed),
    "cancel-ack-250ms": eachBoundary,
    "release-30s-and-no-growth": strip(guard(() => releaseAndGrowth(session, cancel, safeGet(r, "growth")))),
    "quota-exceeded-eviction": guard(() => quotaRecord(safeGet(r, "quota"))),
  };
  const goals = isObj(kill) ? safeGet(kill, "goals") : undefined;
  if (isObj(goals)) {
    for (const name of NO_PRODUCER) {
      const g = safeGet(goals, name);
      if (g !== undefined && goalStatus(g) !== "NOT_RUN")
        flags.push(`kill results mark ${name} as ${show(g)}, but no producer exists for it: ignored, it stays NOT_RUN`);
    }
  }
  const perturbations = isObj(session) ? safeGet(session, "perturbations") : undefined;
  if (Array.isArray(perturbations) && perturbations.some((p) => typeof p === "string" && WORKER_STOPPED.test(p)))
    flags.push(
      "a perturbation says the service worker was stopped; recycleWorker swallows the stop and wait errors and no after-state is recorded, so this is not evidence of worker termination, at a phase boundary or at all",
    );
  const ac1 = aggregate(AC1_PARTS.map((k) => criteria[k]));
  const overall = aggregate([
    { status: ac1 },
    ...CRITERIA.filter((k) => !AC1_PARTS.includes(k)).map((k) => criteria[k]),
  ]);
  return { criteria, ac1, overall, flags };
}
