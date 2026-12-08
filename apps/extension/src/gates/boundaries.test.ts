import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_HTML,
  boundaryProblem,
  bundleResidue,
  checkSource,
  htmlProblems,
  importSpecifiers,
  inAnalyzerZone,
  inNetworkBanZone,
  isShippedPath,
  LAZY_IMPORT_FILE,
  NETWORK_MODULES,
  networkModulesReachable,
  OPTIONS_HTML,
  reachableFiles,
  resolveRelative,
  SCANNABLE,
  typescriptResidue,
  untraceableImportProblems,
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
    expect(all.filter((f) => !SCANNABLE.test(f) && !ALLOWED_HTML.includes(f))).toEqual([]);
  });
  it("accepts HTML only for the allowlisted analyzer-zone documents and the options page, with a clean script reference", () => {
    expect(ALLOWED_HTML.filter((f) => !inAnalyzerZone(f))).toEqual([OPTIONS_HTML]);
    for (const rel of ALLOWED_HTML) expect(htmlProblems(fs.readFileSync(path.join(pkg, rel), "utf8"))).toEqual([]);
  });
  it.each(all.filter((f) => SCANNABLE.test(f)))("%s respects the runtime boundaries", (rel) => {
    const depth = rel.split("/").length - 1;
    expect(checkSource(fs.readFileSync(path.join(pkg, rel), "utf8"), depth, rel)).toEqual([]);
  });
});

describe("analyzer zone (ADR-0006)", () => {
  it("allows typescript only inside the zone, subpaths included, and rejects it everywhere else", () => {
    expect(boundaryProblem("typescript", 3, "src/indexer/ts/host.ts")).toBeNull();
    expect(boundaryProblem("typescript/lib/typescript.js", 1, "entrypoints/offscreen/main.ts")).toBeNull();
    for (const rel of [
      "src/route.ts",
      "entrypoints/background.ts",
      "entrypoints/content.ts",
      "src/indexer/py/x.ts",
      undefined,
    ]) {
      expect(boundaryProblem("typescript", 1, rel)).toContain("allowed only inside");
    }
    expect(boundaryProblem("typescript-eslint", 1, "src/indexer/ts/x.ts")).toContain("undeclared");
  });
  it("still rejects Node built-ins and tooling inside the zone", () => {
    expect(boundaryProblem("node:fs", 3, "src/indexer/ts/host.ts")).toContain("Node built-in");
    expect(boundaryProblem("../../../../tools/bench/x", 3, "src/indexer/ts/host.ts")).toContain("tooling import");
  });
  it("recognises zone paths by prefix only", () => {
    expect(inAnalyzerZone("src/indexer/ts/a.ts")).toBe(true);
    expect(inAnalyzerZone("src/indexer/tsx/a.ts")).toBe(false);
    expect(inAnalyzerZone("src/indexer/py/a.ts")).toBe(false);
  });
  it("holds the Firefox analyzer Worker entry as a file, not the rest of entrypoints/ (CIB-152)", () => {
    expect(inAnalyzerZone("entrypoints/analyzerWorker.ts")).toBe(true);
    expect(inNetworkBanZone("entrypoints/analyzerWorker.ts")).toBe(true);
    for (const rel of [
      "entrypoints/background.ts",
      "entrypoints/content.ts",
      "entrypoints/lazy.ts",
      "entrypoints/pyWorker.ts",
    ])
      expect(inAnalyzerZone(rel)).toBe(false);
    expect(boundaryProblem("typescript", 1, "entrypoints/background.ts")).toContain("allowed only inside");
  });
  it("detects compiler residue in a bundle", () => {
    expect(typescriptResidue("var k=ts.SyntaxKind;")).toHaveLength(1);
    expect(typescriptResidue('import ts from "typescript"')).toHaveLength(1);
    expect(typescriptResidue("var a=1;")).toEqual([]);
  });
});

describe("htmlProblems", () => {
  it("accepts a relative module script and rejects inline, remote and absent scripts (negative controls)", () => {
    expect(htmlProblems('<script type="module" src="./main.ts"></script>')).toEqual([]);
    expect(htmlProblems("<script>alert(1)</script>").join()).toContain("inline script");
    expect(htmlProblems('<script src="https://evil.example/a.js"></script>').join()).toContain("./relative");
    expect(htmlProblems('<script src="/abs.js"></script>').join()).toContain("./relative");
    expect(htmlProblems("<p>hi</p>").join()).toContain("no script reference");
  });
});

