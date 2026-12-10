import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import {
  BUDGET_MS,
  buildReport,
  DEFAULT_OFFSETS,
  EXIT_INCOMPLETE,
  exitCodeFor,
  judgeRun,
  latenciesOf,
  makeFiles,
  manyFilesTarball,
  offsetSchedule,
  parseOffsets,
  phaseFields,
  reportProblems,
  summarizeOffsets,
  unmeasurableOffsets,
  withFinalSlot,
} from "./cancelLoad.mjs";

const SHA = "c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00";
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");

// ---- tarball generator ----------------------------------------------------------------------------------------------------------------
test("makeFiles: deterministic in (count, bytesPerFile, seed), distinct per seed, exact sizes, unique short .ts paths", () => {
  const a = makeFiles({ count: 250, bytesPerFile: 300, seed: 7 });
  assert.deepEqual(a, makeFiles({ count: 250, bytesPerFile: 300, seed: 7 }));
  assert.notDeepEqual(a, makeFiles({ count: 250, bytesPerFile: 300, seed: 8 }));
  const names = Object.keys(a);
  assert.equal(names.length, 250);
  assert.ok(names.every((n) => /^src\/d\d\d\/f\d{5}\.ts$/.test(n)));
  assert.ok(
    Object.values(a).every((t) => Buffer.byteLength(t) === 300 && t.endsWith("\n") && !t.slice(0, -1).includes("\n")),
  );
  assert.ok(new Set(Object.values(a)).size === 250, "files differ from one another");
  assert.equal(new Set(names.map((n) => n.slice(4, 7))).size, 100, "spread over 100 directories");
});

test("makeFiles refuses a non-positive count and a tiny file size", () => {
  assert.throws(() => makeFiles({ count: 0, bytesPerFile: 100 }), /count/);
  assert.throws(() => makeFiles({ count: 1, bytesPerFile: 8 }), /bytesPerFile/);
});

test("manyFilesTarball: byte-identical for the same inputs and every file readable back under the wrapper directory", () => {
  const args = { root: `cancel-${SHA}`, count: 40, bytesPerFile: 200, seed: 3 };
  const gz = manyFilesTarball(args);
  assert.equal(sha256(gz), sha256(manyFilesTarball(args)));
  const tar = gunzipSync(gz);
  const files = makeFiles(args);
  let at = 512; // past the wrapper directory header
  let n = 0;
  while (tar[at] !== 0) {
    const name = tar
      .subarray(at, at + 100)
      .toString("utf8")
      .replace(/\0.*$/s, "");
    const size = Number.parseInt(tar.subarray(at + 124, at + 135).toString("ascii"), 8);
    assert.equal(tar.subarray(at + 512, at + 512 + size).toString("utf8"), files[name.slice(`cancel-${SHA}/`.length)]);
    at += 512 + Math.ceil(size / 512) * 512;
    n++;
  }
  assert.equal(n, 40);
  assert.ok(gz.length < tar.length, "the archive compresses, but nowhere near the 200x inflate-ratio cap");
  assert.ok(tar.length / gz.length < 50);
});

// ---- offset schedule --------------------------------------------------------------------------------------------------------------------
test("parseOffsets: a comma list of non-negative integers, the fallback when absent, a refusal for anything else", () => {
  assert.deepEqual(parseOffsets("100, 250,0", [1]), [100, 250, 0]);
  assert.deepEqual(parseOffsets(undefined, [5, 6]), [5, 6]);
  assert.deepEqual(parseOffsets("", [5, 6]), [5, 6]);
  for (const bad of ["1,,2", "-5", "1.5", "abc", "10,x"])
    assert.throws(() => parseOffsets(bad, [1]), /bad cancel offsets/);
  const fb = [1, 2];
  parseOffsets(undefined, fb).push(9);
  assert.deepEqual(fb, [1, 2], "the fallback is copied, never handed out");
});

test("offsetSchedule: download before extract, offsets ascending, reps innermost, every combination exactly once", () => {
  const s = offsetSchedule({ offsets: { download: [1000, 250, 100], extract: [2000] }, reps: 2 });
  assert.deepEqual(s, [
    { phase: "download", afterMs: 100, rep: 0 },
    { phase: "download", afterMs: 100, rep: 1 },
    { phase: "download", afterMs: 250, rep: 0 },
    { phase: "download", afterMs: 250, rep: 1 },
    { phase: "download", afterMs: 1000, rep: 0 },
    { phase: "download", afterMs: 1000, rep: 1 },
    { phase: "extract", afterMs: 2000, rep: 0 },
    { phase: "extract", afterMs: 2000, rep: 1 },
  ]);
  const d = DEFAULT_OFFSETS;
  assert.equal(offsetSchedule({ offsets: d, reps: 3 }).length, 3 * (d.download.length + d.extract.length));
});

