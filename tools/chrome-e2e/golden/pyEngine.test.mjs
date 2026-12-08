// The golden Python engine lane judge (pyEngine.mjs) on a REAL hosted observation (fixtures/py-engine-observed.json), plus deliberately
// broken variants of that observation, each of which must FAIL (or be NOT_RUN / BLOCKED when the observation is missing). No browser, no
// network.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CANCEL_ACK_BUDGET_MS,
  judgePyEngine,
  lockedEngine,
  PY_CONTROLS,
  PY_DEFINITIONS,
  PY_ENGINE_SCENARIOS,
  PY_EXPECT,
  PY_WIDGET_REFERENCES,
  parsePyArgs,
  pyControlOutcome,
} from "./pyEngine.mjs";
import { overall } from "./report.mjs";

const load = () => {
  const fx = JSON.parse(
    fs.readFileSync(fileURLToPath(new URL("./fixtures/py-engine-observed.json", import.meta.url)), "utf8"),
  );
  return { report: fx.report, evidence: fx.pythonEvidence, buildLog: `${fx.buildLogLines.join("\n")}\n` };
};
const statusOf = (results, id) => results.find((r) => r.id === id)?.status;
const judgeWith = (fn) => {
  const input = load();
  fn(input);
  return judgePyEngine(input);
};
const assertion = (input, id) => input.report.assertions.find((a) => a.id === id);

test("the real hosted observation passes every engine scenario; the journey stays a non-mandatory NOT_RUN gap", () => {
  const results = judgePyEngine(load());
  for (const s of PY_ENGINE_SCENARIOS) assert.deepEqual([s.id, statusOf(results, s.id)], [s.id, "PASS"]);
  const gap = results.find((r) => r.id === "GJ-PY-JOURNEY-001");
  assert.equal(gap.status, "NOT_RUN");
  assert.equal(gap.mandatory, false);
  assert.deepEqual(overall(results), { status: "PASS", exitCode: 0 });
  assert.equal(PY_ENGINE_SCENARIOS.length, 8);
  assert.equal(Object.keys(PY_DEFINITIONS).length, 12);
  assert.equal(PY_WIDGET_REFERENCES.length, 8);
});

test("the judge reads only what was observed: a moved `actual` FAILS even with ok:true and a matching `expected`", () => {
  const r = judgeWith((i) => {
    const row = i.evidence.definitions.find((d) => d.from === "app.py:5:4 Widget");
    row.actual = "pkg/core.py:2:8"; // __init__: a constructor call must resolve to the class
    row.expected = row.actual;
    row.ok = true;
  });
  assert.equal(statusOf(r, "GJ-PY-ENGINE-DEF-001"), "FAIL");
  assert.equal(overall(r).exitCode, 1);
});

test("tampering the harness's own `expected` fields does not change the verdict", () => {
  const r = judgeWith((i) => {
    for (const d of i.evidence.definitions) d.expected = "nowhere:0:0";
    i.evidence.references.expected = [];
  });
  assert.equal(overall(r).status, "PASS");
});

test("a missing, unexpected or extra definition site FAILS", () => {
  assert.equal(
    statusOf(
      judgeWith((i) => i.evidence.definitions.splice(0, 1)),
      "GJ-PY-ENGINE-DEF-001",
    ),
    "FAIL",
  );
  assert.equal(
    statusOf(
      judgeWith((i) => i.evidence.definitions.push({ from: "app.py:9:4 p", actual: "pkg/core.py:1:6" })),
      "GJ-PY-ENGINE-DEF-001",
    ),
    "FAIL",
  );
});

