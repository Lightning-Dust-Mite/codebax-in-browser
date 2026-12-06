import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeListeners } from "./chunkExecuted.mjs";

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
