import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { listBuildEntries } from "../scripts/buildEntries.ts";
import {
  type BuiltFile,
  builtIsolationProblems,
  bundleIsolationProblems,
  isWebsiteOnlySpecifier,
  TOOLING_NAMES,
  WEBSITE_ONLY_PACKAGES,
  websiteDependencyProblems,
} from "../scripts/bundleIsolation.ts";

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

describe("website tooling isolation (CIB-84)", () => {
  it("keeps clean words such as react-like prose from matching", () => {
    expect(
      withSeed({ path: "a.js", text: 'x("we react to input; preact; reactive; node_modules/reactive/x")' }),
    ).toEqual([]);
  });
  it("fails each website-only package imported bare, as a subpath, and via call forms", () => {
    for (const name of WEBSITE_ONLY_PACKAGES) {
      for (const code of [
        `import x from"${name}";`,
        `import"${name}/sub";`,
        `const m=await import("${name}");`,
        `require("${name}")`,
      ]) {
        expect(withSeed({ path: "a.js", text: `var z=1;${code}` }).join(), `${name}: ${code}`).toContain(
          "website-only package",
        );
      }
    }
  });
  it("fails a bundled copy named by node_modules path, for each package", () => {
    for (const name of WEBSITE_ONLY_PACKAGES) {
      expect(withSeed({ path: "chunks/v.js", text: `//# ${"node_modules"}/${name}/index.js` }).join(), name).toContain(
        "website-only tooling",
      );
    }
    expect(withSeed({ path: "a.js", text: 'x("node_modules\\react-dom\\y")' }).join()).toContain(
      "website-only tooling",
    );
  });
  it("fails the website namespaces and workspace paths anywhere, in any text type", () => {
    for (const [file, text] of [
      ["a.js", 'x("@docusaurus/core")'],
      ["b.json", '{"d":"@mdx-js/react"}'],
      ["c.html", "<!-- apps/website/src -->"],
      ["d.css", "/* @codebax/website */"],
    ] as const) {
      expect(withSeed({ path: file, text }).join(), file).toContain(`${file}: references website-only tooling`);
    }
  });
  it("covers the named website packages literally, independent of the exported list", () => {
    for (const name of [
      "react",
      "react-dom",
      "react/jsx-runtime",
      "@docusaurus/core",
      "@docusaurus/preset-classic",
      "@mdx-js/react",
      "mdx",
    ]) {
      expect(withSeed({ path: "a.js", text: `import x from"${name}";` }).join(), name).toContain(
        "website-only package",
      );
      expect(withSeed({ path: "chunks/v.js", text: `x("node_modules/${name}/i.js")` }).join(), name).toContain(
        "website-only tooling",
      );
    }
  });
  it("recognises package names and subpaths but not look-alikes", () => {
    expect(isWebsiteOnlySpecifier("react/jsx-runtime")).toBe(true);
    expect(isWebsiteOnlySpecifier("@docusaurus/core")).toBe(true);
    expect(isWebsiteOnlySpecifier("react-dom")).toBe(true);
    expect(isWebsiteOnlySpecifier("reactive")).toBe(false);
    expect(isWebsiteOnlySpecifier("typescript")).toBe(false);
  });
  it("fails a website-only package in the extension's declared dependencies", () => {
    expect(
      websiteDependencyProblems({ dependencies: { typescript: "5.9.3" }, devDependencies: { wxt: "0.21.5" } }),
    ).toEqual([]);
    expect(websiteDependencyProblems({ dependencies: { react: "19" } }).join()).toContain('"react"');
    expect(websiteDependencyProblems({ devDependencies: { "@docusaurus/core": "3" } })).toHaveLength(1);
    expect(websiteDependencyProblems({ peerDependencies: { "@mdx-js/react": "3" } })).toHaveLength(1);
    expect(websiteDependencyProblems({ optionalDependencies: { "@codebax/website": "workspace:*" } })).toHaveLength(1);
  });
  it("holds for the real extension package.json", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8")) as Parameters<
      typeof websiteDependencyProblems
    >[0];
    expect(websiteDependencyProblems(pkg)).toEqual([]);
  });
  it("holds for the extension source import graph: no module specifier names a website-only package", () => {
    const bad: string[] = [];
    const walk = (dir: string): void => {
      for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, d.name);
        if (d.isDirectory()) walk(full);
        else if (/\.(ts|tsx|js|mjs)$/.test(d.name)) {
          const text = fs.readFileSync(full, "utf8");
          for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"'\n]+)["']/g)) {
            if (isWebsiteOnlySpecifier(m[1] as string) || /(?:^|\/)apps\/website\//.test(m[1] as string))
              bad.push(`${path.relative(pkgRoot, full)}: ${m[1]}`);
          }
        }
      }
    };
    walk(path.join(pkgRoot, "src"));
    walk(path.join(pkgRoot, "scripts"));
    expect(bad).toEqual([]);
  });
});

