// CIB-42 kill/cancel/release evidence coverage (offline, pure): which acceptance criterion each KNOWN producer record can support.
// It reads nothing and runs nothing; callers pass already-parsed result objects. It fails closed: a record that is absent is NOT_RUN, a
// record that is malformed, incomplete or inconsistent is NOT_VERIFIED, and a criterion with no producer can never be PASS.
//
// Producers (verified in the code, 2026-12-24):
//   put-phase-browser-kill        tools/chrome-e2e/recoveryKillRun.mjs: ONE Chrome per put phase, SIGKILL of that Chrome, relaunch, recovery
//                                 invariants. Store level only; its own `goals` mark the rest NOT_RUN.
//   service-worker-terminate      no producer. productPathRun.mjs recycleWorker stops the worker between navigations to reset a rate
//                                 budget, swallows both the stop and the wait errors and records no after-state; it is not a phase-boundary kill.
//   offscreen-close               no producer.
//   kill-at-analyzer-boundaries   no producer (downloading, extracting, analyzing are not reachable at store level).
//   cancel-ack-250ms              `productPathRun.mjs --cancel` -> productPathCancel.mjs verdict (.cancel.json).
//   release-30s-and-no-growth     the same cancel verdict plus the growth verdict (.growth.json); both must be PASS.
//   quota-exceeded-eviction       storeQuotaRun.mjs results (a separate producer from the kill harness).
// A pinned runner or a green hosted CI run is not a producer record: only the parsed result of a real run counts.

export const STATUS = Object.freeze({ PASS: "PASS", FAIL: "FAIL", NOT_VERIFIED: "NOT_VERIFIED", NOT_RUN: "NOT_RUN" });
const VERDICTS = new Set(["PASS", "FAIL", "NOT_VERIFIED"]);

export const NO_PRODUCER = Object.freeze([
  "service-worker-terminate",
  "offscreen-close",
  "kill-at-analyzer-boundaries",
]);
export const CRITERIA = Object.freeze([
  "put-phase-browser-kill",
  ...NO_PRODUCER,
  "cancel-ack-250ms",
  "release-30s-and-no-growth",
  "quota-exceeded-eviction",
]);
// Acceptance 1 and 5 of CIB-42 (kill at every phase, real-browser verified) need all four of these together.
export const AC1_PARTS = Object.freeze(["put-phase-browser-kill", ...NO_PRODUCER]);

const notRun = (reason) => ({ status: STATUS.NOT_RUN, reason });
const unverified = (reason) => ({ status: STATUS.NOT_VERIFIED, reason });
const isObj = (x) => typeof x === "object" && x !== null && !Array.isArray(x);

function safeGet(o, k) {
  try {
    return o[k];
  } catch {
    return undefined;
  }
}

function verdictOf(rec, what) {
  if (rec === undefined || rec === null) return notRun(`no ${what} record supplied`);
  if (!isObj(rec)) return unverified(`${what} record is not an object`);
  const v = safeGet(rec, "verdict");
  if (typeof v !== "string" || !VERDICTS.has(v))
    return unverified(`${what} record has no valid verdict (PASS, FAIL or NOT_VERIFIED)`);
  return { status: v, reason: `${what} verdict ${v}` };
}

function putPhase(kill) {
  if (kill === undefined || kill === null) return notRun("no recoveryKillRun result supplied");
  if (!isObj(kill)) return unverified("recoveryKillRun result is not an object");
  const verdict = safeGet(kill, "verdict");
  const outcome = safeGet(kill, "outcome");
  const phases = safeGet(kill, "phaseVerdicts");
  if (verdict === "FAIL") return { status: STATUS.FAIL, reason: "a put-phase assertion failed in the kill run" };
  if (verdict !== "PASS")
    return unverified(`kill run verdict ${JSON.stringify(verdict)} is not PASS (partial or invalid run)`);
  if (outcome !== "complete")
    return unverified(`kill run verdict PASS but outcome ${JSON.stringify(outcome)} is not complete`);
  if (!isObj(phases) || Object.keys(phases).length === 0)
    return unverified("kill run has no phaseVerdicts, so which phases were killed is unknown");
  const notPass = Object.entries(phases).filter(([, s]) => s !== "PASS");
  if (notPass.length > 0)
    return unverified(
      `kill run verdict PASS but phase(s) ${notPass.map(([p, s]) => `${p}=${String(s)}`).join(", ")} are not PASS`,
    );
  return { status: STATUS.PASS, reason: "every put phase killed and recovered (store level, one Chrome per phase)" };
}

function releaseAndGrowth(cancel, growth) {
  const c = verdictOf(cancel, "cancel");
  const g = verdictOf(growth, "growth");
  if (c.status === STATUS.NOT_RUN && g.status === STATUS.NOT_RUN) return notRun("no cancel or growth record supplied");
  if (c.status === STATUS.FAIL || g.status === STATUS.FAIL)
    return { status: STATUS.FAIL, reason: `release or growth failed (cancel ${c.status}, growth ${g.status})` };
  if (c.status === STATUS.PASS && g.status === STATUS.PASS)
    return { status: STATUS.PASS, reason: "cancel and growth verdicts are both PASS" };
  return unverified(
    `both a PASS cancel verdict and a PASS growth verdict are needed (cancel ${c.status}, growth ${g.status})`,
  );
}

function quotaRecord(quota) {
  if (quota === undefined || quota === null) return notRun("no storeQuotaRun result supplied");
  if (!isObj(quota)) return unverified("quota result is not an object");
  const verdict = safeGet(quota, "verdict");
  if (verdict === "FAIL") return { status: STATUS.FAIL, reason: "quota run failed" };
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

/**
 * @param {{kill?: object, cancel?: object, growth?: object, quota?: object, session?: object}} records already-parsed results
 * @returns {{criteria: Record<string, {status: string, reason: string}>, ac1: string, overall: string, flags: string[]}}
 */
export function classifyKillCoverage(records = {}) {
  const r = isObj(records) ? records : {};
  const flags = [];
  const kill = safeGet(r, "kill");
  const criteria = {
    "put-phase-browser-kill": putPhase(kill),
    "service-worker-terminate": notRun(
      "no producer exists: worker recycle is not a phase-boundary kill and records no after-state",
    ),
    "offscreen-close": notRun("no producer exists"),
    "kill-at-analyzer-boundaries": notRun("no producer exists (not reachable at store level)"),
    "cancel-ack-250ms": verdictOf(safeGet(r, "cancel"), "cancel"),
    "release-30s-and-no-growth": releaseAndGrowth(safeGet(r, "cancel"), safeGet(r, "growth")),
    "quota-exceeded-eviction": quotaRecord(safeGet(r, "quota")),
  };
  const goals = isObj(kill) ? safeGet(kill, "goals") : undefined;
  if (isObj(goals)) {
    for (const name of NO_PRODUCER) {
      const g = safeGet(goals, name);
      if (g !== undefined && !(typeof g === "string" && g.startsWith("NOT_RUN")))
        flags.push(
          `kill results mark ${name} as ${JSON.stringify(g)}, but no producer exists for it: ignored, it stays NOT_RUN`,
        );
    }
  }
  const session = safeGet(r, "session");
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
