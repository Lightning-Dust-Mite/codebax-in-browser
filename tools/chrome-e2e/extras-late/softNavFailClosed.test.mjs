import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeFailClosed } from "./softNavFailClosed.mjs";

const good = {
  sameDocument: true,
  definitionNavigations: 0,
  definitionStaleChip: true,
  newWorkerApiRequests: 0,
  shardMessages: 0,
  altRows: 0,
  altStaleChip: true,
  noReloadBeforeRefresh: true,
};

test("judgeFailClosed: no navigation, no worker traffic, stale chip, no rows, no reload is the pass", () => {
  assert.equal(judgeFailClosed(good).ok, true);
});

test("judgeFailClosed: each observation is a must-happen, a deviation is a failure naming it", () => {
  for (const [k, v] of Object.entries({
    sameDocument: false,
    definitionNavigations: 1,
    definitionStaleChip: false,
    newWorkerApiRequests: 1,
    shardMessages: 1,
    altRows: 2,
    altStaleChip: false,
    noReloadBeforeRefresh: false,
  })) {
    const r = judgeFailClosed({ ...good, [k]: v });
    assert.equal(r.ok, false, k);
    assert.equal(r.problems.length, 1, k);
  }
  assert.equal(judgeFailClosed({ ...good, shardMessages: -1 }).ok, false); // an unreadable counter is not zero
});
