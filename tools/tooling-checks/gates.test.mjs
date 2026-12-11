import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";
import {
  barePackageProblems,
  bareSpecifiers,
  classifyTests,
  compiledBy,
  entryMatches,
  globToRegExp,
  manifestProblems,
  nodeTestGlobs,
  readRepo,
  trackedFiles,
  typecheckConfigs,
  untypedTsFiles,
} from "./lib.mjs";

const manifest = JSON.parse(readRepo("tools/tooling-checks/exclusions.json"));
const files = trackedFiles();
const workflows = readdirSync(new URL("../../.github/workflows", import.meta.url)).map((n) => `.github/workflows/${n}`);

// In-memory repo for seeded violations: no real file is touched and a fixture can never pass or fail the real tree.
const mem = (tree) => ({ files: Object.keys(tree), read: (f) => tree[f] });

test("globs: * stays in one directory, ** crosses directories, regex characters are literal", () => {
  assert.ok(globToRegExp("tools/a/*.test.mjs").test("tools/a/x.test.mjs"));
  assert.ok(!globToRegExp("tools/a/*.test.mjs").test("tools/a/sub/x.test.mjs"));
  assert.ok(globToRegExp("tools/a/**/*.mjs").test("tools/a/sub/deep/x.mjs"));
  assert.ok(!globToRegExp("tools/a/x.mjs").test("tools/a/xamjs"));
});

test("manifest entries: exact files and directories, reasons required, stale entries and double matches fail", () => {
  assert.ok(entryMatches({ path: "a/" }, "a/b.ts"));
  assert.ok(!entryMatches({ path: "a/" }, "ab/c.ts"));
  assert.ok(entryMatches({ path: "a/b.ts" }, "a/b.ts"));
  assert.ok(!entryMatches({ path: "a/b.ts" }, "a/b.tsx"));
  const ok = [{ path: "a/", reason: "a sufficiently long reason" }];
  assert.deepEqual(manifestProblems("t", ok, ["a/x.ts"]), []);
  assert.match(manifestProblems("t", [{ path: "a/", reason: "" }], ["a/x.ts"]).join(), /no reason/);
  assert.match(manifestProblems("t", ok, ["b/x.ts"]).join(), /stale/);
  assert.match(
    manifestProblems("t", [...ok, { path: "a/x.ts", reason: "another long reason" }], ["a/x.ts"]).join(),
    /matches 2 entries/,
  );
});

test("typecheck coverage: a TS file outside every typecheck tsconfig include is reported; an exclude removes it", () => {
  const base = {
    "tools/p/package.json": JSON.stringify({
      scripts: { typecheck: "tsc --noEmit && tsc -p tsconfig.probe.json --noEmit" },
    }),
    "tools/p/tsconfig.json": JSON.stringify({ include: ["src", "test"], exclude: ["src/probe"] }),
    "tools/p/tsconfig.probe.json": JSON.stringify({
      extends: "./tsconfig.json",
      include: ["src/probe/*.ts"],
      exclude: [],
    }),
    "tools/p/src/a.ts": "",
    "tools/p/src/probe/b.ts": "",
    "tools/p/test/c.ts": "",
  };
  let r = mem(base);
  assert.deepEqual(untypedTsFiles(r.files, r.read), []);
  r = mem({ ...base, "tools/p/scripts/d.ts": "", "tools/q/e.ts": "" });
  assert.deepEqual(untypedTsFiles(r.files, r.read).sort(), ["tools/p/scripts/d.ts", "tools/q/e.ts"]);
  r = mem({ ...base, "tools/p/package.json": JSON.stringify({ scripts: {} }) });
  assert.equal(untypedTsFiles(r.files, r.read).length, 3, "a package without a typecheck script covers nothing");
  assert.deepEqual(typecheckConfigs({ typecheck: "tsc --noEmit && tsc -p x.json --noEmit" }), [
    "tsconfig.json",
    "x.json",
  ]);
  assert.deepEqual(compiledBy("tools/p/tsconfig.json", r.read, ["tools/p/src/probe/b.ts"]), []);
});