test("offsetSchedule refuses zero reps and tolerates a phase with no offsets", () => {
  assert.throws(() => offsetSchedule({ offsets: DEFAULT_OFFSETS, reps: 0 }), /reps/);
  assert.deepEqual(offsetSchedule({ offsets: { download: [10] }, reps: 1 }), [
    { phase: "download", afterMs: 10, rep: 0 },
  ]);
});

// ---- latencies and summaries ------------------------------------------------------------------------------------------------------------
test("latenciesOf: the three differences from the stamps, rounded to 0.01, null where a stamp is missing", () => {
  assert.deepEqual(latenciesOf({ dueAt: 1000, firedAt: 1012.345, rxAt: 1020, ackAt: 1031.5 }), {
    fireLateMs: 12.35,
    cancelCallMs: 11.5,
    dueToAckMs: 31.5,
  });
  assert.deepEqual(latenciesOf({ dueAt: 1000, firedAt: 1005 }), {
    fireLateMs: 5,
    cancelCallMs: null,
    dueToAckMs: null,
  });
  assert.deepEqual(latenciesOf({ dueAt: Number.NaN, firedAt: 1, rxAt: 2, ackAt: 3 }), {
    fireLateMs: null,
    cancelCallMs: 1,
    dueToAckMs: null,
  });
});

const good = {
  phase: "download",
  phaseAtDue: "downloading",
  phaseSource: "worker-at-fire",
  cancelDelivered: true,
  dueToAckMs: 40,
  endedPhase: "cancelled",
  slotFree: true,
  offscreenCreateCalls: 0,
  offscreenContexts: 0,
};

test("judgeRun: measured needs a delivered cancel to a running job and a non-negative ack time; the invariants are separate", () => {
  assert.deepEqual(judgeRun(good), {
    measured: true,
    inPhase: true,
    outOfPhaseReason: null,
    endedCancelled: true,
    slotFree: true,
    offscreenNeverCreated: true,
    phaseDisagrees: false,
  });
  assert.equal(judgeRun({ ...good, cancelDelivered: false }).measured, false);
  assert.equal(judgeRun({ ...good, finishedBeforeCancel: true }).measured, false);
  assert.equal(judgeRun({ ...good, dueToAckMs: null }).measured, false);
  assert.equal(judgeRun({ ...good, dueToAckMs: -1 }).measured, false);
  assert.equal(judgeRun({ ...good, dueToAckMs: 0 }).measured, true);
  for (const phase of ["failed", "complete", "partial", "downloading", undefined])
    assert.equal(judgeRun({ ...good, endedPhase: phase }).endedCancelled, false);
  assert.equal(judgeRun({ ...good, slotFree: undefined }).slotFree, false);
  assert.equal(judgeRun({ ...good, offscreenCreateCalls: 1 }).offscreenNeverCreated, false);
  assert.equal(
    judgeRun({ ...good, offscreenCreateCalls: undefined }).offscreenNeverCreated,
    false,
    "unknown is not never",
  );
});

test("summarizeOffsets: max and P95 per (phase, offset) over measured runs only, plus the over-budget count", () => {
  const run = (phase, afterMs, dueToAckMs, extra = {}) => ({
    ...good,
    phase,
    afterMs,
    dueToAckMs,
    fireLateMs: 1,
    cancelCallMs: dueToAckMs - 1,
    phaseAtDue: phase === "download" ? "downloading" : "extracting",
    ...extra,
  });
  const out = summarizeOffsets([
    run("download", 100, 30),
    run("download", 100, 300),
    run("download", 100, 9999, { finishedBeforeCancel: true }),
    run("extract", 500, 80, { phaseAtDue: "downloading" }),
    run("download", 250, 250),
    run("download", 250, 250.01),
  ]);
  assert.equal(out.length, 3);
  assert.deepEqual(
    [out[2].afterMs, out[2].scheduled, out[2].overBudget],
    [250, 2, 1],
    "exactly 250 ms is within the budget",
  );
  const [d, e] = [out[0], out[1]];
  assert.deepEqual(
    [d.phase, d.afterMs, d.scheduled, d.measured, d.out_of_phase, d.overBudget],
    ["download", 100, 3, 2, 0, 1],
  );
  assert.equal(d.dueToAckMs.max, 300);
  assert.equal(d.dueToAckMs.p95, 300);
  assert.equal(d.dueToAckMs.n, 2);
  assert.deepEqual([e.phase, e.measured, e.out_of_phase, e.overBudget], ["extract", 0, 1, 0]);
  assert.equal(BUDGET_MS, 250);
  assert.equal(summarizeOffsets([]).length, 0);
});

