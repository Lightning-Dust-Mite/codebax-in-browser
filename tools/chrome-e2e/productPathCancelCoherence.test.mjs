// node --test tools/chrome-e2e/productPathCancelCoherence.test.mjs: time coherence of one cancel navigation record (CIB-42 acceptance 3 and 4).
// Hand-built sessions, no browser. A record whose timings cannot all be true is NOT_VERIFIED (a gap), never PASS, and never a FAIL either:
// incoherent evidence is not a measured violation. Measured violations keep their precedence over gaps.
import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyNav, summariseCancel } from "./productPathCancel.mjs";

// Defaults: cancel sent at 1000, acked in 50 ms (so the status poll starts at 1050 or later), terminal seen at 1500, offscreen created at
// 400, destroyed at 1600 (100 ms after the observation).
const nav = (over = {}) => ({
  nav: 1,
  cancel: { sentMs: 1000, ackLatencyMs: 50, outcome: "acked", ...(over.cancel ?? {}) },
  terminal: { phase: "cancelled", tMs: 1500, ...(over.terminal ?? {}) },
  offscreen: {
    createdMs: 400,
    destroyedMs: 1600,
    releaseMs: 100,
    lifetimeMs: 1200,
    released: true,
    ...(over.offscreen ?? {}),
  },
});
const session = (n) => ({
  outcome: "complete",
  plan: { navigations: 1, releaseLimitMs: 30_000 },
  provenance: { cancel: true },
  navs: [n],
});
const LIMITS = { ackLimitMs: 250, releaseLimitMs: 30_000 };

test("control: the coherent record is a proven cancellation and PASS", () => {
  assert.equal(classifyNav(nav(), LIMITS).cls, "cancelled");
  assert.equal(summariseCancel(session(nav())).verdict, "PASS");
});

test("REPRODUCTION: destruction before creation (created 1800, destroyed 1600) is NOT_VERIFIED, not PASS", () => {
  const n = nav({ offscreen: { createdMs: 1800, destroyedMs: 1600, releaseMs: 100, lifetimeMs: -200 } });
  const r = classifyNav(n, LIMITS);
  assert.equal(r.cls, "gap");
  assert.equal(r.invalid, true);
  const s = summariseCancel(session(n));
  assert.equal(s.verdict, "NOT_VERIFIED");
  assert.equal(s.counts.invalidTiming, 1);
  assert.equal(s.counts.cancelled, 0);
});

test("REPRODUCTION: terminal observed before the cancel ack finished (1020 < 1000 + 50) is NOT_VERIFIED, not PASS", () => {
  // polling starts after the acknowledgement, so the first terminal observation cannot precede sentMs + ackLatencyMs
  const n = nav({
    offscreen: { createdMs: 200, destroyedMs: 1600, releaseMs: 580, lifetimeMs: 1400 },
    terminal: { tMs: 1020 },
  });
  const r = classifyNav(n, LIMITS);
  assert.equal(r.cls, "gap");
  assert.equal(r.invalid, true);
  assert.equal(summariseCancel(session(n)).verdict, "NOT_VERIFIED");
});

test("boundaries: terminal exactly at sent + ack is coherent; one millisecond earlier is not", () => {
  assert.equal(classifyNav(nav({ terminal: { tMs: 1050 }, offscreen: { releaseMs: 550 } }), LIMITS).cls, "cancelled");
  const early = classifyNav(nav({ terminal: { tMs: 1049 }, offscreen: { releaseMs: 551 } }), LIMITS);
  assert.equal(early.cls, "gap");
  assert.equal(early.invalid, true);
});

test("boundaries: created exactly at destroyed is coherent; one millisecond later is not", () => {
  assert.equal(classifyNav(nav({ offscreen: { createdMs: 1600, lifetimeMs: 0 } }), LIMITS).cls, "cancelled");
  assert.equal(classifyNav(nav({ offscreen: { createdMs: 1601, lifetimeMs: -1 } }), LIMITS).invalid, true);
});

test("created time must be a finite number once it is used", () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, "400"]) {
    const r = classifyNav(nav({ offscreen: { createdMs: bad } }), LIMITS);
    assert.equal(r.cls, "gap", String(bad));
    assert.equal(r.invalid, true, String(bad));
  }
});

test("legitimate cases stay valid: destruction before the poll saw the terminal (negative poll-relative release) and a late create", () => {
  // destroyed 1400 before the observation at 1500: poll-relative release is -100 and the bounds prove the limit
  const early = classifyNav(nav({ offscreen: { destroyedMs: 1400, releaseMs: -100, lifetimeMs: 1000 } }), LIMITS);
  assert.equal(early.cls, "cancelled");
  assert.equal(early.lowerMs, -100);
  // created after the cancel was sent (an offscreen send that followed the cancel) is not a coherence problem
  assert.equal(classifyNav(nav({ offscreen: { createdMs: 1300, lifetimeMs: 300 } }), LIMITS).cls, "cancelled");
});

test("measured violations keep precedence over a coherence gap, and a gap is never reported as a FAIL", () => {
  // late ack plus incoherent created/destroyed: the ack violation wins and the verdict is FAIL
  const lateAck = nav({
    cancel: { ackLatencyMs: 300 },
    offscreen: { createdMs: 1800, destroyedMs: 1600, releaseMs: 100 },
  });
  assert.equal(summariseCancel(session(lateAck)).verdict, "FAIL");
  // a measured late release stays a violation when the times are coherent
  const lateRelease = nav({ offscreen: { destroyedMs: 40_000, releaseMs: 38_500, lifetimeMs: 39_600 } });
  assert.equal(classifyNav(lateRelease, LIMITS).cls, "violation");
  // an incoherent record alone is NOT_VERIFIED, never FAIL
  const bad = nav({ offscreen: { createdMs: 1800, destroyedMs: 1600 } });
  assert.notEqual(summariseCancel(session(bad)).verdict, "FAIL");
});

// Threshold validity: a limit that is not a finite non-negative number makes every comparison against it false, so it must never let a
// record pass. Measured violations that need no unusable limit keep their precedence.
const slow = nav({ offscreen: { destroyedMs: 32_500, releaseMs: 31_000, lifetimeMs: 32_100 } }); // really 31 s after the terminal status
const lateAck = nav({
  cancel: { ackLatencyMs: 900 },
  terminal: { tMs: 2000 },
  offscreen: { destroyedMs: 2100, releaseMs: 100, lifetimeMs: 1700 },
});
const withLimit = (n, releaseLimitMs) => ({ ...session(n), plan: { navigations: 1, releaseLimitMs } });

test("REPRODUCTION: an unusable plan releaseLimitMs is NOT_VERIFIED, not PASS", () => {
  for (const bad of ["invalid", Number.NaN, -5, Number.POSITIVE_INFINITY, [], {}, true]) {
    const s = summariseCancel(withLimit(slow, bad));
    assert.equal(s.verdict, "NOT_VERIFIED", String(bad));
    assert.equal(s.counts.cancelled, 0, String(bad));
    assert.ok(
      s.reasons.some((r) => r.includes("invalid release limit")),
      String(bad),
    );
  }
});

test("an unusable releaseLimitMs override is NOT_VERIFIED too", () => {
  assert.equal(summariseCancel(session(slow), { releaseLimitMs: "x" }).verdict, "NOT_VERIFIED");
  assert.equal(summariseCancel(session(nav()), { releaseLimitMs: Number.NaN }).verdict, "NOT_VERIFIED");
});

test("an unusable ackLimitMs override cannot pass a late ack: NOT_VERIFIED", () => {
  for (const bad of ["x", Number.NaN, -1, null]) {
    const s = summariseCancel(session(lateAck), { ackLimitMs: bad });
    // null falls back to the default and is judged normally; every other unusable value is a gap
    assert.equal(s.verdict, bad === null ? "FAIL" : "NOT_VERIFIED", String(bad));
  }
  assert.equal(classifyNav(lateAck, { ackLimitMs: "x", releaseLimitMs: 30_000 }).cls, "gap");
});

test("valid thresholds are unchanged: default and plan limits still judge normally", () => {
  assert.equal(summariseCancel(withLimit(slow, 30_000)).verdict, "FAIL");
  assert.equal(summariseCancel(withLimit(slow, 60_000)).verdict, "PASS");
  assert.equal(summariseCancel(session(lateAck)).verdict, "FAIL");
  assert.equal(summariseCancel(session(nav()), { ackLimitMs: 250 }).verdict, "PASS");
  assert.equal(summariseCancel(session(nav()), { ackLimitMs: 0 }).verdict, "FAIL"); // 0 is a valid limit: a 50 ms ack is measurably late
});

test("measured violations keep precedence over an unusable limit that does not decide them", () => {
  // release really 31 s late against a valid release limit, ack limit unusable: still FAIL
  assert.equal(summariseCancel(withLimit(slow, 30_000), { ackLimitMs: "x" }).verdict, "FAIL");
  // late ack against a valid ack limit, release limit unusable: the late ack is the violation
  assert.equal(summariseCancel(withLimit(lateAck, "invalid")).verdict, "FAIL");
  // ack-timeout and job-ended-not-cancelled need neither limit
  const timeout = nav({ cancel: { outcome: "ack-timeout" } });
  assert.equal(summariseCancel(withLimit(timeout, "invalid"), { ackLimitMs: "x" }).verdict, "FAIL");
  const ended = nav({ terminal: { phase: "complete" } });
  assert.equal(summariseCancel(withLimit(ended, "invalid"), { ackLimitMs: "x" }).verdict, "FAIL");
});

