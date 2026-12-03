import assert from "node:assert/strict";
import { test } from "node:test";
import { P99_MIN_N, analyzeClicks, isValidMeasurement, nearestRank, p99Report, summarize, summarizeAllClicks } from "./stats.mjs";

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
  assert.equal(isValidMeasurement({ outcome: "ANSWERED", correct: true, pointerdown_to_paint_ms: 30 }), true);
  assert.equal(isValidMeasurement({ outcome: "ANSWERED", correct: false, pointerdown_to_paint_ms: 30 }), false);
  assert.equal(isValidMeasurement({ outcome: "REFUSED", correct: false, pointerdown_to_paint_ms: 30 }), false);
  assert.equal(isValidMeasurement({ error: "no result" }), false);
});

test("P99 is withheld for dependent samples even at n >= 200", () => {
  const r = p99Report(seq(300), false);
  assert.equal(r.reported, false);
  assert.match(r.reason, /dependent/);
  assert.equal(summarize(seq(300), 100, { independent: false }).p99.reported, false);
  assert.equal(summarize(seq(300)).p99.reported, true);
});

const mk = (o = {}) => ({ outcome: "ANSWERED", correct: true, case: "hard_nav", file_id: "f1", token: "t1", lang: "python", sw_woke: false, first_click_after_navigation: false, visibility: "visible", focused: true, pointerdown_to_paint_ms: 32, intent_ms: 3, lookup_start_ms: 4, lookup_ms: 1, scroll_ms: 2, input_delay_ms: 1, ...o });
const coldRows = (n, ms = 40) => Array.from({ length: n }, (_, i) => mk({ first_click_after_navigation: true, file_id: `f${i % 8}`, token: `t${i % 5}`, pointerdown_to_paint_ms: ms }));

test("summarizeAllClicks counts failures as over the threshold, never survivorship", () => {
  const rows = [...Array(19).fill(0).map(() => mk()), { error: "no result" }];
  const s = summarizeAllClicks(rows);
  assert.equal(s.failed, 1);
  assert.equal(s.over_threshold_including_failed, 1);
  assert.equal(s.max, "FAILED");
  assert.equal(s.p95, 32, "nearest-rank P95 of 20 is the 19th value");
  assert.equal(s.observation_only_all_within_threshold, false);
  assert.equal(summarizeAllClicks(Array(5).fill(0).map(() => mk())).observation_only_all_within_threshold, true);
  assert.equal("meets_p95_and_max" in s, false, "all_clicks is observation only, never a pass flag");
});

test("gate: any invalid headline click makes meets false even if valid clicks are fast", () => {
  const a = analyzeClicks([...coldRows(40), { error: "token row never settled" }]);
  assert.equal(a.not_valid, 1);
  assert.equal(a.gate.cold_first_click_after_navigation.meets_p95_and_max, false);
  assert.match(a.gate.blockers[0], /1 headline click/);
  assert.equal(a.all_clicks.observation_only_all_within_threshold, false);
});

test("gate: cold n below the minimum is not decidable (null), at the minimum it decides", () => {
  assert.equal(analyzeClicks(coldRows(39)).gate.cold_first_click_after_navigation.meets_p95_and_max, null);
  assert.equal(analyzeClicks(coldRows(40)).gate.cold_first_click_after_navigation.meets_p95_and_max, true);
  assert.equal(analyzeClicks(coldRows(40, 101)).gate.cold_first_click_after_navigation.meets_p95_and_max, false);
  assert.equal(analyzeClicks(coldRows(5), { minCold: 5, minDistinctPairs: 5 }).gate.cold_first_click_after_navigation.meets_p95_and_max, true);
});

test("gate: a warm repeat does not count as cold, and a slow warm click does not decide the cold gate", () => {
  const a = analyzeClicks([...coldRows(40), mk({ pointerdown_to_paint_ms: 500 })]);
  assert.equal(a.gate.cold_first_click_after_navigation.n, 40);
  assert.equal(a.gate.cold_first_click_after_navigation.meets_p95_and_max, true);
  assert.equal(a.warm_repeats_dependent.max, 500);
  assert.equal(a.warm_repeats_dependent.p99.reported, false);
});

test("gate: hidden or unfocused pages make the gate undecidable; groups report distinct pairs", () => {
  const a = analyzeClicks([...coldRows(40), mk({ visibility: "hidden" })]);
  assert.equal(a.gate.cold_first_click_after_navigation.meets_p95_and_max, null);
  assert.ok(a.gate.blockers.some((b) => /hidden or unfocused/.test(b)));
  assert.ok(a.by_visibility_focus["hidden/focused"]);
  assert.equal(analyzeClicks(coldRows(40)).gate.cold_first_click_after_navigation.distinct_file_token_pairs, 40);
  assert.equal(analyzeClicks(Array(40).fill(0).map(() => mk({ first_click_after_navigation: true }))).gate.cold_first_click_after_navigation.distinct_file_token_pairs, 1);
});

