// Judging the Find Usages Alt-click journey (CIB-31) on a REAL observed harness report (fixtures/alt-click-usages-observed.json), plus
// negative controls applied to that observation: each deliberately broken variant must FAIL. No browser.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ALT_USAGES_ID, CHECKS, DISPLAYED_ROW_URL, judgeAltClickUsages } from "./altClickUsages.mjs";

const load = () =>
  JSON.parse(
    fs.readFileSync(fileURLToPath(new URL("./fixtures/alt-click-usages-observed.json", import.meta.url)), "utf8"),
  );
const patch = (id, fn) => {
  const r = load();
  const a = r.assertions.find((x) => x.id === id);
  fn(a);
  return judgeAltClickUsages(r);
};

test("the real observed run passes every Alt-click usages check", () => {
  const v = judgeAltClickUsages(load());
  assert.equal(v.id, ALT_USAGES_ID);
  assert.deepEqual(v.reasons, []);
  assert.equal(v.status, "PASS");
  assert.equal(CHECKS.length, 8);
});

test("a missing report or a missing observation is NOT_RUN, never PASS", () => {
  assert.equal(judgeAltClickUsages(null).status, "NOT_RUN");
  const r = load();
  r.assertions = r.assertions.filter((a) => a.id !== "usages-panel-shows-rows-for-displayed-commit");
  assert.equal(judgeAltClickUsages(r).status, "NOT_RUN");
});

test("a panel with no rows, or still loading, FAILS", () => {
  assert.equal(patch("usages-panel-shows-rows-for-displayed-commit", (a) => (a.detail.panelRows = 0)).status, "FAIL");
  assert.equal(
    patch("usages-panel-shows-rows-for-displayed-commit", (a) => (a.detail.panelState = "loading")).status,
    "FAIL",
  );
});

test("an Alt-click the extension did not claim FAILS", () => {
  assert.equal(patch("alt-click-claimed-in-code-lines", (a) => (a.detail.altEntry.prevented = false)).status, "FAIL");
});

test("a navigation to another commit FAILS even when the harness said PASS", () => {
  const other = DISPLAYED_ROW_URL.replace("1234567890abcdef", "fedcba0987654321");
  assert.equal(patch("row-click-never-navigates-to-wrong-commit", (a) => a.detail.exact.push(other)).status, "FAIL");
  assert.equal(patch("click-never-navigates-to-wrong-commit", (a) => a.detail.wrong.push(other)).status, "FAIL");
  assert.equal(
    patch("row-click-navigates-exactly-once-to-displayed-commit", (a) => (a.detail.exact = [])).status,
    "FAIL",
  );
});

test("a harness FAIL result or a published page global FAILS", () => {
  assert.equal(patch("no-handle-published-on-the-page", (a) => (a.result = "FAIL")).status, "FAIL");
  assert.equal(patch("no-handle-published-on-the-page", (a) => (a.detail.published = ["x"])).status, "FAIL");
  assert.equal(patch("usages-panel-closed-to-the-page-world", (a) => (a.detail.pageView.usages = true)).status, "FAIL");
});
