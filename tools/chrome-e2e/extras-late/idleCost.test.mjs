import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeIdle, MAX_IDLE_SCRIPT_MS } from "./idleCost.mjs";

const snap = (script, task, heap, listeners = 5) => ({
  ScriptDuration: script,
  TaskDuration: task,
  JSHeapUsedSize: heap,
  JSEventListeners: listeners,
});

test("judgeIdle: quiet idle passes and reports the deltas", () => {
  const v = judgeIdle({ before: snap(1, 2, 1000), after: snap(1.01, 2.02, 1500), networkDuringIdle: 0 });
  assert.equal(v.ok, true);
  assert.ok(Math.abs(v.scriptMs - 10) < 1e-6);
  assert.equal(v.heapDeltaBytes, 500);
});

test("judgeIdle: a request or too much script during idle fails", () => {
  assert.equal(judgeIdle({ before: snap(0, 0, 0), after: snap(0, 0, 0), networkDuringIdle: 1 }).ok, false);
  const busy = judgeIdle({
    before: snap(0, 0, 0),
    after: snap((MAX_IDLE_SCRIPT_MS + 1) / 1000, 0, 0),
    networkDuringIdle: 0,
  });
  assert.equal(busy.ok, false);
  assert.match(busy.problems[0], /script/);
});

test("judgeIdle: a missing metric is not a pass", () => {
  assert.equal(judgeIdle({ before: {}, after: {}, networkDuringIdle: 0 }).ok, false);
});

test("judgeIdle: a tab with no event listeners means the chunk did not execute, not a quiet pass", () => {
  const v = judgeIdle({ before: snap(0, 0, 0, 0), after: snap(0, 0, 0, 0), networkDuringIdle: 0 });
  assert.equal(v.ok, false);
  assert.match(v.problems.join("|"), /no event listeners/);
});
