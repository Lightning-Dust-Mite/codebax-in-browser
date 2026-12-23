// node --test tools/chrome-e2e/productPathCancel.test.mjs: the opt-in cancel arm of the product-path runner, offline. A fake driver, sampler
// and clock; no browser, no extension. Covers actual cancellation versus completion, ack latency, 30 s release, missing observations and the
// 100-navigation aggregation. LOCAL_EQUIVALENT_PASS for the harness logic only; a real-browser cancel run is NOT_RUN.
import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyNav, summariseCancel } from "./productPathCancel.mjs";
import {
  CANCEL_PARAMS,
  jobProtocol,
  LifecycleTracker,
  PARAMS,
  parseRunArgs,
  runSession,
  sessionIdentities,
} from "./productPathLib.mjs";

const OFF = (id) => ({
  targetId: id,
  type: "iframe",
  url: "chrome-extension://abcdefghijklmnopabcdefghijklmnop/offscreen.html",
});

/** A world where each job is cancelled (or not) according to `behave(nav)`. */
function world(behave = () => ({})) {
  let t = 5000;
  const clock = {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  };
  const tracker = new LifecycleTracker();
  const calls = [];
  let pending = null;
  const driver = {
    alive: () => true,
    workerState: () => "stopped",
    recycleWorker: async () => {},
    navigate: async () => {
      t += 300;
    },
    requestIndex: async (id) => {
      calls.push(`index ${id.nav}`);
      if (behave(id.nav).offscreen !== false) tracker.onTargetInfo(OFF(`doc${id.nav}`), t);
      t += 200;
      return { status: "started", jobId: `job${id.nav}` };
    },
    cancelIndex: async (jobId) => {
      const nav = Number(jobId.replace("job", ""));
      const b = behave(nav);
      calls.push(`cancel ${nav} at +${t}`);
      t += b.ackMs ?? 40;
      if (b.cancelThrows) throw new Error("channel closed");
      return b.noReply ? null : { outcome: b.outcome ?? "acked" };
    },
    pollTerminal: async (jobId) => {
      calls.push(`poll ${jobId}`);
      const nav = Number(jobId.replace("job", ""));
      const b = behave(nav);
      t += 500;
      if (b.offscreen !== false) pending = { id: `doc${nav}`, at: t + (b.releaseMs ?? 400) };
      return b.noTerminal ? null : { phase: b.terminal ?? "cancelled" };
    },
    takeApiCalls: () => 3,
  };
  const sample = async (name, cycle) => {
    if (pending && t >= pending.at) {
      tracker.onTargetDestroyed(pending.id, pending.at);
      pending = null;
    }
    return {
      name,
      cycle,
      tStartMs: 0,
      durMs: 1,
      mb: 10,
      okCount: 1,
      exitedCount: 0,
      failedCount: 0,
      procs: [{ pid: 1, kind: "browser", status: "ok", mb: 10 }],
    };
  };
  return { clock, tracker, driver, sample, calls };
}

async function run(navigations, behave, opts = {}) {
  const w = world(behave);
  const plan = { ...PARAMS, navigations, offsetsS: opts.offsetsS ?? [0, 30] };
  const r = await runSession({
    plan,
    identities: sessionIdentities(navigations),
    driver: opts.driver ?? w.driver,
    sample: w.sample,
    clock: w.clock,
    tracker: w.tracker,
    cancel: true,
    ...opts.extra,
  });
  return { ...r, plan, provenance: { cancel: true }, w };
}

test("default arms are unchanged: no cancel option means cancelIndex is never called and no cancel field is recorded", async () => {
  const w = world();
  const r = await runSession({
    plan: { ...PARAMS, navigations: 2, offsetsS: [0] },
    identities: sessionIdentities(2),
    driver: w.driver,
    sample: w.sample,
    clock: w.clock,
    tracker: w.tracker,
  });
  assert.equal(r.outcome, "complete");
  assert.ok(!w.calls.some((c) => c.startsWith("cancel")));
  assert.ok(r.navs.every((n) => !("cancel" in n)));
});

