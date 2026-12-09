// GJ-TS-STALE-001 and GJ-TS-PARTIAL-001 (CIB-103): judged from the harness assertions and steps a fixture run records (ghPhase negative
// control N1 and the stored partial-index click). Two sources: fixtures/g1-stale-partial-observed.json is the REAL trimmed record of an earlier
// local harness run (PASS); the mutations are applied to it. This is LOCAL_EQUIVALENT evidence of the judges; a PASS of these scenarios on a
// run of the current head is NOT_RUN here.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { flowsFromReport } from "./g1.mjs";
import { EXIT, evaluate, overall } from "./report.mjs";

const load = () =>
  JSON.parse(fs.readFileSync(fileURLToPath(new URL("./fixtures/g1-observed-report.json", import.meta.url)), "utf8"));
const asr = (id, ok, detail = {}) => ({ id, result: ok ? "PASS" : "FAIL", detail });

const real = () =>
  JSON.parse(
    fs.readFileSync(fileURLToPath(new URL("./fixtures/g1-stale-partial-observed.json", import.meta.url)), "utf8"),
  );

test("the REAL recorded stale and partial entries PASS both scenarios", () => {
  const r = load();
  const o = real();
  r.assertions.push(...o.assertions);
  r.github.steps = o.github.steps;
  const results = evaluate("g1", flowsFromReport(r));
  assert.equal(status(r, "GJ-TS-STALE-001"), "PASS");
  assert.equal(status(r, "GJ-TS-PARTIAL-001"), "PASS");
  assert.equal(overall(results).exitCode, EXIT.PASS);
});

function withJourneys(over = {}) {
  const r = load();
  r.github.steps = [{ id: "wrong-sha-hint-refuses-with-the-stale-chip", status: over.chip ?? "PASS", detail: "" }];
  r.assertions.push(
    asr("wrong-sha-hint-never-navigates", over.nav ?? true, { newWorkerApiRequests: over.requests ?? 0 }),
    asr("tier-a-member-access-says-partial-index-text", over.member ?? true),
    asr("tier-a-worker-reply-is-partial-without-external", over.reply ?? true),
    asr("tier-a-click-shows-the-partial-label-and-navigates-nowhere", over.click ?? true),
  );
  return r;
}
function status(r, id) {
  return evaluate("g1", flowsFromReport(r)).find((x) => x.id === id).status;
}

test("stale and partial journeys PASS when the harness recorded them, and the whole G1 run is PASS", () => {
  const results = evaluate("g1", flowsFromReport(withJourneys()));
  for (const r of results.filter((x) => x.mandatory)) assert.equal(r.status, "PASS", `${r.id}: ${r.reasons}`);
  assert.equal(overall(results).exitCode, EXIT.PASS);
});

test("stale journey mutations FAIL: chip missing, navigation, worker request, step absent flow", () => {
  assert.equal(status(withJourneys({ chip: "NOT_VERIFIED" }), "GJ-TS-STALE-001"), "FAIL");
  assert.equal(status(withJourneys({ nav: false }), "GJ-TS-STALE-001"), "FAIL");
  assert.equal(status(withJourneys({ requests: 1 }), "GJ-TS-STALE-001"), "FAIL");
});

test("partial journey mutations FAIL: member text, worker reply, click each", () => {
  assert.equal(status(withJourneys({ member: false }), "GJ-TS-PARTIAL-001"), "FAIL");
  assert.equal(status(withJourneys({ reply: false }), "GJ-TS-PARTIAL-001"), "FAIL");
  assert.equal(status(withJourneys({ click: false }), "GJ-TS-PARTIAL-001"), "FAIL");
});

test("a partial flow missing one assertion FAILs; missing every assertion is NOT_RUN, never PASS", () => {
  const r = withJourneys();
  r.assertions = r.assertions.filter((a) => a.id !== "tier-a-worker-reply-is-partial-without-external");
  assert.equal(status(r, "GJ-TS-PARTIAL-001"), "FAIL");
  assert.equal(status(load(), "GJ-TS-PARTIAL-001"), "NOT_RUN");
  assert.equal(status(load(), "GJ-TS-STALE-001"), "NOT_RUN");
});

test("hover is a declared gap: NOT_RUN and not mandatory", () => {
  const h = evaluate("g1", flowsFromReport(load())).find((x) => x.id === "GJ-TS-HOVER-001");
  assert.equal(h.status, "NOT_RUN");
  assert.equal(h.mandatory, false);
});
