import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { PY_WORKER_URL } from "../../scripts/offscreenAstLint.ts";
import { pyWorkerVerified } from "../../scripts/pyBuildChecks.ts";
import { ANALYZER_WORKER_PATH } from "../analyzer/workerPort.ts";
import { PY_ENGINE_URLS, PY_WORKER_FILE } from "../indexer/py/pyWorkerFiles.ts";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(path.join(pkg, dir), { withFileTypes: true }).flatMap((d) => {
    const rel = path.posix.join(dir, d.name);
    if (d.isDirectory()) return sourceFiles(rel);
    return /\.ts$/.test(d.name) && !/\.test\.ts$/.test(d.name) ? [rel] : [];
  });
}

/** Every identifier named `Worker` or `SharedWorker`, with whether it is the callee of `new`. */
function workerReferences(rel: string): { name: string; construct: ts.NewExpression | undefined }[] {
  const sf = ts.createSourceFile(rel, fs.readFileSync(path.join(pkg, rel), "utf8"), ts.ScriptTarget.Latest, true);
  const out: { name: string; construct: ts.NewExpression | undefined }[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && (n.text === "Worker" || n.text === "SharedWorker")) {
      const p = n.parent;
      out.push({ name: n.text, construct: ts.isNewExpression(p) && p.expression === n ? p : undefined });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

// The Worker constructions of the shipped sources, each with the one literal URL it must pass. Chromium builds contain only the first:
// the offscreen document's Python worker (ADR-0010 decision 2, Option A). The other two exist for Firefox only (CIB-152, ADR-0008
// section 14): the Firefox analyzer Worker's own nested Python worker (entrypoints/analyzerWorker.ts, `include: ["firefox"]`), and
// the event page's construction of that analyzer Worker, in the `import.meta.env.FIREFOX` branch of the background, which a
// Chromium build folds away. That the Chromium build really holds no Firefox site is checked on the built files by check-built
// (`backgroundWorkerErrors` and the profile-bound coverage of analyzerWorker.js in src/gates/manifest-lint.ts).
const WORKER_SITES: readonly (readonly [file: string, url: string])[] = [
  ["entrypoints/analyzerWorker.ts", PY_WORKER_URL],
  ["entrypoints/background.ts", `/${ANALYZER_WORKER_PATH}`],
  ["entrypoints/offscreen/main.ts", PY_WORKER_URL],
];

describe("the shipped sources hold exactly the listed Worker constructions (ADR-0010 Option A; ADR-0008 section 14)", () => {
  const files = [...sourceFiles("entrypoints"), ...sourceFiles("src")];
  const refs = files.flatMap((f) => workerReferences(f).map((r) => ({ file: f, ...r })));

  it("every reference is a construction, one per listed file, and nothing else names Worker or SharedWorker", () => {
    expect(refs.map((r) => `${r.file}:${r.name}:${r.construct !== undefined}`).sort()).toEqual(
      WORKER_SITES.map(([file]) => `${file}:Worker:true`),
    );
  });
  it.each(WORKER_SITES)("%s passes exactly one string literal, %s", (file, url) => {
    const site = refs.find((r) => r.file === file)?.construct;
    expect(site?.arguments).toHaveLength(1);
    const [arg] = site?.arguments ?? [];
    expect(arg !== undefined && ts.isStringLiteral(arg) ? arg.text : undefined).toBe(url);
  });
  it("the Firefox analyzer Worker entry is built for Firefox only", () => {
    const src = fs.readFileSync(path.join(pkg, "entrypoints", "analyzerWorker.ts"), "utf8");
    expect(src).toMatch(/\binclude:\s*\["firefox"\]/);
    expect(fs.existsSync(path.join(pkg, "entrypoints", `${ANALYZER_WORKER_PATH.replace(/\.js$/, "")}.ts`))).toBe(true);
  });
  it("names a file the build produces: the worker entrypoint exists and the URL is its published name", () => {
    expect(fs.existsSync(path.join(pkg, "entrypoints", "pyWorker.ts"))).toBe(true);
    expect(PY_WORKER_URL).toBe(`/${PY_WORKER_FILE}`);
  });
});

describe("pyWorkerVerified: the input to the offscreen allowance", () => {
  const GOOD = `(function(){"use strict";importScripts(${PY_ENGINE_URLS.map((u) => JSON.stringify(u)).join(",")});self.onmessage=e=>{self.postMessage(e.data,[])};})();`;
  const verified = (files: string[], read: (rel: string) => string): boolean => pyWorkerVerified(files, read);

  it("is true for a built pyWorker.js that passes its own profile", () => {
    expect(verified([PY_WORKER_FILE], () => GOOD)).toBe(true);
  });
  it("is false when the file is not in the build, even if it could be read", () => {
    expect(verified(["offscreen.html"], () => GOOD)).toBe(false);
  });
  it("is false when the worker fails its profile (a network name, an extra importScripts, a Worker site)", () => {
    for (const extra of ["fetch(u)", 'importScripts("/x.js")', 'new Worker("/pyWorker.js")', "eval(x)"])
      expect(verified([PY_WORKER_FILE], () => GOOD.replace("self.onmessage", `${extra};self.onmessage`))).toBe(false);
  });
  it("is false when the file cannot be read or parsed", () => {
    expect(
      verified([PY_WORKER_FILE], () => {
        throw new Error("EACCES");
      }),
    ).toBe(false);
    expect(verified([PY_WORKER_FILE], () => "function(")).toBe(false);
  });
});