// An unusable limit is named by type, never coerced: String() on an object with a null or throwing toString would throw a TypeError before
// any verdict and hide a measured violation.
const hostile = [
  ["toString null", { toString: null }],
  [
    "throwing toString and valueOf",
    {
      toString: () => {
        throw new Error("no");
      },
      valueOf: () => {
        throw new Error("no");
      },
    },
  ],
  ["null-prototype object", Object.create(null)],
  ["symbol", Symbol("limit")],
  ["bigint", 5n],
  ["function", () => 1],
];

test("REPRODUCTION: a non-coercible limit object is NOT_VERIFIED, not a TypeError", () => {
  for (const [name, bad] of hostile) {
    const viaPlan = summariseCancel(withLimit(slow, bad));
    assert.equal(viaPlan.verdict, "NOT_VERIFIED", `plan ${name}`);
    assert.equal(summariseCancel(session(slow), { releaseLimitMs: bad }).verdict, "NOT_VERIFIED", `override ${name}`);
    assert.equal(summariseCancel(session(lateAck), { ackLimitMs: bad }).verdict, "NOT_VERIFIED", `ack ${name}`);
    assert.equal(classifyNav(slow, { ackLimitMs: 250, releaseLimitMs: bad }).cls, "gap", `direct ${name}`);
    assert.ok(
      viaPlan.reasons.some((r) => r.includes("invalid release limit")),
      name,
    );
  }
});

test("a non-coercible limit does not hide an independent measured violation", () => {
  const timeout = nav({ cancel: { outcome: "ack-timeout" } });
  const ended = nav({ terminal: { phase: "complete" } });
  for (const [name, bad] of hostile) {
    assert.equal(summariseCancel(withLimit(timeout, bad), { ackLimitMs: bad }).verdict, "FAIL", name);
    assert.equal(summariseCancel(withLimit(ended, bad), { ackLimitMs: bad }).verdict, "FAIL", name);
    assert.equal(summariseCancel(withLimit(slow, 30_000), { ackLimitMs: bad }).verdict, "FAIL", `release ${name}`);
    assert.equal(summariseCancel(withLimit(lateAck, bad)).verdict, "FAIL", `late ack ${name}`);
  }
});

test("nullish limits still fall back to the defaults and zero stays a valid limit", () => {
  assert.equal(summariseCancel(withLimit(slow, null)).limits.releaseLimitMs, 30_000);
  assert.equal(summariseCancel(withLimit(slow, undefined)).verdict, "FAIL");
  assert.equal(summariseCancel(session(nav()), { ackLimitMs: undefined }).limits.ackLimitMs, 250);
  assert.equal(summariseCancel(withLimit(nav(), 0)).limits.releaseLimitMs, 0);
});

// Diagnostic reason strings must never coerce an unvalidated record field: String() on {"toString":null} (or a throwing toString) threw a
// TypeError that lost a definite FAIL elsewhere in the session. Objects are named by type; primitives print exactly as before.
const two = (a, b) => ({ ...session(a), plan: { navigations: 2, releaseLimitMs: 30_000 }, navs: [a, b] });
const ackTimeout = (id) => ({ ...nav({ cancel: { outcome: "ack-timeout" } }), nav: id });
const hostileValue = { toString: null };
const setAt = (n, path, v) => {
  const c = structuredClone(n);
  let t = c;
  const keys = path.split(".");
  for (const k of keys.slice(0, -1)) t = t[k];
  t[keys.at(-1)] = v;
  return c;
};
const hostileFields = [
  "cancel.outcome",
  "cancel.ackLatencyMs",
  "terminal.phase",
  "cancel.sentMs",
  "terminal.tMs",
  "offscreen.createdMs",
  "offscreen.destroyedMs",
  "offscreen.releaseMs",
];

test("REPRODUCTION: a non-coercible record field is a gap and does not hide an independent ack-timeout FAIL", () => {
  for (const f of hostileFields) {
    const s = summariseCancel(two(setAt(nav(), f, hostileValue), ackTimeout(2)));
    assert.equal(s.verdict, "FAIL", f);
    assert.ok(
      s.reasons.some((r) => r.includes("ack-timeout")),
      f,
    );
  }
});

test("a non-coercible navigation id or planned count or session outcome never throws and never hides a FAIL", () => {
  const badId = summariseCancel(two(ackTimeout(1), { ...nav(), nav: hostileValue }));
  assert.equal(badId.verdict, "FAIL");
  assert.equal(badId.counts.outOfRange, 1);
  assert.ok(badId.reasons.some((r) => r.includes("object value")));
  const badCount = summariseCancel({
    ...session(ackTimeout(1)),
    plan: { navigations: hostileValue, releaseLimitMs: 30_000 },
  });
  assert.equal(badCount.verdict, "NOT_VERIFIED");
  assert.ok(badCount.reasons.some((r) => r.includes("invalid planned navigation count object value")));
  assert.equal(summariseCancel({ ...session(ackTimeout(1)), outcome: hostileValue }).verdict, "FAIL");
});

test("with no independent violation a non-coercible field is NOT_VERIFIED (gap only), never PASS and never a throw", () => {
  for (const f of hostileFields) {
    const s = summariseCancel(session(setAt(nav(), f, hostileValue)));
    assert.equal(s.verdict, "NOT_VERIFIED", f);
    assert.equal(s.counts.cancelled, 0, f);
  }
  assert.equal(summariseCancel({ ...session(nav()), outcome: hostileValue }).verdict, "NOT_VERIFIED");
});

test("valid data keeps its exact reason text (primitives print as before)", () => {
  assert.equal(
    classifyNav(setAt(nav(), "cancel.outcome", "weird"), LIMITS).why,
    "cancel outcome weird: no acknowledgement observed",
  );
  assert.equal(classifyNav(setAt(nav(), "cancel.ackLatencyMs", "x"), LIMITS).why, "invalid ack latency x");
  assert.equal(
    classifyNav(setAt(nav(), "terminal.phase", "paused"), LIMITS).why,
    "acked, unrecognised terminal phase paused",
  );
  assert.equal(
    classifyNav(setAt(nav(), "offscreen.releaseMs", 7), LIMITS).why,
    "release time 7 does not match destroyed minus the terminal observation (100)",
  );
  assert.equal(
    classifyNav(setAt(nav(), "offscreen.createdMs", 1800), LIMITS).why,
    "invalid release evidence (cancel sent 1000 acked after 50 ms, terminal observed 1500, offscreen created 1800, destroyed 1600)",
  );
  const s = summariseCancel({ ...session(nav()), outcome: "aborted" });
  assert.ok(s.reasons.includes("session outcome aborted, not complete"));
  assert.ok(
    summariseCancel({ ...session(nav()), plan: { navigations: 0 } }).reasons.includes(
      "invalid planned navigation count 0",
    ),
  );
  assert.equal(summariseCancel(session(nav())).verdict, "PASS");
});

// Session-relative times: the session origin is taken before the first navigation begins, so a document created before it (negative
// createdMs, hence a pre-session destroyedMs too) cannot belong to this session. That is invalid evidence (a gap), never a PASS. A negative
// releaseMs stays legitimate (destroyed before the 500 ms poll first saw the terminal status), as do createdMs 0 and late creation.
const off = (over) => nav({ offscreen: over });

test("REPRODUCTION: an offscreen document created before the session origin is NOT_VERIFIED, not PASS", () => {
  const pre = off({ createdMs: -20, destroyedMs: -10, lifetimeMs: 10, releaseMs: -1510 });
  const r = classifyNav(pre, LIMITS);
  assert.equal(r.cls, "gap");
  assert.equal(r.invalid, true);
  assert.match(r.why, /created -20/);
  const s = summariseCancel(session(pre));
  assert.equal(s.verdict, "NOT_VERIFIED");
  assert.equal(s.counts.invalidTiming, 1);
  assert.equal(s.counts.cancelled, 0);
});

test("a negative createdMs alone (destroyed after the origin) is invalid evidence too", () => {
  const r = classifyNav(off({ createdMs: -1, lifetimeMs: 1601 }), LIMITS);
  assert.equal(r.cls, "gap");
  assert.equal(r.invalid, true);
  assert.equal(summariseCancel(session(off({ createdMs: -0.001, lifetimeMs: 1600.001 }))).verdict, "NOT_VERIFIED");
});

test("boundary: createdMs 0 is valid; negative polled release and late creation are legitimate", () => {
  assert.equal(classifyNav(off({ createdMs: 0, lifetimeMs: 1600 }), LIMITS).cls, "cancelled");
  const early = classifyNav(off({ destroyedMs: 1480, releaseMs: -20, lifetimeMs: 1080 }), LIMITS);
  assert.equal(early.cls, "cancelled");
  assert.equal(early.lowerMs, -20);
  assert.equal(
    classifyNav(off({ createdMs: 1550, destroyedMs: 1600, releaseMs: 100, lifetimeMs: 50 }), LIMITS).cls,
    "cancelled",
  );
  assert.equal(summariseCancel(session(off({ createdMs: 0, lifetimeMs: 1600 }))).verdict, "PASS");
});

