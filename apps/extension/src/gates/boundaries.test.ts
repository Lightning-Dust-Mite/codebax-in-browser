import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  boundaryProblem,
  bundleResidue,
  checkSource,
  importSpecifiers,
  isShippedPath,
  SCANNABLE,
} from "./boundaries.ts";

describe("importSpecifiers", () => {
  it("finds static, dynamic, side-effect and require imports", () => {
    const src = `import a from "./a";\nimport "./side";\nconst b = await import('./b');\nconst c = require("c");\nexport { d } from "../d";`;
    expect(importSpecifiers(src)).toEqual(["./a", "./side", "./b", "c", "../d"]);
  });
});

describe("boundaryProblem", () => {
  it.each([
    ["node:fs", 1, "Node built-in"],
    ["fs", 1, "Node built-in"],
    ["child_process", 0, "Node built-in"],
    ["../../tools/bench/src/proc", 3, "tooling import"],
    ["../../scripts/check-built", 2, "tooling import"],
    ["./gates/size-gate", 1, "build-gate module import"],
    ["../src/gates/manifest-lint", 1, "build-gate module import"],
    ["../../../x", 1, "escapes the extension package"],
    ["left-pad", 1, "undeclared runtime dependency"],
  ])("rejects %s", (spec, depth, fragment) => {
    expect(boundaryProblem(spec, depth)).toContain(fragment);
  });
  it.each([
    ["../src/route", 1],
    ["./route", 1],
    ["wxt/utils/define-content-script", 1],
  ])("allows %s", (spec, depth) => {
    expect(boundaryProblem(spec, depth)).toBeNull();
  });
});

describe("bundleResidue", () => {
  it("flags node: modules and tooling paths in a bundle, accepts a clean one", () => {
    expect(bundleResidue('import fs from "node:fs"')).toContain("bundle references a node: module");
    expect(bundleResidue("x='tools/bench/dist'")).toContain("bundle references tooling paths");
    expect(bundleResidue("var a=1;")).toEqual([]);
  });
});

describe("hardened matching", () => {
  it("ignores commented-out imports and prose, finds template-literal and mid-line forms", () => {
    expect(importSpecifiers('// import x from "left-pad"\n/* from "left-pad" */\nconst a = 1;')).toEqual([]);
    expect(importSpecifiers("const m = await import(`fs`);")).toEqual(["fs"]);
    expect(importSpecifiers('const a=1; import "fs";')).toEqual(["fs"]);
    expect(importSpecifiers('import(/* c */ "fs")')).toEqual(["fs"]);
    expect(importSpecifiers('import {\n a,\n b\n} from "fs";')).toEqual(["fs"]);
  });
  it("keeps URLs with // inside strings intact while stripping real line comments", () => {
    expect(importSpecifiers('const u = "http://x"; import a from "node:fs"; // from "y"')).toEqual(["node:fs"]);
  });
  it("catches fs/promises and test-file imports", () => {
    expect(boundaryProblem("fs/promises", 1)).toContain("Node built-in");
    expect(boundaryProblem("./helpers.test", 1)).toContain("test file import");
  });
  it("only allows the browser-safe wxt subpaths", () => {
    expect(boundaryProblem("wxt", 1)).toContain("undeclared");
    expect(boundaryProblem("wxt/testing", 1)).toContain("undeclared");
    expect(boundaryProblem("wxt/utils/define-content-script", 1)).toBeNull();
  });
  it("catches node: subpaths and backtick specifiers in bundles", () => {
    expect(bundleResidue('import("node:fs/promises")')).toContain("bundle references a node: module");
    expect(bundleResidue("x=`node:http2`")).toContain("bundle references a node: module");
  });
});

describe("isShippedPath", () => {
  it.each([
    ["entrypoints/content.ts", true],
    ["entrypoints/popup/main.tsx", true],
    ["src/route.ts", true],
    ["utils/fs-helper.ts", true],
    ["public/inject.js", true],
    ["src/gates/boundaries.ts", false],
    ["scripts/check-built.ts", false],
    ["src/route.test.ts", false],
    ["entrypoints/gates/content.ts", true], // only src/gates is exempt, by exact path
    ["README.md", false],
  ])("%s -> %s", (rel, shipped) => {
    expect(isShippedPath(rel)).toBe(shipped);
  });
});

// Real-tree scan of everything WXT can bundle into the extension.
const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? (e.name === "node_modules" ? [] : walk(p)) : [p];
  });
}
const all = ["entrypoints", "src", "utils", "components", "composables", "hooks", "modules", "public"]
  .flatMap((d) => walk(path.join(pkg, d)))
  .map((f) => path.relative(pkg, f).split(path.sep).join("/"))
  .filter(isShippedPath);

describe("shipped extension sources", () => {
  it("finds the shipped files (guards against an empty scan)", () => {
    expect(all.length).toBeGreaterThanOrEqual(3);
  });
  it("has no shipped file the scanner cannot read (new file types must be handled, not skipped)", () => {
    expect(all.filter((f) => !SCANNABLE.test(f))).toEqual([]);
  });
  it.each(all.filter((f) => SCANNABLE.test(f)))("%s respects the runtime boundaries", (rel) => {
    const depth = rel.split("/").length - 1;
    expect(checkSource(fs.readFileSync(path.join(pkg, rel), "utf8"), depth)).toEqual([]);
  });
});