test("summarizeOffsets: an offset whose runs were all unusable still appears, with measured 0 and no latency summary", () => {
  const [o] = summarizeOffsets([{ ...good, phase: "extract", afterMs: 4000, cancelDelivered: false }]);
  assert.deepEqual([o.scheduled, o.measured, o.dueToAckMs], [1, 0, { n: 0 }]);
});

// ---- report -----------------------------------------------------------------------------------------------------------------------------
const mk = (phase, afterMs, over = {}) => ({
  ...good,
  phase,
  afterMs,
  rep: 0,
  fireLateMs: 2,
  cancelCallMs: 20,
  phaseAtDue: phase === "download" ? "downloading" : "extracting",
  phaseSource: "worker-at-fire",
  ...over,
});
const meta = { build: { label: "x" }, params: { reps: 1 }, env: {}, startedAt: "t0", finishedAt: "t1" };

test("buildReport: complete only when every planned run ran and every offset has a measured run; max and p95 per offset", () => {
  const runs = [mk("download", 100, { dueToAckMs: 30 }), mk("download", 100, { dueToAckMs: 90 }), mk("extract", 500)];
  const r = buildReport({ ...meta, runs, planned: 3 });
  assert.equal(r.outcome, "complete");
  assert.deepEqual([r.schema, r.kind, r.budgetMs, r.planned, r.executed], [1, "cancelLoad", 250, 3, 3]);
  assert.equal(r.offsets[0].dueToAckMs.max, 90);
  assert.equal(r.offsets[0].dueToAckMs.p95, 90);
  assert.deepEqual(reportProblems(r), []);
  assert.equal(buildReport({ ...meta, runs, planned: 4 }).outcome, "incomplete", "a planned run is missing");
  assert.equal(buildReport({ ...meta, runs: [], planned: 0 }).outcome, "incomplete");
  const unmeasured = [...runs, mk("extract", 1000, { cancelDelivered: false })];
  assert.equal(
    buildReport({ ...meta, runs: unmeasured, planned: 4 }).outcome,
    "incomplete",
    "an offset without a measurement",
  );
  const oneOfTwo = [...runs, mk("extract", 1000), mk("extract", 1000, { finishedBeforeCancel: true })];
  assert.equal(
    buildReport({ ...meta, runs: oneOfTwo, planned: 5 }).outcome,
    "complete",
    "one measured run per offset is enough",
  );
});

test("buildReport: the invariants are reported apart from the outcome and each one is checked", () => {
  const base = [mk("download", 100), mk("extract", 500)];
  assert.deepEqual(buildReport({ ...meta, runs: base, planned: 2 }).invariants, {
    allEndedCancelled: true,
    allSlotsFree: true,
    offscreenNeverCreated: true,
    ok: true,
  });
  const bad = (over) => buildReport({ ...meta, runs: [base[0], { ...base[1], ...over }], planned: 2 });
  const r1 = bad({ endedPhase: "failed" });
  assert.deepEqual([r1.outcome, r1.invariants.allEndedCancelled, r1.invariants.ok], ["incomplete", false, false]);
  const r2 = bad({ slotFree: false });
  assert.deepEqual(
    [r2.outcome, r2.invariants.ok],
    ["complete", false],
    "the slot and offscreen invariants never change the outcome",
  );
  assert.equal(bad({ slotFree: false }).invariants.allSlotsFree, false);
  assert.equal(bad({ offscreenCreateCalls: 1 }).invariants.offscreenNeverCreated, false);
  assert.equal(buildReport({ ...meta, runs: [], planned: 1 }).invariants.ok, false);
});