test("a recorded lifetime must equal destroyed minus created (1 ms rounding); null or absent is tolerated", () => {
  assert.equal(classifyNav(off({ lifetimeMs: 1201 }), LIMITS).cls, "cancelled");
  assert.equal(classifyNav(off({ lifetimeMs: 1199 }), LIMITS).cls, "cancelled");
  for (const bad of [1201.5, 9999, -1200, "1200", Number.NaN, Number.POSITIVE_INFINITY, {}]) {
    const r = classifyNav(off({ lifetimeMs: bad }), LIMITS);
    assert.equal(r.cls, "gap", String(typeof bad === "object" ? "object" : bad));
    assert.equal(r.invalid, true);
  }
  assert.equal(classifyNav(off({ lifetimeMs: null }), LIMITS).cls, "cancelled");
  const absent = nav();
  absent.offscreen.lifetimeMs = undefined;
  assert.equal(classifyNav(absent, LIMITS).cls, "cancelled");
});

test("valid data keeps the exact reason text; a bad lifetime is named in it", () => {
  assert.equal(
    classifyNav(off({ createdMs: 1800 }), LIMITS).why,
    "invalid release evidence (cancel sent 1000 acked after 50 ms, terminal observed 1500, offscreen created 1800, destroyed 1600)",
  );
  assert.equal(
    classifyNav(off({ lifetimeMs: 9999 }), LIMITS).why,
    "invalid release evidence (cancel sent 1000 acked after 50 ms, terminal observed 1500, offscreen created 400, destroyed 1600, lifetime 9999)",
  );
});

test("invalid pre-session evidence never hides a definite violation elsewhere or on the same record before the release", () => {
  const pre = off({ createdMs: -20, destroyedMs: -10, lifetimeMs: 10, releaseMs: -1510 });
  const timeout = { ...nav({ cancel: { outcome: "ack-timeout" } }), nav: 2 };
  assert.equal(
    summariseCancel({ ...session(pre), plan: { navigations: 2, releaseLimitMs: 30_000 }, navs: [pre, timeout] })
      .verdict,
    "FAIL",
  );
  const lateAckAndPre = nav({
    cancel: { ackLatencyMs: 900 },
    terminal: { tMs: 2000 },
    offscreen: { createdMs: -5, destroyedMs: 2100, releaseMs: 100, lifetimeMs: 2105 },
  });
  assert.equal(summariseCancel(session(lateAckAndPre)).verdict, "FAIL");
});

// A lifetime can never be negative, whatever the 1 ms rounding tolerance: with equal endpoints the derived lifetime is 0, and a recorded -1 is
// within 1 ms of it yet physically impossible.
test("REPRODUCTION: equal endpoints with a recorded lifetime of -1 is NOT_VERIFIED, not PASS", () => {
  const equal = (lifetimeMs) => off({ createdMs: 1600, destroyedMs: 1600, lifetimeMs, releaseMs: 100 });
  const r = classifyNav(equal(-1), LIMITS);
  assert.equal(r.cls, "gap");
  assert.equal(r.invalid, true);
  assert.match(r.why, /lifetime -1\)/);
  const s = summariseCancel(session(equal(-1)));
  assert.equal(s.verdict, "NOT_VERIFIED");
  assert.equal(s.counts.invalidTiming, 1);
  assert.equal(s.counts.cancelled, 0);
});

test("negative lifetimes are rejected at every magnitude; zero and +/-1 ms rounding on non-negative values stay valid", () => {
  const at = (created, destroyed, lifetimeMs) =>
    off({ createdMs: created, destroyedMs: destroyed, lifetimeMs, releaseMs: destroyed - 1500 });
  for (const bad of [-1, -0.5, -0.001, -1e-9, Number.NEGATIVE_INFINITY]) {
    assert.equal(classifyNav(at(1600, 1600, bad), LIMITS).cls, "gap", `equal endpoints ${bad}`);
    assert.equal(classifyNav(at(1599, 1600, bad), LIMITS).cls, "gap", `1 ms apart ${bad}`);
  }
  for (const ok of [0, -0, 0.5, 1])
    assert.equal(classifyNav(at(1600, 1600, ok), LIMITS).cls, "cancelled", `equal endpoints ${ok}`);
  assert.equal(classifyNav(at(1599, 1600, 0), LIMITS).cls, "cancelled"); // derived 1, recorded 0: within rounding and not negative
  assert.equal(classifyNav(at(1599, 1600, 2), LIMITS).cls, "cancelled"); // derived 1, recorded 2
  assert.equal(classifyNav(at(1600, 1600, 1.5), LIMITS).cls, "gap"); // beyond the 1 ms tolerance
  assert.equal(classifyNav(off({ destroyedMs: 1480, releaseMs: -20, lifetimeMs: 1080 }), LIMITS).cls, "cancelled"); // negative poll-relative release stays valid
});

test("a negative lifetime is invalid evidence, never a measured violation: a definite FAIL elsewhere still wins", () => {
  const badLife = off({ createdMs: 1600, destroyedMs: 1600, lifetimeMs: -1, releaseMs: 100 });
  const timeout = { ...nav({ cancel: { outcome: "ack-timeout" } }), nav: 2 };
  assert.equal(
    summariseCancel({ ...session(badLife), plan: { navigations: 2, releaseLimitMs: 30_000 }, navs: [badLife, timeout] })
      .verdict,
    "FAIL",
  );
});

// The `released` flag. offscreenOf always emits a boolean (allDestroyed && releaseMs !== null). A missing, null or non-boolean flag is a
// malformed record, not a measured non-release, so it is a gap; a true never-released record is released === false with destroyedMs, releaseMs
// and lifetimeMs all null and a createdMs inside this session, and stays a measured FAIL. A record that says false yet carries destruction data,
// or whose document predates the session, contradicts itself and is a gap.
const driverNever = { createdMs: 400, destroyedMs: null, releaseMs: null, lifetimeMs: null, released: false };
const withoutReleased = () => {
  const n = nav();
  n.offscreen.released = undefined;
  delete n.offscreen.released;
  return n;
};

test("REPRODUCTION: a missing, null or non-boolean released flag with intact evidence is NOT_VERIFIED, not a measured FAIL", () => {
  const cases = [
    ["omitted", withoutReleased()],
    ...[null, undefined, "true", "false", 1, 0, {}, []].map((v) => [String(v), off({ released: v })]),
  ];
  for (const [name, n] of cases) {
    const r = classifyNav(n, LIMITS);
    assert.equal(r.cls, "gap", name);
    assert.equal(r.invalid, true, name);
    assert.match(r.why, /invalid released flag/, name);
    const s = summariseCancel(session(n));
    assert.equal(s.verdict, "NOT_VERIFIED", name);
    assert.equal(s.counts.notReleased, 0, name);
    assert.equal(s.counts.invalidTiming, 1, name);
  }
});

test("a true never-released record in the driver shape stays a measured FAIL", () => {
  const n = off(driverNever);
  const r = classifyNav(n, LIMITS);
  assert.equal(r.cls, "violation");
  assert.equal(r.notReleased, true);
  assert.equal(r.why, "offscreen document created and never seen released after cancel");
  const s = summariseCancel(session(n));
  assert.equal(s.verdict, "FAIL");
  assert.equal(s.counts.notReleased, 1);
  assert.equal(classifyNav(off({ ...driverNever, createdMs: 0 }), LIMITS).cls, "violation"); // createdMs 0 is inside the session
  const undef = off({ ...driverNever, destroyedMs: undefined, releaseMs: undefined, lifetimeMs: undefined });
  assert.equal(classifyNav(undef, LIMITS).cls, "violation"); // absent keys are as good as null
});

test("released:false with a pre-session creation, destruction data or a hostile createdMs is inconsistent evidence (a gap)", () => {
  for (const [name, over] of [
    ["created -1", { ...driverNever, createdMs: -1 }],
    ["created -0.001", { ...driverNever, createdMs: -0.001 }],
    ["destroyedMs present", { ...driverNever, destroyedMs: 1600 }],
    ["releaseMs present", { ...driverNever, releaseMs: 100 }],
    ["lifetimeMs present", { ...driverNever, lifetimeMs: 1200 }],
    ["released:false but the coherent release data intact", { released: false }],
    ["createdMs hostile", { ...driverNever, createdMs: { toString: null } }],
    ["createdMs string", { ...driverNever, createdMs: "400" }],
    ["createdMs NaN", { ...driverNever, createdMs: Number.NaN }],
  ]) {
    const r = classifyNav(off(over), LIMITS);
    assert.equal(r.cls, "gap", name);
    assert.equal(r.invalid, true, name);
    assert.match(r.why, /inconsistent never-released evidence/, name);
    assert.equal(summariseCancel(session(off(over))).verdict, "NOT_VERIFIED", name);
  }
  assert.equal(classifyNav(off({ ...driverNever, createdMs: null }), LIMITS).cls, "gap"); // no document observed: unchanged
  assert.equal(
    classifyNav(off({ ...driverNever, createdMs: null }), LIMITS).why,
    "no offscreen document observed, so release was not measured",
  );
});

