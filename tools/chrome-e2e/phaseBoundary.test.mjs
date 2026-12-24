// Offline contract tests for phaseBoundary.mjs: scripted fake jobs and a manual clock, no Chrome, no process, no file writes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ACTION_KINDS,
  BOUNDARY_PHASES,
  bindPhase,
  createPhaseObserver,
  PHASE_RECORD_SCHEMA,
  runBoundaryCase,
  summariseBoundaryActions,
  summariseBoundaryCancel,
} from "./phaseBoundary.mjs";

const tick = () => new Promise((r) => setImmediate(r));

/** A manual clock and a scripted job. `timeline` is [{at, phase}] by clock time; a cancel that lands at time T turns the status into
 * `cancelled` from T on (or `endsAs`). The action takes `latMs` of clock time and only takes effect after the immediate re-read. */
function world(timeline, { latMs = 20, endsAs = "cancelled", failWith = null } = {}) {
  let t = 1000;
  let effectAt = null;
  const phaseAt = (x) => {
    if (effectAt !== null && x >= effectAt) return endsAs;
    let p = null;
    for (const e of timeline) if (x >= e.at) p = e.phase;
    return p;
  };
  return {
    now: () => t,
    poll: async () => phaseAt(t),
    sleep: async (ms) => {
      t += ms;
    },
    act: async () => {
      await tick();
      t += latMs;
      if (failWith !== null) throw new Error(failWith);
      effectAt = t;
    },
    probeAfter: async () => ({ alive: false }),
  };
}

const T = [
  { at: 0, phase: "downloading" },
  { at: 1500, phase: "extracting" },
  { at: 3000, phase: "indexing" },
];
const run = (phase, kind, opts = {}, n = 1, jobId = `job-${phase}`) => {
  const w = world(T, opts);
  return runBoundaryCase({
    jobId,
    navIndex: n,
    phase,
    kind,
    ...w,
    pollMs: 100,
  });
};
const cancels = async (opts = {}) => [
  await run("downloading", "cancel", opts, 1),
  await run("extracting", "cancel", opts, 2),
  await run("indexing", "cancel", opts, 3),
];

test("tripwire: BOUNDARY_PHASES are the product's running IndexPhase values", () => {
  const src = readFileSync(new URL("../../apps/extension/src/lazy/indexClient.ts", import.meta.url), "utf8");
  const m = src.match(/export type IndexPhase = ([^;]+);/);
  assert.ok(m, "IndexPhase type not found");
  const names = [...m[1].matchAll(/"([a-z]+)"/g)].map((x) => x[1]);
  assert.deepEqual(names, [...BOUNDARY_PHASES]);
});

test("cancel at each boundary: an exact bracket, an ack inside 250 ms and a cancelled terminal give PASS per boundary", async () => {
  const recs = await cancels();
  for (const r of recs) assert.equal(bindPhase(r).exact, true);
  const s = summariseBoundaryCancel(recs);
  assert.equal(s.verdict, "PASS");
  for (const p of BOUNDARY_PHASES) assert.equal(s.boundaries[p].verdict, "PASS");
  assert.deepEqual(
    recs.map((r) => bindPhase(r).phase),
    [...BOUNDARY_PHASES],
  );
  assert.deepEqual(
    recs.map((r) => r.action.ackLatencyMs),
    [20, 20, 20],
  );
});

test("each record binds the action to the observations around it: before at or under the send, after at or over it, same job", async () => {
  const [r] = await cancels();
  assert.equal(r.schema, PHASE_RECORD_SCHEMA);
  assert.ok(r.action.before.tMs <= r.action.sentMs);
  assert.ok(r.action.after.tMs >= r.action.sentMs);
  assert.equal(r.action.before.phase, "downloading");
  assert.equal(r.action.after.phase, "downloading");
  assert.equal(r.observations.at(-1).phase, "cancelled");
});

test("a late ack at one boundary is FAIL for that boundary and for the whole; the exact limit is still PASS", async () => {
  const late = [await run("downloading", "cancel", { latMs: 251 }, 1), ...(await cancels()).slice(1)];
  const s = summariseBoundaryCancel(late);
  assert.equal(s.verdict, "FAIL");
  assert.equal(s.boundaries.downloading.verdict, "FAIL");
  assert.equal(s.boundaries.extracting.verdict, "PASS");
  const edge = await cancels({ latMs: 250 });
  assert.equal(summariseBoundaryCancel(edge).verdict, "PASS");
});

