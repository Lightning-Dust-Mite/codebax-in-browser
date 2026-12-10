import assert from "node:assert/strict";
import { test } from "node:test";
import { createAbortStamps, MAX_ABORT_STAMPS, schedulerProbe } from "./abortStamps.mjs";

const clock = () => {
  let t = 1000;
  return { tick: (ms) => (t += ms), epochNow: () => t };
};

test("an abort of an unrelated controller BEFORE the fire is never stamped", () => {
  const c = clock();
  const s = createAbortStamps(c);
  s.arm();
  s.onAbort({}); // before the fire: not listening
  c.tick(10);
  s.listen();
  assert.deepEqual(s.list(), []);
});

test("after the fire each distinct controller's first abort is stamped in call order", () => {
  const c = clock();
  const s = createAbortStamps(c);
  const a = {};
  const b = {};
  s.arm();
  s.listen();
  c.tick(5);
  s.onAbort(a);
  c.tick(7);
  s.onAbort(b);
  assert.deepEqual(s.list(), [1005, 1012]);
});

test("a repeated abort of an already stamped controller is ignored", () => {
  const c = clock();
  const s = createAbortStamps(c);
  const a = {};
  s.arm();
  s.listen();
  s.onAbort(a);
  c.tick(3);
  s.onAbort(a);
  assert.deepEqual(s.list(), [1000]);
});

test("arm clears the log, forgets controllers and stops listening", () => {
  const c = clock();
  const s = createAbortStamps(c);
  const a = {};
  s.arm();
  s.listen();
  s.onAbort(a);
  s.arm();
  assert.deepEqual(s.list(), []);
  s.onAbort(a); // not listening again until the next fire
  assert.deepEqual(s.list(), []);
  s.listen();
  s.onAbort(a); // the same controller counts again in the new run
  assert.equal(s.list().length, 1);
});

test("the log is bounded and list() is a copy", () => {
  const s = createAbortStamps(clock());
  s.arm();
  s.listen();
  for (let i = 0; i < MAX_ABORT_STAMPS + 5; i++) s.onAbort({});
  assert.equal(s.list().length, MAX_ABORT_STAMPS);
  s.list().push(1);
  assert.equal(s.list().length, MAX_ABORT_STAMPS);
});

test("a missing run with no abort at all gives an empty list", () => {
  const s = createAbortStamps(clock());
  s.arm();
  s.listen();
  assert.deepEqual(s.list(), []);
});

test("schedulerProbe: typeof of the global, postTask and yield; never throws without a scheduler", () => {
  assert.deepEqual(schedulerProbe({}), { scheduler: "undefined", postTask: "undefined", yield: "undefined" });
  assert.deepEqual(schedulerProbe(undefined), { scheduler: "undefined", postTask: "undefined", yield: "undefined" });
  assert.deepEqual(schedulerProbe({ scheduler: { postTask() {} } }), {
    scheduler: "object",
    postTask: "function",
    yield: "undefined",
  });
  assert.deepEqual(schedulerProbe({ scheduler: { postTask() {}, yield() {} } }), {
    scheduler: "object",
    postTask: "function",
    yield: "function",
  });
});