test("valid released:true evidence, thresholds and measured-violation precedence are unchanged", () => {
  assert.equal(classifyNav(nav(), LIMITS).cls, "cancelled");
  assert.equal(summariseCancel(session(nav())).verdict, "PASS");
  const malformed = off({ released: "yes" });
  const timeout = { ...nav({ cancel: { outcome: "ack-timeout" } }), nav: 2 };
  const never = { ...off(driverNever), nav: 2 };
  const two = (a, b) => ({ ...session(a), plan: { navigations: 2, releaseLimitMs: 30_000 }, navs: [a, b] });
  assert.equal(summariseCancel(two(malformed, timeout)).verdict, "FAIL"); // an independent definite FAIL still wins over the gap
  assert.equal(summariseCancel(two(malformed, never)).verdict, "FAIL"); // so does a true never-released record
  assert.equal(summariseCancel(two(malformed, { ...nav(), nav: 2 })).verdict, "NOT_VERIFIED"); // a valid sibling with its own id 2: the gap is the malformed flag alone
  const lateAck = nav({
    cancel: { ackLatencyMs: 900 },
    terminal: { tMs: 2000 },
    offscreen: { destroyedMs: 2100, releaseMs: 100, lifetimeMs: 1700, released: "no" },
  });
  assert.equal(summariseCancel(session(lateAck)).verdict, "FAIL"); // a late ack is judged before the offscreen record
});

// Duplicate navigation ids. Every record with an in-range id is classified and each id is counted once, by its worst record (violation over
// gap over cancelled, earliest wins a tie), so a repeated id is still its own gap (exact-once coverage) but can neither hide a measured
// violation nor be counted twice, and the verdict does not depend on the order of the records.
const withId = (n, id) => ({ ...n, nav: id });
const dupSession = (navs, planned) => ({
  ...session(navs[0]),
  plan: { navigations: planned, releaseLimitMs: 30_000 },
  navs,
});
const cancelledRec = (id = 1) => withId(nav(), id);
const timeoutRec = (id = 1) => withId(nav({ cancel: { outcome: "ack-timeout" } }), id);
const invalidRec = (id = 1) => withId(off({ createdMs: 1800 }), id); // created after destroyed: a gap

test("REPRODUCTION: a duplicate id with a measured ack-timeout is FAIL in either order", () => {
  for (const [name, navs] of [
    ["valid then timeout", [cancelledRec(), timeoutRec()]],
    ["timeout then valid", [timeoutRec(), cancelledRec()]],
  ]) {
    const s = summariseCancel(dupSession(navs, 1));
    assert.equal(s.verdict, "FAIL", name);
    assert.equal(s.counts.ackTimeout, 1, name);
    assert.equal(s.counts.cancelled, 0, name);
    assert.equal(s.counts.duplicate, 1, name);
    assert.equal(s.counts.missing, 0, name);
    assert.ok(
      s.reasons.some((r) => r.includes("ack-timeout")),
      name,
    );
    assert.ok(s.reasons.includes("navigation 1 appears more than once"), name);
  }
});

test("both orders give identical verdict, counts and reasons for every pairing of cancelled, gap and violation", () => {
  const kinds = { cancelled: cancelledRec, gap: invalidRec, violation: timeoutRec };
  const verdictOf = {
    "cancelled+cancelled": "NOT_VERIFIED",
    "cancelled+gap": "NOT_VERIFIED",
    "cancelled+violation": "FAIL",
    "gap+gap": "NOT_VERIFIED",
    "gap+violation": "FAIL",
    "violation+violation": "FAIL",
  };
  for (const a of Object.keys(kinds))
    for (const b of Object.keys(kinds)) {
      const fwd = summariseCancel(dupSession([kinds[a](), kinds[b]()], 1));
      const rev = summariseCancel(dupSession([kinds[b](), kinds[a]()], 1));
      const key = [a, b].sort().join("+");
      assert.equal(fwd.verdict, verdictOf[key], `${a},${b}`);
      assert.equal(rev.verdict, fwd.verdict, `${a},${b} reversed`);
      assert.deepEqual(rev.counts, fwd.counts, `${a},${b} counts`);
      assert.deepEqual([...rev.reasons].sort(), [...fwd.reasons].sort(), `${a},${b} reasons`);
    }
});

test("exact-once coverage: a duplicate is its own gap, counted once, never double counted", () => {
  const dupOnly = summariseCancel(dupSession([cancelledRec(), cancelledRec()], 1));
  assert.equal(dupOnly.verdict, "NOT_VERIFIED"); // duplicate-only is a gap, not a violation and not a pass
  assert.equal(dupOnly.counts.cancelled, 1);
  assert.equal(dupOnly.counts.duplicate, 1);
  assert.equal(dupOnly.counts.navigations, 2);
  const twoViolations = summariseCancel(dupSession([timeoutRec(), timeoutRec()], 1));
  assert.equal(twoViolations.verdict, "FAIL");
  assert.equal(twoViolations.counts.ackTimeout, 1); // one id, one violation
  const triple = summariseCancel(dupSession([cancelledRec(), timeoutRec(), cancelledRec()], 1));
  assert.equal(triple.verdict, "FAIL");
  assert.equal(triple.counts.duplicate, 2);
  assert.equal(triple.counts.ackTimeout, 1);
  assert.equal(triple.counts.cancelled, 0);
});

test("a valid sibling id 2 is unaffected and the full coverage of 1..2 still counts", () => {
  for (const navs of [
    [cancelledRec(1), timeoutRec(1), cancelledRec(2)],
    [timeoutRec(1), cancelledRec(1), cancelledRec(2)],
    [cancelledRec(2), timeoutRec(1), cancelledRec(1)],
  ]) {
    const s = summariseCancel(dupSession(navs, 2));
    assert.equal(s.verdict, "FAIL");
    assert.equal(s.counts.cancelled, 1); // id 2
    assert.equal(s.counts.ackTimeout, 1); // id 1, once
    assert.equal(s.counts.duplicate, 1);
    assert.equal(s.counts.missing, 0);
  }
  const clean = summariseCancel(dupSession([cancelledRec(1), cancelledRec(2)], 2));
  assert.equal(clean.verdict, "PASS");
  assert.equal(clean.counts.cancelled, 2);
  assert.equal(clean.counts.duplicate, 0);
});

test("invalid and out-of-range ids stay excluded; a gap-only duplicate does not hide or invent a violation", () => {
  const oor = summariseCancel(dupSession([cancelledRec(1), withId(timeoutRec(), 2)], 1));
  assert.equal(oor.verdict, "NOT_VERIFIED"); // id 2 is outside 1..1: excluded and reported, its timeout is not counted
  assert.equal(oor.counts.outOfRange, 1);
  assert.equal(oor.counts.ackTimeout, 0);
  for (const bad of [0, 1.5, "1", null, undefined, { toString: null }]) {
    const s = summariseCancel(dupSession([cancelledRec(1), withId(timeoutRec(), bad)], 1));
    assert.equal(s.verdict, "NOT_VERIFIED", String(typeof bad === "object" ? "object" : bad));
    assert.equal(s.counts.outOfRange, 1);
    assert.equal(s.counts.ackTimeout, 0);
  }
  const gapDup = summariseCancel(dupSession([cancelledRec(), invalidRec()], 1));
  assert.equal(gapDup.verdict, "NOT_VERIFIED");
  assert.equal(gapDup.counts.cancelled, 0); // the id is counted once, by its worst record (the gap)
  assert.equal(gapDup.counts.invalidTiming, 1);
});

// An acked job that ends complete, partial or failed contradicts cancellation whatever the ack-latency record says; an unusable latency
// is a gap only when no such terminal contradiction was observed. Offline fixtures only.
const BAD_LATENCIES = [null, undefined, "50", -1, Number.NaN, Number.POSITIVE_INFINITY, {}, { toString: null }];
const ackedWith = (lat, phase) => ({
  nav: 1,
  cancel: { outcome: "acked", ackLatencyMs: lat },
  terminal: phase === undefined ? undefined : { phase },
});

test("REPRODUCTION: acked, missing or invalid latency, job ended complete/partial/failed is a measured FAIL, not a gap", () => {
  for (const lat of BAD_LATENCIES)
    for (const phase of ["complete", "partial", "failed"]) {
      const r = classifyNav(ackedWith(lat, phase), LIMITS);
      assert.equal(r.cls, "violation", `${String(typeof lat)} ${phase}`);
      assert.match(
        r.why,
        new RegExp(`acked but the job ended ${phase}, not cancelled \\(ack latency .* is also unusable\\)`),
      );
      const s = summariseCancel(session(ackedWith(lat, phase)));
      assert.equal(s.verdict, "FAIL");
      assert.equal(s.counts.endedNotCancelled, 1);
      assert.equal(s.counts.invalidTiming, 0);
      assert.equal(s.counts.ackLate, 0);
    }
});

test("an unusable latency with a cancelled, missing or unrecognised terminal stays NOT_VERIFIED", () => {
  for (const lat of BAD_LATENCIES)
    for (const phase of ["cancelled", undefined, "weird", "running"]) {
      const r = classifyNav(ackedWith(lat, phase), LIMITS);
      assert.equal(r.cls, "gap");
      assert.equal(r.invalid, true);
      assert.match(r.why, /^invalid ack latency /);
      const s = summariseCancel(session(ackedWith(lat, phase)));
      assert.equal(s.verdict, "NOT_VERIFIED");
      assert.equal(s.counts.invalidTiming, 1);
      assert.equal(s.counts.endedNotCancelled, 0);
    }
});

