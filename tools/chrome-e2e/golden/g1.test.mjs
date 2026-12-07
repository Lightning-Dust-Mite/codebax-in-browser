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

// The recorded report (fixtures/g1-observed-report.json) is a real observation. Until it is re-recorded with flow 3 (CIB-103: Escape on the
// finished view, progress samples, the Open tab URL), a SYNTHETIC flow 3 and Open trace are derived from the recorded flow 2 here; a report
// that already carries them is used as recorded.
const load = () => {
  const r = JSON.parse(
    fs.readFileSync(fileURLToPath(new URL("./fixtures/g1-observed-report.json", import.meta.url)), "utf8"),
  );
  const info = r.github.informational;
  if (!info.indexFlowTrace.some((e) => e.step === "progress-samples")) {
    const second = info.indexFlowTrace.slice(5).map((e) => structuredClone(e));
    const ended = second.findIndex((e) => e.step === "job-ended");
    second.splice(
      ended + 1,
      0,
      {
        step: "progress-samples",
        states: ["Indexing 1 of 405 files", "Indexing 130 of 405 files", "Indexing 405 of 405 files"],
      },
      { step: "after-finished-dismiss", cards: [] },
    );
    info.indexFlowTrace.push(...second);
    for (const a of r.assertions.filter((x) => x.id.startsWith("index-flow-2-"))) {
      const c = structuredClone(a);
      c.id = c.id.replace("index-flow-2-", "index-flow-3-").replace("dismissed-by-button", "dismissed-by-escape");
      if (c.detail?.marker === 2) c.detail.marker = 3;
      r.assertions.push(c);
    }
    info.workerApiLog.push({
      ...info.workerApiLog[1],
      url: info.workerApiLog[1].url.replace(/6{40}$/, "7".repeat(40)),
    });
  }
  info.openTrace ??= { url: OPEN_URL, pressed: true };
  return r;
};
const byId = (results, id) => results.find((r) => r.id === id);

test("the real observed harness run passes every judged G1 scenario", () => {
  const results = evaluate("g1", flowsFromReport(load()));
  for (const r of results.filter((x) => x.mandatory)) assert.equal(r.status, "PASS", `${r.id}: ${r.reasons}`);
  assert.equal(results.filter((r) => r.mandatory).length, 11);
  assert.equal(overall(results).exitCode, EXIT.PASS);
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

test("progress: a single state, a decreasing count and a count above its total each FAIL INDEX-003", () => {
  const withStates = (states) => {
    const r = load();
    r.github.informational.indexFlowTrace.find((e) => e.step === "progress-samples").states = states;
    return byId(evaluate("g1", flowsFromReport(r)), "GJ-TS-INDEX-003");
  };
  assert.equal(withStates(["Indexing 5 of 405 files"]).status, "FAIL");
  assert.equal(withStates(["Indexing 5 of 405 files", "Indexing 4 of 405 files"]).status, "FAIL");
  assert.equal(withStates(["Indexing 5 of 405 files", "Indexing 406 of 405 files"]).status, "FAIL");
  assert.equal(withStates([]).status, "FAIL");
  assert.equal(withStates(["Indexing 5 of 405 files", "Indexing 9 of 405 files"]).status, "PASS");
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
