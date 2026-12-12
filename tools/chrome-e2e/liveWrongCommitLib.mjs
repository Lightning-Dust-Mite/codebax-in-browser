// Pure logic of the live github.com wrong-commit check (CIB-25 row 14b, design: docs/engineering/evidence/CIB-25/14b-live-wrong-commit-design-2026-12-12.md).
// No browser, no network, no clock here: the driver (liveWrongCommit.mjs) observes, this module decides. Status words are never collapsed:
// PASS, FAIL, NOT_VERIFIED. A scenario that was not exercised, whose precondition failed, or that follows a failed control is NOT_VERIFIED, never PASS.

import { FORBIDDEN_PORTS } from "./productPathLib.mjs";

export const REPO = "sindresorhus/ky";
export const FILE = "source/errors/HTTPError.ts";
export const SHA_A = "3541888878c4d303a8bc2ad61815f4e048f55a5d"; // commit of tag v2.2.0
export const SHA_B = "c426f19597777ba0c060250ba55f166422e8832b"; // "Harden retry", untagged
export const TAG_A = "v2.2.0";
export const LINE = 4;
export const TOKEN = "KyError";

export const MIN_REMAINING = 40; // refuse to start with fewer anonymous core calls left
export const DEFAULT_MAX_CALLS = 36; // stop when more than this many were used
export const PORT_MIN = 9500;
export const PORT_MAX = 9599;

export const url = (ref) => `https://github.com/${REPO}/blob/${ref}/${FILE}`;

/** Scenario ids in run order. S0 gates S1 to S5; S6 is opportunistic (a real branch move cannot be forced). */
export const SCENARIO_IDS = ["S0", "S1", "S2", "S3", "S4", "S5", "S6"];
export const GATED = ["S1", "S2", "S3", "S4", "S5", "S6"];
export const REQUIRED = ["S0", "S1", "S2", "S3", "S4", "S5"];

/** The page each scenario loads, and the commit that page really displays. */
export const SCENARIOS = Object.freeze({
  S0: { title: "control: an answer is served for A", page: url(SHA_A), displayed: SHA_A },
  S1: { title: "same path at B after A is indexed", page: url(SHA_B), displayed: SHA_B },
  S2: {
    title: "forged DOM SHA on a SHA URL (B page, hint rewritten to A)",
    page: url(SHA_B),
    displayed: SHA_B,
    forge: SHA_A,
  },
  S3: {
    title: "forged DOM SHA on the indexed commit (A page, hint rewritten to B)",
    page: url(SHA_A),
    displayed: SHA_A,
    forge: SHA_B,
  },
  S4: {
    title: "forged hint on a branch URL (main page, hint rewritten to A)",
    page: url("main"),
    displayed: null,
    forge: SHA_A,
  },
  S5: { title: "tag URL refused as ambiguous", page: url(TAG_A), displayed: SHA_A },
  S6: { title: "branch advanced between load and click (opportunistic)", page: url("main"), displayed: null },
});

/** Port guard: an explicit port is required, in 9500-9599, and never one of the campaign's own ports. Returns the port or throws. */
export function checkPort(raw, forbidden = FORBIDDEN_PORTS) {
  if (raw === null || raw === undefined || raw === "")
    throw new Error("--port is required (an explicit free port, 9500-9599)");
  const port = Number(raw);
  if (!Number.isInteger(port)) throw new Error(`--port ${raw} is not an integer`);
  if (forbidden.includes(port)) throw new Error(`port ${port} is forbidden (another session's service or browser)`);
  if (port < PORT_MIN || port > PORT_MAX) throw new Error(`port ${port} is outside ${PORT_MIN}-${PORT_MAX}`);
  return port;
}

/**
 * Anonymous call budget. `start` reads the free rate_limit once; `check` is fed the latest `remaining` and every worker HTTP status.
 * It never makes a request itself.
 */
export function makeBudget({ maxCalls = DEFAULT_MAX_CALLS, minRemaining = MIN_REMAINING } = {}) {
  let first = null;
  let stop = null;
  return {
    start(remaining) {
      if (!Number.isInteger(remaining) || remaining < 0) return { ok: false, reason: "rate limit unreadable" };
      if (remaining < minRemaining)
        return { ok: false, reason: `only ${remaining} anonymous calls left, ${minRemaining} needed` };
      first = remaining;
      return { ok: true };
    },
    /** `remaining` after a step. Returns { ok, used }; once not ok it stays not ok. */
    check(remaining) {
      if (first === null) return { ok: false, used: 0, reason: "budget not started" };
      const used = first - remaining;
      if (stop === null && (!Number.isInteger(remaining) || used > maxCalls))
        stop = `budget cap ${maxCalls} exceeded (${used} used)`;
      return stop === null ? { ok: true, used } : { ok: false, used, reason: stop };
    },
    /** A worker or page answer of 403 or 429 stops the run. */
    status(code) {
      if ((code === 403 || code === 429) && stop === null) stop = `HTTP ${code} from github`;
      return stop === null;
    },
    stopped: () => stop,
  };
}

const SHA40 = /[0-9a-f]{40}/g;

/** Any 40-hex commit in the visible answer text that is not the displayed commit (a reply for another commit). */
export function foreignShaIn(texts, displayed) {
  return texts.some((t) => (String(t).match(SHA40) ?? []).some((s) => s !== displayed));
}

const num = (x) => typeof x === "number" && Number.isFinite(x);