test("a missing boundary is NOT_VERIFIED, never PASS, and it names the gap", async () => {
  const recs = (await cancels()).slice(0, 2);
  const s = summariseBoundaryCancel(recs);
  assert.equal(s.verdict, "NOT_VERIFIED");
  assert.equal(s.boundaries.indexing.verdict, "NOT_VERIFIED");
  assert.match(s.boundaries.indexing.gaps[0], /no record/);
});

test("a measured failure at one boundary wins over a gap at another", async () => {
  const s = summariseBoundaryCancel([await run("downloading", "cancel", { latMs: 400 }, 1)]);
  assert.equal(s.verdict, "FAIL");
});

test("a cancel that throws is recorded as a failed result (never swallowed) and is FAIL", async () => {
  const r = await run("extracting", "cancel", { failWith: "no reply" }, 2);
  assert.equal(r.action.ok, false);
  assert.equal(r.action.error, "no reply");
  const s = summariseBoundaryCancel([r]);
  assert.equal(s.boundaries.extracting.verdict, "FAIL");
});

test("acked but the job then ended complete is FAIL, not cancelled", async () => {
  const r = await run("indexing", "cancel", { endsAs: "complete" }, 3);
  assert.equal(summariseBoundaryCancel([r]).boundaries.indexing.verdict, "FAIL");
});

test("a job that never shows the wanted phase never fires the action: no action, NOT_VERIFIED", async () => {
  const w = world([
    { at: 0, phase: "downloading" },
    { at: 50, phase: "indexing" },
  ]);
  const r = await runBoundaryCase({
    jobId: "j",
    navIndex: 1,
    phase: "extracting",
    kind: "cancel",
    ...w,
    pollMs: 100,
    maxPolls: 5,
  });
  assert.equal(r.action, null);
  assert.equal(bindPhase(r).exact, false);
  assert.equal(summariseBoundaryCancel([r]).verdict, "NOT_VERIFIED");
});

test("a bracket whose sides disagree is AMBIGUOUS, not credited to either phase", () => {
  const o = createPhaseObserver({ jobId: "j", navIndex: 1 });
  const id = { jobId: "j", navIndex: 1 };
  o.observe({ ...id, phase: "downloading", tMs: 100 });
  o.act("cancel", 150, id);
  o.observe({ ...id, phase: "extracting", tMs: 160 });
  const b = bindPhase(o.record());
  assert.equal(b.exact, false);
  assert.match(b.why, /moved from downloading to extracting/);
  assert.equal(summariseBoundaryCancel([o.record()]).boundaries.downloading.verdict, "NOT_VERIFIED");
});

test("a stale before-observation (gap over maxBeforeGapMs) is ambiguous", () => {
  const id = { jobId: "j", navIndex: 1 };
  const o = createPhaseObserver(id, { maxBeforeGapMs: 50 });
  o.observe({ ...id, phase: "downloading", tMs: 100 });
  o.act("cancel", 151, id);
  o.observe({ ...id, phase: "downloading", tMs: 160 });
  assert.match(bindPhase(o.record()).why, /151|51 ms old/);
});

test("the last running phase binds exactly even when the job is cancelled before the next read", () => {
  const id = { jobId: "j", navIndex: 1 };
  const o = createPhaseObserver(id);
  o.observe({ ...id, phase: "indexing", tMs: 100 });
  o.act("cancel", 120, id);
  o.observe({ ...id, phase: "cancelled", tMs: 130 });
  assert.deepEqual(bindPhase(o.record()), {
    exact: true,
    phase: "indexing",
    why: "last running phase",
  });
});

test("the recorder refuses and records: another job, another navigation, bad time, unknown phase", () => {
  const id = { jobId: "j", navIndex: 1 };
  const o = createPhaseObserver(id);
  assert.equal(o.observe({ jobId: "other", navIndex: 1, phase: "downloading", tMs: 1 }), false);
  assert.equal(o.observe({ jobId: "j", navIndex: 2, phase: "downloading", tMs: 1 }), false);
  assert.equal(o.observe({ ...id, phase: "downloading", tMs: "5" }), false);
  assert.equal(o.observe({ ...id, phase: "downloading", tMs: -1 }), false);
  assert.equal(o.observe({ ...id, phase: "bogus", tMs: 1 }), false);
  assert.equal(o.observe(null), false);
  const r = o.record();
  assert.equal(r.observations.length, 0);
  assert.equal(r.problems.length, 6);
});

