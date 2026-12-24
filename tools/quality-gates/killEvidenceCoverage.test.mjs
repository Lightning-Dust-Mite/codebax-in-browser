import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  AC1_PARTS,
  CRITERIA,
  classifyKillCoverage,
  DEFAULT_PRIMARY,
  expectedAfterKill,
  GROWTH_AUTHORITY_REASON,
  growthEvidenceProblems,
  KILL_SCHEMA,
  NO_PRODUCER,
  navSha,
  PUT_PHASES,
  QUOTA_ASSERTIONS,
  QUOTA_SCENARIOS,
  QUOTA_SCHEMA,
  REQUIRED_ASSERTIONS,
  STATUS,
  sessionProblems,
} from "./killEvidenceCoverage.mjs";

// In-memory records only: nothing here launches a process, a browser or a signal, and nothing is written or removed. A tool must not import
// another tool's internals (tool-boundaries.mjs), so the fixtures below are hand-built to the producers' shapes; the tripwire tests at the end
// read the producer sources as text and fail if a shape this file relies on changes.
const st = (r, k) => r.criteria[k].status;
// The growth criterion is never PASS (no trusted owner decision exists). The evidence-derivation tests keep their positive and negative
// controls through this view: PASS means the only remaining problem is the missing authority, anything else is the real status.
const evidenceView = (c) =>
  c.status === STATUS.NOT_VERIFIED && c.reason === GROWTH_AUTHORITY_REASON ? STATUS.PASS : c.status; // PASS = evidence clean
const relSt = (r) => evidenceView(r.criteria["release-30s-and-no-growth"]);
const clone = (x) => structuredClone(x);
const GOAL_NAMES = {
  "browser-kill-at-put-phase": "NOT_VERIFIED",
  "service-worker-terminate": "NOT_RUN",
  "offscreen-close": "NOT_RUN",
  "cancel-ack-250ms": "NOT_RUN",
  "kill-at-analyzer-boundaries": "NOT_RUN",
  "quota-exceeded": "NOT_VERIFIED",
};

// Shape of recoveryKillRun's result: schema, summarize() fields, cases, assertions and goals as {status, note}.
function killRun({ phases = PUT_PHASES, mutate } = {}) {
  const cases = [];
  const assertions = [];
  for (const phase of phases) {
    const id = `kill-at-${phase}`;
    cases.push({
      id,
      phase,
      kind: "browser-kill",
      expected: expectedAfterKill(phase),
      status: "RAN",
      chromePid: 4000 + cases.length,
      chrome: "Chrome/143",
      killedAtMs: 12,
      killSignal: "SIGKILL",
    });
    for (const a of REQUIRED_ASSERTIONS) assertions.push({ id: `${id}/${a}`, status: "PASS", detail: "ok", case: id });
  }
  const result = {
    schema: KILL_SCHEMA,
    outcome: "complete",
    verdict: "PASS",
    passed: assertions.length,
    failed: 0,
    casesNotRun: 0,
    casesErrored: 0,
    phasesNotSelected: [],
    phaseVerdicts: Object.fromEntries(PUT_PHASES.map((p) => [p, "PASS"])),
    cases,
    assertions,
    goals: Object.fromEntries(Object.entries(GOAL_NAMES).map(([k, status]) => [k, { status, note: `${status}: ...` }])),
  };
  mutate?.(result);
  return result;
}

const navRec = (i, over = {}) => {
  const b = (i - 1) * 5000;
  return {
    nav: i,
    sha: navSha(i),
    indexReply: { status: "started", jobId: `job-${i}` },
    cancel: { sentMs: b + 1000, ackLatencyMs: 50, outcome: "acked", ...(over.cancel ?? {}) },
    terminal: { phase: "cancelled", tMs: b + 1500, ...(over.terminal ?? {}) },
    offscreen: {
      createdMs: b + 400,
      destroyedMs: b + 1600,
      releaseMs: 100,
      lifetimeMs: 1200,
      released: true,
      ...(over.offscreen ?? {}),
    },
  };
};
// Samples as bench/src/sampler.ts takes them: a tree total per navigation before (pre) and the extension process right after release.
const sampleRec = (name, cycle, ext) => {
  const procs = [
    { pid: 1, kind: "browser", status: "ok", mb: 300 },
    { pid: 2, kind: "renderer", status: "ok", mb: 200 + (cycle % 7) },
    ...(ext ? [{ pid: 3, kind: "renderer+ext", status: "ok", mb: 60.5 + (cycle % 3) }] : []),
  ];
  return {
    name,
    cycle,
    tStartMs: cycle,
    durMs: 5,
    mb: Math.round(procs.reduce((a, q) => a + q.mb, 0) * 10) / 10,
    okCount: procs.length,
    exitedCount: 0,
    failedCount: 0,
    procs,
  };
};
function session100({ mutate } = {}) {
  const s = {
    schemaVersion: 1,
    kind: "product-path-session",
    outcome: "complete",
    plan: { navigations: 100, releaseLimitMs: 30_000, offsetsS: [0, 30] },
    provenance: { cancel: true },
    perturbations: [],
    cleanupFailures: [],
    navs: Array.from({ length: 100 }, (_, i) => navRec(i + 1)),
    samples: Array.from({ length: 100 }, (_, i) => [
      sampleRec("pre", i + 1, false),
      sampleRec("post_+0s", i + 1, true),
      sampleRec("post_+30s", i + 1, false),
    ]).flat(),
  };
  mutate?.(s);
  return s;
}
const extPt = (smp) => {
  const ext = smp.procs.filter((q) => q.kind.includes("+ext") && q.status === "ok");
  return ext.length === 0 ? null : Math.round(ext.reduce((a, q) => a + q.mb, 0) * 10) / 10;
};
const seriesOf = (s, name) =>
  Array.from({ length: 100 }, (_, i) => {
    const smp = s.samples.find((x) => x.name === (name === "ext@post_+0s" ? "post_+0s" : "pre") && x.cycle === i + 1);
    return { nav: i + 1, mb: name === "tree@pre" ? smp.mb : extPt(smp) };
  });
// The analyzer's judgeSeries, written out independently of the classifier (block 10, bound 10 MB, run 10).
const judgeOf = (series) => {
  let longest = 0;
  let run = 1;
  let prev = null;
  for (const pt of series) {
    run = prev !== null && pt.mb > prev ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = pt.mb;
  }
  const v = series.map((pt) => pt.mb);
  const m = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const net = m(v.slice(-10)) - m(v.slice(0, 10));
  return {
    series,
    measured: v.length,
    netMb: net,
    longestIncreasingRun: longest,
    verdict: net > 10 || longest >= 10 ? "FAIL" : "PASS",
    reasons: [],
  };
};
const judged = (s, name) => judgeOf(seriesOf(s, name));
// Shape of analyzeSessionGrowth(): primary series tree@pre and ext@post_+0s, release summary and perturbations from the session.
const growthOf = (s, over = {}) => ({
  verdict: "PASS",
  reasons: [],
  primarySeries: ["tree@pre", "ext@post_+0s"],
  judgements: { "tree@pre": judged(s, "tree@pre"), "ext@post_+0s": judged(s, "ext@post_+0s") },
  release: {
    navigations: 100,
    offscreenObserved: 100,
    releasedWithinLimit: 100,
    releasedLate: 0,
    notReleased: 0,
    limitMs: s.plan.releaseLimitMs,
  },
  sessionOutcome: s.outcome,
  thresholds: { netBoundMb: 10, maxIncreasingRun: 10, block: 10 },
  parametersRatified: true,
  perturbations: s.perturbations,
  ...over,
});
// Shape of productPathCancel's summariseCancel() result for a session, with optional custom limits (the producer supports them).
function cancelOf(s, { ackLimitMs = 250, releaseLimitMs = s.plan.releaseLimitMs } = {}) {
  const rows = s.navs;
  const acks = rows.map((n) => n.cancel.ackLatencyMs);
  const uppers = rows.map((n) => n.offscreen.destroyedMs - n.cancel.sentMs);
  const ackLate = acks.filter((a) => a > ackLimitMs).length;
  const maxUpper = Math.max(...uppers);
  const counts = {
    expected: s.plan.navigations,
    navigations: rows.length,
    missing: 0,
    duplicate: 0,
    outOfRange: 0,
    invalidTiming: 0,
    releaseStraddling: 0,
    cancelled: rows.length - ackLate,
    completedBeforeCancel: 0,
    ackTimeout: 0,
    ackLate,
    endedNotCancelled: 0,
    notReleased: 0,
    releasedLate: 0,
    unobserved: 0,
    maxAckLatencyMs: Math.max(...acks),
  };
  return {
    verdict: ackLate > 0 ? "FAIL" : "PASS",
    reasons: [],
    counts,
    label: "x",
    parametersRatified: false,
    limits: { ackLimitMs, releaseLimitMs },
    release: { observedPollRelativeMaxMs: 100, provenUpperBoundMaxMs: maxUpper, limitMs: releaseLimitMs, note: "x" },
  };
}

// ---- sanity of the fixtures themselves ----
test("fixtures: the hand-built kill result and a PASS cancel summary classify as the producers' shapes do", () => {
  const k = killRun();
  assert.deepEqual(Object.keys(k.phaseVerdicts), [...PUT_PHASES]);
  assert.equal(k.cases.length, 6);
  assert.equal(k.assertions.length, 48);
  assert.equal(cancelOf(session100()).verdict, "PASS");
  assert.equal(expectedAfterKill("published"), "complete");
  assert.equal(expectedAfterKill("planned"), "absent");
});

// ---- finding 1: the exact real phases, matching cases, signal and assertions ----
test("REPRODUCTION: PASS summary over invented phase names (bogus:PASS) is NOT evidence for any real phase", () => {
  const r = classifyKillCoverage({ kill: { outcome: "complete", verdict: "PASS", phaseVerdicts: { bogus: "PASS" } } });
  assert.equal(st(r, "put-phase-browser-kill"), STATUS.NOT_VERIFIED);
  assert.match(r.criteria["put-phase-browser-kill"].reason, /does not cover exactly the real phases/);
  const three = classifyKillCoverage({
    kill: killRun({ mutate: (x) => (x.phaseVerdicts = { planned: "PASS", evicted: "PASS", published: "PASS" }) }),
  });
  assert.equal(st(three, "put-phase-browser-kill"), STATUS.NOT_VERIFIED);
});