describe("reachability", () => {
  const files: Record<string, string> = {
    "entrypoints/background.ts": 'import { a } from "../src/a";',
    "src/a.ts": 'export * from "./b"; const x = import("./lazy/c");',
    "src/b.ts": "export const b = 1;",
    "src/lazy/c.ts": 'import "../indexer/ts/host";',
    "src/indexer/ts/host.ts": 'import ts from "typescript";',
  };
  const read = (rel: string): string => files[rel] ?? "";
  const exists = (rel: string): boolean => rel in files;
  it("follows static and dynamic relative imports transitively", () => {
    expect(reachableFiles(["entrypoints/background.ts"], read, exists).files).toEqual([
      "entrypoints/background.ts",
      "src/a.ts",
      "src/b.ts",
      "src/indexer/ts/host.ts",
      "src/lazy/c.ts",
    ]);
  });
  it("reports an unresolved relative import instead of skipping it", () => {
    const r = reachableFiles(
      ["x.ts"],
      () => 'import "./missing";',
      () => false,
    );
    expect(r.unresolved).toEqual(["x.ts -> ./missing"]);
  });
  it("resolves extensions, index files and parent segments", () => {
    const ex = (rel: string): boolean => ["src/d/index.ts", "src/e.ts"].includes(rel);
    expect(resolveRelative("src/a/b.ts", "../d", ex)).toBe("src/d/index.ts");
    expect(resolveRelative("src/a/b.ts", "../e", ex)).toBe("src/e.ts");
    expect(resolveRelative("src/a/b.ts", "./nope", ex)).toBeNull();
  });
});

describe("shipped code outside the analyzer zone never reaches it", () => {
  const exists = (rel: string): boolean => fs.existsSync(path.join(pkg, rel));
  const read = (rel: string): string => fs.readFileSync(path.join(pkg, rel), "utf8");
  // Every shipped file outside the zone counts as an entry: WXT builds any file under entrypoints/ and auto-imports utils/,
  // components/, composables/, hooks/ and modules/ into entrypoints without an import statement.
  const entries = all.filter((f) => SCANNABLE.test(f) && !inAnalyzerZone(f));
  it("finds the entrypoints", () => {
    expect(entries.filter((f) => f.startsWith("entrypoints/")).length).toBeGreaterThanOrEqual(2);
  });
  it("has no path from any shipped file outside the zone into src/indexer/ts or entrypoints/offscreen", () => {
    const { files, unresolved } = reachableFiles(entries, read, exists);
    expect(unresolved).toEqual([]);
    expect(files.filter(inAnalyzerZone)).toEqual([]);
  });
  it.each(entries)("%s uses only import forms the scan can follow", (rel) => {
    expect(untraceableImportProblems(read(rel), rel)).toEqual([]);
  });
});