test("the recorder refuses a clock that runs backwards, a phase that regresses and anything after a terminal status", () => {
  const id = { jobId: "j", navIndex: 1 };
  const o = createPhaseObserver(id);
  assert.equal(o.observe({ ...id, phase: "extracting", tMs: 100 }), true);
  assert.equal(o.observe({ ...id, phase: "extracting", tMs: 99 }), false);
  assert.equal(o.observe({ ...id, phase: "downloading", tMs: 110 }), false);
  assert.equal(o.observe({ ...id, phase: "cancelled", tMs: 120 }), true);
  assert.equal(o.observe({ ...id, phase: "cancelled", tMs: 130 }), false);
  assert.equal(o.record().problems.length, 3);
});

test("a record with a refused item is never PASS, even if its other evidence is perfect", async () => {
  const id = { jobId: "job-downloading", navIndex: 1 };
  const o = createPhaseObserver(id);
  o.observe({ ...id, phase: "downloading", tMs: 100 });
  o.act("cancel", 110, id);
  o.observe({ ...id, phase: "downloading", tMs: 111 });
  o.result({ ok: true, ackMs: 130 });
  o.observe({ ...id, phase: "cancelled", tMs: 140 });
  o.observe({ jobId: "intruder", navIndex: 1, phase: "cancelled", tMs: 141 });
  const rest = (await cancels()).slice(1);
  const s = summariseBoundaryCancel([o.record(), ...rest]);
  assert.notEqual(s.verdict, "PASS");
  assert.equal(s.boundaries.downloading.verdict, "NOT_VERIFIED");
});

test("an action with no earlier observation, after a terminal status, before its last observation or twice is refused", () => {
  const id = { jobId: "j", navIndex: 1 };
  const a = createPhaseObserver(id);
  assert.equal(a.act("cancel", 10, id), false);
  a.observe({ ...id, phase: "downloading", tMs: 100 });
  assert.equal(a.act("cancel", 99, id), false);
  assert.equal(a.act("nonsense", 101, id), false);
  assert.equal(a.act("cancel", Number.NaN, id), false);
  assert.equal(a.act("cancel", 101, { jobId: "x", navIndex: 1 }), false);
  assert.equal(a.act("cancel", 101, id), true);
  assert.equal(a.act("cancel", 102, id), false);
  const b = createPhaseObserver(id);
  b.observe({ ...id, phase: "cancelled", tMs: 100 });
  assert.equal(b.act("cancel", 101, id), false);
});

test("a result with no action, a second result and an ack before the send are refused", () => {
  const id = { jobId: "j", navIndex: 1 };
  const o = createPhaseObserver(id);
  assert.equal(o.result({ ok: true }), false);
  o.observe({ ...id, phase: "downloading", tMs: 100 });
  o.act("cancel", 110, id);
  assert.equal(o.result({ ok: true, ackMs: 109 }), false);
  assert.equal(o.result({ ok: true, ackMs: 120 }), true);
  assert.equal(o.result({ ok: true, ackMs: 121 }), false);
});

test("a job counted twice, or recorded under the wrong kind, is not PASS", async () => {
  const recs = await cancels();
  assert.equal(summariseBoundaryCancel([...recs, recs[0]]).verdict, "NOT_VERIFIED");
  const wrong = await run("downloading", "sw-terminate", {}, 1);
  assert.notEqual(summariseBoundaryCancel([wrong, ...recs.slice(1)]).verdict, "PASS");
});

test("hostile record shapes never throw and never PASS", () => {
  for (const bad of [
    null,
    undefined,
    5,
    "x",
    [],
    {},
    { schema: PHASE_RECORD_SCHEMA },
    { schema: PHASE_RECORD_SCHEMA, observations: 1, problems: [] },
  ]) {
    assert.doesNotThrow(() => summariseBoundaryCancel([bad]));
    assert.notEqual(summariseBoundaryCancel([bad]).verdict, "PASS");
    assert.notEqual(
      summariseBoundaryActions([bad], "sw-terminate", {
        expectAfter: () => true,
      }).verdict,
      "PASS",
    );
  }
  assert.notEqual(summariseBoundaryCancel(null).verdict, "PASS");
  assert.doesNotThrow(() => bindPhase(null));
});