test("cancel arm: cancel is sent CANCEL_PARAMS.delayMs after the job started, before polling, and the reply time is the ack latency", async () => {
  const r = await run(2, () => ({ ackMs: 120 }));
  assert.equal(r.outcome, "complete");
  const order = r.w.calls.filter((c) => !c.startsWith("cancel")).slice(0, 2);
  assert.deepEqual(order, ["index 1", "poll job1"]);
  assert.ok(r.w.calls.findIndex((c) => c.startsWith("cancel 1")) < r.w.calls.indexOf("poll job1"));
  assert.equal(r.navs[0].cancel.outcome, "acked");
  assert.equal(r.navs[0].cancel.ackLatencyMs, 120);
  assert.ok(r.navs[0].cancel.sentMs >= CANCEL_PARAMS.delayMs);
  assert.equal(r.navs[0].terminal.phase, "cancelled");
});

test("cancel arm: a driver without cancelIndex, a null reply and a throw are recorded as unsupported / no-reply, never as acked", async () => {
  const w = world();
  const bare = { ...w.driver };
  delete bare.cancelIndex;
  assert.equal((await run(1, () => ({}), { driver: bare })).navs[0].cancel.outcome, "unsupported");
  assert.equal((await run(1, () => ({ noReply: true }))).navs[0].cancel.outcome, "no-reply");
  assert.equal((await run(1, () => ({ cancelThrows: true }))).navs[0].cancel.outcome, "no-reply");
});

test("cancel is exclusive with control and idle, in runSession and on the command line", async () => {
  const w = world();
  for (const extra of [{ control: true }, { extensionIdle: true }])
    await assert.rejects(
      runSession({
        plan: PARAMS,
        identities: sessionIdentities(1),
        driver: w.driver,
        sample: w.sample,
        clock: w.clock,
        tracker: w.tracker,
        cancel: true,
        ...extra,
      }),
      /cancel cannot be combined/,
    );
  assert.equal(parseRunArgs(["--out", "/o.json", "--cancel"]).cancel, true);
  assert.equal(parseRunArgs(["--out", "/o.json"]).cancel, false);
  assert.throws(() => parseRunArgs(["--out", "/o", "--cancel", "--no-extension"]), /cannot be combined/);
  assert.throws(() => parseRunArgs(["--out", "/o", "--cancel", "--extension-idle"]), /cannot be combined/);
});

test("100 navigations, every job truly cancelled, acked in time, released in time: PASS (positive)", async () => {
  const r = await run(100, () => ({ ackMs: 60, releaseMs: 800 }));
  const s = summariseCancel(r);
  assert.equal(s.verdict, "PASS", s.reasons.join("; "));
  assert.equal(s.counts.cancelled, 100);
  assert.equal(s.counts.maxAckLatencyMs, 60);
  assert.equal(s.parametersRatified, false);
});

test("ack latency: exactly 250 ms passes, 251 ms is FAIL", async () => {
  assert.equal(summariseCancel(await run(1, () => ({ ackMs: 250 }))).verdict, "PASS");
  const s = summariseCancel(await run(1, () => ({ ackMs: 251 })));
  assert.equal(s.verdict, "FAIL");
  assert.equal(s.counts.ackLate, 1);
});

test("release: exactly 30000 ms after the terminal status passes, beyond it is FAIL, never released is FAIL", async () => {
  // 30000 ms after the (late) poll observation is not proof of the limit: the job ended earlier, so the true release may be longer
  assert.equal(summariseCancel(await run(1, () => ({ releaseMs: 30_000 }))).verdict, "NOT_VERIFIED");
  // a sample after the destruction is needed to see it: with the last sample at 30 s a later release is unobserved, hence 31 s here
  const late = summariseCancel(await run(1, () => ({ releaseMs: 30_600 }), { offsetsS: [0, 31] }));
  assert.equal(late.verdict, "FAIL");
  assert.equal(late.counts.releasedLate, 1);
  const never = await run(1, () => ({ releaseMs: 10 ** 9 }), { offsetsS: [0, 31] });
  const s = summariseCancel(never);
  assert.equal(s.verdict, "FAIL");
  assert.equal(s.counts.notReleased, 1);
});

