import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptResult, NavStack, orderUsages, segmentLine, symbolAt } from "./logic.mjs";

const REV = "6b41670516ed8e8b738612f60491995470aa63b3";

test("a result for another revision is refused with a visible message", () => {
  const r = acceptResult(REV, { revision: "f".repeat(40), path: "src/index.ts" });
  assert.equal(r.ok, false);
  assert.match(r.message, /Refused: result is for revision ffffffffffff, this view shows 6b41670516ed/);
});

test("a result without a revision, or a view without a pin, is refused", () => {
  assert.equal(acceptResult(REV, {}).ok, false);
  assert.equal(acceptResult(REV, null).ok, false);
  assert.equal(acceptResult("", { revision: REV }).ok, false);
});

test("a result for the displayed revision is accepted", () => {
  assert.deepEqual(acceptResult(REV, { revision: REV }), { ok: true });
});

test("symbolAt finds the token covering a column and nothing between tokens", () => {
  const segs = segmentLine("export default function mitt() {", [7, 14, 24, 28]);
  assert.deepEqual(
    segs.map((s) => s.text),
    ["export ", "default", " function ", "mitt", "() {"],
  );
  assert.equal(symbolAt(segs, 24)?.text, "mitt");
  assert.equal(symbolAt(segs, 27)?.text, "mitt");
  assert.equal(symbolAt(segs, 28), null);
  assert.equal(symbolAt(segs, 3), null);
});

test("segmentLine skips overlapping or empty ranges and clips to the line", () => {
  const segs = segmentLine("abc", [0, 2, 1, 3, 2, 2, 2, 9]);
  assert.deepEqual(
    segs.map((s) => s.text),
    ["ab", "c"],
  );
});

test("usages are ordered current file first, then path, line, column, without duplicates", () => {
  const paths = ["src/a.ts", "test/b.ts", "test/a.ts"];
  // rows: [pathIndex, line, start, end]
  const rows = Uint32Array.of(2, 9, 0, 3, 1, 5, 2, 6, 0, 1, 2, 3, 2, 3, 4, 7, 2, 3, 4, 7, 2, 3, 0, 2);
  const out = orderUsages(rows, paths, "test/b.ts").map((u) => `${u.path}:${u.line}:${u.start}`);
  assert.deepEqual(out, ["test/b.ts:5:2", "src/a.ts:1:2", "test/a.ts:3:0", "test/a.ts:3:4", "test/a.ts:9:0"]);
});

test("Back restores the original file, scroll offset and tapped token, most recent first", () => {
  const nav = new NavStack();
  nav.push({ file: "test/a.ts", scrollTop: 840, line: 12, start: 4 });
  nav.push({ file: "src/index.ts", scrollTop: 120, line: 30, start: 2 });
  assert.equal(nav.depth, 2);
  assert.deepEqual(nav.pop(), { file: "src/index.ts", scrollTop: 120, line: 30, start: 2 });
  assert.deepEqual(nav.pop(), { file: "test/a.ts", scrollTop: 840, line: 12, start: 4 });
  assert.equal(nav.pop(), null);
});
