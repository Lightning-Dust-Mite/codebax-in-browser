import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  ALLOW,
  importProblem,
  inScope,
  loadRepo,
  readRepoFile,
  relativeSpecifiers,
  resolveTarget,
  SKIP_DIRS,
  scan,
  zoneOf,
} from "./tool-boundaries.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

// Seeded violations are in-memory fixtures: no real file is edited, and a fixture can never pass or fail the real tree.
const run = (files, allow = []) => scan(Object.keys(files), (f) => files[f], allow);

test("zones and scope: tools/<name>, extension build scripts; overlay and fixtures are skipped", () => {
  assert.equal(zoneOf("tools/bench/src/a.ts"), "tools/bench");
  assert.equal(zoneOf("apps/extension/scripts/a.ts"), "apps/extension/scripts");
  assert.equal(zoneOf("apps/extension/src/a.ts"), null);
  assert.equal(inScope("tools/bench/src/a.ts"), true);
  assert.equal(inScope("tools/bench/README.md"), false);
  assert.equal(inScope("tools/pyright-browser/overlay/codebaxEngine.ts"), false);
  assert.equal(inScope("tools/foo/fixtures/x.mjs"), true);
  assert.equal(inScope("apps/extension/scripts/overlay/y.ts"), true);
  assert.equal(inScope("tools/quality-gates/tool-boundaries.test.mjs"), false);
  assert.equal(inScope("apps/extension/src/a.ts"), false);
});

test("specifier extraction ignores bare packages and commented-out imports", () => {
  const src = `import a from "./a";\nimport b from "vitest";\n// import c from "../c";\nconst d = await import("../d.js");`;
  assert.deepEqual(relativeSpecifiers(src), ["./a", "../d.js"]);
});

test("resolveTarget normalises and detects repository escape", () => {
  assert.equal(resolveTarget("tools/a/src/x.ts", "../../b/y.mjs"), "tools/b/y.mjs");
  assert.equal(resolveTarget("tools/a/x.ts", "../../../outside"), null);
});

test("rule 1: a tool importing extension code outside the allow-list fails (seeded)", () => {
  const r = run({ "tools/bench/src/x.ts": 'import { a } from "../../../apps/extension/src/route";' });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /tool imports extension code/);
});

test("rule 1: allow-list is per file and per target prefix (seeded)", () => {
  const allow = [{ from: "tools/chrome-e2e/h.ts", to: ["apps/extension/src/analyzer/"] }];
  const ok = run({ "tools/chrome-e2e/h.ts": 'import a from "../../apps/extension/src/analyzer/client";' }, allow);
  assert.deepEqual(ok.problems, []);
  const wrongTarget = run(
    { "tools/chrome-e2e/h.ts": 'import a from "../../apps/extension/src/gates/size-gate";' },
    allow,
  );
  assert.equal(wrongTarget.problems.length, 1);
  const wrongFile = run(
    { "tools/chrome-e2e/other.ts": 'import a from "../../apps/extension/src/analyzer/client";' },
    allow,
  );
  assert.equal(wrongFile.problems.length, 1);
});

test("rule 2: a tool importing another tool's internals fails (seeded)", () => {
  const r = run({ "tools/panel-driver/run.mjs": 'import { x } from "../scorer/internal.mjs";' });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /another tool's internals/);
});

test("rule 3: a tool importing archived benchmark code fails (seeded)", () => {
  const r = run({ "tools/bench/src/x.ts": 'import { x } from "../../../benchmarks/mvp0/run.mjs";' });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /archived benchmark/);
});

test("rule 4: extension build scripts may use src/ and scripts/ only (seeded)", () => {
  const files = {
    "apps/extension/scripts/a.ts": 'import a from "../src/gates/x.ts";\nimport b from "./b.ts";',
    "apps/extension/scripts/bad1.ts": 'import a from "../../../tools/bench/src/proc.ts";',
    "apps/extension/scripts/bad2.ts": 'import a from "../entrypoints/content.ts";',
  };
  const r = run(files);
  assert.equal(r.problems.length, 2);
  assert.ok(r.problems.some((p) => p.startsWith("apps/extension/scripts/bad1.ts")));
  assert.ok(r.problems.some((p) => p.startsWith("apps/extension/scripts/bad2.ts")));
});

test("a violation under a same-named fixtures/ or overlay/ directory is still reported (seeded)", () => {
  const r = run({
    "tools/foo/fixtures/x.mjs": 'import a from "../../../apps/extension/src/route.ts";',
    "apps/extension/scripts/overlay/y.ts": 'import a from "../../../../tools/bench/src/proc.ts";',
  });
  assert.equal(r.problems.length, 2);
});

test("rule 5: imports escaping the repository fail (seeded)", () => {
  const r = run({ "tools/bench/x.ts": 'import a from "../../../elsewhere/a.ts";' });
  assert.match(r.problems[0], /escapes the repository/);
});

test("an unused allow entry is reported", () => {
  const r = run({ "tools/bench/x.ts": 'import a from "./y";' }, [{ from: "tools/gone.ts", to: ["apps/"] }]);
  assert.deepEqual(r.unused, ["tools/gone.ts"]);
});

test("real tree: no violations and no stale allow-list entry", () => {
  const files = loadRepo(ROOT);
  const scanned = files.filter(inScope);
  assert.ok(scanned.length > 50, `expected to scan the tools tree, saw ${scanned.length} files`);
  const r = scan(files, (f) => readRepoFile(ROOT, f), ALLOW);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.unused, []);
});

test("real tree: every allow-list file exists and the exceptions are the documented ones", () => {
  const files = new Set(loadRepo(ROOT));
  for (const a of ALLOW) assert.ok(files.has(a.from), `${a.from} missing`);
  assert.deepEqual(ALLOW.map((a) => a.from).sort(), ["tools/chrome-e2e/swHarness.ts", "tools/panel-driver/run.mjs"]);
});

test("importProblem direct: in-zone relative import is allowed", () => {
  assert.equal(importProblem("tools/bench/src/a.ts", "./b.js", []), null);
  assert.equal(importProblem("tools/bench/test/a.test.ts", "../src/a.js", []), null);
});

test("real tree: every skipped directory exists and holds tracked source, so skips cannot go stale", () => {
  const files = loadRepo(ROOT);
  for (const d of SKIP_DIRS)
    assert.ok(
      files.some((f) => f.startsWith(d) && /\.[cm]?[jt]sx?$/.test(f)),
      `${d} is stale`,
    );
});
