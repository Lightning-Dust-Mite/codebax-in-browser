import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { diffTrees, hashTree, safeOutDir } from "./repro-build.mjs";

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

test("safeOutDir accepts only a path strictly inside apps/<name>/.output/", () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "cib-root-")));
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), "cib-outside-")));
  try {
    mkdirSync(path.join(root, "apps/extension/.output"), { recursive: true });
    const ok = path.join(root, "apps/extension/.output/chrome-mv3");
    assert.equal(safeOutDir(root, "apps/extension/.output/chrome-mv3"), ok);
    assert.equal(safeOutDir(root, ok), ok);
    for (const bad of [
      ".",
      "..",
      "",
      "/",
      root,
      outside,
      "apps",
      "apps/extension",
      "apps/extension/.output",
      "apps/extension/.output/",
      "apps/extension/.output/..",
      "apps/extension/.output/../..",
      "apps/extension/src",
      "apps/.output/x",
      "apps/extension/.output/../src/x",
      undefined,
    ])
      assert.throws(() => safeOutDir(root, bad), undefined, `must refuse ${String(bad)}`);
    // Symlink escapes: the leaf, and an intermediate directory, point outside the repository.
    symlinkSync(outside, path.join(root, "apps/extension/.output/leak"));
    assert.throws(() => safeOutDir(root, "apps/extension/.output/leak/x"), /outside/);
    assert.throws(() => safeOutDir(root, "apps/extension/.output/leak"), /outside/);
    symlinkSync(path.join(outside, "missing"), path.join(root, "apps/extension/.output/dangling"));
    assert.throws(() => safeOutDir(root, "apps/extension/.output/dangling"), /dangling/);
    assert.throws(() => safeOutDir(root, "apps/extension/.output/dangling/x"), /dangling/);
    assert.throws(() => safeOutDir(root, "apps/extension/.output/a\0b"), /NUL/);
    rmSync(path.join(root, "apps/extension/.output"), { recursive: true });
    symlinkSync(outside, path.join(root, "apps/extension/.output"));
    assert.throws(() => safeOutDir(root, "apps/extension/.output/chrome-mv3"), /outside/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("the CLI validates --dir before anything else; --dry-run never builds or deletes", () => {
  const script = path.join(import.meta.dirname, "repro-build.mjs");
  const run = (...args) => spawnSync(process.execPath, [script, "--dry-run", ...args], { encoding: "utf8" });
  for (const dir of [".", "..", "/"]) {
    const r = run("--dir", dir);
    assert.equal(r.status, 2, `--dir ${dir}`);
    assert.match(r.stderr, /--dir/);
  }
  assert.equal(run("--dir").status, 2, "--dir without a value");
  assert.equal(run().status, 0, "the default directory is accepted");
  assert.equal(run("--dir", "apps/extension/.output/other").status, 0);
});
