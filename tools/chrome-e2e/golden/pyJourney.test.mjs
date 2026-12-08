// Judges of the Python G1 journey (CIB-103) on hand-built flows, each negative control breaking ONE rule. No browser.
// The replay of a real observation is in pyJourneyObserved.test.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import { CONTROL_EXPECTATIONS, controlOutcome } from "./controls.mjs";
import {
  judgePyCompletion,
  judgePyIndexing,
  judgePyNext,
  judgePyProgress,
  judgePyResult,
  pyFlowsFromReport,
  tamperedPyExpect,
} from "./pyJourney.mjs";
import { EXIT, evaluate, overall } from "./report.mjs";
import { OFFER_SENTENCE, PY_EXPECT, SCENARIOS } from "./scenarios.mjs";

const SHA = { py1: "8".repeat(40), py2: "9".repeat(40) };
const start = (k) => `https://github.com/fixture-owner/fixture-repo/blob/${SHA[k]}/app.py`;
const card = (text, ...shown) => ({ text, shown });
const FINISHED = "(finished text, not judged)";

/** A faithful flow, written from the expectations (the texts of the running and finished cards are placeholders: they are not judged). */
const good = (k) => ({
  error: null,
  offer: [card(OFFER_SENTENCE, "Index this version", "Dismiss")],
  idle: [card(OFFER_SENTENCE, "Start indexing", "Dismiss")],
  afterIdleDismiss: [],
  jobEnded: [card(FINISHED, "Dismiss")],
  afterFinishedDismiss: [],
  finishedDismissedWith: k === "py1" ? "button" : "escape",
  progress: ["(running text)", FINISHED],
  runningCardHasCancel: true,
  tarballHold: { releasedBy: "running-card" },
  marker: k,
  markerExpected: k,
  gestured: true,
  startUrl: start(k),
  cardsAfterGesture: [],
  documentRequests: [
    { url: `https://github.com/fixture-owner/fixture-repo/blob/${SHA[k]}/pkg/core.py`, kind: "page-python-journey" },
  ],
  openUrl: PY_EXPECT.g1.openUrl[k],
  pipelineEvidence: { jobRequests: 1, source: "test" },
});
const flows = (patch = {}) => ({ py1: { ...good("py1"), ...patch }, py2: { ...good("py2"), ...patch } });
const run = (f, opts = {}) => evaluate("g1", f, { language: "python", pythonBuild: true, ...opts });
const statusOf = (results, id) => results.find((r) => r.id === id)?.status;

test("the Python literals are the hand-written ones (ADR-0004: same commit, #L<line> of def helper in pkg/core.py)", () => {
  assert.equal(
    PY_EXPECT.g1.openUrl.py1,
    "https://github.com/fixture-owner/fixture-repo/blob/8888888888888888888888888888888888888888/pkg/core.py#L9",
  );
  assert.equal(
    PY_EXPECT.g1.openUrl.py2,
    "https://github.com/fixture-owner/fixture-repo/blob/9999999999999999999999999999999999999999/pkg/core.py#L9",
  );
  const py = SCENARIOS.filter((s) => s.language === "python").map((s) => s.id);
  assert.deepEqual(py, [
    "GJ-PY-INDEX-001",
    "GJ-PY-INDEX-002",
    "GJ-PY-INDEX-003",
    "GJ-PY-INDEX-004",
    "GJ-PY-IDLE-001",
    "GJ-PY-IDLE-002",
    "GJ-PY-NEXT-001",
    "GJ-PY-RESULT-001",
    "GJ-PY-OPEN-001",
    "GJ-PY-TEXT-001",
    "GJ-PY-USAGES-001",
    "GJ-PY-JOURNEY-001",
  ]);
});

test("a faithful Python journey passes every mandatory scenario; the text and usages gaps stay NOT_RUN", () => {
  const results = run(flows());
  for (const r of results.filter((x) => x.mandatory)) assert.equal(r.status, "PASS", `${r.id}: ${r.reasons}`);
  assert.equal(results.filter((x) => x.mandatory).length, 9);
  for (const id of ["GJ-PY-TEXT-001", "GJ-PY-USAGES-001"]) {
    assert.equal(statusOf(results, id), "NOT_RUN");
    assert.equal(results.find((r) => r.id === id).mandatory, false);
  }
  assert.deepEqual(overall(results), { status: "PASS", exitCode: EXIT.PASS });
});

