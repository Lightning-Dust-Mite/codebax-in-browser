import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { audit, isLinted, loadRepo } from "./coverage.mjs";

const INCLUDES = ["apps/**", "tools/bench/**", "!**/dist", "!**/node_modules"];
const ENTRIES = [
  { path: "tests/fixtures/", kind: "permanent", reason: "fixtures" },
  { path: "benchmarks/old.mjs", kind: "permanent", reason: "archived" },
];

test("isLinted honours include prefixes and negated segments", () => {
  assert.equal(isLinted("apps/x/a.ts", INCLUDES), true);
  assert.equal(isLinted("apps/x/dist/a.js", INCLUDES), false);
  assert.equal(isLinted("tools/other/a.mjs", INCLUDES), false);
});

test("isLinted rejects pattern forms it does not understand", () => {
  assert.throws(() => isLinted("a.ts", ["apps/*/src"]), /unsupported biome include pattern/);
});

test("negative control: unsupported pattern forms throw (negated dir/**, positive **/name, other globs)", () => {
  assert.throws(() => isLinted("a/b.ts", ["!a/**"]), /unsupported biome include pattern/);
  assert.throws(() => isLinted("a/b.ts", ["**/b.ts"]), /unsupported biome include pattern/);
  assert.throws(() => isLinted("a/b.ts", ["a/*.ts"]), /unsupported biome include pattern/);
});

test("a linted or listed file passes", () => {
  const r = audit(["apps/x/a.ts", "tests/fixtures/a.ts", "benchmarks/old.mjs"], INCLUDES, ENTRIES);
  assert.deepEqual(r, { unclassified: [], linted_and_excluded: [], stale: [] });
});

test("negative control: an unlinted unlisted file is reported", () => {
  const r = audit(["tools/new/run.mjs", "benchmarks/old.mjs", "tests/fixtures/a.ts"], INCLUDES, ENTRIES);
  assert.deepEqual(r.unclassified, ["tools/new/run.mjs"]);
});

test("negative control: an entry matching no file is stale", () => {
  const r = audit(["apps/x/a.ts"], INCLUDES, ENTRIES);
  assert.deepEqual(r.stale, ["tests/fixtures/", "benchmarks/old.mjs"]);
});

test("negative control: a file both linted and excluded is reported", () => {
  const r = audit(["apps/x/a.ts"], INCLUDES, [{ path: "apps/", kind: "gap", reason: "x" }]);
  assert.deepEqual(r.linted_and_excluded, ["apps/x/a.ts"]);
});

test("non-source files are ignored", () => {
  const r = audit(["tools/new/data.json", "README.md"], INCLUDES, []);
  assert.deepEqual(r.unclassified, []);
});

test("negative control: a JS/TS file in a new top-level directory is reported", () => {
  const r = audit(["scripts/x.js", "packages/a/b.ts", "root.mjs"], INCLUDES, ENTRIES);
  assert.deepEqual(r.unclassified, ["scripts/x.js", "packages/a/b.ts", "root.mjs"]);
});

test("every committed exclusion has a kind and a reason", () => {
  const { entries } = loadRepo(fileURLToPath(new URL("../..", import.meta.url)));
  for (const e of entries) {
    assert.match(e.kind, /^(permanent|gap)$/, e.path);
    assert.ok(e.reason.length > 30, e.path);
    if (e.kind === "gap") assert.match(e.ticket ?? "", /^CIB-\d+$/, e.path);
  }
});

test("the repository: every unlinted JS/TS file is in the exclusion manifest and no entry is stale", () => {
  const { files, includes, entries } = loadRepo(fileURLToPath(new URL("../..", import.meta.url)));
  assert.deepEqual(audit(files, includes, entries), { unclassified: [], linted_and_excluded: [], stale: [] });
});
