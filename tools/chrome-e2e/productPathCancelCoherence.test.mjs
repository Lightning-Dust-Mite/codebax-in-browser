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