test("an extra or missing reference, or a reference set for another declaration, FAILS", () => {
  assert.equal(
    statusOf(
      judgeWith((i) => i.evidence.references.actual.push("app.py:9:4")),
      "GJ-PY-ENGINE-REF-001",
    ),
    "FAIL",
  );
  assert.equal(
    statusOf(
      judgeWith((i) => i.evidence.references.actual.pop()),
      "GJ-PY-ENGINE-REF-001",
    ),
    "FAIL",
  );
  assert.equal(
    statusOf(
      judgeWith((i) => (i.evidence.references.definition = "pkg/core.py:2:8")),
      "GJ-PY-ENGINE-REF-001",
    ),
    "FAIL",
  );
});

test("a stdlib import resolved to a path FAILS", () => {
  const r = judgeWith((i) => (assertion(i, "python-stdlib-import-is-external").detail[0].actual = "os.py:1:0"));
  assert.equal(statusOf(r, "GJ-PY-ENGINE-EXTERNAL-001"), "FAIL");
});

test("an incomplete analysis, a shard for a non-Python file, or a wrong analyzer FAILS", () => {
  assert.equal(
    statusOf(
      judgeWith((i) => (i.evidence.analyses[1].reply.status = "partial")),
      "GJ-PY-ENGINE-INDEX-001",
    ),
    "FAIL",
  );
  assert.equal(
    statusOf(
      judgeWith((i) => i.evidence.analyses[0].shardPaths.push("notes.txt")),
      "GJ-PY-ENGINE-INDEX-001",
    ),
    "FAIL",
  );
  assert.equal(
    statusOf(
      judgeWith((i) => (i.evidence.analyses[2].analyzer.id = "typescript")),
      "GJ-PY-ENGINE-INDEX-001",
    ),
    "FAIL",
  );
  assert.equal(
    statusOf(
      judgeWith((i) => (i.evidence.analyses[0].reply.cached = false)),
      "GJ-PY-ENGINE-INDEX-001",
    ),
    "FAIL",
  );
});

test("an engine that is not the lock's, or a build log without INCLUDED or with routing OFF, FAILS", () => {
  const r1 = judgeWith(
    (i) => (assertion(i, "python-engine-in-built-extension-matches-lock").detail[0].sha256 = "0".repeat(64)),
  );
  assert.equal(statusOf(r1, "GJ-PY-ENGINE-IDENTITY-001"), "FAIL");
  const r2 = judgeWith((i) => (i.buildLog = i.buildLog.replace("py flag: routing ON", "py flag: routing OFF")));
  assert.equal(statusOf(r2, "GJ-PY-ENGINE-IDENTITY-001"), "FAIL");
  const r3 = judgeWith((i) => (i.buildLog = "py flag: routing ON\n"));
  assert.equal(statusOf(r3, "GJ-PY-ENGINE-IDENTITY-001"), "FAIL");
  // the lock the judge compares against is the repository's pin
  assert.ok(lockedEngine().some((f) => f.file === "codebaxEngine.js" && /^[0-9a-f]{64}$/.test(f.sha256)));
});

test("a missing build log is NOT_RUN for the identity scenario, never PASS", () => {
  const r = judgeWith((i) => (i.buildLog = null));
  assert.equal(statusOf(r, "GJ-PY-ENGINE-IDENTITY-001"), "NOT_RUN");
  assert.equal(overall(r).status, "NOT_RUN");
});

test("a worker that reached the network, or a CSP violation during analysis, FAILS", () => {
  assert.equal(
    statusOf(
      judgeWith((i) => (i.evidence.workerNegativeControl.serverHits = 1)),
      "GJ-PY-ENGINE-CSP-001",
    ),
    "FAIL",
  );
  assert.equal(
    statusOf(
      judgeWith((i) => i.evidence.workerNetwork.nonExtensionOrigin.push("https://example.invalid/")),
      "GJ-PY-ENGINE-CSP-001",
    ),
    "FAIL",
  );
  assert.equal(
    statusOf(
      judgeWith((i) =>
        assertion(i, "python-no-csp-violation-during-the-analyses").detail.push({ directive: "script-src" }),
      ),
      "GJ-PY-ENGINE-CSP-001",
    ),
    "FAIL",
  );
});

