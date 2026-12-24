import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  AC1_PARTS,
  CRITERIA,
  classifyKillCoverage,
  expectedAfterKill,
  KILL_SCHEMA,
  NO_PRODUCER,
  navSha,
  PUT_PHASES,
  REQUIRED_ASSERTIONS,
  STATUS,
} from "./killEvidenceCoverage.mjs";

// In-memory records only: nothing here launches a process, a browser or a signal, and nothing is written or removed. A tool must not import
// another tool's internals (tool-boundaries.mjs), so the fixtures below are hand-built to the producers' shapes; the tripwire tests at the end
// read the producer sources as text and fail if a shape this file relies on changes.
const st = (r, k) => r.criteria[k].status;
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
function session100({ mutate } = {}) {
  const s = {
    kind: "product-path-session",
    outcome: "complete",
    plan: { navigations: 100, releaseLimitMs: 30_000 },
    provenance: { cancel: true },
    perturbations: [],
    navs: Array.from({ length: 100 }, (_, i) => navRec(i + 1)),
  };
  mutate?.(s);
  return s;
}
const growthOf = (s, over = {}) => ({
  verdict: "PASS",
  sessionOutcome: s.outcome,
  perturbations: s.perturbations,
  parametersRatified: true,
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
    quota: { verdict: "PASS", outcome: "complete" },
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
  assert.equal(st(r, "release-30s-and-no-growth"), STATUS.NOT_VERIFIED);
  assert.match(r.criteria["cancel-ack-250ms-fixed-delay"].reason, /session record missing/);
});

test("a real-shaped 100-navigation cancel session is PASS for the fixed-delay ack, but not for 'each boundary'", () => {
  const s = session100();
  const r = classifyKillCoverage({ session: s, cancel: cancelOf(s) });
  assert.equal(st(r, "cancel-ack-250ms-fixed-delay"), STATUS.PASS);
  assert.equal(st(r, "cancel-ack-250ms"), STATUS.NOT_VERIFIED);
  assert.match(r.criteria["cancel-ack-250ms"].reason, /one point .* not at each analysis boundary/);
  assert.equal(st(r, "release-30s-and-no-growth"), STATUS.NOT_VERIFIED); // no growth report
});

test("release and no growth: the real growth report (parametersRatified false) is never enough; a ratified one with a matching session is", () => {
  const s = session100();
  const real = classifyKillCoverage({
    session: s,
    cancel: cancelOf(s),
    growth: growthOf(s, { parametersRatified: false }),
  });
  assert.equal(st(real, "release-30s-and-no-growth"), STATUS.NOT_VERIFIED);
  assert.match(real.criteria["release-30s-and-no-growth"].reason, /not ratified/);
  const ratified = classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: growthOf(s) });
  assert.equal(st(ratified, "release-30s-and-no-growth"), STATUS.PASS);
  assert.equal(
    st(
      classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: growthOf(s, { parametersRatified: undefined }) }),
      "release-30s-and-no-growth",
    ),
    STATUS.NOT_VERIFIED,
  );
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
    assert.equal(st(r, "release-30s-and-no-growth"), STATUS.NOT_VERIFIED, name);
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
  assert.equal(st(relaxedRelease, "release-30s-and-no-growth"), STATUS.NOT_VERIFIED);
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
  assert.equal(st(growthOther, "release-30s-and-no-growth"), STATUS.NOT_VERIFIED);
  assert.match(growthOther.criteria["release-30s-and-no-growth"].reason, /perturbations do not match/);
  const growthOutcome = classifyKillCoverage({
    session: s,
    cancel: cancelOf(s),
    growth: growthOf(s, { sessionOutcome: "aborted" }),
  });
  assert.equal(st(growthOutcome, "release-30s-and-no-growth"), STATUS.NOT_VERIFIED);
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
    assert.notEqual(st(r, "release-30s-and-no-growth"), STATUS.PASS, name);
  }
});

test("explicit cancel, release and growth failures stay FAIL", () => {
  const late = session100({ mutate: (s) => (s.navs[0] = navRec(1, { cancel: { ackLatencyMs: 900 } })) });
  const r = classifyKillCoverage({ session: late, cancel: cancelOf(late), growth: growthOf(late) });
  assert.equal(st(r, "cancel-ack-250ms-fixed-delay"), STATUS.FAIL);
  assert.equal(st(r, "cancel-ack-250ms"), STATUS.FAIL);
  assert.equal(st(r, "release-30s-and-no-growth"), STATUS.FAIL);
  assert.equal(st(classifyKillCoverage({ cancel: { verdict: "FAIL" } }), "cancel-ack-250ms-fixed-delay"), STATUS.FAIL);
  const s = session100();
  assert.equal(
    st(
      classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: growthOf(s, { verdict: "FAIL" }) }),
      "release-30s-and-no-growth",
    ),
    STATUS.FAIL,
  );
  const short = session100({ mutate: (x) => x.navs.pop() });
  assert.equal(
    st(
      classifyKillCoverage({ session: short, cancel: cancelOf(short), growth: { verdict: "FAIL" } }),
      "release-30s-and-no-growth",
    ),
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
    mutate: (x) => (x.navs[3] = navRec(4, { offscreen: { destroyedMs: 16_000 + 31_000 } })),
  });
  const editedRelease = { ...cancelOf(session100()), verdict: "PASS" };
  const r = classifyKillCoverage({ session: lateRelease, cancel: editedRelease });
  assert.equal(st(r, "release-30s-and-no-growth"), STATUS.FAIL);
  assert.match(r.criteria["release-30s-and-no-growth"].reason, /more than 30000 ms after the cancel/);
});

test("malformed growth and cancel records are NOT_VERIFIED, not PASS", () => {
  const s = session100();
  for (const bad of ["PASS", [], 0, { verdict: "pass" }, { verdict: 1 }, {}, null]) {
    const g = classifyKillCoverage({ session: s, cancel: cancelOf(s), growth: bad });
    assert.notEqual(st(g, "release-30s-and-no-growth"), STATUS.PASS, JSON.stringify(bad));
  }
  for (const bad of ["PASS", [], 0]) {
    const c = classifyKillCoverage({ session: s, cancel: bad });
    assert.equal(st(c, "cancel-ack-250ms-fixed-delay"), STATUS.NOT_VERIFIED, JSON.stringify(bad));
  }
});

test("quota is its own producer: complete PASS only", () => {
  const q = (quota) => st(classifyKillCoverage({ quota }), "quota-exceeded-eviction");
  assert.equal(q({ verdict: "PASS", outcome: "complete" }), STATUS.PASS);
  assert.equal(q({ verdict: "PASS" }), STATUS.NOT_VERIFIED);
  assert.equal(q({ verdict: "FAIL", outcome: "complete" }), STATUS.FAIL);
  assert.equal(q("PASS"), STATUS.NOT_VERIFIED);
  assert.equal(q(undefined), STATUS.NOT_RUN);
  const r = classifyKillCoverage({ kill: { verdict: "FAIL" }, quota: { verdict: "PASS", outcome: "complete" } });
  assert.equal(st(r, "quota-exceeded-eviction"), STATUS.PASS);
  assert.equal(r.ac1, STATUS.FAIL);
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