test("a complete real-shaped kill run is PASS for the put phases only: it is not acceptance 1", () => {
  const r = classifyKillCoverage({ kill: killRun() });
  assert.equal(st(r, "put-phase-browser-kill"), STATUS.PASS);
  for (const k of NO_PRODUCER) assert.equal(st(r, k), STATUS.NOT_RUN, k);
  assert.equal(r.ac1, STATUS.NOT_VERIFIED);
  assert.notEqual(r.overall, STATUS.PASS);
  assert.deepEqual(r.flags, []); // the real goals shape ({status, note}) is not an overclaim
});

test("kill run: every structural gap is NOT_VERIFIED, never PASS", () => {
  const phase = PUT_PHASES[2];
  const caseOf = (x, p = phase) => x.cases.find((c) => c.phase === p);
  const rows = [
    ["wrong schema", (x) => (x.schema = "cbx-recovery-kill-run/2")],
    ["no schema", (x) => delete x.schema],
    ["a case is missing", (x) => (x.cases = x.cases.filter((c) => c.phase !== phase))],
    ["a case is duplicated", (x) => x.cases.push(clone(caseOf(x)))],
    ["an extra unknown case", (x) => x.cases.push({ ...clone(caseOf(x)), phase: "bogus", id: "kill-at-bogus" })],
    ["no cases list", (x) => delete x.cases],
    ["case id does not match the phase", (x) => (caseOf(x).id = "kill-at-other")],
    ["case kind is not browser-kill", (x) => (caseOf(x).kind = "unit")],
    ["case status is not RAN", (x) => (caseOf(x).status = "NOT_RUN")],
    ["wrong expected state", (x) => (caseOf(x).expected = caseOf(x).expected === "absent" ? "complete" : "absent")],
    ["signal SIGTERM", (x) => (caseOf(x).killSignal = "SIGTERM")],
    ["signal missing", (x) => delete caseOf(x).killSignal],
    ["signal null (the browser was not killed)", (x) => (caseOf(x).killSignal = null)],
    ["no chromePid", (x) => delete caseOf(x).chromePid],
    [
      "an assertion is missing",
      (x) => (x.assertions = x.assertions.filter((a) => a.id !== `kill-at-${phase}/visibility`)),
    ],
    ["an assertion is duplicated", (x) => x.assertions.push(clone(x.assertions[0]))],
    ["an assertion belongs to another case", (x) => (x.assertions[3].case = "kill-at-other")],
    ["an assertion has no status", (x) => delete x.assertions[3].status],
    ["an assertion is NOT_RUN", (x) => (x.assertions[3].status = "NOT_RUN")],
    ["no assertions list", (x) => delete x.assertions],
    ["casesNotRun is not zero", (x) => (x.casesNotRun = 1)],
    ["phasesNotSelected is not empty", (x) => (x.phasesNotSelected = ["published"])],
    ["a phase verdict is NOT_RUN", (x) => (x.phaseVerdicts.published = "NOT_RUN")],
    ["an extra phase verdict", (x) => (x.phaseVerdicts.bogus = "PASS")],
    ["outcome incomplete", (x) => (x.outcome = "incomplete")],
    ["verdict NOT_VERIFIED", (x) => (x.verdict = "NOT_VERIFIED")],
    ["verdict lower case", (x) => (x.verdict = "pass")],
  ];
  for (const [name, mutate] of rows)
    assert.equal(
      st(classifyKillCoverage({ kill: killRun({ mutate }) }), "put-phase-browser-kill"),
      STATUS.NOT_VERIFIED,
      name,
    );
  for (const bad of ["PASS", [], 0, true, {}, { verdict: "PASS" }])
    assert.equal(
      st(classifyKillCoverage({ kill: bad }), "put-phase-browser-kill"),
      STATUS.NOT_VERIFIED,
      JSON.stringify(bad),
    );
});

test("kill run: explicit failures stay FAIL, even beside a PASS summary or a broken structure", () => {
  assert.equal(
    st(classifyKillCoverage({ kill: killRun({ mutate: (x) => (x.verdict = "FAIL") }) }), "put-phase-browser-kill"),
    STATUS.FAIL,
  );
  assert.equal(st(classifyKillCoverage({ kill: { verdict: "FAIL" } }), "put-phase-browser-kill"), STATUS.FAIL);
  const failedAssertion = classifyKillCoverage({ kill: killRun({ mutate: (x) => (x.assertions[5].status = "FAIL") }) }); // summary still says PASS
  assert.equal(st(failedAssertion, "put-phase-browser-kill"), STATUS.FAIL);
  assert.match(failedAssertion.criteria["put-phase-browser-kill"].reason, /assertion\(s\) failed/);
  const brokenAndFailed = classifyKillCoverage({ kill: { schema: "x", assertions: [{ id: "a", status: "FAIL" }] } });
  assert.equal(st(brokenAndFailed, "put-phase-browser-kill"), STATUS.FAIL);
  assert.equal(classifyKillCoverage({ kill: killRun({ mutate: (x) => (x.verdict = "FAIL") }) }).ac1, STATUS.FAIL);
});

test("goals: the real {status, note} shape is fine; a claim for a producer-less goal is flagged and ignored", () => {
  assert.deepEqual(classifyKillCoverage({ kill: killRun() }).flags, []);
  const withString = classifyKillCoverage({
    kill: killRun({ mutate: (x) => (x.goals["service-worker-terminate"] = "PASS") }),
  });
  const withObject = classifyKillCoverage({
    kill: killRun({ mutate: (x) => (x.goals["offscreen-close"] = { status: "PASS", note: "ok" }) }),
  });
  assert.equal(withString.flags.length, 1);
  assert.match(withString.flags[0], /service-worker-terminate .*no producer exists/);
  assert.equal(withObject.flags.length, 1);
  for (const r of [withString, withObject]) for (const k of NO_PRODUCER) assert.equal(st(r, k), STATUS.NOT_RUN, k);
});

test("a 'service worker stopped' perturbation is flagged and is not evidence", () => {
  const session = {
    perturbations: ["service worker stopped before navigation 12 (estimated 50 API calls since the last stop)"],
  };
  const r = classifyKillCoverage({ session });
  assert.equal(r.flags.length, 1);
  assert.match(r.flags[0], /not evidence of worker termination/);
  assert.equal(st(r, "service-worker-terminate"), STATUS.NOT_RUN);
  assert.deepEqual(
    classifyKillCoverage({ session: { perturbations: ["index refused; request repeated", 1, null] } }).flags,
    [],
  );
});

test("nothing supplied: every criterion is NOT_RUN; producer-less criteria are never PASS whatever is supplied", () => {
  for (const arg of [undefined, {}, null, [], "x", 7]) {
    const r = classifyKillCoverage(arg);
    for (const k of CRITERIA) assert.equal(st(r, k), STATUS.NOT_RUN, `${String(arg)} ${k}`);
    assert.equal(r.ac1, STATUS.NOT_RUN);
    assert.equal(r.overall, STATUS.NOT_RUN);
  }
  const s = session100();
  const all = classifyKillCoverage({
    kill: killRun(),
    session: s,
    cancel: cancelOf(s),
    growth: growthOf(s),
    quota: quotaRun(),
  });
  for (const k of NO_PRODUCER) assert.equal(st(all, k), STATUS.NOT_RUN, k);
  assert.notEqual(all.ac1, STATUS.PASS);
  assert.notEqual(all.overall, STATUS.PASS);
  assert.deepEqual([...AC1_PARTS], ["put-phase-browser-kill", ...NO_PRODUCER]);
});

// ---- finding 2: limits, cycle count, identity and linkage for 42-7 and 42-9 ----
test("REPRODUCTION: {cancel:{verdict:PASS}, growth:{verdict:PASS}} with no session proves neither the 250 ms nor the 30 s criterion", () => {
  const r = classifyKillCoverage({ cancel: { verdict: "PASS" }, growth: { verdict: "PASS" } });
  assert.equal(st(r, "cancel-ack-250ms-fixed-delay"), STATUS.NOT_VERIFIED);
  assert.equal(st(r, "cancel-ack-250ms"), STATUS.NOT_VERIFIED);
  assert.equal(relSt(r), STATUS.NOT_VERIFIED);
  assert.match(r.criteria["cancel-ack-250ms-fixed-delay"].reason, /session record missing/);
});

test("a real-shaped 100-navigation cancel session is PASS for the fixed-delay ack, but not for 'each boundary'", () => {
  const s = session100();
  const r = classifyKillCoverage({ session: s, cancel: cancelOf(s) });
  assert.equal(st(r, "cancel-ack-250ms-fixed-delay"), STATUS.PASS);
  assert.equal(st(r, "cancel-ack-250ms"), STATUS.NOT_VERIFIED);
  assert.match(r.criteria["cancel-ack-250ms"].reason, /one point .* not at each analysis boundary/);
  assert.equal(relSt(r), STATUS.NOT_VERIFIED); // no growth report
});

test("release and no growth: acceptance needs an owner decision no input can carry, so a clean report is never PASS", () => {
  const s = session100();
  for (const flag of [false, undefined, null, true, "true", 1, {}, [], "yes"]) {
    const r = classifyKillCoverage({
      session: s,
      cancel: cancelOf(s),
      growth: growthOf(s, { parametersRatified: flag }),
    });
    const c = r.criteria["release-30s-and-no-growth"];
    assert.equal(c.status, STATUS.NOT_VERIFIED, `parametersRatified ${JSON.stringify(flag)}`);
    assert.equal(c.reason, GROWTH_AUTHORITY_REASON, `parametersRatified ${JSON.stringify(flag)}`);
  }
});