test("reportProblems: names each broken part of the schema and accepts a well-formed report", () => {
  const ok = buildReport({ ...meta, runs: [mk("download", 100)], planned: 1 });
  assert.deepEqual(reportProblems(ok), []);
  assert.deepEqual(reportProblems(null), ["not an object"]);
  assert.ok(reportProblems({ ...ok, schema: 2 }).includes("schema must be 1"));
  assert.ok(reportProblems({ ...ok, kind: "other" }).includes("kind must be cancelLoad"));
  assert.ok(reportProblems({ ...ok, outcome: "done" }).includes("outcome must be complete or incomplete"));
  assert.ok(reportProblems({ ...ok, budgetMs: 100 }).includes("budgetMs must be 250"));
  assert.ok(reportProblems({ ...ok, offsets: undefined }).includes("offsets and runs must be arrays"));
  assert.ok(reportProblems({ ...ok, offsets: [{ ...ok.offsets[0], phase: "x" }] }).includes("offset phase x"));
  assert.ok(reportProblems({ ...ok, offsets: [{ ...ok.offsets[0], afterMs: 1.5 }] }).includes("offset afterMs"));
  assert.ok(
    reportProblems({ ...ok, offsets: [{ ...ok.offsets[0], dueToAckMs: { n: 0 } }] }).includes(
      "measured offset lacks max/p95",
    ),
  );
  assert.ok(
    reportProblems({ ...ok, offsets: [{ ...ok.offsets[0], dueToAckMs: { n: 1, max: 5 } }] }).includes(
      "measured offset lacks max/p95",
    ),
  );
  assert.ok(
    reportProblems({ ...ok, offsets: [{ ...ok.offsets[0], dueToAckMs: { n: 1, p95: 5 } }] }).includes(
      "measured offset lacks max/p95",
    ),
  );
  const unmeasured = buildReport({ ...meta, runs: [mk("download", 100, { cancelDelivered: false })], planned: 1 });
  assert.deepEqual(reportProblems(unmeasured), [], "an offset with nothing measured is a valid incomplete report");
  const lie = { ...ok, planned: 2 };
  assert.ok(
    reportProblems(lie).includes("complete outcome without the planned in-phase measured runs for every offset"),
  );
  const lie2 = { ...ok, offsets: [{ ...ok.offsets[0], measured: 0, dueToAckMs: { n: 0 } }] };
  assert.ok(
    reportProblems(lie2).includes("complete outcome without the planned in-phase measured runs for every offset"),
  );
});

// ---- the phase gate (CIB-26 review): only in-phase, cancelled runs count -------------------------------------------------------------------
test("judgeRun: a run is in phase only when it fired in the intended phase of its own driver phase", () => {
  const ex = { ...good, phase: "extract", phaseAtDue: "extracting" };
  assert.deepEqual(
    [judgeRun(good).inPhase, judgeRun(good).measured, judgeRun(good).outOfPhaseReason],
    [true, true, null],
  );
  assert.deepEqual([judgeRun(ex).inPhase, judgeRun(ex).measured], [true, true]);
  const wrong = judgeRun({ ...good, phaseAtDue: "extracting" });
  assert.deepEqual(
    [wrong.inPhase, wrong.measured],
    [false, false],
    "an extract-phase fire does not count for a download offset",
  );
  assert.match(wrong.outOfPhaseReason, /extracting.*downloading/);
  const early = judgeRun({ ...ex, phaseAtDue: "downloading" });
  assert.deepEqual(
    [early.inPhase, early.measured],
    [false, false],
    "an extract offset that fired while still downloading",
  );
  for (const nul of [null, undefined]) {
    const j = judgeRun({ ...good, phaseAtDue: nul });
    assert.deepEqual([j.inPhase, j.measured], [false, false], "a null phase at fire is out of phase");
    assert.match(j.outOfPhaseReason, /unknown/);
  }
  assert.equal(judgeRun({ ...good, phase: "other" }).measured, false);
  for (const endedPhase of ["failed", "complete", "partial", "downloading", null, undefined])
    assert.equal(judgeRun({ ...good, endedPhase }).measured, false, `ended ${endedPhase} is not measured`);
});

test("summarizeOffsets: out_of_phase counts every run outside the intended phase, scheduled still counts all, latencies skip them", () => {
  const r = (afterMs, dueToAckMs, extra = {}) => ({
    ...good,
    phase: "extract",
    phaseAtDue: "extracting",
    afterMs,
    dueToAckMs,
    ...extra,
  });
  const [o] = summarizeOffsets([
    r(500, 40),
    r(500, 900, { phaseAtDue: "downloading" }),
    r(500, 800, { phaseAtDue: null }),
    r(500, 700, { endedPhase: "failed" }),
  ]);
  assert.deepEqual([o.scheduled, o.measured, o.out_of_phase], [4, 1, 2]);
  assert.deepEqual(
    [o.dueToAckMs.n, o.dueToAckMs.max, o.overBudget],
    [1, 40, 0],
    "out-of-phase and not-cancelled runs never reach the latencies",
  );
});

