import assert from "node:assert/strict";
import test from "node:test";
import { evaluateFirefox, overallFirefox, parseGoldenArgs } from "./firefoxLane.mjs";

const GOOD = { verdict: { pass: true, checks: [{ name: "job reached phase complete", result: "PASS" }] } };
const BAD = { verdict: { pass: false, checks: [{ name: "job reached phase complete", result: "FAIL" }] } };
const byId = (rs, id) => rs.find((r) => r.id === id);

test("--plan: every scenario is NOT_RUN with a reason and overall is NOT_RUN", () => {
  const rs = evaluateFirefox(null);
  assert.ok(rs.length > 0 && rs.every((r) => r.status === "NOT_RUN" && r.reason));
  assert.deepEqual(overallFirefox(rs), { status: "NOT_RUN", exitCode: 3 });
});

test("a good product run is NOT_VERIFIED (never PASS) for the partly observed scenario; the rest stay NOT_RUN", () => {
  const rs = evaluateFirefox(GOOD);
  const r = byId(rs, "GJ-TS-INDEX-002");
  assert.equal(r.status, "NOT_VERIFIED");
  assert.match(r.reason, /Not observed/);
  assert.equal(byId(rs, "GJ-TS-OPEN-001").status, "NOT_RUN");
  assert.ok(!rs.some((x) => x.status === "PASS"));
});

test("a failed pipeline check or a harness error is FAIL and fails overall", () => {
  const bad = evaluateFirefox(BAD);
  assert.equal(byId(bad, "GJ-TS-INDEX-002").status, "FAIL");
  assert.equal(overallFirefox(bad).exitCode, 1);
  const err = evaluateFirefox({ ...GOOD, error: "Error: geckodriver" });
  assert.equal(byId(evaluateFirefox({}), "GJ-TS-INDEX-002").status, "FAIL"); // no verdict at all
  assert.equal(byId(err, "GJ-TS-INDEX-002").status, "FAIL");
});

test("argument parsing", () => {
  assert.deepEqual(parseGoldenArgs(["--plan"]), { plan: true });
  assert.throws(() => parseGoldenArgs(["--firefox", "f"]), /required/);
  assert.throws(() => parseGoldenArgs(["--bogus", "x"]), /unknown/);
});
