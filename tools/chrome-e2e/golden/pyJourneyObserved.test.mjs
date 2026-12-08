// The Python G1 journey judges (CIB-103) on a REAL observation (fixtures/py-journey-observed.json: one fresh local run of a Python-routing
// developer build, trimmed, provenance inside), plus deliberately broken variants of it; each variant must FAIL the scenario it breaks.
// No browser, no network. EXPERIMENTAL Python: no accuracy or support claim.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { controlOutcome } from "./controls.mjs";
import { pyFlowsFromReport, tamperedPyExpect } from "./pyJourney.mjs";
import { EXIT, evaluate, overall } from "./report.mjs";
import { PY_EXPECT } from "./scenarios.mjs";

const load = () =>
  JSON.parse(fs.readFileSync(fileURLToPath(new URL("./fixtures/py-journey-observed.json", import.meta.url)), "utf8"));
const judge = (mutate = () => {}, opts = {}) => {
  const fx = load();
  mutate(fx.report.github.informational.pyJourney);
  return evaluate("g1", pyFlowsFromReport(fx.report), { language: "python", pythonBuild: true, ...opts });
};
const failed = (results) => results.filter((r) => r.status === "FAIL").map((r) => r.id);

test("the observation carries its provenance (fresh local run, build tree hash, browser)", () => {
  const p = load()._provenance;
  assert.match(p.gitSha, /^[0-9a-f]{40}$/);
  assert.match(p.buildTreeSha256, /^[0-9a-f]{64}$/);
  assert.match(p.chrome.product, /^Chrome\//);
  assert.equal(load().report.verdict, "PASS");
});

test("the real observation passes every mandatory Python scenario (exit 0)", () => {
  const results = judge();
  for (const r of results.filter((x) => x.mandatory)) assert.equal(r.status, "PASS", `${r.id}: ${r.reasons}`);
  assert.deepEqual(overall(results), { status: "PASS", exitCode: EXIT.PASS });
});

test("broken observation: the definition landed at another commit or line", () => {
  assert.deepEqual(
    failed(
      judge((j) => {
        j.py1.tabUrl = j.py1.tabUrl.replace("#L9", "#L10");
      }),
    ),
    ["GJ-PY-OPEN-001"],
  );
  assert.deepEqual(
    failed(
      judge((j) => {
        j.py2.tabUrl = j.py2.tabUrl.replace("9999999999/", "9999999998/");
      }),
    ),
    ["GJ-PY-OPEN-001"],
  );
});

test("broken observation: the held not-indexed answer is shown instead of the navigation (the re-ask is gone)", () => {
  const results = judge((j) => {
    j.py1.cardsAfterGesture = [{ text: "This version is not indexed yet.", shown: ["Index this version", "Dismiss"] }];
    j.py1.documentRequestsAfterGesture = [];
    j.py1.tabUrl = j.py1.startUrl;
  });
  assert.deepEqual(failed(results), ["GJ-PY-NEXT-001", "GJ-PY-RESULT-001", "GJ-PY-OPEN-001"]);
  assert.equal(controlOutcome("py-reask-off", results).detected, true);
});

test("broken observation: a reload before the gesture, a surviving finished view, a failsafe release, an extra button", () => {
  assert.deepEqual(
    failed(
      judge((j) => {
        j.py2.markerBeforeGesture = null;
      }),
    ),
    ["GJ-PY-NEXT-001"],
  );
  assert.deepEqual(
    failed(
      judge((j) => {
        j.py1.steps.find((s) => s.step === "after-finished-dismiss").cards = [{ text: "x", shown: ["Dismiss"] }];
      }),
    ),
    ["GJ-PY-NEXT-001"],
  );
  assert.deepEqual(
    failed(
      judge((j) => {
        j.py1.tarballHold.releasedBy = "failsafe-30s";
      }),
    ),
    ["GJ-PY-INDEX-003"],
  );
  assert.deepEqual(
    failed(
      judge((j) => {
        j.py2.steps.find((s) => s.step === "job-ended").cards[0].shown.push("Try again");
      }),
    ),
    ["GJ-PY-INDEX-002", "GJ-PY-INDEX-003", "GJ-PY-INDEX-004"],
  );
});

test("broken observation: the idle view survives Dismiss or Escape", () => {
  assert.deepEqual(
    failed(
      judge((j) => {
        j.py1.steps.find((s) => s.step === "after-idle-dismiss").cards = [{ text: "x", shown: ["Start indexing"] }];
      }),
    ),
    ["GJ-PY-IDLE-001"],
  );
  assert.deepEqual(
    failed(
      judge((j) => {
        j.py2.steps.find((s) => s.step === "after-idle-dismiss").cards = [{ text: "x", shown: ["Start indexing"] }];
      }),
    ),
    ["GJ-PY-IDLE-002"],
  );
});

test("the expectation controls are DETECTED on the real observation through GJ-PY-OPEN-001 only", () => {
  for (const name of ["py-wrong-commit", "py-tamper-line"]) {
    const o = controlOutcome(
      name,
      judge(() => {}, { pyExpect: tamperedPyExpect(name, PY_EXPECT.g1) }),
    );
    assert.equal(o.detected, true, name);
    assert.deepEqual(o.unrelatedFailures, [], name);
  }
});