test("cancellation versus completion: acked but the job ended complete is FAIL; not-running (already finished) is NOT_VERIFIED", async () => {
  const completed = summariseCancel(await run(1, () => ({ terminal: "complete" })));
  assert.equal(completed.verdict, "FAIL");
  assert.equal(completed.counts.endedNotCancelled, 1);
  const finished = summariseCancel(await run(1, () => ({ outcome: "not-running", terminal: "complete" })));
  assert.equal(finished.verdict, "NOT_VERIFIED");
  assert.equal(finished.counts.completedBeforeCancel, 1);
  assert.equal(finished.counts.cancelled, 0);
});

test("ack-timeout is FAIL", async () => {
  const s = summariseCancel(await run(1, () => ({ outcome: "ack-timeout" })));
  assert.equal(s.verdict, "FAIL");
  assert.equal(s.counts.ackTimeout, 1);
});

test("fail closed: no reply, no terminal status, no offscreen document and no cancel record are NOT_VERIFIED, never PASS", async () => {
  for (const behave of [() => ({ noReply: true }), () => ({ noTerminal: true }), () => ({ offscreen: false })]) {
    const s = summariseCancel(await run(1, behave));
    assert.equal(s.verdict, "NOT_VERIFIED", s.reasons.join("; "));
    assert.equal(s.counts.cancelled, 0);
  }
  const r = await run(1, () => ({}));
  const stripped = { ...r, navs: r.navs.map(({ cancel, ...n }) => n) };
  assert.equal(summariseCancel(stripped).verdict, "NOT_VERIFIED");
  assert.equal(classifyNav(undefined, { ackLimitMs: 250, releaseLimitMs: 30_000 }).cls, "gap");
});

test("fail closed on the session: too few navigations, an aborted session, or a non-cancel provenance is NOT_VERIFIED", async () => {
  const r = await run(3, () => ({}));
  assert.equal(summariseCancel(r).verdict, "PASS");
  assert.equal(summariseCancel({ ...r, navs: r.navs.slice(0, 2) }).verdict, "NOT_VERIFIED");
  assert.equal(summariseCancel({ ...r, outcome: "aborted" }).verdict, "NOT_VERIFIED");
  assert.equal(summariseCancel({ ...r, provenance: {} }).verdict, "NOT_VERIFIED");
  assert.equal(summariseCancel(undefined).verdict, "NOT_VERIFIED");
});

test("100-navigation aggregation: one violation among 100 is FAIL and wins over gaps; counts are exact", async () => {
  const behave = (n) =>
    n === 40
      ? { ackMs: 400 }
      : n === 41
        ? { noReply: true }
        : n === 42
          ? { outcome: "not-running", terminal: "complete" }
          : {};
  const s = summariseCancel(await run(100, behave));
  assert.equal(s.verdict, "FAIL");
  assert.deepEqual(
    {
      cancelled: s.counts.cancelled,
      ackLate: s.counts.ackLate,
      unobserved: s.counts.unobserved,
      completedBeforeCancel: s.counts.completedBeforeCancel,
    },
    { cancelled: 97, ackLate: 1, unobserved: 1, completedBeforeCancel: 1 },
  );
  assert.equal(s.counts.maxAckLatencyMs, 400);
});

test("coverage: 99 unique observations with nav 100 replaced by a second nav 99 are NOT_VERIFIED, never 100", async () => {
  const r = await run(100, () => ({}));
  assert.equal(summariseCancel(r).verdict, "PASS");
  const navs = r.navs.map((n) => (n.nav === 100 ? { ...n, nav: 99 } : n));
  const s = summariseCancel({ ...r, navs });
  assert.equal(s.verdict, "NOT_VERIFIED");
  assert.equal(s.counts.cancelled, 99);
  assert.equal(s.counts.duplicate, 1);
  assert.equal(s.counts.missing, 1);
});