const planned2 = {
  build: { label: "x" },
  params: { reps: 2, offsets: { download: [100], extract: [500] } },
  env: {},
  startedAt: "t0",
  finishedAt: "t1",
};
const full = () => [
  mk("download", 100),
  mk("download", 100, { rep: 1 }),
  mk("extract", 500),
  mk("extract", 500, { rep: 1 }),
];
const wrongPhase = (runs, i, phaseAtDue) => runs.map((r, j) => (j === i ? { ...r, phaseAtDue } : r));

test("buildReport: complete needs the planned number of in-phase measured runs at EVERY offset", () => {
  assert.equal(buildReport({ ...planned2, runs: full(), planned: 4 }).outcome, "complete");
  // boundary: one run short of the planned count at one offset
  const short = wrongPhase(full(), 3, "downloading");
  const r = buildReport({ ...planned2, runs: short, planned: 4 });
  assert.equal(r.outcome, "incomplete");
  assert.deepEqual([r.offsets[0].measured, r.offsets[0].out_of_phase], [2, 0]);
  assert.deepEqual([r.offsets[1].measured, r.offsets[1].out_of_phase], [1, 1]);
  // mixed: every offset has a measured run, but not reps of them
  assert.equal(
    buildReport({ ...planned2, runs: wrongPhase(full(), 1, "extracting"), planned: 4 }).outcome,
    "incomplete",
  );
  // null phase
  assert.equal(buildReport({ ...planned2, runs: wrongPhase(full(), 0, null), planned: 4 }).outcome, "incomplete");
  // ended not cancelled
  assert.equal(
    buildReport({ ...planned2, runs: full().map((x, i) => (i === 2 ? { ...x, endedPhase: "failed" } : x)), planned: 4 })
      .outcome,
    "incomplete",
  );
  // extra in-phase runs beyond reps do not hurt
  assert.equal(
    buildReport({ ...planned2, runs: [...full(), mk("extract", 500, { rep: 2 })], planned: 5 }).outcome,
    "complete",
  );
  // reps unknown or a planned offset never run
  assert.equal(
    buildReport({ ...planned2, params: { offsets: planned2.params.offsets }, runs: full(), planned: 4 }).outcome,
    "incomplete",
  );
  assert.equal(
    buildReport({
      ...planned2,
      params: { reps: 2, offsets: { download: [100, 250], extract: [500] } },
      runs: full(),
      planned: 4,
    }).outcome,
    "incomplete",
  );
});

test("buildReport: all runs out of phase is incomplete, and every run is kept with its reason", () => {
  const bad = full().map((r) => ({ ...r, phaseAtDue: r.phase === "download" ? "extracting" : null }));
  const r = buildReport({ ...planned2, runs: bad, planned: 4 });
  assert.equal(r.outcome, "incomplete");
  assert.deepEqual(
    r.offsets.map((o) => [o.measured, o.out_of_phase, o.scheduled]),
    [
      [0, 2, 2],
      [0, 2, 2],
    ],
  );
  assert.equal(r.runs.length, 4);
  assert.ok(r.runs.every((x) => x.outOfPhase === true && typeof x.outOfPhaseReason === "string"));
  assert.match(r.runs[0].outOfPhaseReason, /extracting/);
  assert.match(r.runs[2].outOfPhaseReason, /unknown/);
  const ok = buildReport({ ...planned2, runs: full(), planned: 4 });
  assert.ok(ok.runs.every((x) => x.outOfPhase === false && x.outOfPhaseReason === null));
  assert.deepEqual(reportProblems(r), []);
});

test("reportProblems: a complete outcome with fewer than params.reps measured runs at an offset is a lie", () => {
  const ok = buildReport({ ...planned2, runs: full(), planned: 4 });
  assert.deepEqual(reportProblems(ok), []);
  const lie = { ...ok, offsets: ok.offsets.map((o, i) => (i === 0 ? { ...o, measured: 1 } : o)) };
  assert.ok(
    reportProblems(lie).includes("complete outcome without the planned in-phase measured runs for every offset"),
  );
  assert.ok(
    reportProblems({ ...ok, params: {} }).includes(
      "complete outcome without the planned in-phase measured runs for every offset",
    ),
  );
});

test("summarizeOffsets: with n >= 20 the P95 is the nearest rank and is not the max", () => {
  const runs = Array.from({ length: 20 }, (_, i) => ({ ...good, phase: "download", afterMs: 100, dueToAckMs: i + 1 }));
  runs[19].dueToAckMs = 1000;
  const [o] = summarizeOffsets(runs);
  assert.deepEqual([o.dueToAckMs.n, o.dueToAckMs.p95, o.dueToAckMs.max], [20, 19, 1000]);
  assert.equal(o.overBudget, 1);
});

