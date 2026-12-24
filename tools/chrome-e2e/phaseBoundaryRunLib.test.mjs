// Offline tests for the pure helpers of the phase-boundary runner. No browser, no process, no file writes.
import assert from "node:assert/strict";
import test from "node:test";
import {
  bulkFiles,
  cancelReply,
  cdpReply,
  classifyAttempt,
  DEFAULTS,
  describeCoverage,
  expectKillAfter,
  KINDS,
  parseArgs,
  runCompleteness,
} from "./phaseBoundaryRunLib.mjs";

test("parseArgs: --out is required, defaults are bounded, every value is validated", () => {
  assert.throws(() => parseArgs([]), /--out/);
  const a = parseArgs(["--out", "/x/r.json"]);
  assert.equal(a.out, "/x/r.json");
  assert.deepEqual(a.kinds, [...KINDS]);
  assert.equal(a.reps, DEFAULTS.reps);
  assert.equal(a.probe, false);
  for (const bad of [
    ["--out", "a", "--reps", "0"],
    ["--out", "a", "--reps", "21"],
    ["--out", "a", "--reps", "x"],
    ["--out", "a", "--poll-ms", "4"],
    ["--out", "a", "--bulk-mb", "257"],
    ["--out", "a", "--kinds", "cancel,nonsense"],
    ["--out", "a", "--kinds", "cancel,cancel"],
    ["--out", "a", "--boundaries", "downloading,downloading"],
    ["--out", "a", "--boundaries", "cancelled"],
    ["--out", "a", "--out", "b"],
    ["--out", "a", "--unknown"],
    ["--out"],
  ])
    assert.throws(() => parseArgs(bad), Error, JSON.stringify(bad));
  const b = parseArgs(["--out", "a", "--kinds", "cancel", "--boundaries", "indexing", "--probe", "--bulk-mb", "12"]);
  assert.deepEqual([b.kinds, b.boundaries, b.probe, b.bulkMb], [["cancel"], ["indexing"], true, 12]);
  assert.equal(Object.isFrozen(b), true);
});

test("cancelReply: only an acked cancel of THIS job is an acknowledgement", () => {
  const ok = { ok: true, status: "cancel", jobId: "j", outcome: "acked" };
  assert.deepEqual(cancelReply(ok, "j"), { acknowledged: true, jobId: "j" });
  for (const bad of [
    undefined,
    null,
    {},
    { ...ok, outcome: "not-running" },
    { ...ok, outcome: "ack-timeout" },
    { ...ok, jobId: "other" },
    { ...ok, ok: false },
    { ...ok, status: "job" },
  ])
    assert.deepEqual(cancelReply(bad, "j"), { acknowledged: false }, JSON.stringify(bad));
});

test("cdpReply: success flag where the protocol has one, an object otherwise; anything else is not an acknowledgement", () => {
  assert.deepEqual(cdpReply({ success: true }, { needsSuccess: true }), { acknowledged: true });
  assert.deepEqual(cdpReply({ success: false }, { needsSuccess: true }), { acknowledged: false });
  assert.deepEqual(cdpReply({}, { needsSuccess: true }), { acknowledged: false });
  assert.deepEqual(cdpReply({}), { acknowledged: true });
  for (const bad of [undefined, null, 1, "x"]) assert.deepEqual(cdpReply(bad), { acknowledged: false });
});

test("expectKillAfter: lost job needs a clean restart equal to the baseline; complete must equal the baseline; partial is honest; the rest fails", () => {
  const rec = { terminal: "complete", indexed: 50, ranPhases: true };
  const base = { baselineIndexed: 50 };
  for (const terminal of ["unknown", "failed", "cancelled"]) {
    assert.equal(expectKillAfter({ ...base, terminal, recovery: rec }), true, terminal);
    assert.equal(expectKillAfter({ ...base, terminal, recovery: null }), false, `${terminal} without recovery`);
    assert.equal(expectKillAfter({ ...base, terminal, recovery: { ...rec, ranPhases: false } }), false);
    assert.equal(expectKillAfter({ ...base, terminal, recovery: { ...rec, indexed: 49 } }), false);
    assert.equal(expectKillAfter({ ...base, terminal, recovery: { ...rec, terminal: "failed" } }), false);
  }
  assert.equal(expectKillAfter({ ...base, terminal: "complete", indexed: 50 }), true);
  assert.equal(
    expectKillAfter({ ...base, terminal: "complete", indexed: 12 }),
    false,
    "complete with fewer files is a partial index served as complete",
  );
  assert.equal(expectKillAfter({ ...base, terminal: "partial", indexed: 12 }), true);
  for (const bad of [
    null,
    undefined,
    1,
    {},
    { terminal: "complete", indexed: 50 },
    { baselineIndexed: 0, terminal: "partial" },
    { baselineIndexed: "50", terminal: "partial" },
    { ...base, terminal: "indexing" },
    { ...base, terminal: null },
  ])
    assert.equal(expectKillAfter(bad), false, JSON.stringify(bad));
});