test("a late cancel ack, a published result after cancel, or a lingering worker FAILS", () => {
  const late = judgeWith((i) => (i.evidence.cancelPaused.cancel.ackMs = CANCEL_ACK_BUDGET_MS + 1));
  assert.equal(statusOf(late, "GJ-PY-ENGINE-CANCEL-001"), "FAIL");
  const leaked = judgeWith((i) => (i.evidence.cancelPaused.cancel.resultMessagesAfterCancel = 1));
  assert.equal(statusOf(leaked, "GJ-PY-ENGINE-CANCEL-001"), "FAIL");
  const alive = judgeWith((i) => (i.evidence.cancelPaused.pyWorkerTargetsAliveAfter = 1));
  assert.equal(statusOf(alive, "GJ-PY-ENGINE-CANCEL-001"), "FAIL");
});

test("a harness FAIL fails the gate scenario", () => {
  const r = judgeWith((i) => {
    i.report.verdict = "FAIL";
    i.report.failedAssertions = ["python-cancel-ack-within-250ms"];
  });
  assert.equal(statusOf(r, "GJ-PY-ENGINE-GATE-HARNESS"), "FAIL");
});

test("no report is BLOCKED (exit 2); a run without the Python phase or without its evidence is NOT_RUN (exit 3)", () => {
  const blocked = judgePyEngine({ report: null, evidence: null, buildLog: null });
  assert.deepEqual(overall(blocked), { status: "BLOCKED", exitCode: 2 });
  const notRun = judgePyEngine({
    report: { verdict: "PASS", python: { status: "NOT_RUN" } },
    evidence: null,
    buildLog: null,
  });
  assert.deepEqual(overall(notRun), { status: "NOT_RUN", exitCode: 3 });
  const noEvidence = judgeWith((i) => (i.evidence = null));
  assert.deepEqual(overall(noEvidence), { status: "NOT_RUN", exitCode: 3 });
  const noDefs = judgeWith((i) => delete i.evidence.definitions);
  assert.equal(statusOf(noDefs, "GJ-PY-ENGINE-DEF-001"), "NOT_RUN");
});

test("each negative control is DETECTED only by its own scenario failing", () => {
  for (const [name, c] of Object.entries(PY_CONTROLS)) {
    const r = judgePyEngine(load(), { expect: c.expect });
    assert.deepEqual(pyControlOutcome(name, r), { control: name, detected: true, missed: [] }, name);
  }
  // an unrelated failure does not count as detection
  const unrelated = judgeWith((i) => (i.evidence.workerNegativeControl.serverHits = 1));
  assert.equal(pyControlOutcome("tamper-def-line", unrelated).detected, false);
  // a run that did not judge the scenario does not count either
  const notRun = judgePyEngine(
    { report: null, evidence: null, buildLog: null },
    { expect: PY_CONTROLS["tamper-def-line"].expect },
  );
  assert.equal(pyControlOutcome("tamper-def-line", notRun).detected, false);
  assert.equal(PY_EXPECT.definitions, PY_DEFINITIONS);
});

test("argument parsing: exactly one of --run or --reuse; --run needs its build inputs; unknown controls are refused", () => {
  assert.equal(parsePyArgs(["--reuse", "d"]).reuse, "d");
  assert.throws(() => parsePyArgs([]));
  assert.throws(() => parsePyArgs(["--run", "--reuse", "d"]));
  assert.throws(() => parsePyArgs(["--run", "--ext-dir", "e"]));
  assert.throws(() => parsePyArgs(["--reuse", "d", "--negative-control", "nope"]));
  assert.throws(() => parsePyArgs(["--reuse", "d", "--port", "9333"]));
  const run = parsePyArgs(["--run", "--ext-dir", "e", "--sw-bundle", "s", "--chrome", "c"]);
  assert.deepEqual([run.run, run.extDir, run.swBundle, run.chrome], [true, "e", "s", "c"]);
});