test("REPRODUCTION: flipping only parametersRatified from false to true does not change the criterion", () => {
  const s = session100();
  const off = classifyKillCoverage({
    session: s,
    cancel: cancelOf(s),
    growth: growthOf(s, { parametersRatified: false }),
  });
  const on = classifyKillCoverage({
    session: s,
    cancel: cancelOf(s),
    growth: growthOf(s, { parametersRatified: true }),
  });
  assert.deepEqual(on.criteria["release-30s-and-no-growth"], off.criteria["release-30s-and-no-growth"]);
  assert.equal(st(on, "release-30s-and-no-growth"), STATUS.NOT_VERIFIED);
  assert.deepEqual(growthEvidenceProblems(s, growthOf(s, { parametersRatified: true })), []); // the evidence itself is clean
  assert.deepEqual(growthEvidenceProblems(s, growthOf(s, { parametersRatified: false })), []); // and the flag is not part of it
});

test("a real growth failure stays FAIL whatever the ratification field says", () => {
  const s = session100({
    mutate: (x) => (x.samples = x.samples.map((smp) => (smp.name === "post_+0s" ? rising(smp) : smp))),
  });
  for (const flag of [true, false]) {
    const r = classifyKillCoverage({
      session: s,
      cancel: cancelOf(s),
      growth: growthOf(s, { parametersRatified: flag }),
    });
    assert.equal(st(r, "release-30s-and-no-growth"), STATUS.FAIL, String(flag));
  }
});

test("short, long, duplicated and out-of-range sessions are NOT_VERIFIED", () => {
  const rows = [
    ["99 navigations", (s) => s.navs.pop()],
    ["plan says 99", (s) => (s.plan.navigations = 99)],
    ["plan says 101", (s) => (s.plan.navigations = 101)],
    ["a duplicated navigation id", (s) => (s.navs[99] = { ...navRec(99), nav: 5 })],
    ["navigation 0", (s) => (s.navs[0] = { ...navRec(1), nav: 0 })],
    ["navigation 101", (s) => (s.navs[99] = { ...navRec(100), nav: 101 })],
    ["fractional navigation id", (s) => (s.navs[0] = { ...navRec(1), nav: 1.5 })],
  ];
  for (const [name, mutate] of rows) {
    const s = session100({ mutate });
    const r = classifyKillCoverage({ session: s, cancel: cancelOf(s) });
    assert.equal(st(r, "cancel-ack-250ms-fixed-delay"), STATUS.NOT_VERIFIED, name);
    assert.equal(relSt(r), STATUS.NOT_VERIFIED, name);
  }
});

test("a plan of 99 navigations is NOT_VERIFIED even when the cancel summary was edited to claim 100", () => {
  const s = session100({ mutate: (x) => (x.plan.navigations = 99) });
  const edited = cancelOf(s);
  edited.counts.expected = 100;
  const r = classifyKillCoverage({ session: s, cancel: edited });
  assert.equal(st(r, "cancel-ack-250ms-fixed-delay"), STATUS.NOT_VERIFIED);
  assert.match(r.criteria["cancel-ack-250ms-fixed-delay"].reason, /planned navigations is not 100/);
});

test("relaxed thresholds are NOT_VERIFIED, whether the summary or the session plan carries them", () => {
  const s = session100();
  const relaxedAck = classifyKillCoverage({ session: s, cancel: cancelOf(s, { ackLimitMs: 5000 }) });
  assert.equal(st(relaxedAck, "cancel-ack-250ms-fixed-delay"), STATUS.NOT_VERIFIED);
  const slow = session100({ mutate: (x) => (x.plan.releaseLimitMs = 120_000) });
  const relaxedRelease = classifyKillCoverage({ session: slow, cancel: cancelOf(slow), growth: growthOf(slow) });
  assert.equal(relSt(relaxedRelease), STATUS.NOT_VERIFIED);
  assert.match(relaxedRelease.criteria["cancel-ack-250ms-fixed-delay"].reason, /release limit 120000/);
  const zero = classifyKillCoverage({ session: s, cancel: cancelOf(s, { ackLimitMs: 0 }) });
  assert.notEqual(st(zero, "cancel-ack-250ms-fixed-delay"), STATUS.PASS);
});

test("mismatched, edited or foreign records are NOT_VERIFIED", () => {
  const s = session100();
  const other = session100({ mutate: (x) => (x.navs[10] = navRec(11, { offscreen: { destroyedMs: 59_000 } })) });
  const foreign = classifyKillCoverage({ session: s, cancel: cancelOf(other) });
  assert.equal(st(foreign, "cancel-ack-250ms-fixed-delay"), STATUS.NOT_VERIFIED);
  const edited = cancelOf(s);
  edited.counts.maxAckLatencyMs = 1;
  assert.equal(
    st(classifyKillCoverage({ session: s, cancel: edited }), "cancel-ack-250ms-fixed-delay"),
    STATUS.NOT_VERIFIED,
  );
  const growthOther = classifyKillCoverage({
    session: s,
    cancel: cancelOf(s),
    growth: growthOf(s, { perturbations: ["service worker stopped before navigation 5"] }),
  });
  assert.equal(relSt(growthOther), STATUS.NOT_VERIFIED);
  assert.match(growthOther.criteria["release-30s-and-no-growth"].reason, /perturbations do not match/);
  const growthOutcome = classifyKillCoverage({
    session: s,
    cancel: cancelOf(s),
    growth: growthOf(s, { sessionOutcome: "aborted" }),
  });
  assert.equal(relSt(growthOutcome), STATUS.NOT_VERIFIED);
});

test("wrong arm, state or identity of the session is NOT_VERIFIED", () => {
  const rows = [
    ["not a product-path-session", (s) => delete s.kind],
    ["control arm", (s) => (s.provenance = { cancel: true, control: true })],
    ["extension idle arm", (s) => (s.provenance = { cancel: true, extensionIdle: true })],
    ["not a cancel arm", (s) => (s.provenance = {})],
    ["aborted", (s) => (s.outcome = "aborted")],
    ["session error", (s) => (s.error = "session in progress or interrupted")],
    ["navigation carries another navigation's sha", (s) => (s.navs[7].sha = navSha(9))],
  ];
  for (const [name, mutate] of rows) {
    const s = session100({ mutate });
    const r = classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: growthOf(s) });
    assert.notEqual(st(r, "cancel-ack-250ms-fixed-delay"), STATUS.PASS, name);
    assert.notEqual(relSt(r), STATUS.PASS, name);
  }
});

test("explicit cancel, release and growth failures stay FAIL", () => {
  const late = session100({ mutate: (s) => (s.navs[0] = navRec(1, { cancel: { ackLatencyMs: 900 } })) });
  const r = classifyKillCoverage({ session: late, cancel: cancelOf(late), growth: growthOf(late) });
  assert.equal(st(r, "cancel-ack-250ms-fixed-delay"), STATUS.FAIL);
  assert.equal(st(r, "cancel-ack-250ms"), STATUS.FAIL);
  assert.equal(relSt(r), STATUS.FAIL);
  assert.equal(st(classifyKillCoverage({ cancel: { verdict: "FAIL" } }), "cancel-ack-250ms-fixed-delay"), STATUS.FAIL);
  const s = session100();
  assert.equal(
    relSt(classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: growthOf(s, { verdict: "FAIL" }) })),
    STATUS.FAIL,
  );
  const short = session100({ mutate: (x) => x.navs.pop() });
  assert.equal(
    relSt(classifyKillCoverage({ session: short, cancel: cancelOf(short), growth: { verdict: "FAIL" } })),
    STATUS.FAIL,
  );
  assert.equal(
    classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: growthOf(s), kill: { verdict: "FAIL" } }).overall,
    STATUS.FAIL,
  );
});

test("a measured late ack or late release in the raw records stays FAIL even when the cancel summary was edited to PASS", () => {
  const lateAck = session100({ mutate: (x) => (x.navs[3] = navRec(4, { cancel: { ackLatencyMs: 900 } })) });
  const editedAck = { ...cancelOf(session100()), verdict: "PASS" };
  assert.equal(
    st(classifyKillCoverage({ session: lateAck, cancel: editedAck }), "cancel-ack-250ms-fixed-delay"),
    STATUS.FAIL,
  );
  const lateRelease = session100({
    mutate: (x) =>
      (x.navs[3] = navRec(4, { offscreen: { destroyedMs: 47_000, releaseMs: 30_500, lifetimeMs: 31_600 } })),
  });
  const editedRelease = { ...cancelOf(session100()), verdict: "PASS" };
  const r = classifyKillCoverage({ session: lateRelease, cancel: editedRelease });
  assert.equal(relSt(r), STATUS.FAIL);
  assert.match(
    r.criteria["release-30s-and-no-growth"].reason,
    /released at least 30500 ms after the terminal status, above 30000 ms/,
  );
});

test("malformed growth and cancel records are NOT_VERIFIED, not PASS", () => {
  const s = session100();
  for (const bad of ["PASS", [], 0, { verdict: "pass" }, { verdict: 1 }, {}, null]) {
    const g = classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: bad });
    assert.notEqual(relSt(g), STATUS.PASS, JSON.stringify(bad));
  }
  for (const bad of ["PASS", [], 0]) {
    const c = classifyKillCoverage({ session: s, cancel: bad });
    assert.equal(st(c, "cancel-ack-250ms-fixed-delay"), STATUS.NOT_VERIFIED, JSON.stringify(bad));
  }
});

const quotaRun = (mutate) => {
  const q = {
    schema: QUOTA_SCHEMA,
    outcome: "complete",
    verdict: "PASS",
    passed: QUOTA_ASSERTIONS.length,
    failed: 0,
    assertions: QUOTA_ASSERTIONS.map((id) => ({ id, status: "PASS", detail: "ok" })),
    scenarios: Object.fromEntries(QUOTA_SCENARIOS.map((n) => [n, { ok: true }])),
    scenarioErrors: [],
  };
  mutate?.(q);
  return q;
};