test("a valid late ack keeps its priority over a terminal contradiction and is still counted as late", () => {
  for (const phase of ["complete", "partial", "failed", "cancelled", undefined]) {
    const r = classifyNav(ackedWith(900, phase), LIMITS);
    assert.equal(r.cls, "violation");
    assert.equal(r.late, true);
    assert.match(r.why, /ack took 900 ms, above 250 ms/);
  }
  const s = summariseCancel(session(ackedWith(900, "complete")));
  assert.equal(s.counts.ackLate, 1);
  assert.equal(s.counts.endedNotCancelled, 0);
});

test("a valid in-limit ack with a contradicting terminal is unchanged (ended not cancelled, no unusable-latency note)", () => {
  const r = classifyNav(ackedWith(50, "failed"), LIMITS);
  assert.equal(r.cls, "violation");
  assert.equal(r.why, "acked but the job ended failed, not cancelled");
});

test("ack-timeout and not-running keep their own verdicts whatever the terminal says", () => {
  const timeout = { nav: 1, cancel: { outcome: "ack-timeout", ackLatencyMs: null }, terminal: { phase: "complete" } };
  assert.equal(classifyNav(timeout, LIMITS).cls, "violation");
  assert.match(classifyNav(timeout, LIMITS).why, /ack-timeout/);
  const notRunning = {
    nav: 1,
    cancel: { outcome: "not-running", ackLatencyMs: null },
    terminal: { phase: "complete" },
  };
  assert.equal(classifyNav(notRunning, LIMITS).cls, "gap");
  assert.equal(classifyNav(notRunning, LIMITS).completedFirst, true);
});

test("duplicate ids: a terminal-contradiction violation with unusable latency counts once and beats a gap, in either order", () => {
  const gapRec = ackedWith(null, "cancelled");
  const failRec = ackedWith(null, "complete");
  for (const navs of [
    [gapRec, failRec],
    [failRec, gapRec],
  ]) {
    const s = summariseCancel({ ...session(gapRec), plan: { navigations: 1, releaseLimitMs: 30_000 }, navs });
    assert.equal(s.verdict, "FAIL");
    assert.equal(s.counts.endedNotCancelled, 1);
    assert.equal(s.counts.invalidTiming, 0);
    assert.equal(s.counts.duplicate, 1);
  }
});

// A measured non-release (a cancelled job whose offscreen document was created and never released) does not depend on the ack latency, so an
// unusable latency must not turn it into a gap. Only the exact self-consistent never-released record qualifies; offline fixtures only.
const NEVER = { createdMs: 400, destroyedMs: null, releaseMs: null, lifetimeMs: null, released: false };
const cancelledWith = (lat, offscreen, phase = "cancelled") => ({
  nav: 1,
  cancel: { sentMs: 1000, outcome: "acked", ackLatencyMs: lat },
  terminal: phase === null ? undefined : { phase, tMs: 1500 }, // null = no terminal status observed
  offscreen,
});
const BAD_LAT = [null, undefined, "50", -1, Number.NaN, Number.POSITIVE_INFINITY, {}, [], { toString: null }];

test("REPRODUCTION: unusable ack latency + cancelled + coherent never-released record is a measured FAIL, not a gap", () => {
  for (const lat of BAD_LAT) {
    const r = classifyNav(cancelledWith(lat, NEVER), LIMITS);
    assert.equal(r.cls, "violation");
    assert.equal(r.notReleased, true);
    assert.match(r.why, /never seen released after cancel \(ack latency .* is also unusable\)/);
    const s = summariseCancel(session(cancelledWith(lat, NEVER)));
    assert.equal(s.verdict, "FAIL");
    assert.equal(s.counts.notReleased, 1);
    assert.equal(s.counts.invalidTiming, 0);
    assert.equal(s.counts.ackLate, 0);
  }
});

test("unusable latency with malformed, missing or inconsistent release data stays a gap (no coercion, no invented violation)", () => {
  const bad = [
    ["released is the string 'false'", { ...NEVER, released: "false" }],
    ["released is 0", { ...NEVER, released: 0 }],
    ["released missing", { createdMs: 400, destroyedMs: null, releaseMs: null, lifetimeMs: null }],
    ["destroyedMs present", { ...NEVER, destroyedMs: 1600 }],
    ["releaseMs present", { ...NEVER, releaseMs: 100 }],
    ["lifetimeMs present", { ...NEVER, lifetimeMs: 1200 }],
    ["createdMs negative", { ...NEVER, createdMs: -5 }],
    ["createdMs NaN", { ...NEVER, createdMs: Number.NaN }],
    ["createdMs a string", { ...NEVER, createdMs: "400" }],
    ["createdMs null (no document observed)", { ...NEVER, createdMs: null }],
    ["createdMs missing", { destroyedMs: null, releaseMs: null, lifetimeMs: null, released: false }],
    ["a released document", { createdMs: 400, destroyedMs: 1600, releaseMs: 100, lifetimeMs: 1200, released: true }],
    ["no offscreen record", undefined],
    ["offscreen is a string", "none"],
  ];
  for (const [label, off] of bad)
    for (const lat of [null, Number.NaN, -1]) {
      const n = cancelledWith(lat, off);
      const r = classifyNav(n, LIMITS);
      assert.equal(r.cls, "gap", `${label} / ${String(lat)}`);
      assert.equal(r.invalid, true, label);
      assert.match(r.why, /^invalid ack latency /, label);
      const s = summariseCancel(session(n));
      assert.equal(s.verdict, "NOT_VERIFIED", label);
      assert.equal(s.counts.notReleased, 0, label);
      assert.equal(s.counts.invalidTiming, 1, label);
    }
});

test("an unusable latency with a never-released record but no cancelled terminal stays a gap", () => {
  for (const phase of [null, "weird", "running"]) {
    const r = classifyNav(cancelledWith(null, NEVER, phase), LIMITS);
    assert.equal(r.cls, "gap");
    assert.equal(r.invalid, true);
    assert.match(r.why, /^invalid ack latency /);
  }
});

test("terminal contradiction still outranks a never-released record whatever the latency", () => {
  for (const phase of ["complete", "partial", "failed"])
    for (const lat of [null, 50]) {
      const r = classifyNav(cancelledWith(lat, NEVER, phase), LIMITS);
      assert.equal(r.cls, "violation");
      assert.match(r.why, new RegExp(`acked but the job ended ${phase}, not cancelled`));
      assert.equal(r.notReleased, undefined);
    }
});

test("a valid late ack keeps its priority over a never-released record and is counted as late, once", () => {
  const n = cancelledWith(900, NEVER);
  const r = classifyNav(n, LIMITS);
  assert.equal(r.cls, "violation");
  assert.equal(r.late, true);
  const s = summariseCancel(session(n));
  assert.equal(s.counts.ackLate, 1);
  assert.equal(s.counts.notReleased, 0);
});

test("a valid in-limit ack with a never-released record is unchanged (no unusable-latency note)", () => {
  const r = classifyNav(cancelledWith(50, NEVER), LIMITS);
  assert.equal(r.cls, "violation");
  assert.equal(r.notReleased, true);
  assert.equal(r.why, "offscreen document created and never seen released after cancel");
});

test("duplicate ids: an unusable-latency never-released violation counts once and beats a gap, in either order", () => {
  const gapRec = cancelledWith(null, { ...NEVER, destroyedMs: 1600 }); // malformed release data: stays a gap
  const failRec = cancelledWith(null, NEVER);
  for (const navs of [
    [gapRec, failRec],
    [failRec, gapRec],
  ]) {
    const s = summariseCancel({ ...session(gapRec), plan: { navigations: 1, releaseLimitMs: 30_000 }, navs });
    assert.equal(s.verdict, "FAIL");
    assert.equal(s.counts.notReleased, 1);
    assert.equal(s.counts.invalidTiming, 0);
    assert.equal(s.counts.duplicate, 1);
  }
});

// runSession builds `cancel` and `terminal` only after a started index reply, so a record that carries them next to an explicit
// non-started indexReply is impossible provenance: it must not earn a PASS. A missing indexReply (older and hand-built records) and a
// genuine started reply are unchanged, and every measured violation and every other gap keeps its verdict. Offline fixtures only.
const withIR = (n, indexReply) => ({ ...n, indexReply });
const NOT_STARTED = [
  ["refused", { status: "refused", reason: "busy" }],
  ["skipped", { status: "skipped", reason: "control: no extension loaded, no index request sent" }],
  ["an unknown status string", { status: "weird" }],
  ["a numeric status", { status: 5 }],
  ["an object status", { status: { toString: null } }],
  ["a string reply", "refused"],
  ["a numeric reply", 7],
];

test("REPRODUCTION: a valid cancel record with an explicit non-started indexReply is NOT_VERIFIED, not PASS", () => {
  for (const [label, ir] of NOT_STARTED) {
    const n = withIR(nav(), ir);
    const r = classifyNav(n, LIMITS);
    assert.equal(r.cls, "gap", label);
    assert.equal(r.invalid, true, label);
    assert.match(r.why, /contradicts a started job, yet the record carries a cancel and a terminal status/, label);
    const s = summariseCancel(session(n));
    assert.equal(s.verdict, "NOT_VERIFIED", label);
    assert.equal(s.counts.cancelled, 0, label);
    assert.equal(s.counts.invalidTiming, 1, label);
  }
});