// ---- CIB-26 harness fix: offsets inside the extract phase, in-phase-only offscreen invariant, structural exit code ----------------------
test("DEFAULT_OFFSETS: every extract offset is inside the ~1.1 s extract phase of the 20,000-file archive; download offsets unchanged", () => {
  assert.deepEqual(DEFAULT_OFFSETS.extract, [150, 300, 500, 750, 1000]);
  assert.deepEqual(DEFAULT_OFFSETS.download, [100, 250, 500, 1000, 2000]);
  assert.ok(DEFAULT_OFFSETS.extract.every((ms) => ms >= 150 && ms <= 1000));
});

test("judgeRun: a document created in a run that reached indexing is out of phase, not an invariant violation", () => {
  const late = judgeRun({
    ...good,
    phase: "extract",
    phaseAtDue: "indexing",
    offscreenCreateCalls: 1,
    offscreenContexts: 1,
  });
  assert.equal(late.inPhase, false);
  assert.equal(late.offscreenNeverCreated, null, "not applicable out of phase");
  const inPhaseCreate = judgeRun({ ...good, phase: "extract", phaseAtDue: "extracting", offscreenCreateCalls: 1 });
  assert.equal(inPhaseCreate.offscreenNeverCreated, false, "created in phase is a violation");
});

test("judgeRun: a stale context from an earlier run is not a creation (creates delta 0 stays true, contexts is data)", () => {
  assert.equal(judgeRun({ ...good, offscreenCreateCalls: 0, offscreenContexts: 1 }).offscreenNeverCreated, true);
});

test("buildReport: seeded out-of-phase create keeps the invariant, counts out_of_phase; in-phase create fails it", () => {
  const outOfPhase = mk("extract", 500, {
    phaseAtDue: "indexing",
    offscreenCreateCalls: 1,
    offscreenContexts: 1,
  });
  const r = buildReport({ ...meta, runs: [mk("download", 100), outOfPhase], planned: 2 });
  assert.equal(r.invariants.offscreenNeverCreated, true);
  assert.equal(r.outOfPhaseRuns, 1);
  assert.equal(r.offsets.find((o) => o.phase === "extract").out_of_phase, 1);
  const inPhase = mk("extract", 500, { offscreenCreateCalls: 1 });
  const r2 = buildReport({ ...meta, runs: [mk("download", 100), inPhase], planned: 2 });
  assert.equal(r2.invariants.offscreenNeverCreated, false);
  assert.equal(r2.invariants.ok, false);
});

test("buildReport: a planned offset with 0 measured stays in the report, makes the outcome incomplete and is named unmeasurable", () => {
  const params = { reps: 2, offsets: { download: [100], extract: [500, 4000] } };
  const runs = [
    mk("download", 100),
    mk("download", 100, { rep: 1 }),
    mk("extract", 500),
    mk("extract", 500, { rep: 1 }),
    mk("extract", 4000, { phaseAtDue: "indexing" }),
    mk("extract", 4000, { phaseAtDue: "indexing", rep: 1 }),
  ];
  const r = buildReport({ ...meta, params, runs, planned: 6 });
  assert.equal(r.outcome, "incomplete");
  const o = r.offsets.find((x) => x.afterMs === 4000);
  assert.deepEqual([o.scheduled, o.measured, o.out_of_phase], [2, 0, 2]);
  assert.deepEqual(r.unmeasurableOffsets, [{ phase: "extract", afterMs: 4000, scheduled: 2 }]);
  assert.equal(exitCodeFor(r), EXIT_INCOMPLETE);
});

test("exitCodeFor: only a complete report exits 0; every incomplete cause exits with the distinct code", () => {
  assert.equal(EXIT_INCOMPLETE, 3);
  const params = { reps: 2, offsets: { download: [100], extract: [500] } };
  const runs = () => [
    mk("download", 100),
    mk("download", 100, { rep: 1 }),
    mk("extract", 500),
    mk("extract", 500, { rep: 1 }),
  ];
  const at = (f) => buildReport({ ...meta, params, runs: f(runs()), planned: 4 });
  const done = at((r) => r);
  assert.equal(done.outcome, "complete");
  assert.equal(exitCodeFor(done), 0);
  const partialOutOfPhase = at((r) => r.map((x, i) => (i === 3 ? { ...x, phaseAtDue: "indexing" } : x)));
  const notCancelled = at((r) => r.map((x, i) => (i === 0 ? { ...x, endedPhase: "failed" } : x)));
  const allOutOfPhase = at((r) => r.map((x, i) => (i >= 2 ? { ...x, phaseAtDue: "indexing" } : x)));
  const offsetWithoutRuns = buildReport({ ...meta, params, runs: runs().slice(0, 2), planned: 4 });
  for (const r of [partialOutOfPhase, notCancelled, allOutOfPhase, offsetWithoutRuns]) {
    assert.equal(r.outcome, "incomplete");
    assert.equal(exitCodeFor(r), EXIT_INCOMPLETE);
  }
  assert.deepEqual(partialOutOfPhase.unmeasurableOffsets, [], "still informative: not structural");
});