test("bulkFiles: deterministic, unique per navigation, sized as asked, and not a repeated line (the product refuses a gzip bomb)", () => {
  assert.deepEqual(bulkFiles(1, 0), {});
  const a = bulkFiles(1, 1);
  assert.equal(Object.keys(a).length, 4);
  assert.deepEqual(a, bulkFiles(1, 1));
  assert.notDeepEqual(Object.values(a), Object.values(bulkFiles(2, 1)));
  const total = Object.values(a).reduce((n, v) => n + v.length, 0);
  assert.ok(total >= 1024 * 1024 && total < 1.2 * 1024 * 1024);
  const lines = Object.values(a)[0].split("\n").filter(Boolean);
  assert.equal(new Set(lines).size, lines.length, "no repeated line");
  for (const p of Object.keys(a)) assert.match(p, /^bulk\/n1\/f\d{4}\.ts$/);
});

test("describeCoverage names what a run wanted and what it did not produce", () => {
  const args = { kinds: ["cancel", "sw-terminate"], boundaries: ["downloading", "indexing"] };
  const c = describeCoverage([{ kind: "cancel", boundary: "downloading" }], args);
  assert.deepEqual(c.wanted, [
    "cancel@downloading",
    "cancel@indexing",
    "sw-terminate@downloading",
    "sw-terminate@indexing",
  ]);
  assert.deepEqual(c.missing, ["cancel@indexing", "sw-terminate@downloading", "sw-terminate@indexing"]);
});

test("classifyAttempt: only a missing action or a restart served from the stored index is discarded; a failed restart is kept as a result", () => {
  const record = { action: { kind: "sw-terminate" } };
  const rec = (over) => ({ terminal: "complete", indexed: 50, ranPhases: true, ...over });
  const base = { record, notApplicable: null, baselineIndexed: 50 };
  assert.deepEqual(classifyAttempt({ ...base, probe: { recovery: rec() } }), { keep: true, kind: "result" });
  assert.equal(
    classifyAttempt({ ...base, probe: { recovery: rec({ ranPhases: false }) } }).keep,
    false,
    "served from the stored index",
  );
  for (const bad of [
    rec({ ranPhases: false, terminal: "failed" }),
    rec({ ranPhases: false, terminal: null }),
    rec({ ranPhases: false, indexed: 49 }),
    rec({ ranPhases: false, indexed: null }),
  ])
    assert.equal(classifyAttempt({ ...base, probe: { recovery: bad } }).keep, true, JSON.stringify(bad));
  assert.equal(classifyAttempt({ ...base, record: { action: null }, probe: null }).keep, false);
  assert.equal(classifyAttempt({ ...base, record: undefined, probe: null }).keep, false);
  assert.deepEqual(classifyAttempt({ ...base, notApplicable: "no offscreen", probe: null }), {
    keep: true,
    kind: "not-applicable",
  });
  assert.equal(classifyAttempt({ ...base, probe: { recovery: null } }).keep, true);
});

test("expectKillAfter: partial is honest only when it is really smaller than the baseline; describeCoverage does not count not-applicable cases", () => {
  assert.equal(expectKillAfter({ baselineIndexed: 50, terminal: "partial", indexed: 12 }), true);
  for (const indexed of [50, 51, null, undefined, "12"])
    assert.equal(expectKillAfter({ baselineIndexed: 50, terminal: "partial", indexed }), false, String(indexed));
  const args = { kinds: ["offscreen-close"], boundaries: ["downloading", "indexing"] };
  const c = describeCoverage(
    [
      { kind: "offscreen-close", boundary: "downloading", notApplicable: "no offscreen document" },
      { kind: "offscreen-close", boundary: "indexing", notApplicable: null },
    ],
    args,
  );
  assert.deepEqual(c.missing, ["offscreen-close@downloading"]);
});

test("expectKillAfter: a negative or fractional partial count is not a count", () => {
  for (const indexed of [-1, -50, 0.5, Number.NaN, Number.NEGATIVE_INFINITY])
    assert.equal(expectKillAfter({ baselineIndexed: 50, terminal: "partial", indexed }), false, String(indexed));
  assert.equal(expectKillAfter({ baselineIndexed: 50, terminal: "partial", indexed: 0 }), true);
});