test("a limit that is not a usable number cannot produce PASS", async () => {
  for (const lim of [Number.NaN, -1, "250", null])
    assert.notEqual(summariseBoundaryCancel(await cancels(), { ackLimitMs: lim }).verdict, "PASS");
});

test("sw-terminate, offscreen-close and analyzer-kill: PASS needs ok, an after-state and a caller judge that agrees", async () => {
  for (const kind of ACTION_KINDS.filter((k) => k !== "cancel")) {
    const recs = [
      await run("downloading", kind, {}, 1),
      await run("extracting", kind, {}, 2),
      await run("indexing", kind, {}, 3),
    ];
    assert.equal(
      summariseBoundaryActions(recs, kind, {
        expectAfter: (s) => s.alive === false,
      }).verdict,
      "PASS",
      kind,
    );
    assert.equal(
      summariseBoundaryActions(recs, kind, {
        expectAfter: (s) => s.alive === true,
      }).verdict,
      "FAIL",
      kind,
    );
    assert.equal(summariseBoundaryActions(recs, kind, {}).verdict, "NOT_VERIFIED", kind);
    assert.equal(summariseBoundaryActions(recs, kind, { expectAfter: () => 1 }).verdict, "FAIL", kind);
  }
});

test("a swallowed action error is FAIL, and a missing after-state is NOT_VERIFIED", async () => {
  const failed = await run("extracting", "sw-terminate", { failWith: "stop failed" }, 2);
  assert.equal(
    summariseBoundaryActions([failed], "sw-terminate", {
      expectAfter: () => true,
    }).boundaries.extracting.verdict,
    "FAIL",
  );
  const w = world(T);
  const noProbe = await runBoundaryCase({
    jobId: "j",
    navIndex: 1,
    phase: "downloading",
    kind: "offscreen-close",
    ...w,
    probeAfter: async () => undefined,
    pollMs: 100,
  });
  assert.equal(
    summariseBoundaryActions([noProbe], "offscreen-close", {
      expectAfter: () => true,
    }).boundaries.downloading.verdict,
    "NOT_VERIFIED",
  );
});

test("summariseBoundaryActions refuses cancel and unknown kinds", () => {
  assert.throws(() => summariseBoundaryActions([], "cancel"), TypeError);
  assert.throws(() => summariseBoundaryActions([], "nope"), TypeError);
});

test("identity is required and the case phase must be a running phase", async () => {
  assert.throws(() => createPhaseObserver({ jobId: "", navIndex: 1 }), TypeError);
  assert.throws(() => createPhaseObserver({ jobId: "j", navIndex: 0 }), TypeError);
  assert.throws(() => createPhaseObserver(null), TypeError);
  await assert.rejects(
    () =>
      runBoundaryCase({
        jobId: "j",
        navIndex: 1,
        phase: "cancelled",
        kind: "cancel",
      }),
    TypeError,
  );
});

test("the module has no process, child, fs-write, network or browser primitives (source tripwire)", () => {
  const src = readFileSync(new URL("./phaseBoundary.mjs", import.meta.url), "utf8");
  for (const bad of [
    /node:child_process/,
    /node:fs/,
    /process\.kill/,
    /\bspawn\b/,
    /\bexec(?:Sync|File)?\(/,
    /\bfetch\(/,
    /puppeteer/,
    /chrome-remote/,
    /\bsetTimeout\b/,
  ])
    assert.doesNotMatch(src, bad);
});

test("an acked cancel with no terminal status observed afterwards is a gap, not PASS", () => {
  const id = { jobId: "j", navIndex: 1 };
  const o = createPhaseObserver(id);
  o.observe({ ...id, phase: "indexing", tMs: 100 });
  o.act("cancel", 110, id);
  o.observe({ ...id, phase: "indexing", tMs: 115 });
  o.result({ ok: true, ackMs: 120 });
  const s = summariseBoundaryCancel([o.record()]);
  assert.equal(s.boundaries.indexing.verdict, "NOT_VERIFIED");
  assert.match(s.boundaries.indexing.gaps.join(), /no cancelled status/);
});