test("unmeasurableOffsets: only offsets with scheduled runs, none measured and all out of phase", () => {
  const offs = [
    { phase: "extract", afterMs: 1, scheduled: 3, measured: 0, out_of_phase: 3 },
    { phase: "extract", afterMs: 2, scheduled: 3, measured: 0, out_of_phase: 2 },
    { phase: "extract", afterMs: 3, scheduled: 3, measured: 1, out_of_phase: 2 },
    { phase: "extract", afterMs: 4, scheduled: 0, measured: 0, out_of_phase: 0 },
  ];
  assert.deepEqual(unmeasurableOffsets(offs), [{ phase: "extract", afterMs: 1, scheduled: 3 }]);
});

// ---- the worker's own phase marks (CIB-26): judged at the due time, fire phase / poll / round trip are data ----------------------------
test("phaseFields: the marks give the phase at due and at fire; poll and round trip are kept apart; disagreement is fire vs poll only", () => {
  assert.deepEqual(
    phaseFields({
      polled: "downloading",
      atDue: "downloading",
      atFire: "extracting",
      roundtrip: "indexing",
      source: "worker-at-fire",
    }),
    {
      phaseAtDue: "downloading",
      phaseAtFire: "extracting",
      phaseAtFirePolled: "downloading",
      phaseRoundtrip: "indexing",
      phaseSource: "worker-at-fire",
      phaseDisagrees: true,
    },
  );
  const noPoll = phaseFields({ polled: null, atDue: "extracting", atFire: "extracting", source: "worker-at-fire" });
  assert.deepEqual(
    [noPoll.phaseAtDue, noPoll.phaseDisagrees],
    ["extracting", false],
    "an unseen poll is not a disagreement",
  );
  const noMarks = phaseFields({ polled: "extracting", atDue: null, atFire: null, source: "worker-at-fire" });
  assert.deepEqual(
    [noMarks.phaseAtDue, noMarks.phaseAtFire, noMarks.phaseSource, noMarks.phaseDisagrees],
    [null, null, "worker-at-fire", false],
    "without a mark the poll never becomes the phase",
  );
  assert.equal(phaseFields({ polled: 5, atDue: 7, atFire: undefined }).phaseAtDue, null);
});

test("blocked worker: due in extracting, fired after the job moved on to indexing -> in phase at due, measured, fire phase kept as data", () => {
  const run = mk("extract", 500, {
    ...phaseFields({
      polled: "extracting",
      atDue: "extracting",
      atFire: "indexing",
      roundtrip: "indexing",
      source: "worker-at-fire",
    }),
  });
  const j = judgeRun(run);
  assert.deepEqual([j.inPhase, j.measured, j.phaseDisagrees, j.outOfPhaseReason], [true, true, true, null]);
  assert.equal(run.phaseAtFire, "indexing");
  const r = buildReport({ ...meta, runs: [mk("download", 100), run], planned: 2 });
  assert.equal(r.outcome, "complete");
  assert.equal(r.phaseDisagreementRuns, 1);
});

