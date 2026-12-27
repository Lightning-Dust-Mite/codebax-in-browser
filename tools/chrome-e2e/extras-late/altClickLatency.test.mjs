import assert from "node:assert/strict";
import { test } from "node:test";
import { percentile } from "./altClickLatency.mjs";

test("percentile: nearest rank on a sorted copy, null for no samples", () => {
  const v = [5, 1, 4, 2, 3];
  assert.equal(percentile(v, 50), 3);
  assert.equal(percentile(v, 95), 5);
  assert.equal(percentile(v, 0), 1);
  assert.deepEqual(v, [5, 1, 4, 2, 3]);
  assert.equal(percentile([], 95), null);
});

test("percentile: 20 samples, P95 is the 19th", () => {
  const v = Array.from({ length: 20 }, (_, i) => i + 1);
  assert.equal(percentile(v, 95), 19);
});

test("run: a token point that cannot be measured fails the run with an assertion, it is not only a NOT_VERIFIED step", async () => {
  const { run } = await import("./altClickLatency.mjs");
  const assertions = [];
  const steps = [];
  const env = {
    cdp: { send: async () => ({}) },
    pageSession: "page-session",
    sleep: async () => {},
    waitFor: async (_name, check) => check(),
    now: () => 0,
    evalPage: async (expression) => (expression.includes("readyState") ? true : null),
    press: async () => {},
    domPanel: async () => ({ rowIds: [] }),
    assertion: (id, ok, detail) => assertions.push({ id, ok, detail }),
    step: (id, status, detail) => steps.push({ id, status, detail }),
    evidence: { informational: {} },
    pageUrl: "https://fixture.test/blob/main.ts",
    line: 4,
  };
  await run(env);
  assert.deepEqual(
    steps.map((s) => [s.id, s.status]),
    [["alt-click-latency", "NOT_VERIFIED"]],
  );
  const failed = assertions.filter((a) => a.ok === false);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].id, "alt-click-latency-completed");
  assert.match(JSON.stringify(failed[0].detail), /token point could not be measured/);
});
