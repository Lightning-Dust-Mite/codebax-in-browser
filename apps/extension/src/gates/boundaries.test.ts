import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { boundaryProblem, bundleResidue, checkSource, importSpecifiers } from "./boundaries.ts";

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
    ["wxt", 1],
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

// Real-tree scan: every file that ships in the extension (entrypoints + src, excluding tests and build gates).
const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
function shippedFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "gates" ? [] : shippedFiles(p);
    return /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [p] : [];
  });
}

describe("shipped extension sources", () => {
  const files = [...shippedFiles(path.join(pkg, "entrypoints")), ...shippedFiles(path.join(pkg, "src"))];
  it("finds the shipped files (guards against an empty scan)", () => {
    expect(files.length).toBeGreaterThanOrEqual(3);
  });
  it.each(files.map((f) => [path.relative(pkg, f), f] as const))("%s respects the runtime boundaries", (_rel, file) => {
    const depth = path.relative(pkg, path.dirname(file)).split(path.sep).length;
    expect(checkSource(fs.readFileSync(file, "utf8"), depth)).toEqual([]);
  });
});