test("coverage: an extra, zero, negative, fractional or non-numeric navigation id is NOT_VERIFIED and is not counted", async () => {
  const r = await run(3, () => ({}));
  for (const id of [4, 0, -1, 1.5, "2", null, undefined]) {
    const s = summariseCancel({ ...r, navs: [...r.navs, { ...r.navs[0], nav: id }] });
    assert.equal(s.verdict, "NOT_VERIFIED", `id ${String(id)}`);
    assert.equal(s.counts.cancelled, 3);
    assert.equal(s.counts.outOfRange, 1);
  }
});

test("coverage: an invalid planned count is NOT_VERIFIED", async () => {
  const r = await run(3, () => ({}));
  for (const plan of [0, -3, 2.5, Number.NaN, "3", null])
    assert.equal(
      summariseCancel({ ...r, plan: { ...r.plan, navigations: plan } }).verdict,
      "NOT_VERIFIED",
      String(plan),
    );
  assert.equal(summariseCancel(r, { expected: 3 }).verdict, "PASS");
});

test("timings: a negative or non-finite ack latency and a non-finite release are NOT_VERIFIED, a negative release is valid", async () => {
  const r = await run(1, () => ({}));
  const withCancel = (over) => ({ ...r, navs: [{ ...r.navs[0], cancel: { ...r.navs[0].cancel, ...over } }] });
  const withOff = (over) => ({ ...r, navs: [{ ...r.navs[0], offscreen: { ...r.navs[0].offscreen, ...over } }] });
  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "40", null]) {
    const s = summariseCancel(withCancel({ ackLatencyMs: bad }));
    assert.notEqual(s.verdict, "PASS", `ack ${String(bad)}`);
  }
  assert.equal(summariseCancel(withCancel({ ackLatencyMs: -1 })).verdict, "NOT_VERIFIED");
  assert.equal(summariseCancel(withCancel({ ackLatencyMs: -1 })).counts.invalidTiming, 1);
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, "5", null])
    assert.equal(summariseCancel(withOff({ released: true, releaseMs: bad })).verdict, "NOT_VERIFIED", String(bad));
  // destroyed 50 ms before the poll saw the terminal status: negative, meaningful, within the limit
  const seen = r.navs[0].terminal.tMs;
  const created = r.navs[0].offscreen.createdMs;
  assert.equal(
    summariseCancel(
      withOff({ released: true, destroyedMs: seen - 50, releaseMs: -50, lifetimeMs: seen - 50 - created }),
    ).verdict,
    "PASS",
  );
  // a never-released record as the driver emits it (offscreenOf): not every document destroyed, so no destruction time, release time or lifetime
  assert.equal(
    summariseCancel(withOff({ released: false, destroyedMs: null, releaseMs: null, lifetimeMs: null })).verdict,
    "FAIL",
  );
});

test("a measured violation is not hidden by a missing terminal status: acked at 251 ms with no terminal is FAIL, at 250 ms NOT_VERIFIED", async () => {
  const late = summariseCancel(await run(1, () => ({ ackMs: 251, noTerminal: true })));
  assert.equal(late.verdict, "FAIL");
  assert.equal(late.counts.ackLate, 1);
  assert.equal(summariseCancel(await run(1, () => ({ ackMs: 250, noTerminal: true }))).verdict, "NOT_VERIFIED");
  // a late ack is also reported when the job ended complete or in an unrecognised phase
  assert.equal(summariseCancel(await run(1, () => ({ ackMs: 300, terminal: "complete" }))).counts.ackLate, 1);
  assert.equal(summariseCancel(await run(1, () => ({ ackMs: 300, terminal: "weird" }))).verdict, "FAIL");
});

test("no default planned count: a null or missing plan.navigations with 100 valid navigations is NOT_VERIFIED, with an explicit count it passes", async () => {
  const r = await run(100, () => ({}));
  assert.equal(r.navs.length, 100);
  assert.equal(summariseCancel(r).verdict, "PASS");
  for (const plan of [{ ...r.plan, navigations: null }, { ...r.plan, navigations: undefined }, {}, undefined, null]) {
    const s = summariseCancel({ ...r, plan });
    assert.equal(s.verdict, "NOT_VERIFIED", JSON.stringify(plan));
    assert.equal(s.counts.cancelled, 0); // no record is classified against an invalid count
    assert.match(s.reasons.join("; "), /invalid planned navigation count/);
  }
  assert.equal(summariseCancel({ ...r, plan: undefined }, { expected: 100 }).verdict, "PASS");
});