test("controls: a started reply, a missing reply, an empty reply and null or undefined status still PASS", () => {
  for (const ir of [{ status: "started" }, undefined, null, {}, { status: undefined }, { status: null }, []]) {
    const n = withIR(nav(), ir);
    assert.equal(classifyNav(n, LIMITS).cls, "cancelled", JSON.stringify(ir));
    assert.equal(summariseCancel(session(n)).verdict, "PASS", JSON.stringify(ir));
  }
});

test("a measured violation keeps its verdict whatever the indexReply says", () => {
  const refused = { status: "refused", reason: "busy" };
  const cases = [
    ["ack-timeout", nav({ cancel: { outcome: "ack-timeout" } })],
    ["late ack", nav({ cancel: { ackLatencyMs: 900 } })],
    ["ended complete", nav({ terminal: { phase: "complete" } })],
    [
      "never released",
      nav({ offscreen: { createdMs: 400, destroyedMs: null, releaseMs: null, lifetimeMs: null, released: false } }),
    ],
  ];
  for (const [label, n] of cases) {
    const plain = classifyNav(n, LIMITS);
    const withRefused = classifyNav(withIR(n, refused), LIMITS);
    assert.equal(plain.cls, "violation", label);
    assert.deepEqual(withRefused, plain, label);
    assert.equal(summariseCancel(session(withIR(n, refused))).verdict, "FAIL", label);
  }
});

test("other gaps keep their own reason and are not relabelled by the indexReply", () => {
  const refused = { status: "refused", reason: "busy" };
  const gapRecs = [
    nav({ cancel: { ackLatencyMs: null } }),
    nav({ terminal: { phase: "weird" } }),
    nav({ offscreen: { createdMs: 1800 } }),
  ];
  for (const n of gapRecs) {
    const plain = classifyNav(n, LIMITS);
    assert.equal(plain.cls, "gap");
    assert.deepEqual(classifyNav(withIR(n, refused), LIMITS), plain);
  }
});

test("never throws on a hostile indexReply and does not coerce it", () => {
  const hostile = [
    { status: { toString: null } },
    {
      status: {
        toString() {
          throw new Error("boom");
        },
      },
    },
    {
      get status() {
        return "refused";
      },
    },
  ];
  for (const ir of hostile) assert.doesNotThrow(() => classifyNav(withIR(nav(), ir), LIMITS));
});

test("duplicate ids: the contradicted record counts once as a gap and a measured violation wins, in either order", () => {
  const contradicted = withIR(nav(), { status: "refused", reason: "busy" });
  const good = nav();
  const violation = nav({ cancel: { outcome: "ack-timeout" } });
  for (const navs of [
    [contradicted, good],
    [good, contradicted],
  ]) {
    const s = summariseCancel({ ...session(good), plan: { navigations: 1, releaseLimitMs: 30_000 }, navs });
    assert.equal(s.verdict, "NOT_VERIFIED");
    assert.equal(s.counts.cancelled, 0);
    assert.equal(s.counts.invalidTiming, 1);
    assert.equal(s.counts.duplicate, 1);
  }
  for (const navs of [
    [contradicted, violation],
    [violation, contradicted],
  ]) {
    const s = summariseCancel({ ...session(good), plan: { navigations: 1, releaseLimitMs: 30_000 }, navs });
    assert.equal(s.verdict, "FAIL");
    assert.equal(s.counts.ackTimeout, 1);
    assert.equal(s.counts.invalidTiming, 0);
    assert.equal(s.counts.duplicate, 1);
  }
});

// A release proven late by its lower bound (destroyed minus the first terminal observation) does not use the ack latency, so an unusable
// latency must not hide it. Only independently coherent release evidence qualifies; everything else stays a gap, and nothing is coerced
// or passed. Offline fixtures only.
const lateRel = (lat, over = {}) => {
  const o = { sent: 1000, seen: 1500, destroyed: 31_501, created: 400, ...over };
  return {
    nav: 1,
    cancel: { sentMs: o.sent, ackLatencyMs: lat, outcome: "acked" },
    terminal: { phase: "cancelled", tMs: o.seen },
    offscreen: {
      createdMs: o.created,
      destroyedMs: o.destroyed,
      releaseMs: over.releaseMs ?? o.destroyed - o.seen,
      lifetimeMs: over.lifetimeMs ?? o.destroyed - o.created,
      released: true,
    },
  };
};
const LAT_BAD = [null, undefined, "50", "999999", -1, Number.NaN, Number.POSITIVE_INFINITY, {}, [], { toString: null }];

test("REPRODUCTION: unusable ack latency + coherent release proven late (lower bound 30001 ms) is a measured FAIL, not a gap", () => {
  for (const lat of LAT_BAD) {
    const n = lateRel(lat);
    const r = classifyNav(n, LIMITS);
    assert.equal(r.cls, "violation");
    assert.equal(r.lateRelease, true);
    assert.equal(r.lowerMs, 30_001);
    assert.match(
      r.why,
      /released at least 30001 ms after the terminal status, above 30000 ms \(ack latency .* is also unusable\)/,
    );
    const s = summariseCancel(session(n));
    assert.equal(s.verdict, "FAIL");
    assert.equal(s.counts.releasedLate, 1);
    assert.equal(s.counts.invalidTiming, 0);
    assert.equal(s.counts.ackLate, 0);
  }
});

test("a valid latency gives the same release verdict (control), with no unusable-latency note", () => {
  const r = classifyNav(lateRel(50), LIMITS);
  assert.equal(r.cls, "violation");
  assert.equal(r.lateRelease, true);
  assert.equal(r.why, "offscreen released at least 30001 ms after the terminal status, above 30000 ms");
});

test("limit equality, straddle and in-limit releases with an unusable latency stay gaps, never a pass", () => {
  const cases = [
    ["lower bound equals the limit", lateRel(null, { destroyed: 31_500 })],
    ["lower bound below the limit", lateRel(null, { destroyed: 31_499 })],
    ["straddles the limit", lateRel(null, { destroyed: 31_200 })],
    ["clearly in limit", lateRel(null, { destroyed: 1600 })],
  ];
  for (const [label, n] of cases) {
    const r = classifyNav(n, LIMITS);
    assert.equal(r.cls, "gap", label);
    assert.equal(r.invalid, true, label);
    assert.match(r.why, /^invalid ack latency /, label);
    const s = summariseCancel(session(n));
    assert.equal(s.verdict, "NOT_VERIFIED", label);
    assert.equal(s.counts.releasedLate, 0, label);
    assert.equal(s.counts.invalidTiming, 1, label);
  }
});

test("inconsistent or malformed release evidence with an unusable latency is not measured: it stays a gap", () => {
  const bad = [
    ["releaseMs does not match destroyed minus the observation", lateRel(null, { releaseMs: 5 })],
    ["releaseMs missing", { ...lateRel(null), offscreen: { ...lateRel(null).offscreen, releaseMs: undefined } }],
    ["cancel sent after the terminal observation", lateRel(null, { sent: 1600 })],
    ["negative sentMs", lateRel(null, { sent: -5 })],
    ["document created after destroyed", lateRel(null, { created: 40_000 })],
    ["negative createdMs", lateRel(null, { created: -5 })],
    ["lifetime does not match destroyed minus created", lateRel(null, { lifetimeMs: 7 })],
    ["negative lifetime", lateRel(null, { lifetimeMs: -1 })],
    ["terminal observation not finite", lateRel(null, { seen: Number.NaN })],
    ["destroyedMs not finite", lateRel(null, { destroyed: Number.POSITIVE_INFINITY })],
    ["destroyedMs a string", lateRel(null, { destroyed: "31501" })],
    ["released flag not boolean", { ...lateRel(null), offscreen: { ...lateRel(null).offscreen, released: "true" } }],
  ];
  for (const [label, n] of bad) {
    const r = classifyNav(n, LIMITS);
    assert.equal(r.cls, "gap", label);
    assert.match(r.why, /^invalid ack latency /, label);
    assert.equal(summariseCancel(session(n)).verdict, "NOT_VERIFIED", label);
  }
});

test("an unusable release limit cannot turn the record into a violation or a pass", () => {
  for (const lim of [Number.NaN, -1, "30000", {}]) {
    const r = classifyNav(lateRel(null), { ackLimitMs: 250, releaseLimitMs: lim });
    assert.equal(r.cls, "gap");
    assert.match(r.why, /^invalid ack latency /);
  }
});

test("priorities are unchanged: a valid late ack, a terminal contradiction and a never-released record still win as before", () => {
  const lateAck = classifyNav(lateRel(900), LIMITS);
  assert.equal(lateAck.cls, "violation");
  assert.equal(lateAck.late, true);
  const ended = { ...lateRel(null), terminal: { phase: "failed", tMs: 1500 } };
  assert.match(classifyNav(ended, LIMITS).why, /acked but the job ended failed, not cancelled/);
  const never = {
    ...lateRel(null),
    offscreen: { createdMs: 400, destroyedMs: null, releaseMs: null, lifetimeMs: null, released: false },
  };
  assert.equal(classifyNav(never, LIMITS).notReleased, true);
});