test("quota is its own producer: a complete producer record with all 26 assertions and 5 scenarios, nothing less", () => {
  const q = (quota) => st(classifyKillCoverage({ quota }), "quota-exceeded-eviction");
  assert.equal(q(quotaRun()), STATUS.PASS);
  assert.equal(q(undefined), STATUS.NOT_RUN);
  assert.equal(q("PASS"), STATUS.NOT_VERIFIED);
  // REPRODUCTION: a bare verdict is not a producer record
  assert.equal(q({ verdict: "PASS", outcome: "complete" }), STATUS.NOT_VERIFIED);
  assert.match(
    classifyKillCoverage({ quota: { verdict: "PASS", outcome: "complete" } }).criteria["quota-exceeded-eviction"]
      .reason,
    /schema is not/,
  );
  const rows = [
    ["no schema", (x) => delete x.schema],
    ["wrong schema", (x) => (x.schema = "cbx-store-quota-run/2")],
    ["outcome incomplete", (x) => (x.outcome = "incomplete")],
    ["verdict lower case", (x) => (x.verdict = "pass")],
    ["scenario errors present", (x) => (x.scenarioErrors = [{ scenario: "budget-lru", error: "boom" }])],
    ["scenario errors missing", (x) => delete x.scenarioErrors],
    ["no scenarios", (x) => delete x.scenarios],
    ["a scenario missing", (x) => delete x.scenarios["two-tab-put"]],
    ["an extra scenario", (x) => (x.scenarios.bogus = {})],
    ["a scenario with no result", (x) => (x.scenarios["lookup-latency"] = null)],
    ["no assertions", (x) => delete x.assertions],
    ["an assertion missing", (x) => (x.assertions = x.assertions.slice(1))],
    ["an assertion duplicated", (x) => x.assertions.push({ ...x.assertions[0] })],
    [
      "an assertion duplicated and passed adjusted to match",
      (x) => {
        x.assertions.push({ ...x.assertions[0] });
        x.passed = 27;
      },
    ],
    ["an unknown assertion", (x) => x.assertions.push({ id: "bogus", status: "PASS" })],
    ["an assertion NOT_RUN", (x) => (x.assertions[4].status = "NOT_RUN")],
    ["an assertion with no status", (x) => delete x.assertions[4].status],
    ["passed does not match", (x) => (x.passed = 25)],
    ["failed is not zero", (x) => (x.failed = 1)],
  ];
  for (const [name, mutate] of rows) assert.equal(q(quotaRun(mutate)), STATUS.NOT_VERIFIED, name);
});

test("quota: explicit failures stay FAIL beside a PASS summary or a broken structure", () => {
  const q = (quota) => classifyKillCoverage({ quota }).criteria["quota-exceeded-eviction"];
  assert.equal(q(quotaRun((x) => (x.verdict = "FAIL"))).status, STATUS.FAIL);
  assert.equal(q({ verdict: "FAIL" }).status, STATUS.FAIL);
  const failedAssertion = q(quotaRun((x) => (x.assertions[7].status = "FAIL"))); // summary still says PASS
  assert.equal(failedAssertion.status, STATUS.FAIL);
  assert.match(failedAssertion.reason, /oversize-put-not-visible/);
  assert.equal(q({ schema: "x", assertions: [{ id: "a", status: "FAIL" }] }).status, STATUS.FAIL);
  const r = classifyKillCoverage({ kill: { verdict: "FAIL" }, quota: quotaRun() });
  assert.equal(st(r, "quota-exceeded-eviction"), STATUS.PASS);
  assert.equal(r.ac1, STATUS.FAIL);
});

// ---- review round 2: per-navigation producer rules, growth linkage, quota completeness ----
const withNav = (i, over) => session100({ mutate: (x) => (x.navs[i] = { ...x.navs[i], ...over }) });
const judge = (s, cancel = cancelOf(s)) => classifyKillCoverage({ session: s, cancel });

test("REPRODUCTION: a valid session mutated on ONE non-maximum navigation, summary unchanged, is not PASS", () => {
  const good = session100();
  const summary = cancelOf(good);
  assert.equal(
    st(classifyKillCoverage({ session: good, cancel: summary }), "cancel-ack-250ms-fixed-delay"),
    STATUS.PASS,
  );
  // ack-timeout on the first navigation: the producer calls it a violation, so FAIL, whatever the summary says
  const timeout = session100({ mutate: (x) => (x.navs[0].cancel = { ...x.navs[0].cancel, outcome: "ack-timeout" }) });
  const t = classifyKillCoverage({ session: timeout, cancel: summary });
  assert.equal(st(t, "cancel-ack-250ms-fixed-delay"), STATUS.FAIL);
  assert.equal(relSt(t), STATUS.FAIL);
  assert.match(t.criteria["cancel-ack-250ms-fixed-delay"].reason, /ack-timeout/);
  // a negative ack latency on a row that is not the maximum: an unusable latency is a gap in the producer, so NOT_VERIFIED
  const negative = session100({ mutate: (x) => (x.navs[40].cancel = { ...x.navs[40].cancel, ackLatencyMs: -5 }) });
  const n = classifyKillCoverage({ session: negative, cancel: summary });
  assert.equal(st(n, "cancel-ack-250ms-fixed-delay"), STATUS.NOT_VERIFIED);
  assert.match(n.criteria["cancel-ack-250ms-fixed-delay"].reason, /unusable ack latency -5/);
});

test("each navigation must be a proven cancellation by the producer's own rules: gaps are NOT_VERIFIED", () => {
  const rows = [
    ["outcome not-running", (x) => (x.cancel = { ...x.cancel, outcome: "not-running" })],
    ["outcome unknown", (x) => (x.cancel = { ...x.cancel, outcome: "maybe" })],
    ["no cancel record", (x) => delete x.cancel],
    ["ack latency NaN", (x) => (x.cancel = { ...x.cancel, ackLatencyMs: Number.NaN })],
    ["ack latency a string", (x) => (x.cancel = { ...x.cancel, ackLatencyMs: "50" })],
    ["terminal phase missing", (x) => (x.terminal = { tMs: x.terminal.tMs })],
    ["terminal phase unrecognised", (x) => (x.terminal = { ...x.terminal, phase: "paused" })],
    ["index reply refused", (x) => (x.indexReply = { status: "refused" })],
    ["index reply not an object", (x) => (x.indexReply = "started")],
    ["a nav error beside a cancel", (x) => (x.error = "no terminal status within the timeout")],
    ["earliestMs after the observation", (x) => (x.terminal = { ...x.terminal, earliestMs: x.terminal.tMs + 1 })],
    ["earliestMs negative", (x) => (x.terminal = { ...x.terminal, earliestMs: -1 })],
    ["no offscreen document", (x) => (x.offscreen = { ...x.offscreen, createdMs: null })],
    ["released flag not a boolean", (x) => (x.offscreen = { ...x.offscreen, released: "yes" })],
    ["destroyed before created", (x) => (x.offscreen = { ...x.offscreen, destroyedMs: x.offscreen.createdMs - 1 })],
    ["created before the session origin", (x) => (x.offscreen = { ...x.offscreen, createdMs: -1 })],
    ["lifetime does not match", (x) => (x.offscreen = { ...x.offscreen, lifetimeMs: 5 })],
    ["negative lifetime", (x) => (x.offscreen = { ...x.offscreen, lifetimeMs: -3 })],
    ["releaseMs does not match destroyed minus observed", (x) => (x.offscreen = { ...x.offscreen, releaseMs: 7 })],
    ["releaseMs missing", (x) => (x.offscreen = { ...x.offscreen, releaseMs: null })],
    ["observed before the ack finished", (x) => (x.terminal = { ...x.terminal, tMs: x.cancel.sentMs + 10 })],
    ["cancel sent after the observation", (x) => (x.cancel = { ...x.cancel, sentMs: x.terminal.tMs + 1 })],
    ["negative sentMs", (x) => (x.cancel = { ...x.cancel, sentMs: -1 })],
  ];
  const summary = cancelOf(session100());
  for (const [name, f] of rows) {
    const nav = clone(session100().navs[40]);
    f(nav);
    const s = withNav(40, nav);
    if (name === "no cancel record") s.navs[40] = nav;
    const r = classifyKillCoverage({ session: s, cancel: summary });
    assert.notEqual(st(r, "cancel-ack-250ms-fixed-delay"), STATUS.PASS, name);
    assert.notEqual(relSt(r), STATUS.PASS, name);
    assert.equal(st(r, "cancel-ack-250ms-fixed-delay"), STATUS.NOT_VERIFIED, name);
  }
});

test("explicit per-navigation violations stay FAIL: ended complete, never released, late ack, late release", () => {
  const summary = cancelOf(session100());
  const rows = [
    ["ended complete", { terminal: { phase: "complete", tMs: 1500 + 5000 * 20 } }],
    ["ended failed", { terminal: { phase: "failed", tMs: 1500 + 5000 * 20 } }],
    [
      "created and never released",
      {
        offscreen: {
          createdMs: 400 + 5000 * 20,
          released: false,
          destroyedMs: null,
          releaseMs: null,
          lifetimeMs: null,
        },
      },
    ],
    ["late ack", { cancel: { sentMs: 1000 + 5000 * 20, ackLatencyMs: 900, outcome: "acked" } }],
  ];
  for (const [name, over] of rows) {
    const nav = { ...navRec(21), ...over };
    const r = classifyKillCoverage({ session: withNav(20, nav), cancel: summary });
    assert.equal(st(r, "cancel-ack-250ms-fixed-delay"), STATUS.FAIL, name);
  }
  const late = session100({
    mutate: (x) =>
      (x.navs[20] = navRec(21, { offscreen: { destroyedMs: 136_000, releaseMs: 34_500, lifetimeMs: 35_600 } })),
  });
  assert.equal(relSt(classifyKillCoverage({ session: late, cancel: summary })), STATUS.FAIL);
});

test("a legitimate negative releaseMs (destroyed before the poll saw the terminal status) is still a PASS", () => {
  const s = session100({
    mutate: (x) =>
      (x.navs[55] = navRec(56, { offscreen: { destroyedMs: 5000 * 55 + 1400, releaseMs: -100, lifetimeMs: 1000 } })),
  });
  assert.equal(st(judge(s), "cancel-ack-250ms-fixed-delay"), STATUS.PASS);
});

