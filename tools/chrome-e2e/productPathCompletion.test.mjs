// node --test tools/chrome-e2e/productPathCompletion.test.mjs: the earliest-finish bound recorded for the completion path (CIB-42 AC3).
// A fake clock and a scripted status channel; no browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { jobProtocol, LifecycleTracker, PARAMS, runSession, sessionIdentities } from "./productPathLib.mjs";

const status = (jobId, phase) => ({ ok: true, status: "job", jobId, phase, unit: "none" });
const ACTIVE = "indexing";

// finishAt: when the fake product finishes; each poll takes `rtt` ms to come back and is answered at its send time + rtt/2.
function world({ finishAt, rtt = 100, replyFor, noProtocolBound = false }) {
  let t = 0;
  const clock = {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  };
  const tracker = new LifecycleTracker();
  const send = async (m) => {
    const handled = t + rtt / 2;
    t += rtt;
    return replyFor ? replyFor(m, handled) : status(m.jobId, handled >= finishAt ? "complete" : ACTIVE);
  };
  const ops = jobProtocol(send, { sleep: clock.sleep, now: clock.now });
  const driver = {
    alive: () => true,
    workerState: () => "running",
    recycleWorker: async () => {},
    navigate: async () => {
      t += 300;
    },
    requestIndex: async (id) => {
      t += 200;
      return { status: "started", jobId: `job${id.nav}` };
    },
    pollTerminal: ops.pollTerminal,
    ...(noProtocolBound
      ? {}
      : { takeNonterminalSentAt: ops.takeNonterminalSentAt, takeTerminalEchoed: ops.takeTerminalEchoed }),
    takeApiCalls: () => 1,
  };
  const sample = async (name, cycle) => ({
    name,
    cycle,
    tStartMs: 0,
    durMs: 1,
    mb: 10,
    okCount: 1,
    exitedCount: 0,
    failedCount: 0,
    procs: [{ pid: 1, kind: "browser", status: "ok", mb: 10 }],
  });
  return { clock, tracker, driver, sample, now: () => t };
}
const run = (w, navigations = 1) =>
  runSession({
    plan: { ...PARAMS, navigations, offsetsS: [0] },
    identities: sessionIdentities(navigations),
    driver: w.driver,
    sample: w.sample,
    clock: w.clock,
    tracker: w.tracker,
  });

test("completion: earliestMs is the send time of the last job-correlated non-terminal poll, never after the observation", async () => {
  const w = world({ finishAt: 2000 });
  const r = await run(w);
  const { tMs, earliestMs } = r.navs[0].terminal;
  assert.equal(typeof earliestMs, "number");
  assert.ok(earliestMs <= tMs, `${earliestMs} <= ${tMs}`);
  // the job finished at 2000; the last non-terminal poll was sent before that, the terminal one is seen after it
  assert.ok(earliestMs <= 2000 && tMs >= 2000, `${earliestMs} <= 2000 <= ${tMs}`);
  assert.ok(2000 - earliestMs <= 600, "the bound is at most one poll interval plus a round trip early");
});

test("completion: finish before the first poll falls back to the index request send time, still a valid bound", async () => {
  const w = world({ finishAt: 0 });
  const r = await run(w);
  const { tMs, earliestMs } = r.navs[0].terminal;
  assert.equal(earliestMs, 300); // navigate took 300, the request was sent right then
  assert.ok(earliestMs <= tMs);
});

test("completion: replies that do not echo the jobId never become a bound", async () => {
  const w = world({
    finishAt: 3000,
    replyFor: (m, handled) => ({
      ...status(undefined, handled >= 3000 ? "complete" : ACTIVE),
      jobId: handled >= 3000 ? m.jobId : "other",
    }),
  });
  const r = await run(w);
  // only the request send time (300) is a correlated bound, not the polls answered for "other"
  assert.equal(r.navs[0].terminal.earliestMs, 300);
});

test("completion: a driver that cannot confirm the terminal echo records no earliestMs", async () => {
  const w = world({ finishAt: 2000, noProtocolBound: true });
  const r = await run(w);
  assert.equal(r.navs[0].terminal.phase, "complete");
  assert.equal("earliestMs" in r.navs[0].terminal, false);
});

test("completion: a terminal reply with no jobId or another jobId (default arm, not strict) never sets earliestMs", async () => {
  for (const bad of [undefined, null, "other"]) {
    const w = world({
      finishAt: 2000,
      replyFor: (_m, handled) => ({ ...status(bad, handled >= 2000 ? "complete" : ACTIVE) }),
    });
    const r = await run(w);
    assert.equal(r.navs[0].terminal.phase, "complete", String(bad)); // legacy observation kept
    assert.equal("earliestMs" in r.navs[0].terminal, false, String(bad));
  }
});

test("completion: only the product's active phases tighten the bound; an arbitrary phase string does not", async () => {
  const run1 = async (phase) => {
    const w = world({
      finishAt: 3000,
      replyFor: (m, handled) => status(m.jobId, handled >= 3000 ? "complete" : phase),
    });
    return (await run(w)).navs[0].terminal.earliestMs;
  };
  assert.equal(await run1("weird"), 300); // request send time only
  assert.equal(await run1("running"), 300);
  for (const p of ["downloading", "extracting", "indexing"]) assert.ok((await run1(p)) > 300, p);
});

test("completion: no terminal status leaves terminal null and no bound", async () => {
  const w = world({ finishAt: Number.POSITIVE_INFINITY });
  const r = await runSession({
    plan: { ...PARAMS, navigations: 1, offsetsS: [0], terminalTimeoutMs: 1500 },
    identities: sessionIdentities(1),
    driver: w.driver,
    sample: w.sample,
    clock: w.clock,
    tracker: w.tracker,
  });
  assert.equal(r.navs[0].terminal, null);
});

test("jobProtocol: pollTerminal result shape is unchanged and the bound is consumed once", async () => {
  let t = 0;
  const replies = [status("j", "indexing"), status("j", "complete")];
  const p = jobProtocol(async () => replies.shift(), {
    sleep: async (ms) => {
      t += ms;
    },
    now: () => t,
  });
  assert.deepEqual(await p.pollTerminal("j", 5000), { phase: "complete" });
  assert.equal(p.takeNonterminalSentAt("j"), 0);
  assert.equal(p.takeNonterminalSentAt("j"), null);
});