describe("the offscreen entry does not reach the Python worker side", () => {
  // The Python analyzer is injected into the offscreen handler, which may import only wirePyVerdict.ts (it never reaches the driver or
  // the runner). ADR-0010 decision 2: entrypoints/offscreen/main.ts is the one place that builds the driver (`createPyAnalyzer`), so the
  // entry MAY reach driver.ts and workerRunner.ts, but never the worker side (the engine glue, navigation adapter, snapshot indexer, VFS).
  // The scan follows type-only imports too, so this holds by the import graph, not by tree-shaking.
  const NOT_HANDLER = ["src/indexer/py/driver.ts", "src/indexer/py/workerRunner.ts"];
  const NOT_OFFSCREEN = [
    "src/indexer/py/workerSide.ts",
    "src/indexer/py/workerEntry.ts",
    "src/indexer/py/navAdapter.ts",
    "src/indexer/py/indexSnapshot.ts",
    "src/indexer/py/vfs.ts",
  ];
  // src/defShard.ts is deliberately not listed: the TS indexer (indexer/ts) already ships it in the offscreen chunk.
  const reached = (entry: string, files: Record<string, string>, among: readonly string[]): string[] =>
    reachableFiles(
      [entry],
      (r) => files[r] ?? "",
      (r) => r in files,
    ).files.filter((f) => among.includes(f));
  it("flags a fixture whose handler imports the driver, even type-only", () => {
    const files = {
      "entrypoints/offscreen/main.ts": 'import "../../src/indexer/ts/offscreenHandler";',
      "src/indexer/ts/offscreenHandler.ts": 'import type { PyAnalyzer } from "../py/driver";',
      "src/indexer/py/driver.ts": 'import "./workerRunner";',
      "src/indexer/py/workerRunner.ts": "",
    };
    expect(reached("src/indexer/ts/offscreenHandler.ts", files, NOT_HANDLER)).toEqual([
      "src/indexer/py/driver.ts",
      "src/indexer/py/workerRunner.ts",
    ]);
  });
  it("passes a fixture whose handler imports only the wire module", () => {
    const files = {
      "src/indexer/ts/offscreenHandler.ts": 'import { toWirePyVerdict } from "../py/wirePyVerdict";',
      "src/indexer/py/wirePyVerdict.ts": 'import type { PyCoverage } from "./port";',
      "src/indexer/py/port.ts": "",
    };
    expect(reached("src/indexer/ts/offscreenHandler.ts", files, NOT_HANDLER)).toEqual([]);
  });
  it("flags a fixture whose offscreen entry reaches the worker side through the driver", () => {
    const files = {
      "entrypoints/offscreen/main.ts": 'import "../../src/indexer/py/driver";',
      "src/indexer/py/driver.ts": 'import "./workerSide";',
      "src/indexer/py/workerSide.ts": "",
    };
    expect(reached("entrypoints/offscreen/main.ts", files, NOT_OFFSCREEN)).toEqual(["src/indexer/py/workerSide.ts"]);
  });
  it("holds on the real tree", () => {
    const exists = (rel: string): boolean => fs.existsSync(path.join(pkg, rel));
    const read = (rel: string): string => fs.readFileSync(path.join(pkg, rel), "utf8");
    const entry = reachableFiles(["entrypoints/offscreen/main.ts"], read, exists);
    expect(entry.unresolved).toEqual([]);
    expect(entry.files).toContain("src/indexer/ts/offscreenHandler.ts");
    expect(entry.files).toContain("src/indexer/py/wirePyVerdict.ts");
    expect(entry.files.filter((f) => NOT_OFFSCREEN.includes(f))).toEqual([]);
    const handler = reachableFiles(["src/indexer/ts/offscreenHandler.ts"], read, exists);
    expect(handler.unresolved).toEqual([]);
    expect(handler.files.filter((f) => NOT_HANDLER.includes(f) || NOT_OFFSCREEN.includes(f))).toEqual([]);
  });
});

describe("the python worker entrypoint and the offscreen entry reach disjoint python modules", () => {
  const exists = (rel: string): boolean => fs.existsSync(path.join(pkg, rel));
  const read = (rel: string): string => fs.readFileSync(path.join(pkg, rel), "utf8");
  const WORKER_SIDE = [
    "src/indexer/py/workerEntry.ts",
    "src/indexer/py/workerSide.ts",
    "src/indexer/py/navAdapter.ts",
    "src/indexer/py/indexSnapshot.ts",
    "src/indexer/py/vfs.ts",
  ];
  it("pyWorker.ts reaches the worker side and nothing in the analyzer zone or the offscreen handler", () => {
    const { files, unresolved } = reachableFiles(["entrypoints/pyWorker.ts"], read, exists);
    expect(unresolved).toEqual([]);
    for (const f of WORKER_SIDE) expect(files, f).toContain(f);
    expect(files.filter(inAnalyzerZone)).toEqual([]);
    expect(files).not.toContain("src/indexer/py/driver.ts");
    expect(files).not.toContain("src/indexer/py/wirePyVerdict.ts");
  });
  it("none of those worker-side modules is reachable from the offscreen entry (the existing check, restated here)", () => {
    const { files } = reachableFiles(["entrypoints/offscreen/main.ts"], read, exists);
    for (const f of WORKER_SIDE) expect(files, f).not.toContain(f);
    expect(files).not.toContain("entrypoints/pyWorker.ts");
  });
});