test("every TS file under tools/ is type-checked or has a reviewed exclusion (real tree)", () => {
  const untyped = untypedTsFiles(files, readRepo);
  assert.deepEqual(manifestProblems("typecheck", manifest.typecheck, untyped), []);
});

test("test wiring: classification of per-PR, other-workflow and unwired test files", () => {
  const ci = "      - run: node --test tools/a/*.test.mjs tools/b/x.test.mjs\n";
  assert.deepEqual(nodeTestGlobs(ci), ["tools/a/*.test.mjs", "tools/b/x.test.mjs"]);
  const r = mem({
    ".github/workflows/ci.yml": ci,
    ".github/workflows/other.yml": "run: node --test tools/c/*.test.mjs\n",
    "tools/a/one.test.mjs": "",
    "tools/a/sub/two.test.mjs": "",
    "tools/c/three.test.mjs": "",
    "tools/v/package.json": JSON.stringify({ scripts: { test: "vitest run" } }),
    "tools/v/test/four.test.ts": "",
  });
  const c = classifyTests(r.files, r.read, [".github/workflows/ci.yml", ".github/workflows/other.yml"]);
  assert.equal(c["tools/a/one.test.mjs"].kind, "perPr");
  assert.equal(c["tools/a/sub/two.test.mjs"].kind, "none");
  assert.equal(c["tools/c/three.test.mjs"].kind, "otherWorkflow");
  assert.equal(c["tools/v/test/four.test.ts"].kind, "perPr");
});

test("every tool test file is run per PR or has a reviewed exclusion of the true kind (real tree)", () => {
  const classes = classifyTests(files, readRepo, workflows);
  const notPerPr = Object.keys(classes).filter((f) => classes[f].kind !== "perPr");
  assert.deepEqual(manifestProblems("tests", manifest.tests, notPerPr), []);
  const wrong = notPerPr.filter((f) => manifest.tests.find((e) => entryMatches(e, f))?.kind !== classes[f].kind);
  assert.deepEqual(wrong, [], "manifest kind differs from what the workflows actually do");
});

test("bare packages: specifier extraction, declared dependencies, aliases and built-ins", () => {
  assert.deepEqual(
    bareSpecifiers(
      `import a from "lodash/fp";\nimport "node:fs";\nimport("./x.js");\n// import z from "ghost"\nconst r = require("@s/p/q");\nexport * from "y";`,
    ),
    ["lodash/fp", "@s/p/q", "y"],
  );
  const tree = {
    "package.json": JSON.stringify({ devDependencies: { vitest: "1" } }),
    "tools/t/package.json": JSON.stringify({ dependencies: { left: "1" } }),
    "tools/t/a.mjs": `import l from "left/sub";\nimport fs from "fs";\nimport v from "vitest";\nimport "@lazy/x";\nimport g from "ghost-pkg";`,
  };
  const r = mem(tree);
  assert.deepEqual(barePackageProblems(r.files, r.read, []).length, 1);
  assert.match(barePackageProblems(r.files, r.read, [])[0], /ghost-pkg/);
  const allow = [{ from: "tools/t/a.mjs", spec: "ghost-pkg", reason: "a long enough reason" }];
  assert.deepEqual(barePackageProblems(r.files, r.read, allow), []);
  assert.match(
    barePackageProblems(r.files, r.read, [
      ...allow,
      { from: "tools/t/a.mjs", spec: "gone", reason: "a long enough reason" },
    ]).join(),
    /stale/,
  );
  assert.match(barePackageProblems(r.files, r.read, [{ ...allow[0], reason: "" }]).join(), /no reason/);
});

test("every bare import in tools and extension build scripts is declared or reviewed (real tree)", () => {
  assert.deepEqual(barePackageProblems(files, readRepo, manifest.bare), []);
});