test("without a Python build the Python scenarios are non-mandatory NOT_RUN, so a TypeScript run keeps its exit code", () => {
  const results = evaluate("g1", flows(), { language: "python" });
  assert.ok(results.every((r) => r.status === "NOT_RUN" && r.mandatory === false));
  assert.equal(overall(results).exitCode, EXIT.NOT_RUN);
});

test("--lang python with no Python flow in the report is a mandatory NOT_RUN (exit 3), never PASS", () => {
  const results = run({});
  assert.ok(results.filter((r) => r.mandatory).every((r) => r.status === "NOT_RUN"));
  assert.deepEqual(overall(results), { status: "NOT_RUN", exitCode: EXIT.NOT_RUN });
  assert.deepEqual(pyFlowsFromReport({}), {});
  assert.deepEqual(pyFlowsFromReport({ github: { informational: { indexFlowTrace: [] } } }), {});
});

test("a blocked Python flow is BLOCKED (exit 2)", () => {
  const results = run({ py1: { blocked: "no engine" }, py2: { blocked: "no engine" } });
  assert.equal(overall(results).exitCode, EXIT.BLOCKED);
});

test("negative control: the job never ended, or ended failed (Try again), or never touched the pipeline", () => {
  assert.equal(judgePyIndexing({ ...good("py1"), jobEnded: null }).ok, false);
  assert.equal(judgePyIndexing({ ...good("py1"), jobEnded: [card("x", "Try again", "Dismiss")] }).ok, false);
  assert.equal(judgePyIndexing({ ...good("py1"), pipelineEvidence: { jobRequests: 0 } }).ok, false);
  assert.equal(judgePyIndexing({ ...good("py1"), idle: [card("x", "Start indexing", "Dismiss", "Cancel")] }).ok, false);
  assert.equal(judgePyIndexing({ ...good("py1"), error: "the start page did not load" }).ok, false);
});

test("negative control: progress without a running card, released by the failsafe, single state, or finished first", () => {
  const e = PY_EXPECT.g1;
  assert.equal(judgePyProgress(good("py1"), e).ok, true);
  assert.equal(judgePyProgress({ ...good("py1"), runningCardHasCancel: false }, e).ok, false);
  assert.equal(judgePyProgress({ ...good("py1"), tarballHold: { releasedBy: "failsafe-30s" } }, e).ok, false);
  assert.equal(judgePyProgress({ ...good("py1"), tarballHold: null }, e).ok, false);
  assert.equal(judgePyProgress({ ...good("py1"), progress: [FINISHED] }, e).ok, false);
  assert.equal(judgePyProgress({ ...good("py1"), progress: [FINISHED, "(running text)"] }, e).ok, false);
  assert.equal(judgePyProgress({ ...good("py1"), progress: ["a", "Indexing 3 of 2 files", FINISHED] }, e).ok, false);
  assert.equal(
    judgePyProgress({ ...good("py1"), progress: ["Indexing 2 of 3 files", "Indexing 1 of 3 files", FINISHED] }, e).ok,
    false,
  );
});

test("negative control: completion with two cards, extra buttons, or a skipped-files claim", () => {
  assert.equal(judgePyCompletion(good("py1")).ok, true);
  assert.equal(judgePyCompletion({ ...good("py1"), jobEnded: [card(FINISHED, "Dismiss"), card("x")] }).ok, false);
  assert.equal(judgePyCompletion({ ...good("py1"), jobEnded: [card(FINISHED, "Dismiss", "Try again")] }).ok, false);
  assert.equal(judgePyCompletion({ ...good("py1"), jobEnded: [card("3 files skipped", "Dismiss")] }).ok, false);
  assert.equal(judgePyCompletion({ ...good("py1"), jobEnded: null }).ok, false);
});