test("stricter declared limits are honoured: a row over the declared ack or release limit is not hidden", () => {
  const s = session100();
  const strictAck = classifyKillCoverage({
    session: s,
    cancel: { ...cancelOf(s), limits: { ackLimitMs: 40, releaseLimitMs: 30_000 } },
  });
  assert.equal(st(strictAck, "cancel-ack-250ms-fixed-delay"), STATUS.FAIL); // every ack is 50 ms: above the declared 40
  const strictRel = classifyKillCoverage({
    session: s,
    cancel: { ...cancelOf(s), limits: { ackLimitMs: 250, releaseLimitMs: 500 } },
  });
  assert.notEqual(st(strictRel, "cancel-ack-250ms-fixed-delay"), STATUS.PASS); // upper bound 600 ms is not proven within 500 ms
});

test("REPRODUCTION: an unrelated ratified growth PASS with the same outcome and no perturbations is NOT_VERIFIED", () => {
  const s = session100();
  const other = session100({ mutate: (x) => (x.samples = x.samples.map((smp) => ({ ...smp, mb: smp.mb + 123 }))) });
  const r = classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: growthOf(other) });
  assert.equal(relSt(r), STATUS.NOT_VERIFIED);
  assert.match(r.criteria["release-30s-and-no-growth"].reason, /does not match the session's samples/);
  // and the genuine report for the same session passes under ratified parameters
  assert.equal(relSt(classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: growthOf(s) })), STATUS.PASS);
});

test("growth must carry actual growth evidence linked to the session", () => {
  const s = session100();
  const rows = [
    [
      "a verdict-only report",
      () => ({ verdict: "PASS", parametersRatified: true, sessionOutcome: "complete", perturbations: [] }),
    ],
    ["no primarySeries", () => growthOf(s, { primarySeries: [] })],
    ["unknown primary series", () => growthOf(s, { primarySeries: ["bogus"] })],
    ["no judgements", () => growthOf(s, { judgements: undefined })],
    [
      "judgement missing for a primary series",
      () => growthOf(s, { judgements: { "tree@pre": judged(s, "tree@pre") } }),
    ],
    [
      "judgement verdict NOT_VERIFIED",
      () =>
        growthOf(s, {
          judgements: {
            "tree@pre": { ...judged(s, "tree@pre"), verdict: "NOT_VERIFIED" },
            "ext@post_+0s": judged(s, "ext@post_+0s"),
          },
        }),
    ],
    [
      "only 99 points measured",
      () =>
        growthOf(s, {
          judgements: {
            "tree@pre": { ...judged(s, "tree@pre"), measured: 99 },
            "ext@post_+0s": judged(s, "ext@post_+0s"),
          },
        }),
    ],
    [
      "a series point edited",
      () => {
        const j = judged(s, "tree@pre");
        j.series[10] = { nav: 11, mb: j.series[10].mb + 1 };
        return growthOf(s, { judgements: { "tree@pre": j, "ext@post_+0s": judged(s, "ext@post_+0s") } });
      },
    ],
    [
      "a series point null",
      () => {
        const j = judged(s, "tree@pre");
        j.series[10] = { nav: 11, mb: null };
        return growthOf(s, { judgements: { "tree@pre": j, "ext@post_+0s": judged(s, "ext@post_+0s") } });
      },
    ],
    [
      "a series of 99 points",
      () => {
        const j = judged(s, "tree@pre");
        j.series.pop();
        return growthOf(s, { judgements: { "tree@pre": j, "ext@post_+0s": judged(s, "ext@post_+0s") } });
      },
    ],
    [
      "no netMb",
      () =>
        growthOf(s, {
          judgements: {
            "tree@pre": { ...judged(s, "tree@pre"), netMb: null },
            "ext@post_+0s": judged(s, "ext@post_+0s"),
          },
        }),
    ],
    [
      "release summary of another run",
      () =>
        growthOf(s, {
          release: {
            navigations: 100,
            offscreenObserved: 100,
            releasedWithinLimit: 98,
            releasedLate: 2,
            notReleased: 0,
            limitMs: 30_000,
          },
        }),
    ],
    ["no release summary", () => growthOf(s, { release: undefined })],
    ["other session outcome", () => growthOf(s, { sessionOutcome: "aborted" })],
    ["other perturbations", () => growthOf(s, { perturbations: ["service worker stopped before navigation 3"] })],
  ];
  for (const [name, make] of rows)
    assert.equal(
      relSt(classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: make() })),
      STATUS.NOT_VERIFIED,
      name,
    );
  const noSamples = session100({ mutate: (x) => (x.samples = []) });
  assert.equal(
    relSt(classifyKillCoverage({ session: noSamples, cancel: cancelOf(noSamples), growth: growthOf(s) })),
    STATUS.NOT_VERIFIED,
  );
  // an explicit growth FAIL stays FAIL beside a broken linkage
  assert.equal(
    relSt(classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: { verdict: "FAIL" } })),
    STATUS.FAIL,
  );
});

test("REPRODUCTION: a valid primary judgement with only longestIncreasingRun, netMb or measured changed is NOT_VERIFIED", () => {
  const s = session100();
  const mk = (patch) =>
    growthOf(s, {
      judgements: { "tree@pre": { ...judged(s, "tree@pre"), ...patch }, "ext@post_+0s": judged(s, "ext@post_+0s") },
    });
  const verdict = (g) => relSt(classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: g }));
  assert.equal(verdict(mk({})), STATUS.PASS);
  for (const bad of [-1, 101, 0, 1.5, Number.NaN, "5", null, undefined])
    assert.equal(verdict(mk({ longestIncreasingRun: bad })), STATUS.NOT_VERIFIED, `run ${String(bad)}`);
  for (const bad of [3.3, -50, 0, Number.NaN, Number.POSITIVE_INFINITY, "1.2", null, undefined])
    assert.equal(verdict(mk({ netMb: bad })), STATUS.NOT_VERIFIED, `netMb ${String(bad)}`);
  assert.equal(verdict(mk({ measured: 99 })), STATUS.NOT_VERIFIED);
  assert.equal(verdict(mk({ reasons: ["x"] })), STATUS.NOT_VERIFIED);
  assert.match(
    classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: mk({ longestIncreasingRun: 101 }) }).criteria[
      "release-30s-and-no-growth"
    ].reason,
    /longestIncreasingRun 101 is not the series' \(/,
  );
  // the genuine value still passes, and a float within 1e-9 of the derived net is not rejected
  assert.equal(verdict(mk({ netMb: judged(s, "tree@pre").netMb + 1e-12 })), STATUS.PASS);
});

test("growth is re-judged from the session's own samples: a measured violation is FAIL whatever the report says", () => {
  // tree@pre climbs 1 MB per navigation: a strictly increasing run of 100 and 99 MB net growth
  const s = session100({
    mutate: (x) => {
      x.samples = x.samples.map((smp) => {
        if (smp.name !== "pre") return smp;
        const procs = smp.procs.map((q) => (q.kind === "renderer" ? { ...q, mb: 200 + smp.cycle } : q));
        return { ...smp, procs, mb: Math.round(procs.reduce((a, q) => a + q.mb, 0) * 10) / 10 };
      });
    },
  });
  const claimsPass = growthOf(s, {
    judgements: { "tree@pre": { ...judged(session100(), "tree@pre") }, "ext@post_+0s": judged(s, "ext@post_+0s") },
  });
  const r = classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: claimsPass });
  assert.equal(relSt(r), STATUS.FAIL);
  assert.match(r.criteria["release-30s-and-no-growth"].reason, /tree@pre/);
  assert.equal(r.overall, STATUS.FAIL);
});

test("samples the analyzer's own validator would refuse are never a measured point", () => {
  const s0 = session100();
  const mutated = (f) =>
    session100({
      mutate: (x) => {
        f(x.samples.find((smp) => smp.name === "post_+0s" && smp.cycle === 7));
      },
    });
  const rows = [
    ["an ok +ext process with no mb (was read as 0)", (smp) => delete smp.procs[2].mb],
    ["an ok +ext process with mb NaN", (smp) => (smp.procs[2].mb = Number.NaN)],
    ["an ok +ext process with a string mb", (smp) => (smp.procs[2].mb = "60.5")],
    ["okCount does not match the processes", (smp) => (smp.okCount = 2)],
    ["failedCount does not match", (smp) => (smp.failedCount = 1)],
    ["exitedCount does not match", (smp) => (smp.exitedCount = 1)],
    ["mb is not the sum of the ok processes", (smp) => (smp.mb = smp.mb + 5)],
    ["duplicate pids", (smp) => (smp.procs[2].pid = 1)],
    ["a process with no pid", (smp) => delete smp.procs[2].pid],
    ["a process of unknown status", (smp) => (smp.procs[2].status = "paused")],
    [
      "a failed process with no reason",
      (smp) => {
        smp.procs[2].status = "failed";
        smp.okCount = 2;
        smp.failedCount = 1;
      },
    ],
    ["procs missing", (smp) => delete smp.procs],
    [
      "the extension process exited (no reading, not 0)",
      (smp) => {
        smp.procs[2] = { pid: 3, kind: "renderer+ext", status: "exited" };
        smp.okCount = 2;
        smp.exitedCount = 1;
        smp.mb = 500;
      },
    ],
  ];
  for (const [name, f] of rows) {
    const s = mutated(f);
    const r = classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: growthOf(s0) });
    assert.equal(relSt(r), STATUS.NOT_VERIFIED, name);
    assert.match(
      r.criteria["release-30s-and-no-growth"].reason,
      /do not give a measured, sound point|does not match the session's samples/,
      name,
    );
  }
});

