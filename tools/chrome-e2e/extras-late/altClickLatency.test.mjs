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
