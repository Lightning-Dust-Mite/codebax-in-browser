import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildReport,
  checkPort,
  foreignShaIn,
  judgeLiveReport,
  judgeRun,
  judgeScenario,
  makeBudget,
  SCENARIOS,
  SHA_A,
  SHA_B,
  url,
} from "./liveWrongCommitLib.mjs";

const base = { precondition: true, tokenFound: true, answers: 0, navigations: 0, replyShaMismatch: false };
const good = {
  S0: { ...base, answers: 1 },
  S1: { ...base, offerShown: true, swCalls: 3 },
  S2: { ...base, swCalls: 0 },
  S3: { ...base, swCalls: 0 },
  S4: { ...base, staleChip: true, swCalls: 3 },
  S5: { ...base, swCalls: 3, swIsCommitCalls: 0 },
  S6: { ...base, branchMoved: false },
};

test("a clean run passes S0 to S5 and leaves the conditional S6 NOT_VERIFIED", () => {
  const v = judgeRun(good);
  assert.equal(v.overall, "PASS");
  for (const id of ["S0", "S1", "S2", "S3", "S4", "S5"]) assert.equal(v.scenarios[id].status, "PASS", id);
  assert.equal(v.scenarios.S6.status, "NOT_VERIFIED");
});

test("S6 judges when the branch really moved", () => {
  assert.equal(judgeScenario("S6", { ...base, branchMoved: true, staleChip: true }).status, "PASS");
  assert.equal(judgeScenario("S6", { ...base, branchMoved: true, staleChip: false }).status, "FAIL");
});

test("a failed control makes S1 to S6 NOT_VERIFIED even when they observed a wrong-commit answer", () => {
  const v = judgeRun({ ...good, S0: { ...base, answers: 0 }, S1: { ...base, answers: 2, offerShown: true } });
  assert.equal(v.overall, "NOT_VERIFIED");
  assert.equal(v.scenarios.S0.status, "NOT_VERIFIED");
  for (const id of ["S1", "S2", "S3", "S4", "S5", "S6"]) assert.equal(v.scenarios[id].status, "NOT_VERIFIED", id);
});

test("an answer or navigation in a negative scenario is FAIL, and FAIL wins overall", () => {
  assert.equal(judgeScenario("S1", { ...good.S1, answers: 1 }).status, "FAIL");
  assert.equal(judgeScenario("S2", { ...good.S2, navigations: 1 }).status, "FAIL");
  assert.equal(judgeScenario("S3", { ...good.S3, replyShaMismatch: true }).status, "FAIL");
  assert.equal(judgeRun({ ...good, S3: { ...good.S3, answers: 1 } }).overall, "FAIL");
});

test("per-scenario extra criteria", () => {
  assert.equal(judgeScenario("S1", { ...good.S1, offerShown: false }).status, "FAIL");
  assert.equal(judgeScenario("S2", { ...good.S2, swCalls: 1 }).status, "FAIL");
  assert.equal(judgeScenario("S4", { ...good.S4, staleChip: false }).status, "FAIL");
  assert.equal(judgeScenario("S4", { ...good.S4, swCalls: 0 }).status, "FAIL");
  assert.equal(judgeScenario("S4", { ...good.S4, swCalls: 4 }).status, "FAIL");
  assert.equal(judgeScenario("S5", { ...good.S5, swIsCommitCalls: 1 }).status, "FAIL");
  assert.equal(judgeScenario("S5", { ...good.S5, swCalls: 5 }).status, "FAIL");
});

test("missing observations, a failed precondition or a missing token are NOT_VERIFIED, never PASS", () => {
  assert.equal(judgeScenario("S2", null).status, "NOT_VERIFIED");
  assert.equal(judgeScenario("S2", { ...good.S2, precondition: false }).status, "NOT_VERIFIED");
  assert.equal(judgeScenario("S2", { ...good.S2, tokenFound: false }).status, "NOT_VERIFIED");
  assert.equal(judgeScenario("S2", { ...good.S2, answers: undefined }).status, "NOT_VERIFIED");
  assert.equal(judgeScenario("S9", good.S2).status, "NOT_VERIFIED");
  const partial = judgeRun({ S0: good.S0, S1: good.S1 });
  assert.equal(partial.overall, "NOT_VERIFIED");
});

test("foreignShaIn flags any other 40-hex commit in the answer text", () => {
  assert.equal(foreignShaIn([`definition at ${SHA_A}`], SHA_A), false);
  assert.equal(foreignShaIn([`definition at ${SHA_B}`], SHA_A), true);
  assert.equal(foreignShaIn(["no sha"], SHA_A), false);
});

test("budget: refuses to start under 40 remaining, stops past 36 used or on 403/429", () => {
  assert.equal(makeBudget().start(39).ok, false);
  assert.equal(makeBudget().start(40).ok, true);
  assert.equal(makeBudget().start(Number.NaN).ok, false);
  const b = makeBudget();
  b.start(60);
  assert.equal(b.check(24).ok, true); // 36 used: at the cap, allowed
  assert.equal(b.check(23).ok, false); // 37 used
  assert.equal(b.check(60).ok, false); // stays stopped
  const c = makeBudget();
  c.start(60);
  assert.equal(c.status(200), true);
  assert.equal(c.status(429), false);
  assert.match(c.stopped(), /429/);
  assert.equal(c.check(60).ok, false);
  assert.equal(makeBudget().check(10).ok, false); // never started
  const d = makeBudget({ maxCalls: 5 });
  d.start(50);
  assert.equal(d.check(44).ok, false);
});

test("port guard: explicit, in range, never a campaign port", () => {
  assert.equal(checkPort("9501"), 9501);
  assert.throws(() => checkPort(undefined), /required/);
  assert.throws(() => checkPort(""), /required/);
  assert.throws(() => checkPort("abc"), /integer/);
  for (const p of [9333, 9339, 9340, 3333, 9350]) assert.throws(() => checkPort(String(p)), /forbidden/);
  assert.throws(() => checkPort("9600"), /outside/);
  assert.throws(() => checkPort("9499"), /outside/);
  assert.throws(() => checkPort("9501", [9501]), /forbidden/);
});

test("report shape and done-check recompute from observations", () => {
  const r = buildReport({
    observations: good,
    browser: "Chrome/x",
    rateLimitBefore: 60,
    rateLimitAfter: 40,
    callsUsed: 20,
    stoppedBecause: null,
    head: "h",
    build: {},
    startedAt: "t",
  });
  for (const k of [
    "observations",
    "verdict",
    "targets",
    "rateLimitBefore",
    "rateLimitAfter",
    "callsUsed",
    "stoppedBecause",
    "browser",
  ])
    assert.ok(k in r, k);
  assert.equal(r.verdict.overall, "PASS");
  assert.equal(judgeLiveReport(r).ok, true);
  const forged = { ...r, observations: { ...good, S2: { ...good.S2, answers: 1 } } };
  const j = judgeLiveReport(forged);
  assert.equal(j.ok, false);
  assert.ok(j.problems.some((p) => /stored overall PASS contradicts/.test(p)));
  assert.equal(judgeLiveReport({}).ok, false);
  assert.equal(judgeLiveReport(null).ok, false);
});

test("scenario table: pages are the designed targets", () => {
  assert.equal(SCENARIOS.S1.page, url(SHA_B));
  assert.equal(SCENARIOS.S5.page, url("v2.2.0"));
  assert.equal(SCENARIOS.S4.page, url("main"));
  assert.equal(SCENARIOS.S2.forge, SHA_A);
  assert.equal(SCENARIOS.S3.forge, SHA_B);
});