test("rounding follows the analyzer: the extension point is round(sum * 10) / 10 of the ok +ext processes", () => {
  const s = session100({
    mutate: (x) => {
      const smp = x.samples.find((q) => q.name === "post_+0s" && q.cycle === 7);
      smp.procs[2] = { pid: 3, kind: "renderer+ext", status: "ok", mb: 20.04 };
      smp.procs.push({ pid: 4, kind: "utility+ext", status: "ok", mb: 20.04 });
      smp.okCount = 4;
      smp.mb = Math.round(smp.procs.reduce((a, q) => a + q.mb, 0) * 10) / 10;
    },
  });
  const series = seriesOf(s, "ext@post_+0s");
  assert.equal(series[6].mb, 40.1); // 20.04 + 20.04 = 40.08 -> round(sum * 10) / 10 = 40.1
  const right = growthOf(s, { judgements: { "tree@pre": judged(s, "tree@pre"), "ext@post_+0s": judgeOf(series) } });
  assert.equal(relSt(classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: right })), STATUS.PASS);
  const wrong = JSON.parse(JSON.stringify(series));
  wrong[6] = { nav: 7, mb: 40.08 }; // unrounded
  const bad = growthOf(s, { judgements: { "tree@pre": judged(s, "tree@pre"), "ext@post_+0s": judgeOf(wrong) } });
  assert.equal(relSt(classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: bad })), STATUS.NOT_VERIFIED);
});

test("growth thresholds must be the analyzer's proposed parameters; relaxed or missing ones are NOT_VERIFIED", () => {
  const s = session100();
  for (const thresholds of [
    undefined,
    {},
    { netBoundMb: 1e9, maxIncreasingRun: 10, block: 10 },
    { netBoundMb: 10, maxIncreasingRun: 1000, block: 10 },
    { netBoundMb: 10, maxIncreasingRun: 10, block: 1 },
  ])
    assert.equal(
      relSt(classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: growthOf(s, { thresholds }) })),
      STATUS.NOT_VERIFIED,
      JSON.stringify(thresholds),
    );
});

// ---- review round 4: the acceptance verdict needs exactly the analyzer's default pair, and a session the producer would accept ----
const rising = (smp) => {
  // the extension process grows 1 MB per navigation: the analyzer would FAIL ext@post_+0s
  const procs = smp.procs.map((q) => (q.kind.includes("+ext") ? { ...q, mb: 60 + smp.cycle } : q));
  return { ...smp, procs, mb: Math.round(procs.reduce((a, q) => a + (q.status === "ok" ? q.mb : 0), 0) * 10) / 10 };
};
const releaseOf = (session, growth) => {
  const c = classifyKillCoverage({ session, cancel: cancelOf(session), growth }).criteria["release-30s-and-no-growth"];
  return { ...c, status: evidenceView(c) };
};

test("REPRODUCTION: a subset or repeat of the primary series cannot hide a failing series", () => {
  const s = session100();
  const good = growthOf(s);
  assert.equal(releaseOf(s, good).status, STATUS.PASS);
  assert.equal(releaseOf(s, growthOf(s, { primarySeries: ["ext@post_+0s", "tree@pre"] })).status, STATUS.PASS); // order is not a claim
  for (const primary of [
    ["tree@pre"],
    ["ext@post_+0s"],
    ["tree@pre", "tree@pre"],
    ["ext@post_+0s", "ext@post_+0s"],
    [],
    ["tree@pre", "ext@post_+0s", "tree@pre"],
    ["tree@pre", "ext@pre"],
    ["tree@pre", "ext@post_+0s", "ext@post_+30s"],
  ])
    assert.equal(
      releaseOf(s, growthOf(s, { primarySeries: primary })).status,
      STATUS.NOT_VERIFIED,
      JSON.stringify(primary),
    );
  // a judgement removed for either default series
  for (const drop of ["tree@pre", "ext@post_+0s"]) {
    const judgements = { "tree@pre": judged(s, "tree@pre"), "ext@post_+0s": judged(s, "ext@post_+0s") };
    delete judgements[drop];
    assert.equal(releaseOf(s, growthOf(s, { judgements })).status, STATUS.NOT_VERIFIED, `no judgement for ${drop}`);
  }
  // ext@post_+0s fails in the session's own samples while the report keeps only tree@pre and claims PASS: still FAIL
  const failingExt = session100({
    mutate: (x) => (x.samples = x.samples.map((smp) => (smp.name === "post_+0s" ? rising(smp) : smp))),
  });
  const hidden = growthOf(failingExt, {
    primarySeries: ["tree@pre"],
    judgements: { "tree@pre": judged(failingExt, "tree@pre") },
  });
  assert.equal(releaseOf(failingExt, hidden).status, STATUS.FAIL);
  assert.match(releaseOf(failingExt, hidden).reason, /ext@post_\+0s/);
  // and with the full pair listed, the claimed PASS for the failing series is also FAIL
  const claimsPass = growthOf(failingExt, {
    judgements: { "tree@pre": judged(failingExt, "tree@pre"), "ext@post_+0s": judged(session100(), "ext@post_+0s") },
  });
  assert.equal(releaseOf(failingExt, claimsPass).status, STATUS.FAIL);
});

test("the producer's validateSession: one malformed field at a time can never yield release, growth or cancel PASS", () => {
  const rows = [
    ["schemaVersion missing", (x) => delete x.schemaVersion],
    ["schemaVersion 2", (x) => (x.schemaVersion = 2)],
    ["schemaVersion a string", (x) => (x.schemaVersion = "1")],
    ["kind missing", (x) => delete x.kind],
    ["unknown outcome", (x) => (x.outcome = "finished")],
    ["plan missing", (x) => delete x.plan],
    ["offsetsS missing", (x) => delete x.plan.offsetsS],
    ["offsetsS not an array", (x) => (x.plan.offsetsS = "0,30")],
    ["navigations a string", (x) => (x.plan.navigations = "100")],
    ["releaseLimitMs missing", (x) => delete x.plan.releaseLimitMs],
    ["provenance missing", (x) => delete x.provenance],
    ["perturbations missing", (x) => delete x.perturbations],
    ["perturbations not an array", (x) => (x.perturbations = "none")],
    ["cleanupFailures missing", (x) => delete x.cleanupFailures],
    ["cleanupFailures not an array", (x) => (x.cleanupFailures = {})],
    ["navs missing", (x) => delete x.navs],
    ["a navigation without its indexReply", (x) => delete x.navs[60].indexReply],
    ["a navigation with a string indexReply", (x) => (x.navs[60].indexReply = "started")],
    ["a navigation with a non-string sha", (x) => (x.navs[60].sha = 7)],
    ["a navigation without offscreen", (x) => delete x.navs[60].offscreen],
    ["a navigation with a non-numeric nav", (x) => (x.navs[60].nav = "61")],
    ["samples missing", (x) => delete x.samples],
    ["samples not an array", (x) => (x.samples = {})],
    ["an UNRELATED sample is malformed (not used by any series)", (x) => x.samples.push({ name: "other", cycle: 3 })],
    ["an unrelated sample has mb NaN", (x) => x.samples.push({ ...x.samples[0], name: "other", mb: Number.NaN })],
    [
      "an unrelated sample has inconsistent counts",
      (x) => x.samples.push({ ...x.samples[0], name: "other", okCount: 9 }),
    ],
    [
      "an unrelated sample has cycle 101 (out of range)",
      (x) => x.samples.push({ ...x.samples[0], name: "other", cycle: 101 }),
    ],
    ["an unrelated sample has a negative cycle", (x) => x.samples.push({ ...x.samples[0], name: "other", cycle: -1 })],
    ["a sample without tStartMs", (x) => delete x.samples[5].tStartMs],
    ["a sample without durMs", (x) => delete x.samples[5].durMs],
    ["a sample with duplicate pids", (x) => (x.samples[5].procs[1].pid = 1)],
  ];
  for (const [name, mutate] of rows) {
    const s = session100({ mutate });
    const r = classifyKillCoverage({ session: s, cancel: cancelOf(session100()), growth: growthOf(session100()) });
    assert.notEqual(relSt(r), STATUS.PASS, name);
    assert.notEqual(st(r, "cancel-ack-250ms-fixed-delay"), STATUS.PASS, name);
    assert.notEqual(r.overall, STATUS.PASS, name);
  }
  // a session that fails validateSession is NOT_VERIFIED with the producer's reason, never a silent pass
  const noIndexReply = session100({ mutate: (x) => delete x.navs[60].indexReply });
  assert.match(
    classifyKillCoverage({ session: noIndexReply, cancel: cancelOf(noIndexReply) }).criteria[
      "cancel-ack-250ms-fixed-delay"
    ].reason,
    /validateSession.*navs\[60\] malformed/,
  );
  // the unmutated record is a valid session: its evidence is clean (only the owner authority is missing)
  assert.equal(releaseOf(session100(), growthOf(session100())).status, STATUS.PASS);
});

test("sessionProblems is empty for the producer-shaped fixture and names the problem otherwise", () => {
  assert.deepEqual(sessionProblems(session100()), []);
  assert.deepEqual(sessionProblems("x"), ["session is not an object"]);
  assert.deepEqual(sessionProblems(session100({ mutate: (x) => (x.schemaVersion = 0) })), ["schemaVersion is not 1"]);
  const aborted = session100({
    mutate: (x) => {
      x.outcome = "aborted";
    },
  });
  assert.equal(sessionProblems(aborted).length, 1); // an outcome other than complete needs an error message
});

test("hostile records never throw and never produce PASS", () => {
  const boom = () => {
    throw new Error("getter");
  };
  const hostile = [
    Object.create(null),
    new Proxy({}, { get: boom, has: boom, ownKeys: boom }),
    {
      get verdict() {
        return boom();
      },
    },
    {
      verdict: "PASS",
      get outcome() {
        return boom();
      },
    },
    {
      get navs() {
        return boom();
      },
      kind: "product-path-session",
    },
    Symbol.iterator,
    () => 1,
  ];
  for (const x of hostile) {
    for (const slot of ["kill", "session", "cancel", "growth", "quota"]) {
      let r;
      assert.doesNotThrow(() => {
        r = classifyKillCoverage({ [slot]: x });
      }, slot);
      assert.notEqual(r.overall, STATUS.PASS);
      for (const k of NO_PRODUCER) assert.equal(st(r, k), STATUS.NOT_RUN);
    }
  }
});

// ---- tripwires against the real harness sources (read as text; nothing is executed or spawned) ----
const here = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.join(here, "..", "chrome-e2e");
const read = (f) => readFileSync(path.join(e2e, f), "utf8");

