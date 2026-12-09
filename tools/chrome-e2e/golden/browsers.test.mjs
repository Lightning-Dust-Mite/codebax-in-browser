import assert from "node:assert/strict";
import test from "node:test";
import { BROWSERS, browserPlan, FIREFOX } from "./browsers.mjs";
import { planFor, SCENARIOS } from "./scenarios.mjs";

test("every registry scenario has a Firefox declaration and none is stale", () => {
  assert.deepEqual(Object.keys(FIREFOX).sort(), SCENARIOS.map((s) => s.id).sort());
});

test("Chromium runs exactly the scenarios judged on G1, with the registry's own flows", () => {
  for (const s of SCENARIOS) {
    const g1 = planFor(s, "g1");
    const p = browserPlan(s, "chromium");
    if (g1?.flows) assert.deepEqual(p, { runnable: true, flows: g1.flows }, s.id);
    else assert.equal(p.runnable, false, s.id);
  }
});

test("a Firefox scenario is runnable only with a pipeline claim and an explicit uncovered part", () => {
  for (const s of SCENARIOS) {
    const p = browserPlan(s, "firefox");
    if (p.runnable) {
      assert.ok(p.pipeline && p.uncovered, s.id);
      assert.equal(planFor(s, "g1")?.gap, undefined, `${s.id}: a G1 gap scenario cannot be Firefox-runnable`);
    } else assert.ok(p.gap.length > 10, s.id);
  }
});

test("unknown browsers and undeclared scenarios are not silently runnable", () => {
  assert.throws(() => browserPlan(SCENARIOS[0], "safari"));
  assert.equal(browserPlan({ id: "GJ-NEW-001", layers: {} }, "firefox").runnable, false);
  assert.deepEqual([...BROWSERS], ["chromium", "firefox"]);
});