test("judgeRun judges the phase at DUE: the phase at fire, the poll and the round trip can neither rescue nor sink a run", () => {
  // Mutation guards: judging at firedAt (phaseAtFire) or from the poll or the round trip would flip both of these.
  const rescued = judgeRun(
    mk("extract", 500, {
      phaseAtDue: "indexing",
      phaseAtFire: "extracting",
      phaseAtFirePolled: "extracting",
      phaseRoundtrip: "extracting",
    }),
  );
  assert.deepEqual([rescued.inPhase, rescued.measured], [false, false]);
  assert.match(rescued.outOfPhaseReason, /due while indexing \(wanted extracting\)/);
  const sunk = judgeRun(
    mk("extract", 500, {
      phaseAtDue: "extracting",
      phaseAtFire: "indexing",
      phaseAtFirePolled: "downloading",
      phaseRoundtrip: "indexing",
    }),
  );
  assert.deepEqual([sunk.inPhase, sunk.measured], [true, true]);
  const pollOnly = judgeRun(
    mk("extract", 500, {
      phaseAtDue: null,
      phaseAtFire: "extracting",
      phaseAtFirePolled: "extracting",
      phaseRoundtrip: "extracting",
    }),
  );
  assert.deepEqual([pollOnly.inPhase, pollOnly.measured], [false, false]);
  assert.match(pollOnly.outOfPhaseReason, /phase at due unknown/);
  const none = judgeRun(mk("extract", 500, { ...phaseFields({ polled: "extracting", atDue: null, atFire: null }) }));
  assert.deepEqual([none.inPhase, none.measured], [false, false]);
});

test("a build that starves the worker (fires late, after the phase moved on) is still measured, not exit 3 by construction", () => {
  const late = (phase, afterMs) => mk(phase, afterMs, { phaseAtFire: "indexing", fireLateMs: 4000, dueToAckMs: 4300 });
  const r = buildReport({ ...meta, runs: [late("download", 100), late("extract", 500)], planned: 2 });
  assert.equal(r.outcome, "complete");
  assert.equal(exitCodeFor(r), 0);
  assert.equal(r.offsets[0].overBudget, 1, "the late ack shows as over budget instead of out of phase");
});

test("withFinalSlot: the last run's null slotFree is resolved from the probe; a failed probe is false, never null; earlier runs untouched", () => {
  const runs = [mk("download", 100, { slotFree: true }), mk("extract", 500, { slotFree: null })];
  const ok = withFinalSlot(runs, "started");
  assert.deepEqual(
    ok.map((r) => r.slotFree),
    [true, true],
  );
  assert.equal(runs[1].slotFree, null, "the input is not mutated");
  for (const reply of ["busy", null, undefined, "x"])
    assert.equal(withFinalSlot(runs, reply).at(-1).slotFree, false, `reply ${reply}`);
  assert.deepEqual(withFinalSlot([], "started"), []);
  const r = buildReport({ ...meta, runs: ok, planned: 2 });
  assert.equal(r.invariants.allSlotsFree, true);
  const unresolved = buildReport({ ...meta, runs, planned: 2 });
  assert.equal(unresolved.invariants.allSlotsFree, false, "this is the failure the final probe prevents");
  assert.ok(reportProblems(unresolved).some((p) => /slotFree unresolved/.test(p)));
  assert.deepEqual(reportProblems(r), []);
});

test("budget and exit code are unchanged by the phase stamp", () => {
  assert.equal(BUDGET_MS, 250);
  const r = buildReport({ ...meta, runs: [mk("download", 100)], planned: 1 });
  assert.equal(exitCodeFor(r), 0);
  assert.equal(exitCodeFor({ ...r, outcome: "incomplete" }), 3);
});

test("phaseSource gate: a phase that was not read at fire (roundtrip, none, missing) can never be in phase, even when it matches the target", () => {
  for (const phaseSource of ["roundtrip", "none", undefined, "worker-fire-stamp", "page-poll"]) {
    const j = judgeRun(mk("extract", 500, { phaseAtDue: "extracting", phaseSource }));
    assert.deepEqual([j.inPhase, j.measured], [false, false], `source ${phaseSource}`);
    assert.match(j.outOfPhaseReason, /not read at fire/);
  }
  const ok = judgeRun(mk("extract", 500, { phaseAtDue: "extracting", phaseSource: "worker-at-fire" }));
  assert.deepEqual([ok.inPhase, ok.measured], [true, true]);
  const r = buildReport({
    ...meta,
    runs: [mk("download", 100), mk("extract", 500, { phaseSource: "roundtrip" })],
    planned: 2,
  });
  assert.equal(r.outcome, "incomplete");
  assert.equal(exitCodeFor(r), EXIT_INCOMPLETE);
});

test("phaseFields: any source other than worker-at-fire is recorded as none, never passed through", () => {
  for (const source of ["page-poll", "roundtrip", "worker-fire-stamp", "", undefined, null])
    assert.equal(
      phaseFields({ polled: null, atDue: "extracting", atFire: "extracting", source }).phaseSource,
      "none",
      String(source),
    );
  assert.equal(
    phaseFields({ polled: null, atDue: "extracting", atFire: "extracting", source: "worker-at-fire" }).phaseSource,
    "worker-at-fire",
  );
});
