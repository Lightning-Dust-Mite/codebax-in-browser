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
function world(timeline, opts = {}) {
  const { latMs = 20, endsAs = "cancelled", failWith = null } = opts;
  const reply = "reply" in opts ? opts.reply : { acknowledged: true };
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
      return reply;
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
    why: "last running phase, then a terminal status",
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

const idx = { jobId: "j", navIndex: 1 };
const manual = (steps) => {
  const o = createPhaseObserver(idx);
  for (const [fn, ...args] of steps)
    o[fn](
      ...args.map((a) =>
        a !== null && typeof a === "object" && !Array.isArray(a) && "phase" in a ? { ...idx, ...a } : a,
      ),
      ...(fn === "act" ? [idx] : []),
    );
  return o.record();
};

test("equal clock readings: the after sample is the next sample, never the before sample; a real phase change is ambiguous", () => {
  const r = manual([
    ["observe", { phase: "downloading", tMs: 10 }],
    ["act", "cancel", 10],
    ["result", { ok: true, ackMs: 12 }],
    ["observe", { phase: "extracting", tMs: 13 }],
    ["observe", { phase: "cancelled", tMs: 15 }],
  ]);
  assert.equal(r.action.after.phase, "extracting");
  assert.equal(bindPhase(r).exact, false);
  assert.equal(summariseBoundaryCancel([r]).boundaries.downloading.verdict, "NOT_VERIFIED");
});

test("no sample after the send means no binding, even in the last running phase", () => {
  const r = manual([
    ["observe", { phase: "indexing", tMs: 10 }],
    ["act", "cancel", 11],
    ["result", { ok: true, ackMs: 12 }],
  ]);
  assert.equal(r.action.after, null);
  assert.equal(bindPhase(r).exact, false);
  assert.match(bindPhase(r).why, /no sample was taken after the send/);
});

test("a sample accepted after the send with an earlier clock reading is refused (clock reversal across the send)", () => {
  const o = createPhaseObserver(idx);
  o.observe({ ...idx, phase: "downloading", tMs: 10 });
  o.act("cancel", 20, idx);
  assert.equal(o.observe({ ...idx, phase: "downloading", tMs: 15 }), false);
  assert.match(o.record().problems.join(), /across the send/);
  assert.equal(o.record().action.after, null);
});

test("malformed serialized records (after, before index, latency, ack, observations) fail closed and never throw", async () => {
  const good = (await cancels())[0];
  const clone = () => structuredClone(good);
  const mutate = [
    (r) => {
      r.action.after = undefined;
    },
    (r) => {
      r.action.after = { phase: "downloading", tMs: 1 };
    },
    (r) => {
      r.action.after = "x";
    },
    (r) => {
      r.action.beforeIndex = 99;
    },
    (r) => {
      delete r.action.beforeIndex;
    },
    (r) => {
      r.action.before = { phase: "extracting", tMs: r.action.before.tMs };
    },
    (r) => {
      r.action.ackLatencyMs = 1;
    },
    (r) => {
      r.action.ackMs = r.action.sentMs - 1;
    },
    (r) => {
      r.action.ok = "yes";
    },
    (r) => {
      r.action.error = "boom";
    },
    (r) => {
      r.observations[1].tMs = 0;
    },
    (r) => {
      r.observations.push({ phase: "cancelled", tMs: 1e9 });
    },
    (r) => {
      r.observations[0] = null;
    },
  ];
  for (const m of mutate) {
    const r = clone();
    m(r);
    const rest = (await cancels()).slice(1);
    let s;
    assert.doesNotThrow(() => {
      s = summariseBoundaryCancel([r, ...rest]);
    });
    assert.notEqual(s.verdict, "PASS", m.toString());
    assert.notEqual(s.boundaries.downloading.verdict, "PASS", m.toString());
  }
  assert.equal(summariseBoundaryCancel([clone(), ...(await cancels()).slice(1)]).verdict, "PASS");
});

test("ok:true with an error, a missing result and a late-then-contradictory ack are never PASS", () => {
  const o = createPhaseObserver(idx);
  o.observe({ ...idx, phase: "indexing", tMs: 10 });
  o.act("cancel", 11, idx);
  assert.equal(o.result({ ok: true, error: "x", ackMs: 12 }), false);
  o.observe({ ...idx, phase: "indexing", tMs: 12 });
  o.observe({ ...idx, phase: "cancelled", tMs: 13 });
  const r = o.record();
  assert.equal(r.action.ok, null);
  assert.equal(summariseBoundaryCancel([r]).boundaries.indexing.verdict, "NOT_VERIFIED");
  assert.equal(
    summariseBoundaryActions(
      [r.action === null ? r : { ...r, action: { ...r.action, kind: "sw-terminate" } }],
      "sw-terminate",
      { expectAfter: () => true },
    ).boundaries.indexing.verdict,
    "NOT_VERIFIED",
  );
  const p = createPhaseObserver(idx);
  p.observe({ ...idx, phase: "indexing", tMs: 10 });
  p.act("cancel", 11, idx);
  assert.equal(p.result({ ok: "true", ackMs: 12 }), false);
  assert.equal(p.result({ ok: false, error: "late", ackMs: 5 }), false);
});

test("acknowledgement contract: only { acknowledged: true } counts; undefined, true, { ok: true }, false and another job do not", async () => {
  for (const reply of [
    undefined,
    null,
    true,
    "ok",
    { ok: true },
    { acknowledged: false },
    { acknowledged: "true" },
    { acknowledged: 1 },
    { acknowledged: true, jobId: "other" },
  ]) {
    const r = await run("extracting", "cancel", { reply }, 2);
    assert.equal(r.action.ok, false, JSON.stringify(reply));
    assert.notEqual(summariseBoundaryCancel([r]).boundaries.extracting.verdict, "PASS");
  }
  const ok = await run("extracting", "cancel", { reply: { acknowledged: true, jobId: "job-extracting" } }, 2);
  assert.equal(ok.action.ok, true);
});

test("the source forbids resolving act() to success implicitly (tripwire on the acknowledgement contract)", () => {
  const src = readFileSync(new URL("./phaseBoundary.mjs", import.meta.url), "utf8");
  assert.match(src, /reply\.acknowledged !== true/);
  assert.doesNotMatch(src, /\(\) => \(\{ ok: true, ackMs: now\(\) \}\)/);
});

test("a clean record with no result at all (action sent, nothing recorded) is a gap, not a failure and not PASS", () => {
  const o = createPhaseObserver(idx);
  o.observe({ ...idx, phase: "indexing", tMs: 10 });
  o.act("cancel", 11, idx);
  o.observe({ ...idx, phase: "indexing", tMs: 12 });
  const r = o.record();
  assert.deepEqual(r.problems, []);
  const c = summariseBoundaryCancel([r]);
  assert.equal(c.boundaries.indexing.verdict, "NOT_VERIFIED");
  assert.match(c.boundaries.indexing.gaps.join(), /no result was recorded/);
  const k = summariseBoundaryActions([{ ...r, action: { ...r.action, kind: "sw-terminate" } }], "sw-terminate", {
    expectAfter: () => true,
  });
  assert.equal(k.boundaries.indexing.verdict, "NOT_VERIFIED");
  assert.match(k.boundaries.indexing.gaps.join(), /no result was recorded/);
});

test("an acknowledged reply that also carries a rejection is a conflict: failed result, never PASS", async () => {
  for (const reply of [
    { acknowledged: true, ok: false, error: "rejected" },
    { acknowledged: true, error: "denied" },
    { acknowledged: true, ok: false },
    { acknowledged: true, ok: "yes" },
    { acknowledged: true, error: 0 },
  ]) {
    const r = await run("indexing", "cancel", { reply }, 3);
    assert.equal(r.action.ok, false, JSON.stringify(reply));
    assert.equal(summariseBoundaryCancel([r]).boundaries.indexing.verdict, "FAIL", JSON.stringify(reply));
  }
  const clean = await run("indexing", "cancel", { reply: { acknowledged: true, ok: true, error: null } }, 3);
  assert.equal(summariseBoundaryCancel([clean]).boundaries.indexing.verdict, "PASS");
});

test("the direct recorder refuses an ack later than a terminal status observed after the send", () => {
  const o = createPhaseObserver(idx);
  o.observe({ ...idx, phase: "indexing", tMs: 10 });
  o.act("cancel", 11, idx);
  o.observe({ ...idx, phase: "indexing", tMs: 12 });
  o.observe({ ...idx, phase: "cancelled", tMs: 15 });
  assert.equal(o.result({ ok: true, ackMs: 20 }), false);
  const r = o.record();
  assert.equal(r.action.ok, null);
  assert.match(r.problems.join(), /later than the terminal status/);
  assert.notEqual(summariseBoundaryCancel([r]).boundaries.indexing.verdict, "PASS");
  const same = createPhaseObserver(idx);
  same.observe({ ...idx, phase: "indexing", tMs: 10 });
  same.act("cancel", 11, idx);
  same.observe({ ...idx, phase: "indexing", tMs: 12 });
  same.observe({ ...idx, phase: "cancelled", tMs: 15 });
  assert.equal(same.result({ ok: true, ackMs: 15 }), true, "ack at the terminal time is allowed");
  assert.equal(summariseBoundaryCancel([same.record()]).boundaries.indexing.verdict, "PASS");
});

test("a valid cancel record forged so the ack sits past the terminal, latency recomputed within 250 ms, is never PASS", async () => {
  const good = (await cancels())[2];
  const term = good.observations.at(-1);
  const forged = structuredClone(good);
  forged.action.ackMs = term.tMs + 5;
  forged.action.ackLatencyMs = forged.action.ackMs - forged.action.sentMs;
  assert.ok(forged.action.ackLatencyMs <= 250 && forged.action.ackLatencyMs >= 0);
  const rest = (await cancels()).slice(0, 2);
  const s = summariseBoundaryCancel([...rest, forged]);
  assert.notEqual(s.verdict, "PASS");
  assert.equal(s.boundaries.indexing.verdict, "NOT_VERIFIED");
  assert.match(s.boundaries.indexing.gaps.join(), /later than the terminal status/);
  const ok = structuredClone(good);
  assert.equal(summariseBoundaryCancel([...rest, ok]).verdict, "PASS");
});

const roundTrip = async () => JSON.parse(JSON.stringify(await cancels()));

test("identity is part of the evidence: a round-tripped passing set with jobId or navIndex dropped or malformed from one row never qualifies", async () => {
  assert.equal(summariseBoundaryCancel(await roundTrip()).verdict, "PASS");
  const bads = [
    (r) => delete r.jobId,
    (r) => delete r.navIndex,
    (r) => {
      r.jobId = "";
    },
    (r) => {
      r.jobId = 7;
    },
    (r) => {
      r.navIndex = 0;
    },
    (r) => {
      r.navIndex = 1.5;
    },
    (r) => {
      r.navIndex = "1";
    },
  ];
  for (const bad of bads) {
    for (const i of [0, 1, 2]) {
      const set = await roundTrip();
      bad(set[i]);
      const c = summariseBoundaryCancel(set);
      assert.notEqual(c.verdict, "PASS", bad.toString());
      assert.notEqual(c.boundaries[BOUNDARY_PHASES[i]].verdict, "PASS", bad.toString());
      assert.match(c.boundaries[BOUNDARY_PHASES[i]].gaps.join(), /jobId|navIndex/);
    }
  }
});

test("identity is part of the evidence for kill-like actions too", async () => {
  const kind = "sw-terminate";
  const recs = JSON.parse(
    JSON.stringify([
      await run("downloading", kind, {}, 1),
      await run("extracting", kind, {}, 2),
      await run("indexing", kind, {}, 3),
    ]),
  );
  const judge = { expectAfter: (s) => s.alive === false };
  assert.equal(summariseBoundaryActions(recs, kind, judge).verdict, "PASS");
  delete recs[1].jobId;
  assert.notEqual(summariseBoundaryActions(recs, kind, judge).verdict, "PASS");
  assert.notEqual(summariseBoundaryActions(recs, kind, judge).boundaries.extracting.verdict, "PASS");
  const two = JSON.parse(JSON.stringify(recs));
  delete two[1].navIndex;
  delete two[2].jobId;
  assert.notEqual(summariseBoundaryActions(two, kind, judge).verdict, "PASS");
});

test("the stale-sample limit must be a finite non-negative number at construction and at replay; a smaller limit is kept", async () => {
  for (const bad of ["bad", Number.NaN, -1, Number.POSITIVE_INFINITY, null, {}, [], true])
    assert.throws(() => createPhaseObserver(idx, { maxBeforeGapMs: bad }), TypeError, String(bad));
  assert.doesNotThrow(() => createPhaseObserver(idx, { maxBeforeGapMs: 0 }));
  const stale = (limit) => {
    const o = createPhaseObserver(idx, limit === undefined ? {} : { maxBeforeGapMs: limit });
    o.observe({ ...idx, phase: "downloading", tMs: 100 });
    o.act("cancel", 100 + 500, idx);
    o.observe({ ...idx, phase: "downloading", tMs: 610 });
    return o.record();
  };
  assert.equal(bindPhase(stale()).exact, false, "500 ms old is stale under the default 200");
  const forged = JSON.parse(JSON.stringify(stale()));
  for (const bad of ["bad", Number.NaN, null, undefined, -1, "300"]) {
    forged.maxBeforeGapMs = bad;
    assert.equal(bindPhase(forged).exact, false, String(bad));
  }
  const delimiter = JSON.parse(JSON.stringify(await cancels()));
  for (const bad of ["bad", null, -5]) {
    const set = JSON.parse(JSON.stringify(delimiter));
    set[0].maxBeforeGapMs = bad;
    const s = summariseBoundaryCancel(set);
    assert.notEqual(s.boundaries.downloading.verdict, "PASS", String(bad));
    assert.notEqual(s.verdict, "PASS", String(bad));
    assert.match(s.stray.join(), /maxBeforeGapMs|usable/);
  }
  const tight = createPhaseObserver(idx, { maxBeforeGapMs: 5 });
  tight.observe({ ...idx, phase: "downloading", tMs: 100 });
  tight.act("cancel", 110, idx);
  tight.observe({ ...idx, phase: "downloading", tMs: 111 });
  assert.equal(tight.record().maxBeforeGapMs, 5);
  assert.equal(bindPhase(tight.record()).exact, false, "an intentionally stricter limit is honoured at replay");
});

test("a kill-like row with the after-state omitted (not just null) never reaches the judge and never PASSes, in a complete otherwise passing set", async () => {
  const kind = "offscreen-close";
  const mk = async () =>
    JSON.parse(
      JSON.stringify([
        await run("downloading", kind, {}, 1),
        await run("extracting", kind, {}, 2),
        await run("indexing", kind, {}, 3),
      ]),
    );
  const strict = { expectAfter: (s) => s.alive === false };
  assert.equal(summariseBoundaryActions(await mk(), kind, strict).verdict, "PASS");
  for (const i of [0, 1, 2]) {
    for (const drop of [
      (r) => delete r.action.afterProbe,
      (r) => {
        r.action.afterProbe = undefined;
      },
      (r) => {
        r.action.afterProbe = null;
      },
    ]) {
      const set = await mk();
      drop(set[i]);
      let vacuousCalls = 0;
      const vacuous = summariseBoundaryActions(set, kind, {
        expectAfter: () => {
          vacuousCalls += 1;
          return true;
        },
      });
      assert.notEqual(vacuous.verdict, "PASS");
      assert.equal(vacuous.boundaries[BOUNDARY_PHASES[i]].verdict, "NOT_VERIFIED");
      assert.match(vacuous.boundaries[BOUNDARY_PHASES[i]].gaps.join(), /no after-state/);
      assert.equal(vacuousCalls, 2, "the judge ran only for the two rows that have an after-state");
      let real;
      assert.doesNotThrow(() => {
        real = summariseBoundaryActions(set, kind, strict);
      });
      assert.equal(real.boundaries[BOUNDARY_PHASES[i]].verdict, "NOT_VERIFIED");
    }
  }
});

test("a judge that throws on a recorded after-state is a gap, never a throw and never PASS", async () => {
  const kind = "analyzer-kill";
  const set = JSON.parse(
    JSON.stringify([
      await run("downloading", kind, {}, 1),
      await run("extracting", kind, {}, 2),
      await run("indexing", kind, {}, 3),
    ]),
  );
  let s;
  assert.doesNotThrow(() => {
    s = summariseBoundaryActions(set, kind, {
      expectAfter: () => {
        throw new Error("judge bug");
      },
    });
  });
  assert.notEqual(s.verdict, "PASS");
  assert.match(s.boundaries.downloading.gaps.join(), /judge threw/);
});

const liveSet = async () => cancels();

test("hostile in-memory records (Symbol or null-prototype problems/jobId/navIndex, throwing getters) never throw and never PASS", async () => {
  const hostile = [
    (r) => Object.assign(r, { problems: [Symbol("x")] }),
    (r) => Object.assign(r, { problems: [Object.create(null)] }),
    (r) => Object.assign(r, { jobId: Symbol("a") }),
    (r) => Object.assign(r, { navIndex: Object.create(null) }),
    (r) =>
      Object.defineProperty(r, "schema", {
        get() {
          throw new Error("getter");
        },
      }),
    (r) =>
      Object.defineProperty(r, "action", {
        get() {
          throw new Error("getter");
        },
      }),
  ];
  for (const h of hostile) {
    const set = (await liveSet()).map((r) => ({ ...r }));
    h(set[0]);
    let s;
    assert.doesNotThrow(() => {
      s = summariseBoundaryCancel(set);
    }, h.toString());
    assert.notEqual(s.verdict, "PASS", h.toString());
    let k;
    assert.doesNotThrow(() => {
      k = summariseBoundaryActions(set, "sw-terminate", { expectAfter: () => true });
    }, h.toString());
    assert.notEqual(k.verdict, "PASS");
  }
});

test("policy limits cannot be loosened: maxBeforeGapMs above 200 and ackLimitMs above 250 are unusable; tighter values are kept", async () => {
  assert.throws(() => createPhaseObserver(idx, { maxBeforeGapMs: 201 }), TypeError);
  assert.doesNotThrow(() => createPhaseObserver(idx, { maxBeforeGapMs: 200 }));
  const set = JSON.parse(JSON.stringify(await liveSet()));
  assert.equal(summariseBoundaryCancel(set).verdict, "PASS");
  set[0].maxBeforeGapMs = 1e300;
  assert.notEqual(summariseBoundaryCancel(set).verdict, "PASS");
  set[0].maxBeforeGapMs = 201;
  assert.notEqual(summariseBoundaryCancel(set).verdict, "PASS");
  for (const ackLimitMs of [251, 1e12, Number.POSITIVE_INFINITY])
    assert.notEqual(summariseBoundaryCancel(await liveSet(), { ackLimitMs }).verdict, "PASS", String(ackLimitMs));
  assert.equal(summariseBoundaryCancel(await liveSet(), { ackLimitMs: 250 }).verdict, "PASS");
  assert.equal(summariseBoundaryCancel(await liveSet(), { ackLimitMs: 20 }).verdict, "PASS");
  assert.equal(summariseBoundaryCancel(await liveSet(), { ackLimitMs: 19 }).verdict, "FAIL");
});

test("null options and a null result do not throw", async () => {
  assert.doesNotThrow(() => summariseBoundaryCancel([], null));
  assert.doesNotThrow(() => summariseBoundaryActions([], "sw-terminate", null));
  const o = createPhaseObserver(idx);
  o.observe({ ...idx, phase: "indexing", tMs: 1 });
  o.act("cancel", 2, idx);
  assert.doesNotThrow(() => o.result(null));
  assert.equal(o.record().action.ok, null);
});

test("the returned record is deep-frozen, the after-state is a copy, and the judge cannot rewrite it", async () => {
  const live = { alive: false };
  const w = world(T);
  const r = await runBoundaryCase({
    jobId: "j",
    navIndex: 1,
    phase: "indexing",
    kind: "sw-terminate",
    ...w,
    probeAfter: async () => live,
    pollMs: 100,
  });
  assert.equal(Object.isFrozen(r.action), true);
  assert.equal(Object.isFrozen(r.action.afterProbe), true);
  live.alive = true;
  assert.equal(r.action.afterProbe.alive, false, "later driver mutation does not change the record");
  const set = [r];
  const s = summariseBoundaryActions(set, "sw-terminate", {
    expectAfter: (p) => {
      p.alive = true;
      return p.alive === false;
    },
  });
  assert.notEqual(s.boundaries.indexing.verdict, "PASS");
  assert.equal(r.action.afterProbe.alive, false);
  const o = createPhaseObserver(idx);
  o.observe({ ...idx, phase: "indexing", tMs: 1 });
  o.act("sw-terminate", 2, idx);
  assert.equal(o.probeAfter({ f() {} }), false, "an uncloneable after-state is refused");
  assert.match(o.record().problems.join(), /cannot be copied/);
});

test("runBoundaryCase keeps the evidence and marks the record when an injected effect throws or rejects with a hostile value", async () => {
  for (const bad of [new Error("probe died"), Object.create(null), Symbol("s"), "text"]) {
    const w = world(T);
    const r = await runBoundaryCase({
      jobId: "j",
      navIndex: 1,
      phase: "downloading",
      kind: "cancel",
      ...w,
      probeAfter: async () => {
        throw bad;
      },
      pollMs: 100,
    });
    assert.equal(r.action.ok, true);
    assert.match(r.problems.join(), /injected effect failed/);
    assert.notEqual(summariseBoundaryCancel([r]).boundaries.downloading.verdict, "PASS");
  }
  const w2 = world(T);
  const e = await runBoundaryCase({
    jobId: "j",
    navIndex: 1,
    phase: "downloading",
    kind: "cancel",
    ...w2,
    poll: async () => {
      throw Object.create(null);
    },
    pollMs: 100,
  });
  assert.match(e.problems.join(), /injected effect failed/);
  const w3 = world(T, {
    reply: {
      get acknowledged() {
        throw new Error("getter");
      },
    },
  });
  const g = await runBoundaryCase({
    jobId: "j",
    navIndex: 1,
    phase: "downloading",
    kind: "cancel",
    ...w3,
    pollMs: 100,
  });
  assert.equal(g.action.ok, false);
});

test("kill-like replay validates the shared record shape: ok/error combos, ack mismatch, mid-record terminal, before/kind mismatch, falsy present after-states", async () => {
  const kind = "sw-terminate";
  const mk = async () =>
    JSON.parse(
      JSON.stringify([
        await run("downloading", kind, {}, 1),
        await run("extracting", kind, {}, 2),
        await run("indexing", kind, {}, 3),
      ]),
    );
  const judge = { expectAfter: () => true };
  assert.equal(summariseBoundaryActions(await mk(), kind, judge).verdict, "PASS");
  const bads = [
    (r) => {
      r.action.error = "x";
    },
    (r) => {
      r.action.ok = "true";
    },
    (r) => {
      r.action.ackLatencyMs = 1;
    },
    (r) => {
      r.action.ackMs = r.action.sentMs - 1;
    },
    (r) => {
      r.observations.splice(1, 0, { phase: "cancelled", tMs: r.observations[1].tMs });
    },
    (r) => {
      r.action.before = { phase: "indexing", tMs: r.action.before.tMs };
    },
    (r) => {
      r.action.kind = "offscreen-close";
    },
    (r) => {
      r.action = false;
    },
    (r) => {
      r.action = [];
    },
    (r) => {
      r.observations[0].tMs = Number.POSITIVE_INFINITY;
    },
  ];
  for (const bad of bads) {
    const set = await mk();
    bad(set[1]);
    let s;
    assert.doesNotThrow(() => {
      s = summariseBoundaryActions(set, kind, judge);
    }, bad.toString());
    assert.notEqual(s.verdict, "PASS", bad.toString());
  }
  for (const falsy of [false, 0, ""]) {
    const set = await mk();
    set[1].action.afterProbe = falsy;
    const s = summariseBoundaryActions(set, kind, { expectAfter: (p) => p === false });
    assert.equal(s.boundaries.extracting.verdict, falsy === false ? "PASS" : "FAIL", String(falsy));
  }
});

const witnessed = (witness, { afterPhase = "cancelled", sentMs = 150, withAfter = true } = {}) => {
  const o = createPhaseObserver(idx);
  o.observe({ ...idx, phase: "downloading", tMs: 140 });
  o.act("cancel", sentMs, idx);
  if (withAfter) o.observe({ ...idx, phase: afterPhase, tMs: sentMs + 2 });
  o.result({ ok: true, ackMs: sentMs + 1 });
  if (witness) o.witness(witness);
  return o.record();
};
const W = { source: "fixture-tarball-request-open", phase: "downloading", fromMs: 100, toMs: 400 };

test("a witness that the job was in the phase across the send binds an action whose after sample shows another phase", () => {
  const r = witnessed(W);
  assert.equal(bindPhase(r).exact, true);
  assert.match(bindPhase(r).why, /witnessed in downloading by fixture-tarball-request-open/);
  assert.equal(r.witnesses.length, 1);
  assert.equal(Object.isFrozen(r.witnesses[0]), true);
  const noW = witnessed(null);
  assert.equal(bindPhase(noW).exact, false);
  assert.match(bindPhase(noW).why, /moved from downloading to cancelled/);
});

test("a witness also binds a kill that leaves no after sample at all, and only when it covers the send", () => {
  assert.equal(bindPhase(witnessed(W, { withAfter: false })).exact, true);
  assert.equal(bindPhase(witnessed(null, { withAfter: false })).exact, false);
  for (const bad of [
    { ...W, phase: "extracting" },
    { ...W, fromMs: 151, toMs: 400 },
    { ...W, fromMs: 100, toMs: 149 },
  ]) {
    const r = witnessed(bad, { withAfter: false });
    assert.equal(bindPhase(r).exact, false, JSON.stringify(bad));
  }
  assert.equal(bindPhase(witnessed({ ...W, fromMs: 150, toMs: 150 })).exact, true, "the interval ends are inclusive");
});

test("malformed witnesses are refused at record time and fail closed at replay; a witness binds regardless of the before sample's age", async () => {
  const o = createPhaseObserver(idx);
  for (const bad of [
    null,
    "x",
    {},
    { ...W, source: "" },
    { ...W, phase: "cancelled" },
    { ...W, fromMs: -1 },
    { ...W, toMs: 50 },
    { ...W, fromMs: "1" },
  ])
    assert.equal(o.witness(bad), false, JSON.stringify(bad));
  assert.equal(o.record().problems.length, 8);
  const forged = JSON.parse(JSON.stringify(await cancels()));
  assert.equal(summariseBoundaryCancel(forged).verdict, "PASS");
  for (const bad of ["x", { ...W, phase: "bogus" }, { ...W, toMs: 1, fromMs: 2 }, null]) {
    const set = JSON.parse(JSON.stringify(forged));
    set[0].witnesses = bad === "x" ? "x" : [bad];
    assert.notEqual(summariseBoundaryCancel(set).verdict, "PASS", JSON.stringify(bad));
  }
  const stale = witnessed(W, { sentMs: 150 });
  const forgedStale = JSON.parse(JSON.stringify(stale));
  forgedStale.action.sentMs = 900;
  forgedStale.witnesses = [{ ...W, toMs: 1000 }];
  assert.equal(
    bindPhase(forgedStale).exact,
    true,
    "the witness itself proves the phase at the send, however old the before sample is",
  );
  forgedStale.witnesses = [{ ...W, toMs: 800 }];
  assert.equal(bindPhase(forgedStale).exact, false, "a witness that ends before the send proves nothing about it");
  forgedStale.witnesses = [];
  assert.equal(bindPhase(forgedStale).exact, false, "without a witness the stale before sample is not bound");
});

test("runBoundaryCase passes the send time to the witness source and records its witnesses; a failing source is a problem", async () => {
  let seen;
  const w = world(T);
  const r = await runBoundaryCase({
    jobId: "j",
    navIndex: 1,
    phase: "downloading",
    kind: "sw-terminate",
    ...w,
    witnesses: async (info) => {
      seen = info;
      return [{ source: "test", phase: "downloading", fromMs: 0, toMs: 1e9 }];
    },
    pollMs: 100,
  });
  assert.equal(seen.sentMs, r.action.sentMs);
  assert.equal(r.witnesses.length, 1);
  const w2 = world(T);
  const bad = await runBoundaryCase({
    jobId: "j",
    navIndex: 1,
    phase: "downloading",
    kind: "cancel",
    ...w2,
    witnesses: async () => {
      throw new Error("source died");
    },
    pollMs: 100,
  });
  assert.match(bad.problems.join(), /witness source failed/);
  assert.notEqual(summariseBoundaryCancel([bad]).boundaries.downloading.verdict, "PASS");
});

test("runBoundaryCase fires only once the driver's extra ready condition holds; a ready that never holds fires nothing", async () => {
  let calls = 0;
  const w = world(T);
  const r = await runBoundaryCase({
    jobId: "j",
    navIndex: 1,
    phase: "downloading",
    kind: "cancel",
    ...w,
    ready: async () => {
      calls += 1;
      return calls >= 3;
    },
    pollMs: 100,
  });
  assert.equal(calls, 3);
  assert.equal(r.action.before.phase, "downloading");
  const w2 = world(T);
  const never = await runBoundaryCase({
    jobId: "j",
    navIndex: 1,
    phase: "downloading",
    kind: "cancel",
    ...w2,
    ready: async () => false,
    pollMs: 100,
    maxPolls: 5,
  });
  assert.equal(never.action, null);
  const w3 = world(T);
  const truthy = await runBoundaryCase({
    jobId: "j",
    navIndex: 1,
    phase: "downloading",
    kind: "cancel",
    ...w3,
    ready: async () => 1,
    pollMs: 100,
    maxPolls: 5,
  });
  assert.equal(truthy.action, null, "only a boolean true counts");
});

test("a witness contradicted by the record's own running-phase samples inside its interval is ignored; a terminal sample is not a contradiction", async () => {
  const mk = (afterPhase, withWitness = true) => {
    const o = createPhaseObserver(idx);
    o.observe({ ...idx, phase: "downloading", tMs: 140 });
    o.act("sw-terminate", 150, idx);
    o.observe({ ...idx, phase: afterPhase, tMs: 160 });
    o.result({ ok: true, ackMs: 151 });
    o.probeAfter({ x: 1 });
    if (withWitness) o.witness(W);
    return o.record();
  };
  assert.equal(bindPhase(mk("extracting")).exact, false, "the after sample says extracting at 160, inside [100,400]");
  assert.equal(bindPhase(mk("indexing")).exact, false);
  assert.equal(bindPhase(mk("cancelled")).exact, true, "an abort ends the job inside the interval it aborted");
  const fullSet = async (afterPhase) => {
    const bad = JSON.parse(JSON.stringify(mk(afterPhase)));
    const rest = JSON.parse(
      JSON.stringify([await run("extracting", "sw-terminate", {}, 2), await run("indexing", "sw-terminate", {}, 3)]),
    );
    return summariseBoundaryActions([bad, ...rest], "sw-terminate", { expectAfter: () => true });
  };
  assert.notEqual((await fullSet("extracting")).boundaries.downloading.verdict, "PASS");
});

test("minPerBoundary: a boundary passes only with the planned number of records; unusable counts pass nothing", async () => {
  const one = [
    await run("downloading", "cancel", {}, 1),
    await run("extracting", "cancel", {}, 2),
    await run("indexing", "cancel", {}, 3),
  ];
  assert.equal(summariseBoundaryCancel(one).verdict, "PASS");
  assert.equal(summariseBoundaryCancel(one, { minPerBoundary: 1 }).verdict, "PASS");
  const short = summariseBoundaryCancel(one, { minPerBoundary: 3 });
  assert.equal(short.verdict, "NOT_VERIFIED");
  assert.match(short.boundaries.downloading.gaps.join(), /only 1 of the 3 required/);
  const three = [];
  for (const [i, phase] of ["downloading", "extracting", "indexing"].entries())
    for (let rep = 0; rep < 3; rep += 1)
      three.push(await run(phase, "cancel", {}, 1 + i * 3 + rep, `job-${phase}-${rep}`));
  assert.equal(summariseBoundaryCancel(three, { minPerBoundary: 3 }).verdict, "PASS");
  assert.equal(summariseBoundaryCancel(three, { minPerBoundary: 4 }).verdict, "NOT_VERIFIED");
  for (const bad of [0, -1, 1.5, "3", null, Number.NaN, 101, Number.POSITIVE_INFINITY])
    assert.notEqual(summariseBoundaryCancel(three, { minPerBoundary: bad }).verdict, "PASS", String(bad));
  const kind = "sw-terminate";
  const kills = [
    await run("downloading", kind, {}, 1),
    await run("extracting", kind, {}, 2),
    await run("indexing", kind, {}, 3),
  ];
  const judge = { expectAfter: () => true };
  assert.equal(summariseBoundaryActions(kills, kind, { ...judge, minPerBoundary: 1 }).verdict, "PASS");
  assert.notEqual(summariseBoundaryActions(kills, kind, { ...judge, minPerBoundary: 2 }).verdict, "PASS");
  assert.notEqual(summariseBoundaryActions(kills, kind, { ...judge, minPerBoundary: -3 }).verdict, "PASS");
});

test("the sample time is when the poll started: a slow poll makes the before sample older, not newer", async () => {
  let t = 1000;
  let polls = 0;
  const slow = {
    now: () => t,
    poll: async () => {
      polls += 1;
      t += 150; // the reply takes 150 ms
      return polls < 6 ? "downloading" : "cancelled";
    },
    sleep: async (ms) => {
      t += ms;
    },
    act: async () => {
      t += 1;
      return { acknowledged: true };
    },
    probeAfter: async () => ({}),
  };
  const r = await runBoundaryCase({
    jobId: "j",
    navIndex: 1,
    phase: "downloading",
    kind: "cancel",
    ...slow,
    pollMs: 10,
  });
  assert.equal(r.observations[0].tMs, 1000, "the first sample is stamped with the start of its poll");
  assert.equal(r.action.before.tMs, 1000);
  assert.equal(r.action.sentMs, 1150, "the send came after the reply: the gap counts the whole poll");
  assert.equal(bindPhase(r).exact, true, "150 ms is inside the 200 ms limit");
  const slower = {
    ...slow,
    poll: async () => {
      t += 250;
      return "downloading";
    },
  };
  t = 1000;
  const r2 = await runBoundaryCase({
    jobId: "j",
    navIndex: 1,
    phase: "downloading",
    kind: "cancel",
    ...slower,
    pollMs: 10,
    maxPolls: 3,
  });
  assert.equal(bindPhase(r2).exact, false);
  assert.match(bindPhase(r2).why, /250 ms old/);
});

test("the sample read while the cancel is in flight may already show the terminal status before the ack; a LATER terminal sample before the ack is refused", async () => {
  let t = 1000;
  let effectAt = null;
  const world2 = {
    now: () => t,
    poll: async () => (effectAt !== null && t >= effectAt ? "cancelled" : "downloading"),
    sleep: async (ms) => {
      t += ms;
    },
    act: async () => {
      effectAt = t; // the cancel takes effect at the send
      await tick();
      t += 20; // the reply arrives 20 ms later
      return { acknowledged: true };
    },
    probeAfter: async () => ({}),
    witnesses: async ({ sentMs }) => [{ source: "w", phase: "downloading", fromMs: 0, toMs: sentMs + 1 }],
  };
  const r = await runBoundaryCase({
    jobId: "j",
    navIndex: 1,
    phase: "downloading",
    kind: "cancel",
    ...world2,
    pollMs: 10,
  });
  assert.equal(r.problems.length, 0, r.problems.join());
  assert.equal(r.action.ok, true);
  assert.equal(r.observations[1].phase, "cancelled", "the immediate re-read already shows the effect");
  assert.equal(
    summariseBoundaryCancel([r]).boundaries.downloading.verdict,
    "PASS",
    "the witnessed boundary passes with the effect seen before the ack",
  );
  const o = createPhaseObserver(idx);
  o.observe({ ...idx, phase: "downloading", tMs: 10 });
  o.act("cancel", 11, idx);
  o.observe({ ...idx, phase: "downloading", tMs: 12 });
  o.observe({ ...idx, phase: "cancelled", tMs: 15 });
  assert.equal(
    o.result({ ok: true, ackMs: 20 }),
    false,
    "a terminal sample that is not the in-flight read predates the ack",
  );
});

const NEVER = () => new Promise(() => {});
const caseWith = (overrides, extra = {}) =>
  runBoundaryCase({
    jobId: "j",
    navIndex: 1,
    phase: "downloading",
    kind: "cancel",
    ...world(T),
    ...overrides,
    pollMs: 100,
    effectTimeoutMs: 40,
    after: (ms) => new Promise((res) => setTimeout(res, ms)),
    ...extra,
  });
const withOuterBound = (p, ms = 3000) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("OUTER BOUND: case never concluded")), ms))]);