describe("pnpm store paths and look-alike words (CIB-84)", () => {
  it("fails a pnpm store directory of each website package", () => {
    for (const dir of [
      "react@19.3.1",
      "react-dom@19.3.1_react@19.3.1",
      "@docusaurus+core@3.10.2",
      "@mdx-js+react@3.1.1",
      "@mdx-js+mdx@3.1.0",
      "mdx@1.0.0",
    ]) {
      expect(
        withSeed({
          path: "chunks/v.js",
          text: `//# sourceURL=/r/node_modules/.pnpm/${dir}/node_modules/x/i.js`,
        }).join(),
        dir,
      ).toContain("website-only tooling");
      expect(withSeed({ path: "chunks/w.js", text: `x(".pnpm\\${dir}\\y")` }).join(), dir).toContain(
        "website-only tooling",
      );
    }
  });
  it("does not trip on look-alike words or other pnpm packages", () => {
    for (const text of [
      'x("node_modules/.pnpm/reactive@1.0.0/node_modules/reactive")',
      'x("node_modules/.pnpm/preact@10.0.0/node_modules/preact")',
      'x("node_modules/.pnpm/react-native@0.7/node_modules/react-native")',
      'x("node_modules/.pnpm/typescript@5.9.3/node_modules/typescript")',
      'x("node_modules/.pnpm/@docusaurus-like@1/x")',
      'x("node_modules/react-native/index.js node_modules/preact/x node_modules/reactive/y")',
    ]) {
      expect(withSeed({ path: "a.js", text }), text).toEqual([]);
    }
  });
});

describe("builtIsolationProblems aggregation and wiring (CIB-84)", () => {
  const cleanPkg = { dependencies: { typescript: "5.9.3" }, devDependencies: { wxt: "0.21.5" } };
  it("is empty for a clean build and package.json", () => {
    expect(builtIsolationProblems(CLEAN, cleanPkg)).toEqual([]);
  });
  it("reports a file problem and a package.json problem together", () => {
    const p = builtIsolationProblems([...CLEAN, { path: "a.js", text: 'import"react";' }], {
      dependencies: { "@docusaurus/core": "3" },
    });
    expect(p).toHaveLength(2);
    expect(p.join("\n")).toContain("a.js: imports website-only package");
    expect(p.join("\n")).toContain('package.json: dependencies: website-only package "@docusaurus/core"');
  });
  it("is the function check-built.ts calls, with the real package.json passed in", () => {
    const src = fs.readFileSync(path.join(pkgRoot, "scripts", "check-built.ts"), "utf8");
    expect(src).toMatch(/builtIsolationProblems\(\s*allFiles\.map/);
    expect(src).toMatch(/path\.join\(pkgRoot, "package\.json"\)/);
    expect(src).toMatch(/isolation\.length\} problem\(s\)/);
  });
});
