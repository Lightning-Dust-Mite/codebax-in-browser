import assert from "node:assert/strict";
import test from "node:test";
import { judgeWrongCommitReport, WRONG_COMMIT_CASES } from "./wrongCommitReport.mjs";

const good = () => ({
  github: { steps: WRONG_COMMIT_CASES.map((c) => ({ id: `wrong-commit-${c}-fails-closed`, status: "PASS" })) },
  assertions: WRONG_COMMIT_CASES.map((c) => ({
    id: `wrong-commit-${c}-fails-closed`,
    result: "PASS",
    detail: { observed: { rows: 0, navigations: 0, tokenFound: true, staleChip: true } },
  })),
});

test("a report with every case PASS (step and assertion) passes", () => {
  assert.deepEqual(judgeWrongCommitReport(good()), { ok: true, problems: [] });
});

test("seeded violations: each one flips the verdict and names the case", () => {
  for (const c of WRONG_COMMIT_CASES) {
    const name = `wrong-commit-${c}-fails-closed`;
    for (const [what, mut] of [
      ["step NOT_VERIFIED", (r) => (r.github.steps.find((s) => s.id === name).status = "NOT_VERIFIED")],
      ["step FAIL", (r) => (r.github.steps.find((s) => s.id === name).status = "FAIL")],
      ["step missing", (r) => (r.github.steps = r.github.steps.filter((s) => s.id !== name))],
      ["assertion FAIL", (r) => (r.assertions.find((s) => s.id === name).result = "FAIL")],
      ["assertion missing", (r) => (r.assertions = r.assertions.filter((s) => s.id !== name))],
      ["step duplicated", (r) => r.github.steps.push({ id: name, status: "PASS" })],
    ]) {
      const r = good();
      mut(r);
      const v = judgeWrongCommitReport(r);
      assert.equal(v.ok, false, `${c}: ${what}`);
      assert.match(v.problems.join(";"), new RegExp(name), `${c}: ${what}`);
    }
  }
});

test("a malformed or empty report is never a pass", () => {
  for (const r of [null, {}, { github: {} }, { github: { steps: [] }, assertions: [] }, { github: { steps: [] } }])
    assert.equal(judgeWrongCommitReport(r).ok, false);
});

test("the case list is pinned literally (dropping or renaming a case must fail here)", () => {
  assert.deepEqual(WRONG_COMMIT_CASES, [
    "moved-tip",
    "forged-hint",
    "redirected-tip-read",
    "redirected-to-other-repo-id",
  ]);
});

test("a stored PASS contradicted by its own observation, a missing observation and null entries are never a pass", () => {
  const name = "wrong-commit-moved-tip-fails-closed";
  for (const [what, mut] of [
    ["rows 5", (r) => (r.assertions.find((a) => a.id === name).detail.observed.rows = 5)],
    ["navigations 2", (r) => (r.assertions.find((a) => a.id === name).detail.observed.navigations = 2)],
    ["no stale chip", (r) => (r.assertions.find((a) => a.id === name).detail.observed.staleChip = false)],
    ["no observation", (r) => delete r.assertions.find((a) => a.id === name).detail],
    ["null step", (r) => r.github.steps.push(null)],
    ["null assertion", (r) => r.assertions.push(null)],
  ]) {
    const r = good();
    mut(r);
    assert.equal(judgeWrongCommitReport(r).ok, false, what);
  }
});
