// Negative controls count as DETECTED only when their specific expected scenarios FAIL (CIB-103). No browser.
import assert from "node:assert/strict";
import test from "node:test";
import { CONTROLS } from "./cli.mjs";
import { CONTROL_EXPECTATIONS, controlOutcome } from "./controls.mjs";

const results = (failed, passed = []) => [
  ...failed.map((id) => ({ id, status: "FAIL" })),
  ...passed.map((id) => ({ id, status: "PASS" })),
];
const ALL = [
  "GJ-TS-INDEX-001",
  "GJ-TS-INDEX-003",
  "GJ-TS-NEXT-001",
  "GJ-TS-NEXT-002",
  "GJ-TS-NEXT-003",
  "GJ-TS-RESULT-001",
  "GJ-TS-OPEN-001",
];
const only = (failed) =>
  results(
    failed,
    ALL.filter((id) => !failed.includes(id)),
  );

test("every control has hand-written expected scenario ids and a description", () => {
  assert.deepEqual(Object.keys(CONTROL_EXPECTATIONS).sort(), Object.keys(CONTROLS).sort());
  assert.deepEqual([...CONTROL_EXPECTATIONS["reask-off"]], ["GJ-TS-NEXT-001", "GJ-TS-NEXT-002", "GJ-TS-RESULT-001"]);
  assert.deepEqual([...CONTROL_EXPECTATIONS["tamper-line"]], ["GJ-TS-RESULT-001"]);
  assert.deepEqual([...CONTROL_EXPECTATIONS["wrong-commit"]], ["GJ-TS-OPEN-001"]);
});

test("detected when the specific scenarios fail (extra failures are reported, not hidden)", () => {
  assert.equal(controlOutcome("tamper-line", only(["GJ-TS-RESULT-001"])).detected, true);
  assert.equal(controlOutcome("wrong-commit", only(["GJ-TS-OPEN-001"])).detected, true);
  const reask = controlOutcome(
    "reask-off",
    only(["GJ-TS-NEXT-001", "GJ-TS-NEXT-002", "GJ-TS-NEXT-003", "GJ-TS-RESULT-001"]),
  );
  assert.equal(reask.detected, true);
  assert.deepEqual(reask.unrelatedFailures, ["GJ-TS-NEXT-003"]);
});

test("an unrelated failure does NOT count as detected", () => {
  for (const name of Object.keys(CONTROL_EXPECTATIONS)) {
    const r = controlOutcome(name, only(["GJ-TS-INDEX-001"]));
    assert.equal(r.detected, false, name);
    assert.deepEqual(r.unrelatedFailures, ["GJ-TS-INDEX-001"]);
  }
  assert.equal(controlOutcome("wrong-commit", only(["GJ-TS-RESULT-001"])).detected, false);
  assert.equal(controlOutcome("tamper-line", only(["GJ-TS-OPEN-001"])).detected, false);
});

test("a partial match is not detected: every expected scenario must fail", () => {
  const r = controlOutcome("reask-off", only(["GJ-TS-NEXT-001", "GJ-TS-RESULT-001"]));
  assert.equal(r.detected, false);
  assert.deepEqual(r.notFailed, ["GJ-TS-NEXT-002"]);
});

test("a control whose scenario did not run (missing, NOT_RUN or BLOCKED) is not detected", () => {
  assert.deepEqual(controlOutcome("wrong-commit", results([], ["GJ-TS-RESULT-001"])).missing, ["GJ-TS-OPEN-001"]);
  assert.equal(controlOutcome("wrong-commit", results([], ["GJ-TS-RESULT-001"])).detected, false);
  assert.equal(controlOutcome("wrong-commit", [{ id: "GJ-TS-OPEN-001", status: "NOT_RUN" }]).detected, false);
  assert.equal(controlOutcome("wrong-commit", [{ id: "GJ-TS-OPEN-001", status: "BLOCKED" }]).detected, false);
  assert.equal(controlOutcome("tamper-line", []).detected, false);
});

test("an unknown control is an error", () => {
  assert.throws(() => controlOutcome("nope", []), /unknown negative control/);
});