test("tripwire: the assertion ids the kill runner pushes per case are exactly the ones this classifier requires", () => {
  const src = read("recoveryKillRun.mjs");
  const ids = [...src.matchAll(/pushA\(\s*caseId,\s*"([a-z0-9-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(
    [...ids].sort(),
    [...REQUIRED_ASSERTIONS].sort(),
    "the runner's per-case assertions changed: update REQUIRED_ASSERTIONS",
  );
  assert.ok(src.includes(`schema: "${KILL_SCHEMA}"`), "the runner's result schema changed");
  assert.ok(
    src.includes("record.killSignal = first.chrome.signalCode"),
    "the runner no longer records the kill signal per case",
  );
});

test("tripwire: the real kill-run goals still mark the producer-less kills NOT_RUN", () => {
  const lib = read("recoveryKillLib.mjs");
  const block = lib.slice(lib.indexOf("export const GOALS"), lib.indexOf("};", lib.indexOf("export const GOALS")));
  assert.ok(block.length > 0, "GOALS block not found");
  for (const name of [...NO_PRODUCER, "cancel-ack-250ms"]) {
    const m = new RegExp(`"${name}":\\s*(?:\\n\\s*)?"([^"]*)"`).exec(block);
    assert.ok(m, `goal ${name} not found`);
    assert.ok(
      m[1].startsWith("NOT_RUN"),
      `${name} is no longer NOT_RUN in recoveryKillLib.mjs: extend killEvidenceCoverage.mjs with its producer record in the same change`,
    );
  }
});

test("tripwire: the copied producer constants still match the producer sources", () => {
  const lib = read("recoveryKillLib.mjs");
  const phases = /export const PUT_PHASES = \[([^\]]*)\]/.exec(lib);
  assert.ok(phases, "PUT_PHASES not found");
  assert.deepEqual(
    [...phases[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]),
    [...PUT_PHASES],
    "PUT_PHASES changed in recoveryKillLib.mjs",
  );
  assert.match(
    lib,
    /return phase === "published" \? "complete" : "absent"/,
    "expectedAfterKill changed in recoveryKillLib.mjs",
  );
  const pp = read("productPathLib.mjs");
  assert.match(
    pp,
    /update\(`cbx-product-path-nav-\$\{i\}`\)\.digest\("hex"\)\.slice\(0, 40\)/,
    "navIdentity's sha formula changed: update navSha",
  );
  assert.match(pp, /releaseLimitMs: 30_000/, "the default release limit changed");
});

test("tripwire: the cancel summary still carries the fields this classifier re-derives and links on", () => {
  const src = read("productPathCancel.mjs");
  for (const key of [
    "maxAckLatencyMs",
    "provenUpperBoundMaxMs",
    "limits: { ackLimitMs, releaseLimitMs }",
    "parametersRatified: false",
  ])
    assert.ok(src.includes(key), `productPathCancel.mjs no longer has ${key}: update the classifier and cancelOf`);
  for (const k of [
    "missing",
    "duplicate",
    "outOfRange",
    "invalidTiming",
    "releaseStraddling",
    "cancelled",
    "completedBeforeCancel",
    "ackTimeout",
    "ackLate",
    "endedNotCancelled",
    "notReleased",
    "releasedLate",
    "unobserved",
  ])
    assert.ok(new RegExp(`\\b${k}: 0`).test(src), `the cancel summary no longer counts ${k}`);
});

test("tripwire: the cancel arm still cancels at ONE point, and no harness kills the worker or closes a target at a put-phase boundary", () => {
  assert.match(
    read("productPathLib.mjs"),
    /CANCEL_PARAMS = \{ ackLimitMs: 250, delayMs: 1000 \}/,
    "CANCEL_PARAMS changed: re-check the 250 ms and fixed-delay rules",
  );
  const hooked = readdirSync(e2e)
    .filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"))
    .map((f) => [f, read(f)])
    .filter(([, text]) => text.includes("onPutPhase"));
  assert.deepEqual(
    hooked.map(([f]) => f),
    ["recoveryKillRun.mjs"],
    "a new file uses the put-phase hook: extend killEvidenceCoverage.mjs",
  );
  for (const [f, text] of hooked)
    assert.ok(
      !/ServiceWorker\.stopWorker|Target\.closeTarget|closeDocument/.test(text),
      `${f} now terminates a worker or target at a boundary: add its producer record to killEvidenceCoverage.mjs`,
    );
});

test("tripwire: the quota runner's schema, scenarios and 26 assertion ids are exactly what this classifier requires", () => {
  const src = read("storeQuotaRun.mjs");
  assert.ok(src.includes(`schema: "${QUOTA_SCHEMA}"`), "the quota result schema changed");
  const ids = [...src.matchAll(/pushA\(\s*"([A-Za-z0-9_./-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, [...QUOTA_ASSERTIONS], "the quota runner's assertions changed: update QUOTA_ASSERTIONS");
  assert.equal([...src.matchAll(/pushA\(\s*[^"\s]/g)].length, 0, "the quota runner builds an assertion id dynamically");
  const stages = [...src.matchAll(/await stage\("([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(stages, [...QUOTA_SCENARIOS], "the quota runner's scenarios changed: update QUOTA_SCENARIOS");
  assert.match(
    src,
    /\.\.\.summarize\(\{ assertions, scenarioErrors \}\)/,
    "the quota result no longer spreads summarize()",
  );
});

test("tripwire: the per-navigation rules still mirror productPathCancel.mjs", () => {
  const src = read("productPathCancel.mjs");
  for (const marker of [
    'new Set(["complete", "partial", "failed"])',
    'c.outcome === "ack-timeout"',
    'c.outcome === "not-running"',
    "seen < sent + c.ackLatencyMs - 0.001",
    "Math.abs(o.releaseMs - lowerMs) > 1",
    "Math.abs(lifetime - (destroyed - created)) > 1",
    "Negative releaseMs is NOT checked here",
  ])
    assert.ok(
      src.includes(marker),
      `productPathCancel.mjs no longer contains ${marker}: re-check navVerdict in killEvidenceCoverage.mjs`,
    );
  const lib = read("../bench/src/session-growth.ts"); // growth analyzer, read as text only
  assert.ok(
    lib.includes('export const BASELINE = "pre"') && lib.includes("export const postName = "),
    "growth sample names changed",
  );
  assert.ok(lib.includes("(s !== undefined && isReliable(s) ? s.mb : null)"), "treePoint changed");
  assert.ok(lib.includes('p.kind.includes("+ext")') || lib.includes('kind.includes("+ext")'), "extReading changed");
});

test("tripwire: the growth parameters and the sample validator still match the analyzer sources", () => {
  const chunked = read("../bench/src/chunked.ts");
  assert.match(chunked, /netBoundMb: 10,/);
  assert.match(chunked, /maxIncreasingRun: 10,/);
  assert.match(chunked, /block: 10,/);
  const schema = read("../bench/src/schema.ts");
  for (const marker of [
    "does not match procs",
    "does not equal the sum of ok processes",
    "has duplicate pids",
    "> 0.11",
  ])
    assert.ok(schema.includes(marker), `schema.ts sampleProblems no longer contains ${marker}: re-check sampleSound`);
  const growth = read("../bench/src/session-growth.ts");
  assert.ok(
    growth.includes("longest = Math.max(longest, run)") &&
      growth.includes("mean(vals.slice(-params.block)) - mean(vals.slice(0, params.block))"),
    "judgeSeries changed: re-check judgeGrowthSeries",
  );
  assert.ok(
    growth.includes('Math.round(ok.reduce((a, p) => (a + (p.status === "ok" ? p.mb : 0)), 0) * 10) / 10') ||
      growth.includes('Math.round(ok.reduce((a, p) => a + (p.status === "ok" ? p.mb : 0), 0) * 10) / 10'),
    "extReading's rounding changed",
  );
});

test("tripwire: validateSession, DEFAULT_PRIMARY and the session schema version still match the analyzer source", () => {
  const growth = read("../bench/src/session-growth.ts");
  for (const marker of [
    "export const SESSION_SCHEMA = 1;",
    'export const DEFAULT_PRIMARY: readonly SeriesName[] = ["tree@pre", "ext@post_+0s"];',
    'input["schemaVersion"] !== SESSION_SCHEMA',
    'input["kind"] !== "product-path-session"',
    "unknown outcome",
    '!Array.isArray(plan["offsetsS"])',
    '"provenance missing"',
    '"perturbations must be an array"',
    '"cleanupFailures must be an array"',
    '!isObj(n["indexReply"])',
    "errors.push(...sampleProblems(s, i, maxNav))",
  ])
    assert.ok(growth.includes(marker), `session-growth.ts no longer contains ${marker}: re-check sessionProblems`);
  assert.deepEqual([...DEFAULT_PRIMARY], ["tree@pre", "ext@post_+0s"]);
});

// ---- review round 5: the post-release series needs the numeric 0 offset in the plan; hostile nested JSON fails closed, never throws ----
test("REPRODUCTION: an ext@post_+0s series the plan cannot measure never passes (offsetsS without numeric 0)", () => {
  const ok = session100();
  assert.equal(releaseOf(ok, growthOf(ok)).status, STATUS.PASS);
  for (const offsetsS of [[30], [], ["0", 30], [0.5, 30], [null, 30], [-0, 30].slice(1), ["0"], [30, "0"]]) {
    const s = session100({ mutate: (x) => (x.plan.offsetsS = offsetsS) });
    const r = releaseOf(s, growthOf(s));
    assert.notEqual(r.status, STATUS.PASS, `offsetsS ${JSON.stringify(offsetsS)}`);
  }
  for (const offsetsS of [[0], [0, 30], [30, 0]]) {
    const s = session100({ mutate: (x) => (x.plan.offsetsS = offsetsS) });
    assert.equal(releaseOf(s, growthOf(s)).status, STATUS.PASS, `offsetsS ${JSON.stringify(offsetsS)}`);
  }
});

test("a renamed or absent post_+0s sample never passes, whatever the report says", () => {
  const original = session100();
  const goodReport = growthOf(original);
  for (const name of ["post_+1s", "post_0s", "post_+0.0s", "post"]) {
    const s = session100({
      mutate: (x) => {
        for (const smp of x.samples) if (smp.name === "post_+0s") smp.name = name;
      },
    });
    assert.notEqual(releaseOf(s, goodReport).status, STATUS.PASS, name);
  }
  const dropped = session100({ mutate: (x) => (x.samples = x.samples.filter((smp) => smp.name !== "post_+0s")) });
  assert.notEqual(releaseOf(dropped, goodReport).status, STATUS.PASS);
});

test("the independent cancellation criterion does not depend on offsetsS", () => {
  const s = session100({ mutate: (x) => (x.plan.offsetsS = [30]) });
  const base = judge(session100());
  const r = judge(s);
  assert.equal(st(r, "cancel-ack-250ms-fixed-delay"), st(base, "cancel-ack-250ms-fixed-delay"));
  assert.equal(st(r, "cancel-ack-250ms"), st(base, "cancel-ack-250ms"));
});

const HOSTILE = [
  JSON.parse('{"toString":null}'),
  JSON.parse('{"valueOf":null,"toString":null}'),
  JSON.parse('{"__proto__":{"toString":null}}'),
  JSON.parse('[{"toString":null},[{"toString":null}]]'),
  JSON.parse('{"length":-1}'),
  JSON.parse('{"length":"x","0":{"toString":null}}'),
  null,
  [],
  "",
  -1,
  Number.POSITIVE_INFINITY,
  true,
];

test("REPRODUCTION: primarySeries with a non-string element is rejected without throwing", () => {
  const s = session100();
  for (const primary of [
    [JSON.parse('{"toString":null}'), "tree@pre"],
    ["tree@pre", JSON.parse('{"valueOf":null,"toString":null}')],
    [JSON.parse('[{"toString":null}]'), "ext@post_+0s"],
    [null, "tree@pre"],
    [1, 2],
    JSON.parse('{"toString":null}'),
    "tree@pre",
    null,
  ]) {
    let r;
    assert.doesNotThrow(() => {
      r = releaseOf(s, growthOf(s, { primarySeries: primary }));
    });
    assert.notEqual(r.status, STATUS.PASS);
  }
});

test("hostile nested JSON at every leaf of the valid records never throws and never passes the criterion it feeds", () => {
  const paths = (obj, prefix = []) => {
    if (obj === null || typeof obj !== "object") return [prefix];
    const keys = Object.keys(obj);
    // sample the large arrays: first, middle and last element
    const picked =
      Array.isArray(obj) && keys.length > 6
        ? [keys[0], keys[Math.floor(keys.length / 2)], keys[keys.length - 1]]
        : keys;
    return [prefix, ...picked.flatMap((k) => paths(obj[k], [...prefix, k]))];
  };
  const setAt = (root, p, v) => {
    let o = root;
    for (const k of p.slice(0, -1)) o = o[k];
    o[p[p.length - 1]] = v;
  };
  const s0 = session100();
  const base = { kill: killRun(), session: s0, cancel: cancelOf(s0), growth: growthOf(s0), quota: quotaRun() };
  const before = classifyKillCoverage(clone(base));
  for (const [rec, val] of Object.entries(base)) {
    for (const p of paths(val)) {
      if (p.length === 0) continue;
      for (const bad of HOSTILE) {
        const recs = clone(base);
        setAt(recs[rec], p, clone(bad));
        let r;
        assert.doesNotThrow(
          () => {
            r = classifyKillCoverage(recs);
          },
          `${rec}.${p.join(".")} = ${JSON.stringify(bad)}`,
        );
        for (const k of Object.keys(r.criteria)) {
          assert.ok(Object.values(STATUS).includes(r.criteria[k].status), `${k} status`);
          if (NO_PRODUCER.includes(k)) assert.notEqual(r.criteria[k].status, STATUS.PASS, k);
        }
        // a PASS the unmodified records did not have can never appear from corrupting a record
        for (const k of Object.keys(r.criteria))
          if (r.criteria[k].status === STATUS.PASS)
            assert.equal(before.criteria[k].status, STATUS.PASS, `${rec}.${p.join(".")} -> ${k}`);
      }
    }
  }
});

test("the whole record being hostile never throws", () => {
  for (const bad of HOSTILE) {
    for (const key of ["kill", "session", "cancel", "growth", "quota"]) {
      let r;
      assert.doesNotThrow(() => {
        r = classifyKillCoverage({ [key]: clone(bad) });
      });
      for (const c of Object.values(r.criteria)) assert.notEqual(c.status, STATUS.PASS);
    }
  }
});

test("tripwire: the analyzer still builds post only from plan.offsetsS and reads numeric offset 0", () => {
  const src = readFileSync(path.join(here, "..", "bench", "src", "session-growth.ts"), "utf8");
  assert.ok(/m\.plan\.offsetsS\.map\(/.test(src), "analyzeSessionGrowth no longer builds post from plan.offsetsS");
  assert.ok(
    /at\s*=\s*\(o: number, n: number\)[^\n]*post\.get\(o\)/.test(src),
    "analyzeSessionGrowth no longer reads post by numeric offset",
  );
  assert.ok(/at\(0,\s*n\)/.test(src), "analyzeSessionGrowth no longer reads the numeric offset 0");
  assert.ok(src.includes("post_+"), "post sample naming changed");
});

// ---- review round 6: the session-wide checks of the producer's summariseCancel (offscreen totals, one shared clock, release limit, reasons) ----
// A local one-off differential against the real pure summariseCancel agreed with every case below (no false PASS); it is not committed because
// tool-boundaries forbids quality-gates importing chrome-e2e internals, so the producer's rules are mirrored here and pinned by tripwires.
const cancelStatus = (s, c = cancelOf(s)) => judge(s, c).criteria["cancel-ack-250ms-fixed-delay"];
const shiftNav = (x, i, d) => {
  const n = x.navs[i];
  n.cancel.sentMs -= d;
  n.terminal.tMs -= d;
  n.offscreen.createdMs -= d;
  n.offscreen.destroyedMs -= d;
};

test("REPRODUCTION: offscreen document totals that the producer rejects never pass", () => {
  const ok = session100();
  assert.equal(cancelStatus(ok).status, STATUS.PASS); // sparse legacy session: totals absent is allowed
  const cases = {
    "seen 99": { offscreenDocumentsSeen: 99 },
    "seen 100, alive 1": { offscreenDocumentsSeen: 100, offscreenAliveAtEnd: 1 },
    "seen -1": { offscreenDocumentsSeen: -1 },
    "seen 100.5": { offscreenDocumentsSeen: 100.5 },
    "seen string": { offscreenDocumentsSeen: "100" },
    "alive string": { offscreenDocumentsSeen: 100, offscreenAliveAtEnd: "0" },
    "alive negative": { offscreenDocumentsSeen: 100, offscreenAliveAtEnd: -1 },
  };
  for (const [name, over] of Object.entries(cases)) {
    const s = session100({ mutate: (x) => Object.assign(x, over) });
    assert.notEqual(cancelStatus(s).status, STATUS.PASS, name);
  }
  for (const over of [
    { offscreenDocumentsSeen: 100, offscreenAliveAtEnd: 0 },
    { offscreenDocumentsSeen: 101, offscreenAliveAtEnd: 1 },
    { offscreenDocumentsSeen: 100 },
  ]) {
    const s = session100({ mutate: (x) => Object.assign(x, over) });
    assert.equal(cancelStatus(s).status, STATUS.PASS, JSON.stringify(over));
  }
});

test("REPRODUCTION: a navigation whose cancel is sent before an earlier navigation was last observed terminal never passes", () => {
  const back = session100({ mutate: (x) => shiftNav(x, 1, 5000) }); // whole clock of nav 2 one interval earlier, relative timing intact
  assert.notEqual(cancelStatus(back).status, STATUS.PASS);
  assert.match(cancelStatus(back).reason, /one after another/);
  const later = session100({ mutate: (x) => shiftNav(x, 49, 5000) });
  assert.notEqual(cancelStatus(later).status, STATUS.PASS);
  const equal = session100({ mutate: (x) => shiftNav(x, 1, x.navs[1].cancel.sentMs - x.navs[0].terminal.tMs) }); // equality is allowed
  assert.equal(cancelStatus(equal).status, STATUS.PASS);
  const reversed = session100({ mutate: (x) => x.navs.reverse() }); // judged in id order, never record order
  assert.equal(cancelStatus(reversed).status, STATUS.PASS);
});

test("the cancel summary must repeat the session's release limit, release maxima and carry no reasons", () => {
  const s = session100();
  const tamper = {
    "release.limitMs": (c) => (c.release.limitMs = 10_000),
    "release.limitMs missing": (c) => delete c.release.limitMs,
    "limits.releaseLimitMs": (c) => (c.limits.releaseLimitMs = 10_000),
    "observed max": (c) => (c.release.observedPollRelativeMaxMs = 99),
    "observed max missing": (c) => delete c.release.observedPollRelativeMaxMs,
    "upper bound": (c) => (c.release.provenUpperBoundMaxMs = 5),
    "reasons present": (c) => (c.reasons = ["nav 3: contradictory"]),
    "reasons missing": (c) => delete c.reasons,
  };
  for (const [name, t] of Object.entries(tamper)) {
    const c = cancelOf(s);
    t(c);
    assert.notEqual(cancelStatus(s, c).status, STATUS.PASS, name);
  }
});

test("tripwire: the producer still has the session-wide rules this classifier mirrors", () => {
  const src = read("productPathCancel.mjs");
  for (const frag of [
    "sent < latest.tMs",
    "seenDocs < observed",
    "seenDocs - alive < releasedNavs",
    "limitMs: releaseLimitMs",
    "observedPollRelativeMaxMs: observedMax",
    "reasons: cap(",
  ])
    assert.ok(
      src.includes(frag),
      `productPathCancel.mjs no longer contains ${frag}: re-mirror it in killEvidenceCoverage.mjs`,
    );
});
