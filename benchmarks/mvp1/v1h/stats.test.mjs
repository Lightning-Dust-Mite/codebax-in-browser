import assert from "node:assert/strict";
import { test } from "node:test";
import { P99_MIN_N, analyzeClicks, isValidMeasurement, nearestRank, p99Report, summarize } from "./stats.mjs";

const seq = (n) => Array.from({ length: n }, (_, i) => i + 1);

test("nearestRank uses rank ceil(p/100 * n), unsorted input, no interpolation", () => {
  const v = [5, 1, 4, 2, 3];
  assert.equal(nearestRank(v, 50), 3);
  assert.equal(nearestRank(v, 95), 5); // ceil(4.75) = 5
  assert.equal(nearestRank(v, 20), 1); // ceil(1.0) = 1
  assert.equal(nearestRank(v, 21), 2);
  assert.deepEqual(v, [5, 1, 4, 2, 3], "input not mutated");
});

test("nearestRank: P95 of 10 samples is the max, of 100 samples the 95th value", () => {
  assert.equal(nearestRank(seq(10), 95), 10);
  assert.equal(nearestRank(seq(100), 95), 95);
  assert.equal(nearestRank(seq(200), 95), 190);
});

test("nearestRank edge cases", () => {
  assert.equal(nearestRank([], 95), null);
  assert.equal(nearestRank([7], 1), 7);
  assert.throws(() => nearestRank([1], 0), RangeError);
  assert.throws(() => nearestRank([1], 101), RangeError);
  assert.throws(() => nearestRank([1, Number.NaN], 50), TypeError);
  assert.throws(() => nearestRank([1, "2"], 50), TypeError);
});

test("P99 is withheld below n=200 and labelled when reported", () => {
  const few = p99Report(seq(P99_MIN_N - 1));
  assert.equal(few.reported, false);
  assert.equal(few.value, null);
  assert.match(few.reason, /n=199 < 200/);
  const enough = p99Report(seq(P99_MIN_N));
  assert.equal(enough.reported, true);
  assert.equal(enough.value, 198); // ceil(0.99 * 200) = 198
  assert.equal(enough.label, "P99 nearest-rank, n=200");
});

test("summarize counts strictly over the threshold and judges P95 AND max", () => {
  const ok = summarize([...Array(19).fill(50), 100]);
  assert.equal(ok.over_threshold, 0, "exactly 100 ms is not over 100 ms");
  assert.equal(ok.max, 100);
  assert.equal(ok.meets_p95_and_max, true);
  const tail = summarize([...Array(99).fill(40), 101]);
  assert.equal(tail.p95, 40);
  assert.equal(tail.max, 101);
  assert.equal(tail.over_threshold, 1);
  assert.equal(tail.meets_p95_and_max, false, "P95 alone passing is not enough: max decides");
});

test("summarize of nothing is explicit, not zero", () => {
  const s = summarize([]);
  assert.equal(s.n, 0);
  assert.equal(s.p95, null);
  assert.equal(s.meets_p95_and_max, null);
  assert.equal(s.p99.reported, false);
});

test("isValidMeasurement requires an answered, correct, timed click", () => {
  assert.equal(isValidMeasurement({ outcome: "ANSWERED", correct: true, ms: 30 }), true);
  assert.equal(isValidMeasurement({ outcome: "ANSWERED", correct: false, ms: 30 }), false);
  assert.equal(isValidMeasurement({ outcome: "REFUSED", correct: false, ms: 30 }), false);
  assert.equal(isValidMeasurement({ error: "no result" }), false);
});

test("analyzeClicks groups by case, first click and sw wake; invalid clicks are counted, not timed", () => {
  const mk = (o) => ({ outcome: "ANSWERED", correct: true, case: "hard_nav", file_id: "f1", lang: "python", sw_woke: false, first_click_after_navigation: false, ms: 32, intent_ms: 3, lookup_start_ms: 4, lookup_ms: 1, scroll_ms: 2, input_delay_ms: 1, ...o });
  const clicks = [mk({ first_click_after_navigation: true, ms: 150, sw_woke: true }), mk({}), mk({ case: "soft_nav", ms: 40 }), mk({ outcome: "MISS", correct: false }), { error: "no result" }];
  const a = analyzeClicks(clicks);
  assert.equal(a.total_clicks, 5);
  assert.equal(a.valid, 3);
  assert.equal(a.not_valid, 2);
  assert.deepEqual(a.not_valid_breakdown, { "MISS:wrong-line": 1, "error:no result": 1 });
  assert.equal(a.overall.max, 150);
  assert.equal(a.overall.p99.reported, false);
  assert.equal(a.by_case.soft_nav.n, 1);
  assert.equal(a.by_first_click_after_navigation.true.max, 150);
  assert.equal(a.by_first_click_after_navigation.false.n, 2);
  assert.equal(a.by_sw_woke.true.n, 1);
  assert.equal(a.decomposition_first_click.ms.max, 150);
  assert.equal(a.decomposition_other_clicks.intent_ms.n, 2);
});