// ---- the protocol boundary: replies must echo the requested jobId ---------------------------------------------------------------------
const proto = (replies, opts = {}) => {
  let t = 0;
  const sent = [];
  const send = async (m) => {
    sent.push(m);
    const r = replies.length > 1 ? replies.shift() : replies[0];
    if (r instanceof Error) throw r;
    return r;
  };
  const p = jobProtocol(send, {
    ...opts,
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  });
  return { ...p, sent };
};
const cancelReply = (over = {}) => ({ ok: true, status: "cancel", jobId: "job1", outcome: "acked", ...over });
const statusReply = (over = {}) => ({
  ok: true,
  status: "job",
  jobId: "job1",
  phase: "cancelled",
  unit: "none",
  ...over,
});

test("indexCancel: only a reply for the requested job with a known outcome counts", async () => {
  assert.deepEqual(await proto([cancelReply()]).cancelIndex("job1"), { outcome: "acked" });
  assert.deepEqual(await proto([cancelReply({ outcome: "not-running" })]).cancelIndex("job1"), {
    outcome: "not-running",
  });
  const sentTo = proto([cancelReply()]);
  await sentTo.cancelIndex("job1");
  assert.deepEqual(sentTo.sent, [{ kind: "indexCancel", jobId: "job1" }]);
  for (const bad of [
    cancelReply({ jobId: "job2" }),
    cancelReply({ jobId: undefined }),
    cancelReply({ jobId: null }),
    cancelReply({ outcome: "weird" }),
    cancelReply({ outcome: undefined }),
    cancelReply({ status: "job" }),
    { ok: false, reason: "forbidden" },
    null,
    undefined,
    new Error("channel closed"),
  ])
    assert.equal(await proto([bad]).cancelIndex("job1"), null, JSON.stringify(bad));
});

test("indexStatus in the cancel arm (strict): a terminal reply for another or no job is ignored until the timeout", async () => {
  assert.deepEqual(await proto([statusReply()], { strict: true }).pollTerminal("job1", 5000), { phase: "cancelled" });
  for (const bad of [statusReply({ jobId: "job2" }), statusReply({ jobId: undefined })])
    assert.equal(await proto([bad], { strict: true }).pollTerminal("job1", 5000), null, JSON.stringify(bad));
  // a mismatched reply followed by the right one: the right one counts
  assert.deepEqual(
    await proto([statusReply({ jobId: "job2" }), statusReply()], { strict: true }).pollTerminal("job1", 5000),
    {
      phase: "cancelled",
    },
  );
});

test("strict polling: an unknown reply counts toward giving up only when it is for the requested job", async () => {
  const unknown = (jobId) => ({ ok: true, status: "unknown", jobId });
  const matched = proto([unknown("job1")], { strict: true });
  assert.equal(await matched.pollTerminal("job1", 60_000), null);
  assert.equal(matched.sent.length, 3); // gave up after three unknowns for the job
  const other = proto([unknown("job2")], { strict: true });
  assert.equal(await other.pollTerminal("job1", 3000), null);
  assert.ok(other.sent.length > 3); // not given up on: those unknowns were for another job
});

test("default arms keep their exact behaviour: without strict, a terminal reply with another or no jobId is still accepted", async () => {
  assert.deepEqual(await proto([statusReply({ jobId: "job2" })]).pollTerminal("job1", 5000), { phase: "cancelled" });
  assert.deepEqual(await proto([statusReply({ jobId: undefined, phase: "complete" })]).pollTerminal("job1", 5000), {
    phase: "complete",
  });
});

