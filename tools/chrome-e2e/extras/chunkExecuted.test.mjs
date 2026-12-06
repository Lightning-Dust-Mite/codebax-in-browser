import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeListeners, run } from "./chunkExecuted.mjs";

test("judgeListeners: the chunk's listeners are present and the bootstrap's intent listener is gone", () => {
  assert.equal(judgeListeners(["click(capture)", "click(capture)", "click(capture)", "keydown(capture)"]).ok, true);
});

test("judgeListeners: a page that still has the bootstrap's pointerover, or lacks the chunk's clicks, is not executed", () => {
  const ok = ["click(capture)", "click(capture)", "click(capture)", "keydown(capture)"];
  assert.equal(judgeListeners([...ok, "pointerover(capture)"]).ok, false);
  assert.equal(judgeListeners(["keydown(capture)", "pointerover(capture)"]).ok, false);
  assert.equal(judgeListeners(["click(capture)", "keydown(capture)"]).ok, false);
  assert.equal(judgeListeners([...ok, "keydown(capture)"]).ok, false);
  assert.equal(judgeListeners([]).ok, false);
});

const recorder = () => {
  const out = { assertions: [], steps: [] };
  return {
    out,
    assertion: (id, ok, detail) => out.assertions.push({ id, ok, detail }),
    step: (id, status, detail) => out.steps.push({ id, status, detail }),
    evidence: { informational: {} },
  };
};

test("run: a missing isolated world is a FAILED assertion plus a NOT_VERIFIED step, never a silent pass", async () => {
  const r = recorder();
  await run({ ...r, isolated: null, cdp: {}, pageSession: "s" });
  assert.deepEqual(
    r.out.assertions.map((a) => [a.id, a.ok]),
    [["chunk-body-executed-in-isolated-world", false]],
  );
  assert.equal(r.out.steps[0].status, "NOT_VERIFIED");
});

test("run: a CDP error while reading the listeners is a FAILED assertion plus a NOT_VERIFIED step", async () => {
  const r = recorder();
  const cdp = {
    send: async () => {
      throw new Error("target closed");
    },
  };
  await run({ ...r, isolated: { id: 7 }, cdp, pageSession: "s" });
  assert.deepEqual(
    r.out.assertions.map((a) => [a.id, a.ok]),
    [["chunk-body-executed-in-isolated-world", false]],
  );
  assert.match(JSON.stringify(r.out.assertions[0].detail), /target closed/);
  assert.equal(r.out.steps[0].status, "NOT_VERIFIED");
});

test("run: the chunk's listeners present is a PASS assertion and step", async () => {
  const r = recorder();
  const cdp = {
    send: async (method) =>
      method === "Runtime.evaluate"
        ? { result: { objectId: "o" } }
        : {
            listeners: [
              { type: "click", useCapture: true },
              { type: "click", useCapture: true },
              { type: "click", useCapture: true },
              { type: "keydown", useCapture: true },
            ],
          },
  };
  await run({ ...r, isolated: { id: 7 }, cdp, pageSession: "s" });
  assert.deepEqual(
    r.out.assertions.map((a) => a.ok),
    [true],
  );
  assert.equal(r.out.steps[0].status, "PASS");
});
