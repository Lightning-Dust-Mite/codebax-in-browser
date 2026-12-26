// node --test tools/chrome-e2e/signalOutcome.test.mjs: deterministic completion proofs for the CIB-42 signal-test flow.
// A child that never answers a signal must end the test in a bounded, classified way (a timeout plus one SIGKILL), never in a wait
// without end: an earlier unbounded version of this test left a runner and its child sleeping for days. Pure fakes only: mocked process
// events and injected timers; no real process, signal, file, clock or Chrome.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { raceWithTimeout, trackChild, withBoundedChild } from "./readyMarker.mjs";

// Every test runs on fakes and needs no real wait. A per-test timeout turns a broken bound (a timer that never settles the race) into a
// failure within seconds instead of a test that waits until the runner or the CI job is killed.
const TEST_TIMEOUT_MS = 5000;

/** A fake child: records every kill() signal and emits exit/error only when the test says so. */
const fakeChild = ({ killThrows = false } = {}) => {
  const child = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = [];
  child.kill = (signal) => {
    child.killed.push(signal);
    if (killThrows) throw new Error("ESRCH");
    return true;
  };
  return child;
};
/** Injected timers that never fire on their own: the test fires them, so no real time passes. */
const fakeTimers = () => {
  const t = { handles: [], cleared: [] };
  t.setTimeout = (fn, ms) => {
    const h = { fn, ms, unref() {} };
    t.handles.push(h);
    return h;
  };
  t.clearTimeout = (h) => t.cleared.push(h);
  return t;
};
const settled = (promise) => {
  let done = false;
  promise.then(() => {
    done = true;
  });
  return () => done;
};

/** The signal flow of recoveryKill.test.mjs on fakes: signal the child, wait for its exit within a bound, classify the outcome. */
const signalFlow = async (child, signal, expectedCode, timers) => {
  const tracked = trackChild(child);
  const outcome = await withBoundedChild(child, tracked, async () => {
    child.kill(signal);
    const raced = await raceWithTimeout(tracked.exited, 10_000, timers);
    if (raced.timedOut) return { class: "timeout" };
    if (raced.value.error !== undefined) return { class: "spawn-error" };
    return { class: raced.value.code === expectedCode ? "expected-exit" : "unexpected-exit", code: raced.value.code };
  });
  return { outcome, tracked };
};

test("a signal answered with the expected exit code is classified as expected, the timer is cleared and nothing is killed", {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  for (const [signal, code] of [
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ]) {
    const child = fakeChild();
    const timers = fakeTimers();
    const flow = signalFlow(child, signal, code, timers);
    child.emit("exit", code, null);
    const { outcome, tracked } = await flow;
    assert.deepEqual(outcome, { class: "expected-exit", code });
    assert.deepEqual(
      child.killed,
      [signal],
      "only the signal under test was sent; the guard did not SIGKILL a terminated child",
    );
    assert.deepEqual(tracked.state(), { code, signal: null });
    assert.equal(timers.cleared.length, 1);
    assert.equal(timers.handles.length, 1);
  }
});

test("a child that never answers the signal ends in a timeout, then exactly one SIGKILL, and never waits without end", {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  const child = fakeChild();
  const timers = fakeTimers();
  const flow = signalFlow(child, "SIGTERM", 143, timers);
  await Promise.resolve();
  assert.equal(timers.handles.length, 1, "exactly one bounded wait was armed");
  assert.equal(timers.handles[0].ms, 10_000);
  timers.handles[0].fn();
  const { outcome, tracked } = await flow;
  assert.deepEqual(outcome, { class: "timeout" });
  assert.equal(tracked.state(), null, "the child never produced an exit event");
  assert.deepEqual(child.killed, ["SIGTERM", "SIGKILL"], "the signal under test, then one guard SIGKILL, nothing else");
  assert.equal(timers.cleared.length, 1, "the timer was cleared when the race was decided");
});

test("a timed-out wait and a later exit event do not change the recorded outcome or the kill count", {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  const child = fakeChild();
  const timers = fakeTimers();
  const flow = signalFlow(child, "SIGINT", 130, timers);
  await Promise.resolve();
  timers.handles[0].fn();
  const { outcome, tracked } = await flow;
  child.emit("exit", null, "SIGKILL");
  child.emit("error", new Error("late EPERM"));
  child.emit("exit", 130, null);
  assert.deepEqual(outcome, { class: "timeout" });
  assert.deepEqual(
    tracked.state(),
    { code: null, signal: "SIGKILL" },
    "the first terminal event wins and is never replaced",
  );
  assert.deepEqual(child.killed, ["SIGINT", "SIGKILL"]);
});