test("runBoundaryCase: a never-settling poll, ready, probeAfter, sleep or witness source ends the case with a timeout problem, never PASS", async () => {
  for (const [name, o] of [
    ["poll", { poll: NEVER }],
    ["sleep", { sleep: NEVER }],
    ["probeAfter", { probeAfter: NEVER }],
    ["witnesses", { witnesses: NEVER }],
    ["ready", { ready: NEVER }],
  ]) {
    const r = await withOuterBound(caseWith(o));
    assert.match(r.problems.join(), /timeout: .*did not settle within 40 ms/, name);
    assert.notEqual(summariseBoundaryCancel([r]).boundaries.downloading.verdict, "PASS", name);
  }
});

test("runBoundaryCase: an action reply that never settles is a FAILED action (timeout), even when the second poll is already terminal", async () => {
  const w = world(T);
  const r = await withOuterBound(caseWith({ act: NEVER }));
  assert.ok(r.action, "the action was sent and its evidence is kept");
  assert.equal(r.action.ok, false);
  assert.match(String(r.action.error), /^timeout: action reply did not settle within 40 ms/);
  assert.notEqual(summariseBoundaryCancel([r]).boundaries.downloading.verdict, "PASS");
  assert.ok(w);
});

test("runBoundaryCase: a reply arriving after the timeout cannot change the concluded record", async () => {
  let release;
  const late = new Promise((res) => {
    release = res;
  });
  const r = await withOuterBound(caseWith({ act: () => late }));
  const before = JSON.stringify(r);
  release({ acknowledged: true });
  await new Promise((res) => setTimeout(res, 30));
  assert.equal(JSON.stringify(r), before);
  assert.equal(r.action.ok, false);
});

test("runBoundaryCase: the overall deadline stops the loop and keeps partial evidence; bad timeout parameters are refused", async () => {
  let t = 1000;
  const r = await withOuterBound(
    runBoundaryCase({
      jobId: "j",
      navIndex: 1,
      phase: "indexing",
      kind: "cancel",
      poll: async () => "downloading",
      act: async () => ({ acknowledged: true }),
      probeAfter: async () => ({}),
      now: () => (t += 1000),
      sleep: async () => {},
      pollMs: 10,
      maxPolls: 1000,
      deadlineMs: 5000,
    }),
  );
  assert.match(r.problems.join(), /timeout: the case exceeded its overall deadline of 5000 ms/);
  assert.ok(r.observations.length > 0, "samples gathered before the deadline are kept");
  for (const bad of [0, -1, Number.NaN, Infinity, 600_001, "5"])
    await assert.rejects(() => caseWith({}, { effectTimeoutMs: bad }), TypeError, String(bad));
  await assert.rejects(() => caseWith({}, { deadlineMs: 0 }), TypeError);
});
