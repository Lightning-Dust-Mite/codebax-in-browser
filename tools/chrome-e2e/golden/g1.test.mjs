// G1 normalization and judging on a REAL observed harness report (fixtures/g1-observed-report.json), plus negative controls applied to
// that real observation: a build with the re-ask disabled shows the held "not indexed" answer on the next lookup, a tampered expectation
// and a changed label must all FAIL. No browser.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { patchFile, tamperedExpect } from "./cli.mjs";
import { flowsFromReport } from "./g1.mjs";
import { EXIT, evaluate, overall } from "./report.mjs";
import { EXPECT } from "./scenarios.mjs";

const OPEN_URL =
  "https://github.com/fixture-owner/fixture-repo/blob/fedcba0987654321fedcba0987654321fedcba09/src/util.ts#L1";

// fixtures/g1-observed-report.json is a real observation (CIB-103 run: three index flows, progress samples, the Open tab URL).
const load = () =>
  JSON.parse(fs.readFileSync(fileURLToPath(new URL("./fixtures/g1-observed-report.json", import.meta.url)), "utf8"));
const byId = (results, id) => results.find((r) => r.id === id);

test("the real observed harness run passes every judged G1 scenario; the stale and partial scenarios it did not record are NOT_RUN", () => {
  const results = evaluate("g1", flowsFromReport(load()));
  const notRecorded = ["GJ-TS-STALE-001", "GJ-TS-PARTIAL-001"];
  for (const r of results.filter((x) => x.mandatory && !notRecorded.includes(x.id)))
    assert.equal(r.status, "PASS", `${r.id}: ${r.reasons}`);
  for (const id of notRecorded) assert.equal(byId(results, id).status, "NOT_RUN", id);
  assert.equal(results.filter((r) => r.mandatory).length, 13);
  assert.equal(overall(results).exitCode, EXIT.NOT_RUN);
});

test("the literal G1 label is the fixture's definition, line 1", () => {
  const f = flowsFromReport(load());
  assert.ok(f.f1.next[0].text.includes(EXPECT.g1.label));
  assert.equal(EXPECT.g1.label, "Partial index: definition at src/util.ts, line 1.");
});

test("negative control on the real observation: re-ask disabled (held not-indexed answer on the next lookup) fails", () => {
  const r = load();
  for (const e of r.github.informational.indexFlowTrace)
    if (e.step === "next-click")
      e.cards = [{ text: "This version is not indexed yet.", shown: ["Index this version", "Dismiss"] }];
  const results = evaluate("g1", flowsFromReport(r));
  assert.equal(byId(results, "GJ-TS-NEXT-001").status, "FAIL");
  assert.equal(byId(results, "GJ-TS-RESULT-001").status, "FAIL");
  assert.equal(overall(results).exitCode, EXIT.FAIL);
});

test("negative control on the real observation: a tampered expected line number fails", () => {
  const results = evaluate("g1", flowsFromReport(load()), { expect: tamperedExpect("tamper-line", "g1") });
  assert.equal(byId(results, "GJ-TS-RESULT-001").status, "FAIL");
  assert.equal(overall(results).exitCode, EXIT.FAIL);
});

test("a reload after indexing (the harness saw a Document request) fails", () => {
  const r = load();
  r.assertions.find((a) => a.id === "index-flow-1-next-click-works-after-indexing").detail.documentRequestsAfterClick =
    1;
  assert.equal(byId(evaluate("g1", flowsFromReport(r)), "GJ-TS-NEXT-001").status, "FAIL");
});

test("a pre-populated index (no tarball downloaded by the worker) is not the real pipeline", () => {
  const r = load();
  r.github.informational.workerApiLog = [];
  assert.equal(byId(evaluate("g1", flowsFromReport(r)), "GJ-TS-INDEX-002").status, "FAIL");
});

test("an unobserved flow is NOT_RUN, never PASS", () => {
  const r = load();
  r.github.informational.indexFlowTrace = r.github.informational.indexFlowTrace.slice(0, 5); // flow 2 missing
  const results = evaluate("g1", flowsFromReport(r));
  assert.equal(byId(results, "GJ-TS-NEXT-002").status, "NOT_RUN");
  assert.equal(overall(results).exitCode, EXIT.NOT_RUN);
});