test("negative control: next lookup after a reload, with the held not-indexed answer, or with the finished view left", () => {
  assert.equal(judgePyNext(good("py2")).ok, true);
  assert.equal(judgePyNext({ ...good("py2"), marker: null }).ok, false);
  assert.equal(judgePyNext({ ...good("py2"), afterFinishedDismiss: [card(FINISHED, "Dismiss")] }).ok, false);
  assert.equal(
    judgePyNext({ ...good("py2"), cardsAfterGesture: [card(OFFER_SENTENCE, "Index this version", "Dismiss")] }).ok,
    false,
  );
  assert.equal(judgePyNext({ ...good("py2"), cardsAfterGesture: [card(FINISHED, "Dismiss")] }).ok, false);
  assert.equal(judgePyNext({ ...good("py2"), documentRequests: [{ url: `${start("py2")}#L7` }] }).ok, false);
  assert.equal(judgePyNext({ ...good("py2"), gestured: false }).ok, false);
});

test("negative control: a result card instead of a navigation, no navigation, two navigations, another commit", () => {
  assert.equal(judgePyResult(good("py1")).ok, true);
  assert.equal(judgePyResult({ ...good("py1"), cardsAfterGesture: [card("No definition found.")] }).ok, false);
  assert.equal(
    judgePyResult({
      ...good("py1"),
      cardsAfterGesture: [card("Partial index: definition at pkg/core.py, line 9.", "Open", "Dismiss")],
    }).ok,
    false,
  );
  assert.equal(judgePyResult({ ...good("py1"), documentRequests: [] }).ok, false);
  const twice = [...good("py1").documentRequests, ...good("py1").documentRequests];
  assert.equal(judgePyResult({ ...good("py1"), documentRequests: twice }).ok, false);
  assert.equal(
    judgePyResult({
      ...good("py1"),
      documentRequests: [{ url: `https://github.com/fixture-owner/fixture-repo/blob/${SHA.py2}/pkg/core.py` }],
    }).ok,
    false,
  );
});

test("negative control: an Open URL at another commit, another line, or without the fragment fails GJ-PY-OPEN-001 only", () => {
  for (const openUrl of [
    "https://github.com/fixture-owner/fixture-repo/blob/8888888888888888888888888888888888888889/pkg/core.py#L9",
    "https://github.com/fixture-owner/fixture-repo/blob/8888888888888888888888888888888888888888/pkg/core.py#L10",
    "https://github.com/fixture-owner/fixture-repo/blob/8888888888888888888888888888888888888888/pkg/core.py",
    null,
  ]) {
    const results = run({ ...flows(), py1: { ...good("py1"), openUrl } });
    assert.deepEqual(
      results.filter((r) => r.status === "FAIL").map((r) => r.id),
      ["GJ-PY-OPEN-001"],
      String(openUrl),
    );
  }
});

test("the expectation controls are DETECTED on a faithful journey, and only through GJ-PY-OPEN-001", () => {
  for (const name of ["py-wrong-commit", "py-tamper-line"]) {
    const results = run(flows(), { pyExpect: tamperedPyExpect(name, PY_EXPECT.g1) });
    const o = controlOutcome(name, results);
    assert.equal(o.detected, true, name);
    assert.deepEqual(o.unrelatedFailures, [], name);
  }
  assert.equal(tamperedPyExpect("tamper-line", PY_EXPECT.g1), PY_EXPECT.g1); // a TypeScript control leaves Python alone
});

test("py-reask-off is detected when the held not-indexed answer is shown instead of the navigation", () => {
  const held = {
    cardsAfterGesture: [card(OFFER_SENTENCE, "Index this version", "Dismiss")],
    documentRequests: [],
    openUrl: null,
  };
  const results = run(flows(held));
  const o = controlOutcome("py-reask-off", results);
  assert.equal(o.detected, true);
  assert.deepEqual([...CONTROL_EXPECTATIONS["py-reask-off"]], ["GJ-PY-NEXT-001", "GJ-PY-RESULT-001", "GJ-PY-OPEN-001"]);
  // and NOT detected on a faithful journey
  assert.equal(controlOutcome("py-reask-off", run(flows())).detected, false);
});