test("never throws and never coerces a hostile latency", () => {
  const hostile = [
    { toString: null },
    {
      toString() {
        throw new Error("boom");
      },
    },
    {
      valueOf() {
        throw new Error("boom");
      },
    },
  ];
  for (const lat of hostile) assert.doesNotThrow(() => classifyNav(lateRel(lat), LIMITS));
});

test("duplicate ids: a late-release violation with an unusable latency counts once and beats a gap, in either order", () => {
  const fail = lateRel(null);
  const gap = lateRel(null, { destroyed: 1600 });
  for (const navs of [
    [fail, gap],
    [gap, fail],
  ]) {
    const s = summariseCancel({ ...session(fail), plan: { navigations: 1, releaseLimitMs: 30_000 }, navs });
    assert.equal(s.verdict, "FAIL");
    assert.equal(s.counts.releasedLate, 1);
    assert.equal(s.counts.invalidTiming, 0);
    assert.equal(s.counts.duplicate, 1);
  }
  const timeout = { nav: 1, cancel: { outcome: "ack-timeout" }, terminal: { phase: "cancelled", tMs: 1500 } };
  for (const navs of [
    [fail, timeout],
    [timeout, fail],
  ]) {
    const s = summariseCancel({ ...session(fail), plan: { navigations: 1, releaseLimitMs: 30_000 }, navs });
    assert.equal(s.verdict, "FAIL");
    assert.equal(s.counts.duplicate, 1);
    assert.equal(s.counts.releasedLate + s.counts.ackTimeout, 1);
  }
});

// Mode provenance (CIB-42): productPathLib refuses cancel together with control or extensionIdle and sends no index request in those modes, so
// a session that records cancel:true plus either flag is contradictory evidence. It must be NOT_VERIFIED (never PASS), a measured FAIL keeps its
// precedence, and the sparse legacy shape (provenance without the mode flags, or the flags false) stays valid.
const withProvenance = (n, provenance) => ({ ...session(n), provenance });
const MODE_CONFLICTS = [
  ["control", { cancel: true, control: true }],
  ["extensionIdle", { cancel: true, extensionIdle: true }],
  ["control and extensionIdle", { cancel: true, control: true, extensionIdle: true }],
  [
    "control with the other flags explicit",
    { cancel: true, control: true, extensionIdle: false, sampleStorage: false },
  ],
  ["extensionIdle with sampleStorage", { cancel: true, control: false, extensionIdle: true, sampleStorage: true }],
];

test("REPRODUCTION: cancel:true with control or extensionIdle is NOT_VERIFIED, not PASS", () => {
  for (const [name, p] of MODE_CONFLICTS) {
    const s = summariseCancel(withProvenance(nav(), p));
    assert.equal(s.verdict, "NOT_VERIFIED", name);
    assert.ok(
      s.reasons.some((x) => /contradict/.test(x) && /control|extensionIdle/.test(x)),
      `${name}: ${s.reasons.join(" | ")}`,
    );
  }
});

test("mode provenance: the reason names the conflicting flag(s) exactly", () => {
  const a = summariseCancel(withProvenance(nav(), { cancel: true, control: true })).reasons.join(" | ");
  const b = summariseCancel(withProvenance(nav(), { cancel: true, extensionIdle: true })).reasons.join(" | ");
  const c = summariseCancel(withProvenance(nav(), { cancel: true, control: true, extensionIdle: true })).reasons.join(
    " | ",
  );
  assert.match(a, /control/);
  assert.doesNotMatch(a, /extensionIdle/);
  assert.match(b, /extensionIdle/);
  assert.doesNotMatch(b, /control/);
  assert.match(c, /control/);
  assert.match(c, /extensionIdle/);
});

test("mode provenance: a measured FAIL keeps precedence over the contradictory mode", () => {
  const lateAck = nav({
    cancel: { sentMs: 1000, ackLatencyMs: 400, outcome: "acked" },
    terminal: { phase: "cancelled", tMs: 1500 },
  });
  for (const [name, p] of MODE_CONFLICTS) {
    assert.equal(summariseCancel(withProvenance(lateAck, p)).verdict, "FAIL", name);
  }
});

test("mode provenance: valid sparse and legacy provenance stays PASS", () => {
  const ok = [
    { cancel: true },
    { cancel: true, control: false },
    { cancel: true, extensionIdle: false },
    { cancel: true, control: false, extensionIdle: false, sampleStorage: false },
    { cancel: true, control: false, extensionIdle: false, sampleStorage: true },
    { cancel: true, sampleStorage: true },
  ];
  for (const p of ok) assert.equal(summariseCancel(withProvenance(nav(), p)).verdict, "PASS", JSON.stringify(p));
});

test("mode provenance: only an exact true counts as a mode flag (the lib records === true), so loose values do not add a conflict", () => {
  for (const v of ["true", 1, "yes", null, undefined, {}, []]) {
    assert.equal(
      summariseCancel(withProvenance(nav(), { cancel: true, control: v })).verdict,
      "PASS",
      `control ${String(v)}`,
    );
    assert.equal(
      summariseCancel(withProvenance(nav(), { cancel: true, extensionIdle: v })).verdict,
      "PASS",
      `extensionIdle ${String(v)}`,
    );
  }
});

test("mode provenance: not-a-cancel-arm stays a gap with or without mode flags and is never PASS", () => {
  for (const p of [
    {},
    { control: true },
    { extensionIdle: true },
    { cancel: false, control: true },
    { cancel: "true" },
    undefined,
    null,
  ]) {
    assert.notEqual(summariseCancel(withProvenance(nav(), p)).verdict, "PASS", JSON.stringify(p));
  }
});

test("mode provenance: a hostile provenance never throws", () => {
  for (const p of [[], "x", 7, true]) {
    assert.doesNotThrow(() => summariseCancel(withProvenance(nav(), p)));
  }
});

// Nav-level error evidence (CIB-42): the harness attaches nav.error only when that navigation went wrong (an index request that did not
// start, or no terminal status within the timeout). A record that also carries a cancel, a terminal status and a release is therefore
// contradictory evidence: it must be NOT_VERIFIED, never PASS. A measured violation keeps its FAIL, and a record with no error (the
// shape of every clean run and of the sparse legacy fixtures) is unchanged.
const NO_TERMINAL = "no terminal status within the timeout";
const withError = (error, over = {}) => ({ ...nav(over), error });

test("REPRODUCTION: an otherwise valid acked, cancelled and released nav that also says it had no terminal status is NOT_VERIFIED, not PASS", () => {
  assert.equal(summariseCancel(session(nav())).verdict, "PASS");
  const n = withError(NO_TERMINAL);
  const r = classifyNav(n, LIMITS);
  assert.equal(r.cls, "gap");
  assert.equal(r.invalid, true);
  const s = summariseCancel(session(n));
  assert.equal(s.verdict, "NOT_VERIFIED");
  assert.equal(s.counts.invalidTiming, 1);
  assert.equal(s.counts.cancelled, 0);
  assert.ok(
    s.reasons.some((x) => /error/.test(x) && x.includes(NO_TERMINAL)),
    s.reasons.join(" | "),
  );
});

test("nav error: any present error value on a would-be proven cancellation is a gap", () => {
  for (const e of [NO_TERMINAL, "index request refused: busy", "x", " ", true, 1, 0, {}, [], Object.create(null)]) {
    const s = summariseCancel(session(withError(e)));
    assert.equal(s.verdict, "NOT_VERIFIED", describeForTest(e));
    assert.equal(s.counts.invalidTiming, 1, describeForTest(e));
  }
});
const describeForTest = (e) => (typeof e === "object" && e !== null ? "object" : String(e));

test("nav error: an absent error stays a pass (undefined, null and the empty string are not evidence)", () => {
  for (const e of [undefined, null, ""]) {
    assert.equal(summariseCancel(session(withError(e))).verdict, "PASS", describeForTest(e));
  }
  assert.equal(summariseCancel(session(nav())).verdict, "PASS");
});

test("nav error: a measured FAIL keeps its precedence over the contradictory error", () => {
  const lateAck = withError(NO_TERMINAL, { cancel: { sentMs: 1000, ackLatencyMs: 400, outcome: "acked" } });
  assert.equal(summariseCancel(session(lateAck)).verdict, "FAIL");
  const neverReleased = withError(NO_TERMINAL, {
    offscreen: { createdMs: 400, released: false, lifetimeMs: undefined, destroyedMs: undefined, releaseMs: undefined },
  });
  assert.equal(classifyNav(neverReleased, LIMITS).cls, "violation");
  assert.equal(summariseCancel(session(neverReleased)).verdict, "FAIL");
  const lateRelease = withError(NO_TERMINAL, {
    terminal: { phase: "cancelled", tMs: 1500 },
    offscreen: { createdMs: 400, destroyedMs: 31501, releaseMs: 30001, lifetimeMs: 31101, released: true },
  });
  assert.equal(classifyNav(lateRelease, LIMITS).cls, "violation");
  assert.equal(summariseCancel(session(lateRelease)).verdict, "FAIL");
});

