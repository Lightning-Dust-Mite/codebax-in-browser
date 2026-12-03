import fs from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { PY_WORKER_PROFILE, scanOffscreenBundle, TYPESCRIPT_PIN } from "../../scripts/offscreenAstLint.ts";
import { PY_ENGINE_FILES, PY_ENGINE_URLS, PY_WORKER_FILE } from "../indexer/py/pyWorkerFiles.ts";
import { uncoveredScriptFiles } from "./manifest-lint.ts";
import { pyEngineState } from "./py-engine-state.ts";

const read = (rel: string): string => fs.readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");

describe("coverage: pyWorker.js and the two engine files, nothing else", () => {
  const manifest = {
    background: { service_worker: "background.js" },
    content_scripts: [{ matches: ["https://github.com/*"], js: ["content-scripts/content.js"] }],
  };
  const base = [
    "manifest.json",
    "offscreen.html",
    "background.js",
    "content-scripts/content.js",
    "lazy.js",
    "chunks/o.js",
  ];
  const covered = (files: readonly string[]): string[] => uncoveredScriptFiles(manifest, ["/chunks/o.js"], files);

  it("names the files from the shared constants", () => {
    expect(PY_WORKER_FILE).toBe("pyWorker.js");
    expect(PY_ENGINE_FILES).toEqual(["pyright/codebaxEngine.js", "pyright/typeshed-stdlib.js"]);
    expect(PY_ENGINE_URLS.map((u) => u.slice(1))).toEqual([...PY_ENGINE_FILES]);
  });
  it("covers pyWorker.js, and the engine files when present", () => {
    expect(covered([...base, PY_WORKER_FILE])).toEqual([]);
    expect(covered([...base, PY_WORKER_FILE, ...PY_ENGINE_FILES])).toEqual([]);
  });
  it.each([
    ["an undeclared extra script", "extra-worker.js"],
    ["a second worker script", "pyWorker2.js"],
    ["the worker at another path", "chunks/pyWorker.js"],
    ["the worker with another case", "PyWorker.js"],
    ["a module worker file", "pyWorker.mjs"],
    ["a shared chunk of the worker", "chunks/shared-abc.js"],
    ["another file under pyright/", "pyright/other.js"],
    ["a data file under pyright/", "pyright/typeshed.json"],
    ["a wasm file", "pyright/engine.wasm"],
    ["the engine file at another path", "codebaxEngine.js"],
  ])("fails %s", (_name, file) => {
    expect(covered([...base, PY_WORKER_FILE, ...PY_ENGINE_FILES, file]).join("\n")).toContain(file);
  });
});

describe("py engine state: INCLUDED / NOT_INCLUDED / FAIL, never PASS", () => {
  const files = ["manifest.json", "pyWorker.js"];
  it("reports an engine-less build as NOT_INCLUDED, explicitly not a PASS, without an error", () => {
    for (const build of [files, ["manifest.json"]]) {
      const r = pyEngineState(build);
      expect(r.state).toBe("NOT_INCLUDED");
      expect(r.errors).toEqual([]);
      expect(r.lines.join("\n")).toContain("NOT_INCLUDED");
      expect(r.lines.join("\n")).toContain("not a PASS");
      expect(r.lines.join("\n")).not.toContain("PASS)");
    }
  });
  it("reports both files with the worker as INCLUDED, with content NOT_VERIFIED", () => {
    const r = pyEngineState([...files, ...PY_ENGINE_FILES]);
    expect(r.state).toBe("INCLUDED");
    expect(r.errors).toEqual([]);
    expect(r.lines.join("\n")).toContain("NOT_VERIFIED");
  });
  it.each([
    ["only the engine file", [...files, "pyright/codebaxEngine.js"]],
    ["only the typeshed file", [...files, "pyright/typeshed-stdlib.js"]],
    ["both files without the worker", ["manifest.json", ...PY_ENGINE_FILES]],
    ["an extra file under pyright/", [...files, ...PY_ENGINE_FILES, "pyright/codebaxEngine.js.map"]],
    ["an extra file under pyright/ without the engine", [...files, "pyright/readme.txt"]],
  ])("reports %s as FAIL", (_name, build) => {
    const r = pyEngineState(build);
    expect(r.state).toBe("FAIL");
    expect(r.errors.length).toBeGreaterThan(0);
  });
});

describe("the entrypoint source and the check-built wiring", () => {
  // The built file is linted in CI; this lints the TRANSPILED entrypoint with the same profile (types and `declare` erased).
  const js = ts.transpileModule(read("entrypoints/pyWorker.ts"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  const scan = scanOffscreenBundle(js, TYPESCRIPT_PIN.version, PY_WORKER_PROFILE);
  it("has exactly one importScripts call of the two pinned literals, in order, and nothing else the profile bans", () => {
    expect(scan.findings.filter((f) => f.exemption === "pyworker-import-scripts")).toHaveLength(1);
    // The only other findings are the source's own `export default` and its static import of startPyWorker, which the bundler removes.
    expect(scan.findings.filter((f) => f.exemption === undefined).map((f) => f.rule)).toEqual([
      "export",
      "static import",
    ]);
    const sf = ts.createSourceFile("pyWorker.ts", read("entrypoints/pyWorker.ts"), ts.ScriptTarget.Latest, true);
    const calls: string[][] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "importScripts")
        calls.push(n.arguments.map((a) => (ts.isStringLiteral(a) ? a.text : "?")));
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(calls).toEqual([[...PY_ENGINE_URLS]]);
  });
  it("does not construct a Worker, load a module or touch the manifest", () => {
    const src = read("entrypoints/pyWorker.ts");
    expect(src).not.toMatch(/\bnew\s+Worker\b|\bimport\s*\(|\bfetch\b|\beval\b/);
    const config = read("wxt.config.ts");
    expect(config).not.toContain("pyWorker");
    expect(config).not.toContain("pyright");
    expect(config).not.toContain("content_security_policy");
    expect(config).toContain('resources: ["lazy.js"]');
  });
  it("check-built.ts lints pyWorker.js with its own profile, keeps the offscreen lint and reports the engine state", () => {
    const text = read("scripts/check-built.ts");
    expect(text).toContain("builtPyWorkerLint(");
    expect(text).toContain("pyEngineState(allFiles)");
    expect(text).toContain("builtOffscreenLint(installedTypescript");
    expect(text).toContain("PY_WORKER_FILE");
  });
});