describe("analyzer zone never reaches network modules", () => {
  const base: Record<string, string> = {
    "entrypoints/offscreen/main.ts": 'import { run } from "../../src/indexer/ts/host";',
    "src/indexer/ts/host.ts": 'import { helper } from "../../util";',
    "src/util.ts": 'export * from "./fetcher";',
    "src/fetcher.ts": "export const f = 1;",
    "src/snapshotLoader.ts": "export const s = 1;",
  };
  const reach = (entry: string, override: Record<string, string> = {}): string[] => {
    const files = { ...base, ...override };
    return networkModulesReachable(
      [entry],
      (r) => files[r] ?? "",
      (r) => r in files,
    );
  };
  it("fails a fixture that reaches fetcher transitively from the offscreen entry", () => {
    expect(reach("entrypoints/offscreen/main.ts")).toEqual(["src/fetcher.ts"]);
  });
  it("fails a fixture that imports snapshotLoader directly from an analyzer-zone module", () => {
    expect(reach("src/indexer/ts/host.ts", { "src/indexer/ts/host.ts": 'import "../../snapshotLoader";' })).toEqual([
      "src/snapshotLoader.ts",
    ]);
  });
  it("fails closed on a .js-suffixed or case-mismatched import it cannot resolve", () => {
    const js = reach("entrypoints/offscreen/main.ts", { "src/util.ts": 'import "./fetcher.js";' });
    expect(js).toEqual(["unresolved import (cannot rule out a network module): src/util.ts -> ./fetcher.js"]);
    const cased = reach("entrypoints/offscreen/main.ts", { "src/util.ts": 'import "./Fetcher";' });
    expect(cased.join()).toContain("unresolved import");
  });
  it("matches network modules case-insensitively when the filesystem resolves a mismatched path", () => {
    const files: Record<string, string> = {
      "entrypoints/offscreen/main.ts": 'import "../../src/Fetcher";',
      "src/Fetcher.ts": "",
    };
    expect(
      networkModulesReachable(
        ["entrypoints/offscreen/main.ts"],
        (r) => files[r] ?? "",
        (r) => r in files,
      ),
    ).toEqual(["src/Fetcher.ts"]);
  });
  it("covers the python worker entrypoint without widening the analyzer zone", () => {
    expect(inNetworkBanZone("entrypoints/pyWorker.ts")).toBe(true);
    expect(inAnalyzerZone("entrypoints/pyWorker.ts")).toBe(false);
    expect(boundaryProblem("typescript", 1, "entrypoints/pyWorker.ts")).toContain("allowed only inside");
    expect(inNetworkBanZone("entrypoints/background.ts")).toBe(false);
  });
  it("fails a fixture where the python worker entrypoint reaches a network module", () => {
    const files: Record<string, string> = {
      "entrypoints/pyWorker.ts": 'import "../src/indexer/py/workerEntry";',
      "src/indexer/py/workerEntry.ts": 'import "../../fetcher";',
      "src/fetcher.ts": "",
    };
    expect(
      networkModulesReachable(
        ["entrypoints/pyWorker.ts"],
        (r) => files[r] ?? "",
        (r) => r in files,
      ),
    ).toEqual(["src/fetcher.ts"]);
  });
  it("covers the python indexer without widening the analyzer zone", () => {
    expect(inNetworkBanZone("src/indexer/py/vfs.ts")).toBe(true);
    expect(inNetworkBanZone("entrypoints/offscreen/main.ts")).toBe(true);
    expect(inNetworkBanZone("src/route.ts")).toBe(false);
    expect(inAnalyzerZone("src/indexer/py/vfs.ts")).toBe(false);
  });
  it("flags untraceable imports in zone files (Worker URL, glob, computed import)", () => {
    expect(untraceableImportProblems("new Worker(new URL('../../src/fetcher.ts', import.meta.url));")).toHaveLength(1);
    expect(untraceableImportProblems("import.meta.glob('../../src/*.ts');")).toHaveLength(1);
    expect(untraceableImportProblems("import('../../src/' + x);")).toHaveLength(1);
    expect(untraceableImportProblems("import(`../../src/$" + "{x}`);")).toHaveLength(1);
  });
  it("passes a fixture with no network import", () => {
    expect(reach("entrypoints/offscreen/main.ts", { "src/util.ts": "export const u = 1;" })).toEqual([]);
  });
  it("passes on the real tree", () => {
    const exists = (rel: string): boolean => fs.existsSync(path.join(pkg, rel));
    const read = (rel: string): string => fs.readFileSync(path.join(pkg, rel), "utf8");
    expect(NETWORK_MODULES.every(exists)).toBe(true);
    const zone = all.filter((f) => SCANNABLE.test(f) && inNetworkBanZone(f));
    expect(zone.length).toBeGreaterThan(0);
    expect(zone.some((f) => f.startsWith("src/indexer/py/"))).toBe(true);
    expect(zone).toContain("entrypoints/pyWorker.ts");
    expect(networkModulesReachable(zone, read, exists)).toEqual([]);
    for (const f of zone) expect(untraceableImportProblems(read(f)), f).toEqual([]);
  });
});