test("a mismatched cancel reply in a full session is recorded as no-reply and the arm is NOT_VERIFIED, never PASS", async () => {
  const w = world();
  const send = async (m) => (m.kind === "indexCancel" ? cancelReply({ jobId: "job999" }) : null);
  const driver = { ...w.driver, cancelIndex: jobProtocol(send, { strict: true }).cancelIndex };
  const r = await run(2, () => ({}), { driver });
  assert.ok(r.navs.every((n) => n.cancel.outcome === "no-reply"));
  assert.equal(summariseCancel(r).verdict, "NOT_VERIFIED");
});

// ---- release is judged by bounds, not by the late poll observation ---------------------------------------------------------------------
// A job is cancelled when the cancel is SENT (sentMs) and the terminal status is first OBSERVED by a 500 ms poll (terminal.tMs, later). The
// true terminal moment T lies in [sentMs, tMs], so the true release R = destroyedMs - T lies in [destroyedMs - tMs, destroyedMs - sentMs]:
// the first is the poll-relative figure the harness records (releaseMs), the second is the conservative upper bound.
const rec = ({ sent = 1000, ack = 40, obs = 1500, destroyed = 31_200, nav = 1, over = {} } = {}) => ({
  nav,
  sha: nav.toString(16).padStart(40, "0"),
  indexReply: { status: "started" },
  cancel: { sentMs: sent, ackLatencyMs: ack, outcome: "acked" },
  terminal: { phase: "cancelled", tMs: obs },
  offscreen: {
    createdMs: 200,
    destroyedMs: destroyed,
    releaseMs: destroyed === null ? null : destroyed - obs,
    lifetimeMs: destroyed === null ? null : destroyed - 200,
    released: destroyed !== null,
  },
  apiCalls: 3,
  workerBefore: "stopped",
  ...over,
});
const one = (navRec, extra = {}) => ({
  outcome: "complete",
  plan: { ...PARAMS, navigations: 1 },
  provenance: { cancel: true },
  navs: [navRec],
  ...extra,
});

test("REPRODUCTION: cancelled at 1000 ms, first polled at 1500, destroyed at 31200 looks like 29700 ms but may have taken 30200 ms: not a PASS", () => {
  const n = rec({ sent: 1000, obs: 1500, destroyed: 31_200 });
  assert.equal(n.offscreen.releaseMs, 29_700); // the poll-relative figure the harness records: inside the limit
  const s = summariseCancel(one(n));
  assert.notEqual(s.verdict, "PASS", "the poll-relative 29700 ms must not be taken as proof of the 30 s limit");
  assert.equal(s.verdict, "NOT_VERIFIED");
  assert.equal(s.counts.releaseStraddling, 1);
  assert.equal(s.release.observedPollRelativeMaxMs, 29_700);
  assert.equal(s.release.provenUpperBoundMaxMs, 30_200);
});

test("release bounds, exact boundary: upper bound 30000 is proven, 30001 straddles; lower bound 30000 straddles, 30001 is FAIL", () => {
  // sent 1000, first observed 1500: the poll lag is 500 ms, so lower = destroyed - 1500 and upper = destroyed - 1000
  const proven = summariseCancel(one(rec({ destroyed: 31_000 }))); // upper 30000, lower 29500
  assert.equal(proven.verdict, "PASS");
  assert.equal(proven.release.provenUpperBoundMaxMs, 30_000);
  assert.equal(proven.release.observedPollRelativeMaxMs, 29_500);
  const straddleUpper = summariseCancel(one(rec({ destroyed: 31_001 }))); // upper 30001, lower 29501
  assert.equal(straddleUpper.verdict, "NOT_VERIFIED");
  assert.equal(straddleUpper.counts.releaseStraddling, 1);
  const lowerAtLimit = summariseCancel(one(rec({ destroyed: 31_500 }))); // lower 30000 (not above the limit), upper 30500
  assert.equal(lowerAtLimit.verdict, "NOT_VERIFIED");
  const definite = summariseCancel(one(rec({ destroyed: 31_501 }))); // lower 30001: late even by the most generous reading
  assert.equal(definite.verdict, "FAIL");
  assert.equal(definite.counts.releasedLate, 1);
});

