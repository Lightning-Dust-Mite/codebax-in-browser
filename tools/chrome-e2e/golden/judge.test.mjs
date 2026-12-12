// Unit tests of the golden journey judges, registry, status model and negative controls (no browser). The "good" flow below is what the
// founder's live run of CIB-99 observed on github.com (founder-test/screens/real-github-ux/index-done-dismiss.log), written out by hand.
import assert from "node:assert/strict";
import test from "node:test";
import { CONTROLS, parseArgs, tamperedExpect } from "./cli.mjs";
import { EXIT, evaluate, overall } from "./report.mjs";
import { EXPECT, PARTIAL_SENTENCE, SCENARIOS } from "./scenarios.mjs";

const card = (text, ...shown) => ({ text, shown });
const goodFlow = (variant = "dismiss") => ({
  offer: [card("This version is not indexed yet.", "Index this version", "Dismiss")],
  idle: [card("This version is not indexed yet. | Start indexing", "Start indexing", "Dismiss")],
  afterIdleDismiss: [],
  jobEnded: [card(`${PARTIAL_SENTENCE} | ${PARTIAL_SENTENCE}`, "Dismiss")],
  afterFinishedDismiss: variant === "direct" ? null : [],
  next: [card(EXPECT.g2.label, "Open", "Dismiss")],
  progress: [
    "Indexing",
    "Downloading 40.2 KB",
    "Indexing 28 of 98 files (28%)",
    "Indexing 61 of 98 files (62%)",
    "Indexing 87 of 98 files (88%)",
  ],
  marker: "m",
  markerExpected: "m",
  documentRequests: 0,
  openUrl: EXPECT.g2.openUrl,
  pipelineEvidence: { jobRequests: 1, source: "test" },
});
const liveFlows = () => ({
  direct: goodFlow("direct"),
  dismiss: goodFlow("dismiss"),
  escape: goodFlow("escape"),
  "idle-dismiss": { afterIdleDismiss: [] },
  "idle-escape": { afterIdleDismiss: [] },
  "cancel-retry": {
    cancelPressed: true,
    afterCancel: [card("Indexing was cancelled.", "Try again", "Dismiss")],
    retryPressed: true,
    retryRunning: [card("Indexing 3 of 40 files", "Cancel")],
    retryEnded: [card(PARTIAL_SENTENCE, "Dismiss")],
  },
});
const byId = (results, id) => results.find((r) => r.id === id);

test("registry: stable unique ids, literal expectations pinned to the ky commit", () => {
  const ids = SCENARIOS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^GJ-[A-Z]+-[A-Z]+-\d{3}$/);
  assert.equal(EXPECT.g2.label, "Partial index: definition at source/errors/KyError.ts, line 8.");
  assert.equal(
    EXPECT.g2.openUrl,
    "https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/errors/KyError.ts#L8",
  );
  assert.equal(PARTIAL_SENTENCE, "Partial index: definitions are shown only where verified.");
});

test("a faithful live journey passes every judged G2 scenario and the exit code is 0", () => {
  const results = evaluate("g2", liveFlows());
  for (const r of results.filter((x) => x.mandatory)) assert.equal(r.status, "PASS", `${r.id}: ${r.reasons}`);
  assert.deepEqual(overall(results), { status: "PASS", exitCode: EXIT.PASS });
});

test("declared gaps are NOT_RUN and never mandatory; they cannot make a run PASS on their own", () => {
  const results = evaluate("g1", {});
  // CIB-103: GJ-PY-JOURNEY-001 is now the live (G2) Python placeholder; GJ-PY-USAGES-001 is a G1 declared gap
  assert.ok(byId(results, "GJ-PY-USAGES-001").status === "NOT_RUN" && !byId(results, "GJ-PY-USAGES-001").mandatory);
  assert.equal(byId(results, "GJ-PY-JOURNEY-001"), undefined);
  assert.equal(overall(results.filter((r) => !r.mandatory)).status, "NOT_RUN"); // nothing mandatory passed
  assert.equal(overall(results).exitCode, EXIT.NOT_RUN); // mandatory G1 scenarios did not run
  assert.equal(overall([]).exitCode, EXIT.NOT_RUN);
});

test("status priority: FAIL beats BLOCKED beats NOT_RUN", () => {
  const f = { ...liveFlows() };
  f.direct = { blocked: "rate limit" };
  assert.equal(overall(evaluate("g2", f)).exitCode, EXIT.BLOCKED);
  f.escape = { ...goodFlow("escape"), marker: null };
  assert.equal(overall(evaluate("g2", f)).exitCode, EXIT.FAIL);
  const missing = liveFlows();
  delete missing.escape;
  assert.equal(overall(evaluate("g2", missing)).exitCode, EXIT.NOT_RUN);
});

test("negative control: a tampered expected line number fails the suite", () => {
  const tampered = tamperedExpect("tamper-line", "g2");
  assert.match(tampered.label, /line 9\./);
  const results = evaluate("g2", liveFlows(), { expect: tampered });
  assert.equal(byId(results, "GJ-TS-RESULT-001").status, "FAIL");
  assert.equal(overall(results).exitCode, EXIT.FAIL);
});