test("patchFile requires exactly one occurrence and the re-ask pattern matches the minified wiring", () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/golden-patch-`);
  try {
    fs.writeFileSync(`${dir}/lazy.js`, "a,getHref:()=>location.href,onIndexed:t.drop,coarse:()=>1,b");
    patchFile(dir, "lazy.js", /onIndexed:[A-Za-z_$][\w$]*\.drop,/, "");
    assert.equal(fs.readFileSync(`${dir}/lazy.js`, "utf8"), "a,getHref:()=>location.href,coarse:()=>1,b");
    assert.throws(() => patchFile(dir, "lazy.js", /onIndexed:[A-Za-z_$][\w$]*\.drop,/, ""), /0 occurrences/);
    fs.writeFileSync(`${dir}/lazy.js`, "x.drop,onIndexed:t.drop,onIndexed:u.drop,");
    assert.throws(() => patchFile(dir, "lazy.js", /onIndexed:[A-Za-z_$][\w$]*\.drop,/, ""), /2 occurrences/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("flow 3 and Open are judged: progress states, Escape on the finished view, the Open tab URL", () => {
  const results = evaluate("g1", flowsFromReport(load()));
  for (const id of ["GJ-TS-INDEX-003", "GJ-TS-NEXT-003", "GJ-TS-OPEN-001"]) {
    assert.equal(byId(results, id).status, "PASS", id);
    assert.equal(byId(results, id).mandatory, true, id);
  }
  assert.equal(EXPECT.g1.openUrl, OPEN_URL);
});

test("progress (G1): a running state then a finished state passes; finished only, running only, a repeat and bad counts FAIL", () => {
  const run = "Indexing | Indexing";
  const fin = "Partial index: definitions are shown only where verified.";
  const withTexts = (texts) => {
    const r = load();
    r.github.informational.indexFlowTrace.find((e) => e.step === "progress-samples").texts = texts;
    return byId(evaluate("g1", flowsFromReport(r)), "GJ-TS-INDEX-003");
  };
  assert.equal(withTexts([run, fin]).status, "PASS");
  assert.equal(withTexts([run, "Indexing 9 of 10 files", fin]).status, "PASS");
  assert.equal(withTexts([fin]).status, "FAIL");
  assert.equal(withTexts([run]).status, "FAIL");
  assert.equal(withTexts([fin, run]).status, "FAIL");
  assert.equal(withTexts([run, run, run]).status, "FAIL");
  assert.equal(withTexts([run, "Indexing 5 of 10 files", "Indexing 4 of 10 files", fin]).status, "FAIL");
  assert.equal(withTexts([run, "Indexing 11 of 10 files", fin]).status, "FAIL");
  assert.equal(withTexts([]).status, "FAIL");
});

test("Escape on the finished view: a card still shown afterwards FAILS NEXT-003 and fixes nothing else", () => {
  const r = load();
  const entry = r.github.informational.indexFlowTrace.filter((e) => e.step === "after-finished-dismiss").at(-1);
  entry.cards = [{ text: "Partial index: definitions are shown only where verified.", shown: ["Dismiss"] }];
  const results = evaluate("g1", flowsFromReport(r));
  assert.equal(byId(results, "GJ-TS-NEXT-003").status, "FAIL");
  assert.equal(byId(results, "GJ-TS-OPEN-001").status, "PASS");
});

test("Open: the wrong commit, a missing fragment, no press and no trace each FAIL or are NOT_RUN, never PASS", () => {
  const url = (u) => {
    const r = load();
    r.github.informational.openTrace = { url: u, pressed: u !== null };
    return byId(evaluate("g1", flowsFromReport(r)), "GJ-TS-OPEN-001");
  };
  assert.equal(url(OPEN_URL.replace("fedcba09", "fedcba0a")).status, "FAIL");
  assert.equal(url(OPEN_URL.replace("#L1", "")).status, "FAIL");
  assert.equal(url(OPEN_URL.replace("#L1", "#L2")).status, "FAIL");
  assert.equal(url(null).status, "FAIL");
  const r = load();
  r.github.informational.openTrace = undefined;
  assert.equal(byId(evaluate("g1", flowsFromReport(r)), "GJ-TS-OPEN-001").status, "NOT_RUN");
});

test("negative controls on the G1 observation fail exactly their own scenarios", () => {
  const failed = (results) => results.filter((r) => r.status === "FAIL").map((r) => r.id);
  const flows = flowsFromReport(load());
  assert.deepEqual(failed(evaluate("g1", flows, { expect: tamperedExpect("tamper-line", "g1") })), [
    "GJ-TS-RESULT-001",
  ]);
  assert.deepEqual(failed(evaluate("g1", flows, { expect: tamperedExpect("wrong-commit", "g1") })), ["GJ-TS-OPEN-001"]);
});

test("INDEX-003 needs a running card with a visible Cancel, and a tarball hold not released by the failsafe", () => {
  const judge = (edit) => {
    const r = load();
    edit(r.github.informational);
    return byId(evaluate("g1", flowsFromReport(r)), "GJ-TS-INDEX-003");
  };
  assert.equal(judge(() => {}).status, "PASS");
  const sample = (i) => i.indexFlowTrace.find((e) => e.step === "progress-samples");
  assert.equal(judge((i) => (sample(i).cancelSeen = false)).status, "FAIL");
  assert.equal(judge((i) => delete sample(i).cancelSeen).status, "FAIL");
  assert.equal(judge((i) => (i.tarballHold.releasedBy = "failsafe-30s")).status, "FAIL");
  assert.equal(judge((i) => (i.tarballHold.releasedBy = "running-card-already-recorded")).status, "PASS");
});

test("the recorded hold: the tarball response was released only after the running card was recorded", () => {
  const hold = load().github.informational.tarballHold;
  assert.equal(hold.releasedBy, "running-card");
  assert.ok(hold.runningCardAt >= hold.requestedAt, "the running card was recorded after the request arrived");
  assert.ok(hold.releasedAt >= hold.runningCardAt, "released no earlier than the running card");
});