test("nav error: an error does not change a record that is already a measured violation or another gap", () => {
  const ended = withError(NO_TERMINAL, { terminal: { phase: "complete", tMs: 1500 } });
  assert.equal(classifyNav(ended, LIMITS).cls, "violation");
  const e = summariseCancel(session(ended));
  assert.equal(e.verdict, "FAIL");
  assert.equal(e.counts.endedNotCancelled, 1);
  assert.equal(e.counts.invalidTiming, 0);
  const incoherent = withError(NO_TERMINAL, {
    offscreen: { createdMs: 1800, destroyedMs: 1600, releaseMs: 100, lifetimeMs: -200 },
  });
  const plain = nav({ offscreen: { createdMs: 1800, destroyedMs: 1600, releaseMs: 100, lifetimeMs: -200 } });
  assert.equal(classifyNav(incoherent, LIMITS).why, classifyNav(plain, LIMITS).why);
  const g = summariseCancel(session(incoherent));
  assert.equal(g.verdict, "NOT_VERIFIED");
  assert.equal(g.counts.invalidTiming, 1);
});

test("nav error: only the record that carries the error is demoted; a clean sibling stays a proven cancellation", () => {
  const two = {
    ...session(nav()),
    plan: { navigations: 2, releaseLimitMs: 30_000 },
    navs: [nav(), { ...withError(NO_TERMINAL), nav: 2 }],
  };
  const s = summariseCancel(two);
  assert.equal(s.verdict, "NOT_VERIFIED");
  assert.equal(s.counts.cancelled, 1);
  assert.equal(s.counts.invalidTiming, 1);
  assert.ok(s.reasons.some((x) => x.startsWith("nav 2:")));
  assert.equal(summariseCancel({ ...two, navs: [nav(), { ...nav(), nav: 2 }] }).verdict, "PASS");
});

test("nav error: a hostile error value never throws", () => {
  for (const e of [
    { toString: null },
    {
      toString() {
        throw new Error("boom");
      },
    },
    Object.create(null),
    Symbol.iterator,
    () => 1,
  ]) {
    assert.doesNotThrow(() => summariseCancel(session(withError(e))));
  }
});

test("REPRODUCTION: a session that reports outcome complete but carries an error is NOT_VERIFIED, not PASS", () => {
  // productPathLib sets a session-level error only on an interrupted snapshot (outcome aborted) or a thrown failure (outcome error); a
  // complete session never has one, so "complete" together with an error is contradictory evidence.
  const s = { ...session(nav()), error: "session in progress or interrupted" };
  const r = summariseCancel(s);
  assert.equal(r.verdict, "NOT_VERIFIED");
  assert.equal(r.reasons.length, 1);
  assert.match(
    r.reasons[0],
    /session error .*session in progress or interrupted.* contradicts a session that reports outcome complete/,
  );
  // honest counts: the navigation itself is still the proven cancellation it is, nothing is invented or hidden
  assert.equal(r.counts.cancelled, 1);
  assert.equal(r.counts.navigations, 1);
  assert.equal(r.counts.missing, 0);
  assert.equal(r.counts.invalidTiming, 0);
});

test("a clean session stays PASS whatever shape an absent session error takes", () => {
  assert.equal(summariseCancel(session(nav())).verdict, "PASS");
  for (const error of [undefined, null, ""]) {
    const r = summariseCancel({ ...session(nav()), error });
    assert.equal(r.verdict, "PASS", JSON.stringify(error));
    assert.deepEqual(r.reasons, []);
  }
});

test("any present session error beside outcome complete is a gap, whatever its type", () => {
  for (const error of ["x", " ", "interrupted", { message: "x" }, ["x"], 0, false, 7]) {
    const r = summariseCancel({ ...session(nav()), error });
    assert.equal(r.verdict, "NOT_VERIFIED", JSON.stringify(error));
    assert.ok(
      r.reasons.some((x) => x.startsWith("session error ")),
      JSON.stringify(error),
    );
  }
});

test("sessions that are not complete keep exactly their existing reasons (no duplicate session-error gap)", () => {
  for (const [outcome, error] of [
    ["aborted", "session in progress or interrupted"],
    ["error", "boom"],
    ["aborted", undefined],
  ]) {
    const r = summariseCancel({ ...session(nav()), outcome, ...(error === undefined ? {} : { error }) });
    assert.equal(r.verdict, "NOT_VERIFIED");
    assert.match(r.reasons[0], new RegExp(`^session outcome .*${outcome}.*, not complete$`));
    assert.equal(r.reasons.length, 1);
    assert.ok(!r.reasons[0].startsWith("session error"));
  }
});

test("a measured violation keeps FAIL precedence over a session-error gap, and the counts stay honest", () => {
  const late = nav({ cancel: { ackLatencyMs: 900 } });
  const r = summariseCancel({ ...session(late), error: "session in progress or interrupted" });
  assert.equal(r.verdict, "FAIL");
  assert.equal(r.counts.ackLate, 1);
  assert.equal(r.counts.cancelled, 0);
  assert.match(r.reasons[0], /^nav 1: ack took 900 ms/);
  assert.ok(r.reasons.some((x) => x.startsWith("session error ")));
  // and a session error does not change the other gap reasons: a missing record is still reported with its count
  const two = { ...session(nav()), plan: { navigations: 2, releaseLimitMs: 30_000 }, error: "boom" };
  const m = summariseCancel(two);
  assert.equal(m.verdict, "NOT_VERIFIED");
  assert.equal(m.counts.missing, 1);
  assert.ok(m.reasons.some((x) => /1 of 2 planned navigations have no valid record/.test(x)));
  assert.ok(m.reasons.some((x) => x.startsWith("session error ")));
});

// ---- terminal.earliestMs: the harness emits it only as a finite number in 0..tMs (the first observation), or not at all ----

test("REPRODUCTION: terminal earliestMs after the observation (tMs 1500, earliestMs 1501) is NOT_VERIFIED, not PASS", () => {
  const n = nav({ terminal: { earliestMs: 1501 } });
  const r = classifyNav(n, LIMITS);
  assert.equal(r.cls, "gap");
  assert.equal(r.invalid, true);
  assert.match(r.why, /terminal earliestMs 1501 is not a finite number within 0\.\.1500/);
  const s = summariseCancel(session(n));
  assert.equal(s.verdict, "NOT_VERIFIED");
  assert.equal(s.counts.invalidTiming, 1);
  assert.equal(s.counts.cancelled, 0);
  assert.equal(s.counts.missing, 0);
});

test("earliestMs endpoints: 0 and tMs are valid, just outside either end is a gap", () => {
  for (const earliestMs of [0, 1, 750, 1499.999, 1500]) {
    assert.equal(classifyNav(nav({ terminal: { earliestMs } }), LIMITS).cls, "cancelled", String(earliestMs));
    assert.equal(summariseCancel(session(nav({ terminal: { earliestMs } }))).verdict, "PASS", String(earliestMs));
  }
  for (const earliestMs of [-0.001, -1, 1500.001, 1501, 1e9]) {
    const r = classifyNav(nav({ terminal: { earliestMs } }), LIMITS);
    assert.equal(r.cls, "gap", String(earliestMs));
    assert.equal(r.invalid, true);
  }
});

test("an absent earliestMs stays compatible (legacy fixtures, runs without a usable bound)", () => {
  assert.equal(classifyNav(nav(), LIMITS).cls, "cancelled");
  assert.equal(classifyNav(nav({ terminal: { earliestMs: undefined } }), LIMITS).cls, "cancelled");
  assert.equal(summariseCancel(session(nav({ terminal: { earliestMs: undefined } }))).verdict, "PASS");
  assert.deepEqual(summariseCancel(session(nav())).reasons, []);
});

test("an earliestMs of any non-number or non-finite value is a gap", () => {
  const values = [
    null,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    "5",
    "",
    "1000",
    true,
    false,
    [],
    [5],
    {},
    { v: 5 },
    10n,
  ];
  for (const earliestMs of values) {
    const r = classifyNav(nav({ terminal: { earliestMs } }), LIMITS);
    assert.equal(r.cls, "gap", String(typeof earliestMs));
    assert.equal(r.invalid, true);
    assert.equal(summariseCancel(session(nav({ terminal: { earliestMs } }))).verdict, "NOT_VERIFIED");
  }
});

test("independently measured violations keep FAIL precedence over an invalid earliestMs, and existing gap reasons come first", () => {
  const bad = { earliestMs: 99999 };
  const late = summariseCancel(session(nav({ cancel: { ackLatencyMs: 900 }, terminal: bad })));
  assert.equal(late.verdict, "FAIL");
  assert.equal(late.counts.ackLate, 1);
  const ended = summariseCancel(session(nav({ terminal: { phase: "complete", ...bad } })));
  assert.equal(ended.verdict, "FAIL");
  assert.equal(ended.counts.endedNotCancelled, 1);
  const kept = classifyNav(
    nav({ terminal: bad, offscreen: { released: false, destroyedMs: null, releaseMs: null, lifetimeMs: null } }),
    LIMITS,
  );
  assert.equal(kept.cls, "violation");
  assert.equal(kept.notReleased, true);
  // a record already a gap for another reason keeps that reason, not the earliestMs one
  const n = { ...nav({ terminal: bad }), error: "no terminal status within the timeout" };
  assert.match(classifyNav(n, LIMITS).why, /^nav error /);
  const ir = { ...nav({ terminal: bad }), indexReply: { status: "failed" } };
  assert.match(classifyNav(ir, LIMITS).why, /^index reply /);
  const missing = classifyNav({ ...nav({ terminal: bad }), cancel: undefined }, LIMITS);
  assert.match(missing.why, /^no cancel record/);
});
