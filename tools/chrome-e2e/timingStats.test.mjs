import assert from "node:assert/strict";
import test from "node:test";
import { percentile, summary } from "./timingStats.mjs";

test("nearest-rank percentile: the P95 of fewer than 20 samples is the maximum", () => {
  const five = [5, 1, 4, 2, 3];
  assert.equal(percentile(five, 0.95), 5);
  assert.equal(percentile(five, 0.5), 3);
  assert.equal(percentile([], 0.95), null);
});

test("nearest-rank percentile of 100 samples picks the 95th value", () => {
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(hundred, 0.95), 95);
  assert.equal(percentile(hundred, 0.5), 50);
});

test("summary reports n, min, median, p95, max and mean, rounded to 0.01", () => {
  assert.deepEqual(summary([]), { n: 0 });
  assert.deepEqual(summary([1, 2, 3, 4]), { n: 4, min: 1, median: 2, p95: 4, max: 4, mean: 2.5 });
});
