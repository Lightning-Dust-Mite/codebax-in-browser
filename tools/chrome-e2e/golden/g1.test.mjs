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

const load = () =>
  JSON.parse(fs.readFileSync(fileURLToPath(new URL("./fixtures/g1-observed-report.json", import.meta.url)), "utf8"));
const byId = (results, id) => results.find((r) => r.id === id);

test("the real observed harness run passes every judged G1 scenario", () => {
  const results = evaluate("g1", flowsFromReport(load()));
  for (const r of results.filter((x) => x.mandatory)) assert.equal(r.status, "PASS", `${r.id}: ${r.reasons}`);
  assert.equal(results.filter((r) => r.mandatory).length, 8);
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
