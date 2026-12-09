import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { listBuildEntries } from "../scripts/buildEntries.ts";
import { type BuiltFile, bundleIsolationProblems, TOOLING_NAMES } from "../scripts/bundleIsolation.ts";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");

const CLEAN: BuiltFile[] = [
  { path: "manifest.json", text: '{"name":"x","background":{"service_worker":"background.js"}}' },
  { path: "background.js", text: 'import{a as b}from"./chunks/x.js";var c="from \\"mod\\" import \'jsx\'";b(c);' },
  { path: "chunks/x.js", text: "export{a};function a(){return'node:'+1}" },
  { path: "options.html", text: '<script src="chunks/options.js"></script>' },
];
const withSeed = (seed: BuiltFile): string[] => bundleIsolationProblems([...CLEAN, seed]);

describe("bundleIsolationProblems (CIB-40)", () => {
  it("accepts a clean build, including compiler-style strings that mention node: or from", () => {
    expect(bundleIsolationProblems(CLEAN)).toEqual([]);
  });
  it("fails a seeded tools/bench path in a bundle", () => {
    expect(withSeed({ path: "lazy.js", text: 'var p="../../tools/bench/src/sampler";' }).join()).toContain(
      "lazy.js: references a tools/ directory",
    );
  });
  it("fails each tool directory name and a Windows separator", () => {
    for (const t of TOOLING_NAMES) {
      expect(withSeed({ path: "a.js", text: `x("tools/${t}/y")` })).toHaveLength(1);
    }
    expect(withSeed({ path: "a.js", text: 'x("tools\\bench\\y")' })).toHaveLength(1);
  });
  it("does not match a longer directory name", () => {
    expect(withSeed({ path: "a.js", text: 'x("tools/benchmark-like/y")' })).toEqual([]);
  });
  it("fails a tooling workspace package and the benchmarks directory", () => {
    expect(withSeed({ path: "a.js", text: 'x("@codebax/bench")' }).join()).toContain("tooling workspace package");
    expect(withSeed({ path: "a.js", text: 'x("benchmarks/mvp1/run.mjs")' }).join()).toContain("benchmarks/");
  });
  it("fails tooling references in non-JS emitted files too", () => {
    expect(withSeed({ path: "extra.json", text: '{"p":"tools/scorer/x"}' })).toHaveLength(1);
    expect(withSeed({ path: "x.html", text: "<!-- tools/bench/y -->" })).toHaveLength(1);
  });
  it("fails Node module imports in static, side-effect, re-export and call forms", () => {
    for (const code of [
      'import fs from"node:fs";',
      'import"node:fs";',
      'import{a as b}from"node:path";',
      'export*from"node:os";',
      'const m=await import("node:fs");',
      'const m=require("node:fs");',
    ]) {
      expect(withSeed({ path: "a.js", text: `var z=1;${code}` }).join(), code).toContain("Node module");
    }
  });
  it("fails an unbundled bare dependency import", () => {
    expect(withSeed({ path: "a.js", text: 'import ts from"typescript";' }).join()).toContain(
      'unbundled import of "typescript"',
    );
    expect(withSeed({ path: "a.js", text: 'const m=await import("vitest");' }).join()).toContain('"vitest"');
  });
  it("fails an emitted source map", () => {
    expect(withSeed({ path: "chunks/x.js.map", text: "{}" }).join()).toContain("source map");
  });
  it("names the offending file so a failure is traceable", () => {
    const p = withSeed({ path: "chunks/deep/y.js", text: 'x("tools/bench/a")' });
    expect(p[0]).toMatch(/^chunks\/deep\/y\.js: /);
  });
});

describe("tool list stays in step with the repository (CIB-40)", () => {
  it("names every tools/* directory except pyright-browser", () => {
    const dirs = fs
      .readdirSync(path.join(repoRoot, "tools"), { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== "pyright-browser")
      .map((d) => d.name)
      .sort();
    expect([...TOOLING_NAMES].sort()).toEqual(dirs);
  });
});

describe("the real built extension (CIB-40)", () => {
  const out = path.join(pkgRoot, ".output", "chrome-mv3");
  const built = fs.existsSync(path.join(out, "manifest.json"));
  // Not a pass when no build exists: vitest reports the case as skipped (NOT_RUN). CI runs `pnpm build` and check-built.ts applies the same rule.
  it.skipIf(!built)("contains no tooling code and no unbundled dependency", () => {
    const files = listBuildEntries(out)
      .filter((e) => e.kind === "file")
      .map((e) => ({ path: e.path, text: fs.readFileSync(path.join(out, e.path), "utf8") }));
    expect(files.length).toBeGreaterThan(0);
    expect(bundleIsolationProblems(files)).toEqual([]);
  });
});