test("a terminal state is first-event-wins in both orders: an error after an exit and an exit after an error replace nothing", {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  const afterExit = fakeChild();
  const t1 = trackChild(afterExit);
  afterExit.emit("exit", 143, null);
  afterExit.emit("error", new Error("late"));
  assert.deepEqual(t1.state(), { code: 143, signal: null });
  assert.deepEqual(await t1.exited, { code: 143, signal: null });

  const afterError = fakeChild();
  const t2 = trackChild(afterError);
  afterError.emit("error", new Error("spawn EACCES"));
  afterError.emit("exit", 1, null);
  assert.deepEqual(t2.state(), { error: "spawn EACCES" });
  assert.deepEqual(await t2.exited, { error: "spawn EACCES" });
});

test("an exit with the wrong code is classified as unexpected, not as success and not as a timeout", {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  for (const code of [99, 1, 0, 129]) {
    const child = fakeChild();
    const flow = signalFlow(child, "SIGTERM", 143, fakeTimers());
    child.emit("exit", code, null);
    const { outcome } = await flow;
    assert.deepEqual(outcome, { class: "unexpected-exit", code }, `code ${code}`);
  }
});

test("a child that exited before the signal is already terminal: the wait ends at once and no guard kill is sent", {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  const child = fakeChild();
  const tracked = trackChild(child);
  child.emit("exit", 99, null);
  const isDone = settled(tracked.exited);
  await tracked.exited;
  assert.equal(isDone(), true);
  const raced = await raceWithTimeout(tracked.exited, 10_000, fakeTimers());
  assert.deepEqual(raced, { timedOut: false, value: { code: 99, signal: null } });
  const outcome = await withBoundedChild(child, tracked, async () => "body ran");
  assert.equal(outcome, "body ran");
  assert.deepEqual(child.killed, [], "a terminated child is never signalled by the guard");
});

test("a spawn failure is terminal and classified apart from an exit, with no guard kill", {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  const child = fakeChild();
  const flow = signalFlow(child, "SIGTERM", 143, fakeTimers());
  child.emit("error", new Error("spawn EACCES"));
  const { outcome, tracked } = await flow;
  assert.deepEqual(outcome, { class: "spawn-error" });
  assert.deepEqual(tracked.state(), { error: "spawn EACCES" });
  assert.deepEqual(child.killed, ["SIGTERM"], "the guard sends nothing once the child is terminal");
});

test("cleanup of the still-running child happens after a failing body and the body's failure is the one reported", {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  const child = fakeChild();
  const tracked = trackChild(child);
  await assert.rejects(
    withBoundedChild(child, tracked, async () => {
      assert.equal(child.killed.length, 0, "the guard has not run before the body ends");
      throw new Error("assertion: the temp dir is still there");
    }),
    /the temp dir is still there/,
  );
  assert.deepEqual(child.killed, ["SIGKILL"]);
});

test("a guard kill that throws neither hides a timeout outcome nor raises by itself", {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  const child = fakeChild({ killThrows: true });
  const timers = fakeTimers();
  const tracked = trackChild(child);
  const flow = withBoundedChild(child, tracked, async () => {
    const raced = await raceWithTimeout(tracked.exited, 10_000, timers);
    return raced.timedOut ? "timeout" : "exited";
  });
  await Promise.resolve();
  timers.handles[0].fn();
  assert.equal(await flow, "timeout");
  assert.deepEqual(child.killed, ["SIGKILL"], "the guard still tried exactly once");
});

test("the wait is bounded by the injected timer only: nothing in the flow reads wall time or sets an unbounded interval", {
  timeout: TEST_TIMEOUT_MS,
}, async () => {
  const child = fakeChild();
  const timers = fakeTimers();
  const flow = signalFlow(child, "SIGTERM", 143, timers);
  await Promise.resolve();
  assert.deepEqual(
    timers.handles.map((h) => h.ms),
    [10_000],
  );
  timers.handles[0].fn();
  await flow;
  assert.equal(timers.handles.length, 1, "no further timer was armed after the timeout");
});