test("release bounds, delayed poll: a late first observation widens the straddle; destruction before the poll saw the status stays valid", () => {
  // poll returns 5 s after the cancel: destroyed 26000 is 21000 after the observation but 25000 after the send, so proven
  assert.equal(summariseCancel(one(rec({ sent: 1000, obs: 6000, destroyed: 26_000 }))).verdict, "PASS");
  // the same delay with destruction at 35000: lower 29000 (within), upper 34000 (beyond): cannot be proven
  assert.equal(summariseCancel(one(rec({ sent: 1000, obs: 6000, destroyed: 35_000 }))).verdict, "NOT_VERIFIED");
  // destroyed before the poll saw the status: negative lower bound is real and within the limit
  const early = summariseCancel(one(rec({ sent: 1000, obs: 6000, destroyed: 5000 })));
  assert.equal(early.verdict, "PASS");
  assert.equal(early.release.observedPollRelativeMaxMs, -1000);
});

test("release bounds, missing or inconsistent evidence is NOT_VERIFIED, never PASS", () => {
  const base = rec();
  const cases = {
    "no sentMs": { ...base, cancel: { ...base.cancel, sentMs: undefined } },
    "negative sentMs": { ...base, cancel: { ...base.cancel, sentMs: -1 } },
    "NaN sentMs": { ...base, cancel: { ...base.cancel, sentMs: Number.NaN } },
    "no terminal time": { ...base, terminal: { phase: "cancelled" } },
    "infinite terminal time": { ...base, terminal: { phase: "cancelled", tMs: Number.POSITIVE_INFINITY } },
    "sent after observation": { ...base, cancel: { ...base.cancel, sentMs: 2000 } },
    "no destroyedMs": { ...base, offscreen: { ...base.offscreen, destroyedMs: undefined } },
    "NaN destroyedMs": { ...base, offscreen: { ...base.offscreen, destroyedMs: Number.NaN } },
    "releaseMs does not match": { ...base, offscreen: { ...base.offscreen, releaseMs: 100 } },
    "no releaseMs": { ...base, offscreen: { ...base.offscreen, releaseMs: null } },
  };
  for (const [name, n] of Object.entries(cases)) {
    const s = summariseCancel(one(n));
    assert.equal(s.verdict, "NOT_VERIFIED", name);
    assert.equal(s.counts.invalidTiming, 1, name);
  }
  // a definite violation elsewhere is still a FAIL, and never released is still a FAIL
  assert.equal(summariseCancel(one(rec({ destroyed: null }))).verdict, "FAIL");
  assert.equal(summariseCancel(one(rec({ ack: 251 }))).verdict, "FAIL");
});

test("release bounds at 100 navigations: all proven PASS; one straddle NOT_VERIFIED; one definite late FAIL wins; counts and maxima exact", () => {
  const all = (f) => ({
    outcome: "complete",
    plan: { ...PARAMS, navigations: 100 },
    provenance: { cancel: true },
    navs: Array.from({ length: 100 }, (_, i) => f(i + 1)),
  });
  const ok = (nav) => rec({ nav, sent: 1000, obs: 1500, destroyed: 10_000 + nav });
  const pass = summariseCancel(all(ok));
  assert.equal(pass.verdict, "PASS");
  assert.equal(pass.counts.cancelled, 100);
  assert.equal(pass.release.provenUpperBoundMaxMs, 9100);
  assert.equal(pass.release.observedPollRelativeMaxMs, 8600);
  const straddle = summariseCancel(all((n) => (n === 77 ? rec({ nav: n, destroyed: 31_200 }) : ok(n))));
  assert.equal(straddle.verdict, "NOT_VERIFIED");
  assert.equal(straddle.counts.cancelled, 99);
  assert.equal(straddle.counts.releaseStraddling, 1);
  const late = summariseCancel(
    all((n) => (n === 77 ? rec({ nav: n, destroyed: 31_200 }) : n === 78 ? rec({ nav: n, destroyed: 40_000 }) : ok(n))),
  );
  assert.equal(late.verdict, "FAIL");
  assert.equal(late.counts.releasedLate, 1);
  assert.equal(late.counts.releaseStraddling, 1);
  assert.equal(late.counts.cancelled, 98);
});