describe("untraceableImportProblems", () => {
  it("flags glob imports, URL-relative imports and computed dynamic imports, accepts literal ones", () => {
    expect(untraceableImportProblems("const m = import.meta.glob('./*.ts');")).toHaveLength(1);
    expect(untraceableImportProblems("const u = new URL('./w.js', import.meta.url);")).toHaveLength(1);
    expect(untraceableImportProblems("await import(name);")).toHaveLength(1);
    expect(untraceableImportProblems("await import('./a'); await import(`./b`);")).toEqual([]);
    expect(untraceableImportProblems("// import.meta.glob('x')\nconst a = 1;")).toEqual([]);
  });
});

describe("untraceableImportProblems: the single ADR-0009 lazy import exception", () => {
  const ok = 'loadChunk: () => import(/* @vite-ignore */ browser.runtime.getURL("/lazy.js")),';
  const problems = (src: string, rel?: string): string[] => untraceableImportProblems(src, rel);

  it("accepts exactly one getURL import in entrypoints/content.ts", () => {
    expect(LAZY_IMPORT_FILE).toBe("entrypoints/content.ts");
    expect(problems(ok, LAZY_IMPORT_FILE)).toEqual([]);
    expect(problems("import(browser.runtime.getURL('/lazy.js'))", LAZY_IMPORT_FILE)).toEqual([]);
    expect(problems("import(browser.runtime.getURL(`/lazy.js`))", LAZY_IMPORT_FILE)).toEqual([]);
  });
  it.each([
    ["the same import in another file", ok, "src/other.ts"],
    ["the same import with no file given", ok, undefined],
    ["the same import in entrypoints/lazy.ts", ok, "entrypoints/lazy.ts"],
    ["a second occurrence", `${ok}\n${ok}`, LAZY_IMPORT_FILE],
    ["a different resource path", 'import(browser.runtime.getURL("/background.js"))', LAZY_IMPORT_FILE],
    ["a path from a variable", "import(browser.runtime.getURL(p))", LAZY_IMPORT_FILE],
    ["a concatenated path", 'import(browser.runtime.getURL("/lazy" + ".js"))', LAZY_IMPORT_FILE],
    ["a remote URL", 'import("https://evil.example/a.js" + x)', LAZY_IMPORT_FILE],
    ["a bare variable", "import(url)", LAZY_IMPORT_FILE],
    ["a chrome.runtime variant", 'import(chrome.runtime.getURL("/lazy.js"))', LAZY_IMPORT_FILE],
    ["an extra call wrapped around it", 'import(String(browser.runtime.getURL("/lazy.js")))', LAZY_IMPORT_FILE],
    ["a trailing expression inside import()", 'import(browser.runtime.getURL("/lazy.js") + x)', LAZY_IMPORT_FILE],
    ["a second argument", 'import(browser.runtime.getURL("/lazy.js"), x)', LAZY_IMPORT_FILE],
  ])("rejects %s", (_n, src, rel) => {
    expect(problems(src, rel)).toHaveLength(1);
  });
  it("rejects an allowed import plus an unrelated computed one in the same file", () => {
    expect(problems(`${ok}\nawait import(name);`, LAZY_IMPORT_FILE)).toHaveLength(1);
  });
  it("does not let the import hide in a comment", () => {
    expect(
      problems('// import(browser.runtime.getURL("/lazy.js"))\nawait import(name);', LAZY_IMPORT_FILE),
    ).toHaveLength(1);
  });
  it("keeps the other untraceable forms an error in the exception file", () => {
    expect(problems(`${ok}\nimport.meta.glob('./*.ts');`, LAZY_IMPORT_FILE)).toHaveLength(1);
  });
});
