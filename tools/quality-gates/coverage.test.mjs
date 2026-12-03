import assert from "node:assert/strict";
import test from "node:test";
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

test("non-source files and files outside the roots are ignored", () => {
  const r = audit(["tools/new/data.json", "README.md", "scripts/x.js"], INCLUDES, []);
  assert.deepEqual(r.unclassified, []);
});

test("every committed exclusion has a kind and a reason", () => {
  const { entries } = loadRepo(new URL("../..", import.meta.url).pathname);
  for (const e of entries) {
    assert.match(e.kind, /^(permanent|gap)$/, e.path);
    assert.ok(e.reason.length > 10, e.path);
  }
});

test("the repository: every unlinted JS/TS file is in the exclusion manifest and no entry is stale", () => {
  const { files, includes, entries } = loadRepo(new URL("../..", import.meta.url).pathname);
  assert.deepEqual(audit(files, includes, entries), { unclassified: [], linted_and_excluded: [], stale: [] });
});
