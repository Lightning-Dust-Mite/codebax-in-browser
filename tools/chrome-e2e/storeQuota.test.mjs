// Unit tests of the pure helpers of the CIB-30 quota run. Run with: node --test tools/chrome-e2e/storeQuota.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertion,
  checkEvictionOrder,
  expectedEvictionOrder,
  integrityProblems,
  isForbiddenPort,
  latencyReport,
  parseArgs,
  percentile,
  removedIds,
  summarize,
} from "./storeQuotaLib.mjs";

test("parseArgs requires --out and refuses anything unknown", () => {
  assert.deepEqual(parseArgs(["--out", "/x/r.json"]), { out: "/x/r.json" });
  assert.throws(() => parseArgs([]), /usage/);
  assert.throws(() => parseArgs(["--out"]), /incomplete/);
  assert.throws(() => parseArgs(["--port", "1"]), /unknown/);
});

test("the campaign's ports are forbidden, others are not", () => {
  for (const p of [9333, 9339, 9340, 3333, 9350, "9333"]) assert.equal(isForbiddenPort(p), true);
  for (const p of [9334, 40000, 0]) assert.equal(isForbiddenPort(p), false);
});

test("percentile is nearest-rank and does not mutate its input", () => {
  const xs = [5, 1, 4, 2, 3];
  assert.equal(percentile(xs, 50), 3);
  assert.equal(percentile(xs, 95), 5);
  assert.equal(percentile(xs, 1), 1);
  assert.deepEqual(xs, [5, 1, 4, 2, 3]);
  assert.throws(() => percentile([], 50), /empty/);
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(hundred, 95), 95);
  assert.equal(percentile(hundred, 99), 99);
});

test("latencyReport states the measurement and never turns the goal into PASS", () => {
  const fast = latencyReport(Array.from({ length: 100 }, () => 0.2));
  assert.equal(fast.status, "MEASURED");
  assert.equal(fast.observedWithinGoal, true);
  assert.equal(fast.goalVerdict, "NOT_VERIFIED");
  const slow = latencyReport([...Array.from({ length: 90 }, () => 0.5), ...Array.from({ length: 10 }, () => 3)]);
  assert.equal(slow.p95Ms, 3);
  assert.equal(slow.observedWithinGoal, false);
  assert.equal(slow.goalVerdict, "NOT_VERIFIED");
  assert.equal(slow.n, 100);
});

test("expectedEvictionOrder is LRU first, ties by id, pinned excluded", () => {
  const entries = [
    { id: "c", lastUsed: 3 },
    { id: "b", lastUsed: 1 },
    { id: "a", lastUsed: 1 },
    { id: "d", lastUsed: 0 },
  ];
  assert.deepEqual(expectedEvictionOrder(entries), ["d", "a", "b", "c"]);
  assert.deepEqual(expectedEvictionOrder(entries, ["d"]), ["a", "b", "c"]);
});

test("checkEvictionOrder accepts an LRU prefix and rejects reordering or a pinned eviction", () => {
  const expected = ["a", "b", "c"];
  assert.equal(checkEvictionOrder(expected, ["a", "b"]).pass, true);
  assert.equal(checkEvictionOrder(expected, []).pass, true);
  assert.equal(checkEvictionOrder(expected, ["b", "a"]).pass, false);
  assert.equal(checkEvictionOrder(expected, ["a", "b", "c", "d"]).pass, false);
  const pinnedHit = checkEvictionOrder(["p", "a"], ["p"], ["p"]);
  assert.equal(pinnedHit.pass, false);
  assert.match(pinnedHit.detail, /pinned/);
});

test("removedIds lists what left the store", () => {
  assert.deepEqual(removedIds(["a", "b", "c"], ["b"]), ["a", "c"]);
  assert.deepEqual(removedIds(["a"], ["a", "z"]), []);
});

test("integrityProblems finds leftover writing records, missing shards and orphans", () => {
  const ok = { manifests: [{ id: "a", state: "complete", shardCount: 2 }], shardCounts: { a: 2 } };
  assert.deepEqual(integrityProblems(ok), []);
  const bad = {
    manifests: [
      { id: "a", state: "complete", shardCount: 2 },
      { id: "w", state: "writing", shardCount: 1 },
    ],
    shardCounts: { a: 1, w: 1, orphan: 3 },
  };
  const problems = integrityProblems(bad);
  assert.equal(problems.length, 3);
  assert.ok(problems.some((p) => p.includes("writing record left: w")));
  assert.ok(problems.some((p) => p.includes("a: 1 shards stored")));
  assert.ok(problems.some((p) => p.includes("orphan shards")));
});

test("summarize: complete needs no scenario error; verdict PASS needs no FAIL assertion", () => {
  const pass = assertion("x", true, "ok");
  const fail = assertion("y", false, "bad");
  assert.deepEqual(summarize({ assertions: [pass], scenarioErrors: [] }), {
    outcome: "complete",
    verdict: "PASS",
    passed: 1,
    failed: 0,
  });
  assert.deepEqual(summarize({ assertions: [pass, fail], scenarioErrors: [] }), {
    outcome: "complete",
    verdict: "FAIL",
    passed: 1,
    failed: 1,
  });
  const inc = summarize({ assertions: [pass], scenarioErrors: [{ scenario: "s", error: "boom" }] });
  assert.equal(inc.outcome, "incomplete");
  assert.equal(inc.verdict, "FAIL");
});