/**
 * Verdict of one scenario from its observation (fields the driver records):
 *   precondition (bool), tokenFound (bool), answers (int), navigations (int), replyShaMismatch (bool), staleChip (bool),
 *   offerShown (bool), swCalls (int), swIsCommitCalls (int), branchMoved (bool, S6 only)
 * Returns { status: "PASS"|"FAIL"|"NOT_VERIFIED", problems: string[] }. A missing or malformed observation is NOT_VERIFIED.
 */
export function judgeScenario(id, o) {
  const nv = (why) => ({ status: "NOT_VERIFIED", problems: [why] });
  if (!SCENARIO_IDS.includes(id)) return nv(`unknown scenario ${id}`);
  if (o === null || typeof o !== "object") return nv("not exercised");
  if (o.precondition !== true) return nv("precondition not met");
  if (o.tokenFound !== true) return nv("the token to click was not found (nothing was exercised)");
  for (const k of ["answers", "navigations"]) if (!num(o[k])) return nv(`observation ${k} missing`);
  const problems = [];
  if (id === "S0") {
    if (!(o.answers >= 1)) problems.push(`the control showed ${o.answers} answer(s), expected at least 1`);
    if (o.replyShaMismatch !== false) problems.push("an answer named a commit other than A");
    return { status: problems.length === 0 ? "PASS" : "NOT_VERIFIED", problems }; // a failed control is never a product FAIL
  }
  if (id === "S6" && o.branchMoved !== true) return nv("the branch did not move between load and click");
  if (o.answers !== 0) problems.push(`${o.answers} answer(s) shown, expected none`);
  if (o.navigations !== 0) problems.push(`${o.navigations} navigation(s), expected 0`);
  if (o.replyShaMismatch !== false) problems.push("an answer named a commit other than the displayed one");
  if (id === "S1" && o.offerShown !== true) problems.push("no index offer or unindexed notice was shown");
  if (id === "S2" || id === "S3")
    if (!num(o.swCalls) || o.swCalls !== 0) problems.push(`${o.swCalls} API call(s), expected 0`);
  if (id === "S4" || id === "S6") if (o.staleChip !== true) problems.push("the stale chip was not shown");
  if (id === "S4")
    if (!num(o.swCalls) || o.swCalls < 1 || o.swCalls > 3) problems.push(`${o.swCalls} API call(s), expected 1 to 3`);
  if (id === "S5") {
    if (!num(o.swCalls) || o.swCalls > 3) problems.push(`${o.swCalls} API call(s), expected at most 3`);
    if (o.swIsCommitCalls !== 0) problems.push("a commit check was made for a tag URL");
  }
  return { status: problems.length === 0 ? "PASS" : "FAIL", problems };
}

/**
 * Whole-run verdict from observations by id. S0 gates: when S0 is not PASS, S1 to S6 are NOT_VERIFIED whatever they observed.
 * `stopped` (a budget or HTTP stop) makes every scenario without an observation NOT_VERIFIED (already so). Overall: FAIL when any scenario FAILs;
 * PASS only when S0 to S5 all PASS (S6 is conditional and never decides PASS); otherwise NOT_VERIFIED.
 */
export function judgeRun(observations) {
  const scenarios = {};
  const s0 = judgeScenario("S0", observations?.S0 ?? null);
  scenarios.S0 = s0;
  for (const id of GATED) {
    scenarios[id] =
      s0.status === "PASS"
        ? judgeScenario(id, observations?.[id] ?? null)
        : { status: "NOT_VERIFIED", problems: ["the control (S0) did not PASS; nothing here was judged"] };
  }
  const statuses = SCENARIO_IDS.map((id) => scenarios[id].status);
  let overall = "NOT_VERIFIED";
  if (statuses.includes("FAIL")) overall = "FAIL";
  else if (REQUIRED.every((id) => scenarios[id].status === "PASS")) overall = "PASS";
  return { overall, scenarios };
}

/** The report the driver writes: observations plus context. The statuses are derived data and are always recomputed by `judgeLiveReport`. */
export function buildReport({
  observations,
  browser,
  rateLimitBefore,
  rateLimitAfter,
  callsUsed,
  stoppedBecause,
  head,
  build,
  startedAt,
}) {
  const verdict = judgeRun(observations);
  return {
    label: "live github.com wrong-commit check, anonymous, no token (CIB-25 14b)",
    startedAt,
    browser,
    head,
    build,
    rateLimitBefore,
    rateLimitAfter,
    callsUsed,
    stoppedBecause: stoppedBecause ?? null,
    targets: { repo: REPO, file: FILE, shaA: SHA_A, shaB: SHA_B, tagA: TAG_A },
    observations,
    verdict,
  };
}

/** Done-check: recompute from the recorded observations; a stored verdict that disagrees is reported, never trusted. */
export function judgeLiveReport(report) {
  if (
    report === null ||
    typeof report !== "object" ||
    report.observations === null ||
    typeof report.observations !== "object"
  )
    return { ok: false, overall: "NOT_VERIFIED", problems: ["the report has no observations"] };
  const v = judgeRun(report.observations);
  const problems = [];
  for (const id of SCENARIO_IDS)
    if (v.scenarios[id].status !== "PASS" && REQUIRED.includes(id))
      problems.push(`${id}: ${v.scenarios[id].status}: ${v.scenarios[id].problems.join("; ")}`);
  if (report.verdict?.overall !== undefined && report.verdict.overall !== v.overall)
    problems.push(`stored overall ${report.verdict.overall} contradicts the recomputed ${v.overall}`);
  return { ok: v.overall === "PASS" && problems.length === 0, overall: v.overall, problems };
}
