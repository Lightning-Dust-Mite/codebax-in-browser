import assert from "node:assert/strict";
import { test } from "node:test";
import { finalDetail, judgeControls, judgeFailClosed } from "./softNavFailClosed.mjs";

const good = {
  staleBeforeClick: false,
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
    staleBeforeClick: true,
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

test("judgeFailClosed: a chip already present (or unreadable) before the click is not attributed to the click", () => {
  assert.equal(judgeFailClosed({ ...good, staleBeforeClick: true }).ok, false);
  assert.equal(judgeFailClosed({ ...good, staleBeforeClick: null }).ok, false);
  assert.match(judgeFailClosed({ ...good, staleBeforeClick: true }).problems[0], /already present/);
});

test("judgeControls: the counter is only believed after the extension's own send was counted (positive control)", () => {
  const ok = { trustedEntryChange: true, counter: "wrapped", positiveControlMessages: 1 };
  assert.equal(judgeControls(ok).ok, true);
  const zero = judgeControls({ ...ok, positiveControlMessages: 0 });
  assert.equal(zero.ok, false);
  assert.match(zero.unmet[0], /positive control/);
  assert.equal(judgeControls({ ...ok, counter: "not-wrapped" }).ok, false);
  assert.equal(judgeControls({ ...ok, trustedEntryChange: false }).ok, false);
  assert.equal(judgeControls({ trustedEntryChange: false, counter: "x", positiveControlMessages: 0 }).unmet.length, 3);
});

test("finalDetail: never empty on a failure, and a pass without rows or refresh says exactly what is missing", () => {
  const pass = { ok: true, problems: [] };
  assert.match(finalDetail(pass, { rows: 3, refreshOk: true }), /counter proven by a real send/);
  assert.match(finalDetail(pass, { rows: 0, refreshOk: true }), /showed 0 usages row/);
  assert.match(finalDetail(pass, { rows: 3, refreshOk: false }), /Refresh did not reload/);
  assert.notEqual(finalDetail({ ok: false, problems: ["x"] }, { rows: 3, refreshOk: true }), "");
  for (const rows of [0, 5])
    for (const refreshOk of [true, false]) assert.notEqual(finalDetail(pass, { rows, refreshOk }), "");
});