test("runCompleteness: exactly the planned repetitions per kind x boundary, not-applicable counted, interruptions and bad counts refuse", () => {
  const args = { kinds: ["cancel", "offscreen-close"], boundaries: ["downloading", "indexing"], reps: 2 };
  const mk = (kind, boundary, n, notApplicable = null) =>
    Array.from({ length: n }, (_, rep) => ({
      kind,
      boundary,
      rep,
      notApplicable,
      record: { action: notApplicable === null ? { kind } : null },
    }));
  const full = [
    ...mk("cancel", "downloading", 2),
    ...mk("cancel", "indexing", 2),
    ...mk("offscreen-close", "downloading", 2, "no offscreen"),
    ...mk("offscreen-close", "indexing", 2),
  ];
  assert.equal(runCompleteness({ cases: full, args, stopRequested: null }).complete, true);
  const c = runCompleteness({ cases: full, args, stopRequested: null });
  assert.deepEqual(c.perCell["offscreen-close@downloading"], { kept: 0, notApplicable: 2, usable: 0, planned: 2 });
  const short = full.slice(1);
  const r = runCompleteness({ cases: short, args, stopRequested: null });
  assert.equal(r.complete, false);
  assert.match(r.problems.join(), /cancel@downloading: 1 of 2 planned/);
  assert.equal(
    runCompleteness({ cases: [...full, ...mk("cancel", "indexing", 1)], args, stopRequested: null }).complete,
    false,
    "too many is not exact",
  );
  assert.equal(runCompleteness({ cases: full, args, stopRequested: "interrupted by SIGINT" }).complete, false);
  for (const reps of [0, -1, 1.5, "2", undefined, Number.NaN])
    assert.equal(
      runCompleteness({ cases: full, args: { ...args, reps }, stopRequested: null }).complete,
      false,
      String(reps),
    );
  assert.equal(runCompleteness({ cases: null, args, stopRequested: null }).complete, false);
  assert.equal(runCompleteness({ cases: full, args: null, stopRequested: null }).complete, false);
});

test("runCompleteness: a kept case that fired no action is not usable, so the cell is not complete", () => {
  const args = { kinds: ["cancel"], boundaries: ["indexing"], reps: 2 };
  const ok = {
    kind: "cancel",
    boundary: "indexing",
    rep: 0,
    notApplicable: null,
    record: { action: { kind: "cancel" } },
  };
  const ok1 = { ...ok, rep: 1 };
  const none = { ...ok1, record: { action: null } };
  assert.equal(runCompleteness({ cases: [ok, ok1], args, stopRequested: null }).complete, true);
  const r = runCompleteness({ cases: [ok, none], args, stopRequested: null });
  assert.equal(r.complete, false);
  assert.match(r.problems.join(), /1 kept case\(s\) fired no action/);
  assert.deepEqual(r.perCell["cancel@indexing"], { kept: 2, notApplicable: 0, usable: 1, planned: 2 });
});

test("runCompleteness: exact distinct zero-based rep ids per cell; empty dimensions are not complete", () => {
  const args = { kinds: ["cancel"], boundaries: ["indexing"], reps: 2 };
  const row = (rep, extra = {}) => ({
    kind: "cancel",
    boundary: "indexing",
    rep,
    notApplicable: null,
    record: { action: { kind: "cancel" } },
    ...extra,
  });
  const run = (cases, a = args) => runCompleteness({ cases, args: a, stopRequested: null });
  assert.equal(run([row(0), row(1)]).complete, true);
  const dup = run([row(0), row(0)]);
  assert.equal(dup.complete, false, "two rows of rep 0 are not rep 0 and rep 1");
  assert.match(dup.problems.join(), /duplicate rep id\(s\) 0/);
  assert.match(dup.problems.join(), /missing rep id\(s\) 1/);
  assert.equal(run([row(0), row(2)]).complete, false, "out of range");
  assert.equal(run([row(1), row(0)]).complete, true, "order does not matter");
  assert.equal(run([row(0), row(undefined)]).complete, false, "no rep id");
  assert.equal(run([row(0), row(1.5)]).complete, false, "fractional rep id");
  assert.equal(run([row(0), row(-1)]).complete, false, "negative rep id");
  assert.equal(
    run([row(0), row(1, { notApplicable: "n/a", record: { action: null } })]).complete,
    true,
    "N/A counts for its rep",
  );
  assert.equal(
    run([row(0), row(0, { notApplicable: "n/a", record: { action: null } })]).complete,
    false,
    "N/A duplicate",
  );
  assert.equal(run([], { ...args, kinds: [] }).complete, false, "empty kinds");
  assert.equal(run([], { ...args, boundaries: [] }).complete, false, "empty boundaries");
  assert.equal(
    run([row(0), row(1)], { kinds: "cancel", boundaries: ["indexing"], reps: 2 }).complete,
    false,
    "non-array kinds",
  );
});

test("expectKillAfter: partial needs a whole count 0 <= indexed < baseline; baseline must be a safe positive integer", () => {
  const p = (indexed, baselineIndexed) => expectKillAfter({ terminal: "partial", indexed, baselineIndexed });
  assert.equal(p(0, 50), true, "zero is a valid partial count");
  assert.equal(p(49, 50), true);
  for (const bad of [-1, 50, 51, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2, "3", null, undefined])
    assert.equal(p(bad, 50), false, String(bad));
  for (const base of [0, -5, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2, "50", undefined])
    assert.equal(p(0, base), false, `baseline ${String(base)}`);
});
