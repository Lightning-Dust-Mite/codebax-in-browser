import test from "node:test";
import assert from "node:assert/strict";
import { cpCol, u16Col, tokenColumns, candidates } from "./pos.mjs";

test("astral characters take two UTF-16 units", () => {
  const line = 'const s = "😀" + renamed(3);';
  const cp = line.indexOf("renamed") - 0; // JS index is UTF-16
  const cpExpected = [...line.slice(0, cp)].length;
  assert.equal(cpCol(line, cp), cpExpected);
  assert.equal(cpExpected, cp - 1);
  assert.equal(u16Col(line, cpExpected), cp);
});

test("BMP text is unchanged", () => {
  assert.equal(cpCol("名前 = größe", 5), 5);
  assert.equal(u16Col("名前 = größe", 5), 5);
});

test("tokenColumns is Unicode aware and returns code-point columns", () => {
  assert.deepEqual(tokenColumns("größe = größer + größe", "größe"), [0, 17]);
  assert.deepEqual(tokenColumns('f("😀", f)', "f"), [0, 7]); // code points, not UTF-16 units
  assert.deepEqual(tokenColumns("a$b a", "a"), [4]);
});

test("candidates dedupes but keeps distinct locations", () => {
  assert.equal(candidates([]), null);
  assert.equal(candidates(["a:1:0", "a:1:0"]), "a:1:0");
  assert.deepEqual(candidates(["a:1:0", "b:2:0", "a:1:0"]), ["a:1:0", "b:2:0"]);
});
