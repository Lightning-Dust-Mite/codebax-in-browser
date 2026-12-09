import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { diffTrees, hashTree } from "./repro-build.mjs";

function tree(files) {
  const d = mkdtempSync(path.join(tmpdir(), "cib-hash-"));
  for (const [f, c] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    writeFileSync(path.join(d, f), c);
  }
  return d;
}

test("identical trees compare equal; any content, extra or missing file is reported", () => {
  const dirs = [
    tree({ "a.js": "1", "sub/b.js": "2" }),
    tree({ "a.js": "1", "sub/b.js": "2" }),
    tree({ "a.js": "1", "sub/b.js": "X" }),
    tree({ "a.js": "1" }),
    tree({ "a.js": "1", "sub/b.js": "2", "c.js": "3" }),
  ];
  try {
    const [t, same, changed, missing, extra] = dirs.map(hashTree);
    assert.deepEqual(Object.keys(t), ["a.js", "sub/b.js"]);
    assert.deepEqual(diffTrees(t, same), []);
    assert.deepEqual(diffTrees(t, changed), ["differs: sub/b.js"]);
    assert.deepEqual(diffTrees(t, missing), ["only in first build: sub/b.js"]);
    assert.deepEqual(diffTrees(t, extra), ["only in second build: c.js"]);
  } finally {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  }
});

test("two empty builds are not a pass", () => {
  assert.deepEqual(diffTrees({}, {}), ["both builds produced no files"]);
});