test("negative control: a wrong-commit Open URL fails the suite, whichever way it is wrong", () => {
  assert.equal(
    overall(evaluate("g2", liveFlows(), { expect: tamperedExpect("wrong-commit", "g2") })).exitCode,
    EXIT.FAIL,
  );
  const wrong = [
    EXPECT.g2.openUrl.replace("3541888878c4d303a8bc2ad61815f4e048f55a5d", "main"),
    EXPECT.g2.openUrl.replace("#L8", "#L9"),
    EXPECT.g2.openUrl.replace("#L8", ""),
    EXPECT.g2.openUrl.replace("KyError.ts", "HTTPError.ts"),
    EXPECT.g2.openUrl.replace("3541888878c4d303a8bc2ad61815f4e048f55a5d", "3541888878c4d303a8bc2ad61815f4e048f55a5e"),
  ];
  for (const url of wrong) {
    const f = liveFlows();
    f.dismiss.openUrl = url;
    assert.equal(byId(evaluate("g2", f), "GJ-TS-OPEN-001").status, "FAIL", url);
  }
});

test("negative control: re-ask disabled (the held not-indexed answer survives) fails NEXT and RESULT", () => {
  const f = liveFlows();
  for (const k of Object.keys(f))
    f[k].next = [card("This version is not indexed yet.", "Index this version", "Dismiss")];
  const results = evaluate("g2", f);
  assert.equal(byId(results, "GJ-TS-NEXT-001").status, "FAIL");
  assert.equal(byId(results, "GJ-TS-RESULT-001").status, "FAIL");
  // and the old finished view still holding the slot is a failure too
  const g = liveFlows();
  g.direct.next = [card(PARTIAL_SENTENCE, "Dismiss")];
  assert.equal(byId(evaluate("g2", g), "GJ-TS-NEXT-001").status, "FAIL");
});

test("a reload between the steps (marker lost or a Document request) fails", () => {
  const f = liveFlows();
  f.direct.marker = null;
  f.dismiss.documentRequests = 1;
  const r = evaluate("g2", f);
  assert.equal(byId(r, "GJ-TS-NEXT-001").status, "FAIL");
  assert.equal(byId(r, "GJ-TS-NEXT-002").status, "FAIL");
});

test("completion: wrong sentence, a Start button, two cards or a skipped-files claim fail", () => {
  const mutate = (fn) => {
    const f = liveFlows();
    fn(f.direct);
    return byId(evaluate("g2", f), "GJ-TS-INDEX-004").status;
  };
  assert.equal(
    mutate((f) => (f.jobEnded = [card("Partial index: some files were skipped", "Dismiss")])),
    "FAIL",
  );
  assert.equal(
    mutate((f) => (f.jobEnded = [card(PARTIAL_SENTENCE, "Dismiss", "Try again")])),
    "FAIL",
  );
  assert.equal(
    mutate((f) => (f.jobEnded = [card(PARTIAL_SENTENCE, "Dismiss"), card("x")])),
    "FAIL",
  );
  assert.equal(
    mutate((f) => (f.jobEnded = [card(`${PARTIAL_SENTENCE} 3 skipped`, "Dismiss")])),
    "FAIL",
  );
  assert.equal(
    mutate((f) => (f.jobEnded = null)),
    "FAIL",
  );
});

test("indexing: a pre-populated index (no job through the pipeline) does not count", () => {
  const f = liveFlows();
  f.direct.pipelineEvidence = { jobRequests: 0, source: "test" };
  assert.equal(byId(evaluate("g2", f), "GJ-TS-INDEX-002").status, "FAIL");
});

test("progress: none, backwards or over-total counts fail", () => {
  const r = (progress) => {
    const f = liveFlows();
    f.direct.progress = progress;
    return byId(evaluate("g2", f), "GJ-TS-INDEX-003").status;
  };
  assert.equal(r(["Indexing"]), "FAIL");
  assert.equal(r(["Indexing 5 of 10 files", "Indexing 4 of 10 files"]), "FAIL");
  assert.equal(r(["Indexing 11 of 10 files"]), "FAIL");
});

test("result: extra or missing buttons and a different label fail", () => {
  const r = (next) => {
    const f = liveFlows();
    f.direct.next = next;
    return byId(evaluate("g2", f), "GJ-TS-RESULT-001").status;
  };
  assert.equal(r([card(EXPECT.g2.label, "Dismiss")]), "FAIL");
  assert.equal(r([card(EXPECT.g2.label, "Open", "Dismiss", "Index this version")]), "FAIL");
  assert.equal(r([card("Partial index: definition at source/errors/KyError.ts, line 80.", "Open", "Dismiss")]), "FAIL");
});

test("cli: arguments and the known negative controls", () => {
  const a = parseArgs([
    "--layer",
    "g1,g3",
    "--lang",
    "ts",
    "--scenario",
    "GJ-TS-OPEN-001",
    "--negative-control",
    "tamper-line",
  ]);
  assert.deepEqual(a.layers, ["g1", "g3"]);
  assert.equal(a.lang, "typescript");
  assert.deepEqual(a.ids, ["GJ-TS-OPEN-001"]);
  assert.throws(() => parseArgs(["--layer", "g9"]));
  assert.throws(() => parseArgs(["--bogus"]));
  assert.deepEqual(Object.keys(CONTROLS).sort(), [
    "py-reask-off",
    "py-tamper-line",
    "py-wrong-commit",
    "reask-off",
    "tamper-line",
    "wrong-commit",
  ]);
});