test("aux probe clicks stay out of the headline and out of not_valid", () => {
  const a = analyzeClicks([...coldRows(40), mk({ case: "aux_multi_candidate", outcome: "MISS", correct: true })]);
  assert.equal(a.headline_clicks, 40);
  assert.equal(a.not_valid, 0);
  assert.deepEqual(a.aux_probe_cases_not_headline, { "aux_multi_candidate:MISS": 1 });
  assert.equal(a.gate.cold_first_click_after_navigation.meets_p95_and_max, true);
});

test("variant A cold-after-idle group is gated on clicks where the service worker woke", () => {
  const a = analyzeClicks([...coldRows(40), ...Array.from({ length: 40 }, (_, i) => mk({ sw_woke: true, file_id: `f${i % 8}`, token: `t${i % 5}`, pointerdown_to_paint_ms: 250 }))]);
  assert.equal(a.gate.cold_after_sw_idle_variant_A.n, 40);
  assert.equal(a.gate.cold_after_sw_idle_variant_A.meets_p95_and_max, false);
  assert.equal(analyzeClicks(coldRows(40)).gate.cold_after_sw_idle_variant_A, null);
});

test("gate: cold samples on too few distinct (file,token) pairs are undecidable even at n=50", () => {
  const same = Array.from({ length: 50 }, (_, i) => mk({ first_click_after_navigation: true, file_id: `f${i % 8}`, token: "t0" }));
  const g = analyzeClicks(same).gate.cold_first_click_after_navigation;
  assert.equal(g.n, 50);
  assert.equal(g.distinct_file_token_pairs, 8);
  assert.equal(g.meets_p95_and_max, null);
  assert.ok(g.gate_blockers.some((b) => /distinct \(file,token\) pairs/.test(b)));
  const spread = Array.from({ length: 50 }, (_, i) => mk({ first_click_after_navigation: true, file_id: `f${i % 10}`, token: `t${Math.floor(i / 10)}` }));
  assert.equal(analyzeClicks(spread).gate.cold_first_click_after_navigation.meets_p95_and_max, true);
});

test("gate: fewer valid cold samples than planned is undecidable; lost navigations are failed samples", () => {
  const rows = coldRows(40);
  const g = analyzeClicks(rows, { plannedCold: 50 });
  assert.equal(g.gate.cold_planned, 50);
  assert.equal(g.gate.cold_first_click_after_navigation.meets_p95_and_max, null);
  assert.ok(g.gate.blockers.length === 0 && g.gate.cold_first_click_after_navigation.gate_blockers.some((b) => /40 valid of 50 planned/.test(b)));
  const lost = analyzeClicks([...rows, { case: "hard_nav", file_id: "f1", token: null, first_click_after_navigation: true, error: "navigation failed" }], { plannedCold: 41 });
  assert.equal(lost.gate.cold_attempted, 41);
  assert.equal(lost.gate.cold_first_click_after_navigation.meets_p95_and_max, false);
});

test("isValidMeasurement rejects negative, NaN and infinite timings", () => {
  const base = { outcome: "ANSWERED", correct: true };
  for (const v of [-1, Number.NaN, Number.POSITIVE_INFINITY, "5"]) assert.equal(isValidMeasurement({ ...base, pointerdown_to_paint_ms: v }), false);
  assert.equal(isValidMeasurement({ ...base, pointerdown_to_paint_ms: 0 }), true);
});

test("a MISS/REFUSED click without a timing never crashes the analysis; the gate is still computed and false", () => {
  const rows = [...coldRows(40), { outcome: "MISS", miss: "no-word", case: "hard_nav", file_id: "f1", token: "t1", visibility: "visible", focused: true, first_click_after_navigation: false }, { outcome: "REFUSED", refused: "no-sha-in-url", case: "hard_nav", file_id: "f1", token: "t2", visibility: "visible", focused: true }];
  const a = analyzeClicks(rows);
  assert.equal(a.not_valid, 2);
  assert.equal(a.gate.cold_first_click_after_navigation.meets_p95_and_max, false);
  assert.equal(a.by_visibility_focus["visible/focused"].n, 40, "only timed rows are summarized");
  assert.equal(a.all_clicks.failed, 2);
});
