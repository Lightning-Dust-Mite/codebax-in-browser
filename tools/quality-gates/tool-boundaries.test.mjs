import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  ALIASES,
  ALLOW,
  aliasSpecifiers,
  importProblem,
  inScope,
  loadRepo,
  rawSpecifiers,
  readRepoFile,
  relativeSpecifiers,
  resolveTarget,
  SKIP_DIRS,
  scan,
  specifierShapeProblem,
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

test("alias specifiers: only the configured prefix, comments ignored, resolved to the repo path", () => {
  assert.deepEqual(ALIASES, { "@lazy/": "apps/extension/src/lazy/" });
  const src = `import a from "@lazy/panelHost";\nimport b from "@types/node";\nimport c from "./c";\n// import d from "@lazy/gone";\nawait import("@lazy/x");`;
  assert.deepEqual(aliasSpecifiers(src), ["@lazy/panelHost", "@lazy/x"]);
  assert.equal(resolveTarget("tools/fixture-preview/main.ts", "@lazy/panelHost"), "apps/extension/src/lazy/panelHost");
  assert.equal(resolveTarget("tools/a/x.ts", "@lazy/../analyzer/client"), "apps/extension/src/analyzer/client");
  assert.equal(resolveTarget("tools/a/x.ts", "@lazy/../../../../../escape"), null);
});

test("rule 1 (alias): the fixture preview may import the lazy views through @lazy/ (seeded, real allow-list)", () => {
  const r = run({ "tools/fixture-preview/main.ts": 'import { mountPanel } from "@lazy/panelHost";' }, ALLOW);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(
    r.unused,
    ALLOW.filter((a) => a.from !== "tools/fixture-preview/main.ts").map((a) => a.from),
  );
});

test("rule 1 (alias): an @lazy/ import from any other tool fails (seeded negative control)", () => {
  for (const file of ["tools/bench/src/x.ts", "tools/chrome-e2e/swHarness.ts", "tools/fixture-preview/fixtures.ts"]) {
    const r = run({ [file]: 'import { mountPanel } from "@lazy/panelHost";' }, ALLOW);
    assert.equal(r.problems.length, 1, file);
    assert.match(
      r.problems[0],
      /tool imports extension code "@lazy\/panelHost" \(apps\/extension\/src\/lazy\/panelHost\)/,
    );
  }
});

test("rule 1 (alias): the allowed alias file cannot climb out of the lazy directory (seeded)", () => {
  for (const spec of ["@lazy/../analyzer/client", "@lazy/../gates/size-gate", "@lazy/../../../../tools/bench/src/x"]) {
    const r = run({ "tools/fixture-preview/main.ts": `import a from "${spec}";` }, ALLOW);
    assert.equal(r.problems.length, 1, spec);
  }
});

test("rule 6: specifiers that defeat the lexical check fail (seeded negative rows)", () => {
  for (const spec of [
    "@lazy//../gates/x",
    "../..//apps/extension/src/route",
    "@lazy",
    "@lazy/%2e%2e/gates/x",
    "../%2E%2E/apps/extension/src/route",
    "..\\..\\apps\\extension\\src\\route",
    "@lazy/..\\gates\\x",
  ]) {
    const r = run({ "tools/fixture-preview/main.ts": `import a from "${spec}";` }, ALLOW);
    assert.ok(r.problems.length >= 1, spec);
  }
  assert.deepEqual(rawSpecifiers('import a from "../a//b"; // c'), ["../a//b"]);
  assert.equal(specifierShapeProblem("https://example.test/x.js"), null);
  assert.equal(specifierShapeProblem("@types/node"), null);
  assert.equal(specifierShapeProblem("./ok.mjs"), null);
  assert.equal(specifierShapeProblem("@lazy/panelHost"), null);
});

test("rule 6: a specifier whose // would be stripped as a comment is still seen (seeded)", () => {
  const r = run({ "tools/bench/x.ts": 'import a from "../../apps//extension/src/route"; // trailing' });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /contains "\/\/"/);
});

test("real tree: no tracked symlink, because the import check is lexical and cannot follow one", () => {
  const entries = execFileSync("git", ["ls-files", "-s", "-z"], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  assert.deepEqual(
    entries.filter((e) => e.startsWith("120000 ")),
    [],
  );
});

test("rule 5 (alias): an alias that escapes the repository fails (seeded)", () => {
  const r = run({ "tools/bench/x.ts": 'import a from "@lazy/../../../../../escape";' });
  assert.match(r.problems[0], /escapes the repository/);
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
  assert.deepEqual(ALLOW.map((a) => a.from).sort(), [
    "tools/chrome-e2e/swHarness.ts",
    "tools/fixture-preview/main.ts",
    "tools/mobile-reader/e2e.mjs",
    "tools/mobile-reader/indexerEntry.ts",
    "tools/mobile-reader/reader.mjs",
    "tools/panel-driver/run.mjs",
    "tools/py-usages-accuracy/extEntry.mjs",
    "tools/py-usages-accuracy/measure.mjs",
  ]);
});

test("real tree: the mobile-reader build entry may reach exactly the reviewed TS and Python indexer modules", () => {
  const entry = ALLOW.find((a) => a.from === "tools/mobile-reader/indexerEntry.ts");
  assert.deepEqual(entry.to, [
    "apps/extension/src/defShard",
    "apps/extension/src/indexer/ts/analyzerHost",
    "apps/extension/src/indexer/py/workerSide",
    "apps/extension/src/indexer/refsOf",
  ]);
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
