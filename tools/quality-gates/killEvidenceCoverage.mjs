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
//                                 not ratified (`parametersRatified: false` in every report today), so a growth verdict is not acceptance.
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
        .map((a) => String(safeGet(a, "id")))
        .slice(0, 4)
        .join(", ")}`,
    );
  const problems = [];
  if (safeGet(kill, "schema") !== KILL_SCHEMA) problems.push(`schema is not ${KILL_SCHEMA}`);
  const pv = safeGet(kill, "phaseVerdicts");
  if (!isObj(pv) || !isDeepStrictEqual(Object.keys(pv).sort(), [...PUT_PHASES].sort()))
    problems.push(`phaseVerdicts does not cover exactly the real phases (${PUT_PHASES.join(", ")})`);
  else for (const p of PUT_PHASES) if (pv[p] !== "PASS") problems.push(`phase ${p} is ${String(pv[p])}`);
  if (safeGet(kill, "verdict") !== "PASS")
    problems.push(`verdict ${JSON.stringify(safeGet(kill, "verdict"))} is not PASS`);
  if (safeGet(kill, "outcome") !== "complete")
    problems.push(`outcome ${JSON.stringify(safeGet(kill, "outcome"))} is not complete`);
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
      problems.push(`phase ${phase}: case status ${JSON.stringify(safeGet(c, "status"))} is not RAN`);
    if (safeGet(c, "expected") !== expectedAfterKill(phase))
      problems.push(`phase ${phase}: expected state is not ${expectedAfterKill(phase)}`);
    if (safeGet(c, "killSignal") !== KILL_SIGNAL)
      problems.push(`phase ${phase}: kill signal ${JSON.stringify(safeGet(c, "killSignal"))} is not ${KILL_SIGNAL}`);
    const pid = safeGet(c, "chromePid");
    if (!Number.isInteger(pid) || pid < 1) problems.push(`phase ${phase}: no valid chromePid`);
    for (const id of REQUIRED_ASSERTIONS) {
      const found = (assertions ?? []).filter((a) => isObj(a) && safeGet(a, "id") === `${caseId}/${id}`);
      if (found.length !== 1)
        problems.push(`phase ${phase}: assertion ${id} appears ${found.length} times (exactly 1 required)`);
      else {
        if (safeGet(found[0], "status") !== "PASS")
          problems.push(`phase ${phase}: assertion ${id} is ${String(safeGet(found[0], "status"))}`);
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
  // measured violations in the raw records stay FAIL whatever the summary says
  const late = rows.filter(
    (n) =>
      finite(safeGet(safeGet(n, "cancel"), "ackLatencyMs")) &&
      safeGet(safeGet(n, "cancel"), "ackLatencyMs") > ACK_LIMIT_MS,
  );
  if (late.length > 0)
    return failed(
      `${late.length} navigation(s) measured an ack latency above ${ACK_LIMIT_MS} ms (first: navigation ${String(safeGet(late[0], "nav"))})`,
    );
  const slow = rows.filter((n) => {
    const sent = safeGet(safeGet(n, "cancel"), "sentMs");
    const gone = safeGet(safeGet(n, "offscreen"), "destroyedMs");
    return finite(sent) && finite(gone) && gone - sent > RELEASE_LIMIT_MS;
  });
  if (slow.length > 0)
    return failed(
      `${slow.length} navigation(s) released the offscreen document more than ${RELEASE_LIMIT_MS} ms after the cancel was sent`,
    );
  if (!isObj(cancel)) problems.push("cancel summary missing");
  if (safeGet(session, "kind") !== "product-path-session") problems.push("session kind is not product-path-session");
  const prov = safeGet(session, "provenance");
  if (!isObj(prov) || prov.cancel !== true)
    problems.push("session is not a cancel arm (provenance.cancel is not true)");
  else if (prov.control === true || prov.extensionIdle === true)
    problems.push("session is a control or extension-idle arm");
  if (safeGet(session, "outcome") !== "complete")
    problems.push(`session outcome ${JSON.stringify(safeGet(session, "outcome"))} is not complete`);
  const err = safeGet(session, "error");
  if (err !== undefined && err !== null && err !== "") problems.push("session carries an error");
  const plan = safeGet(session, "plan");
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
    const bad = rows.filter((n) => {
      const c = safeGet(n, "cancel");
      const o = safeGet(n, "offscreen");
      return !(
        finite(safeGet(c, "ackLatencyMs")) &&
        finite(safeGet(c, "sentMs")) &&
        safeGet(safeGet(n, "terminal"), "phase") === "cancelled" &&
        safeGet(o, "released") === true &&
        finite(safeGet(o, "destroyedMs"))
      );
    });
    if (bad.length > 0) problems.push(`${bad.length} navigation(s) are not a measured, cancelled and released record`);
  }
  const planLimit = isObj(plan) ? plan.releaseLimitMs : undefined;
  if (!(finite(planLimit) && planLimit > 0 && planLimit <= RELEASE_LIMIT_MS))
    problems.push(`session release limit ${String(planLimit)} is not within 0..${RELEASE_LIMIT_MS} ms`);
  if (isObj(cancel)) {
    if (safeGet(cancel, "verdict") !== "PASS")
      problems.push(`cancel verdict ${JSON.stringify(safeGet(cancel, "verdict"))} is not PASS`);
    const lim = safeGet(cancel, "limits");
    const ackLimit = isObj(lim) ? lim.ackLimitMs : undefined;
    const relLimit = isObj(lim) ? lim.releaseLimitMs : undefined;
    if (!(finite(ackLimit) && ackLimit > 0 && ackLimit <= ACK_LIMIT_MS))
      problems.push(`ack limit ${String(ackLimit)} is not within 0..${ACK_LIMIT_MS} ms`);
    if (!(finite(relLimit) && relLimit > 0 && relLimit <= RELEASE_LIMIT_MS))
      problems.push(`release limit ${String(relLimit)} is not within 0..${RELEASE_LIMIT_MS} ms`);
    else if (relLimit !== planLimit) problems.push("the cancel summary's release limit differs from the session plan");
    const c = safeGet(cancel, "counts");
    if (!isObj(c)) problems.push("cancel summary has no counts");
    else {
      for (const k of ["expected", "navigations", "cancelled"])
        if (c[k] !== REQUIRED_CYCLES) problems.push(`counts.${k} is ${String(c[k])}, not ${REQUIRED_CYCLES}`);
      for (const k of ZERO_COUNTS) if (c[k] !== 0) problems.push(`counts.${k} is ${String(c[k])}, not 0`);
      if (coverage) {
        const maxAck = Math.max(...rows.map((n) => safeGet(safeGet(n, "cancel"), "ackLatencyMs")));
        if (c.maxAckLatencyMs !== maxAck)
          problems.push("counts.maxAckLatencyMs does not match the session (a different run, or edited)");
      }
    }
    const rel = safeGet(cancel, "release");
    if (!isObj(rel) || !finite(rel.provenUpperBoundMaxMs))
      problems.push("cancel summary has no proven release upper bound");
    else if (coverage) {
      const upper = Math.max(
        ...rows.map((n) => safeGet(safeGet(n, "offscreen"), "destroyedMs") - safeGet(safeGet(n, "cancel"), "sentMs")),
      );
      if (rel.provenUpperBoundMaxMs !== upper)
        problems.push("release.provenUpperBoundMaxMs does not match the session (a different run, or edited)");
      if (rel.provenUpperBoundMaxMs > RELEASE_LIMIT_MS)
        problems.push(`proven release upper bound ${rel.provenUpperBoundMaxMs} ms exceeds ${RELEASE_LIMIT_MS} ms`);
    }
  }
  if (problems.length > 0) return unverified(join(problems));
  return {
    status: STATUS.PASS,
    reason: `100 of 100 navigations cancelled (ack and release re-derived from the session), summary matches the session`,
  };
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
    if (safeGet(growth, "verdict") !== "PASS")
      problems.push(`growth verdict ${JSON.stringify(safeGet(growth, "verdict"))} is not PASS`);
    if (safeGet(growth, "parametersRatified") !== true)
      problems.push(
        "growth parameters are proposed, not ratified (parametersRatified is not true): a growth verdict under them is not acceptance",
      );
    if (isObj(session)) {
      if (safeGet(growth, "sessionOutcome") !== safeGet(session, "outcome"))
        problems.push("the growth report's session outcome does not match the session");
      if (!isDeepStrictEqual(safeGet(growth, "perturbations") ?? [], safeGet(session, "perturbations") ?? []))
        problems.push("the growth report's perturbations do not match the session (a different run)");
    }
  }
  if (problems.length > 0) return unverified(join(problems));
  return {
    status: STATUS.PASS,
    reason:
      "cancel and release verified from the session, growth PASS under ratified parameters, report matches the session",
  };
}

function quotaRecord(quota) {
  if (quota === undefined || quota === null) return notRun("no storeQuotaRun result supplied");
  if (!isObj(quota)) return unverified("quota result is not an object");
  const verdict = safeGet(quota, "verdict");
  if (verdict === "FAIL") return failed("quota run failed");
  if (verdict === "PASS" && safeGet(quota, "outcome") === "complete")
    return { status: STATUS.PASS, reason: "quota run complete and PASS" };
  return unverified("quota run is not a complete PASS");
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
export function classifyKillCoverage(records = {}) {
  const r = isObj(records) ? records : {};
  const flags = [];
  const kill = safeGet(r, "kill");
  const session = safeGet(r, "session");
  const cancel = safeGet(r, "cancel");
  const fixed = cancelEvidence(session, cancel);
  const strip = ({ status, reason }) => ({ status, reason });
  const eachBoundary =
    fixed.status === STATUS.PASS
      ? unverified(
          "the cancel is sent at one point (CANCEL_PARAMS.delayMs after each job starts), not at each analysis boundary, and no boundary-specific cancel producer exists",
        )
      : strip(fixed);
  const criteria = {
    "put-phase-browser-kill": putPhase(kill),
    "service-worker-terminate": notRun(
      "no producer exists: worker recycle is not a phase-boundary kill and records no after-state",
    ),
    "offscreen-close": notRun("no producer exists"),
    "kill-at-analyzer-boundaries": notRun("no producer exists (not reachable at store level)"),
    "cancel-ack-250ms-fixed-delay": strip(fixed),
    "cancel-ack-250ms": eachBoundary,
    "release-30s-and-no-growth": strip(releaseAndGrowth(session, cancel, safeGet(r, "growth"))),
    "quota-exceeded-eviction": quotaRecord(safeGet(r, "quota")),
  };
  const goals = isObj(kill) ? safeGet(kill, "goals") : undefined;
  if (isObj(goals)) {
    for (const name of NO_PRODUCER) {
      const g = safeGet(goals, name);
      if (g !== undefined && goalStatus(g) !== "NOT_RUN")
        flags.push(
          `kill results mark ${name} as ${JSON.stringify(g)}, but no producer exists for it: ignored, it stays NOT_RUN`,
        );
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
