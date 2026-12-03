import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { PY_WORKER_URL } from "../../scripts/offscreenAstLint.ts";
import { pyWorkerVerified } from "../../scripts/pyBuildChecks.ts";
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

describe("the shipped sources hold exactly one Worker construction (ADR-0010 decision 2, Option A)", () => {
  const files = [...sourceFiles("entrypoints"), ...sourceFiles("src")];
  const refs = files.flatMap((f) => workerReferences(f).map((r) => ({ file: f, ...r })));

  it("is a single reference, a construction, in the offscreen entry", () => {
    expect(refs.map((r) => `${r.file}:${r.name}:${r.construct !== undefined}`)).toEqual([
      "entrypoints/offscreen/main.ts:Worker:true",
    ]);
  });
  it("passes exactly one string literal equal to the published worker path", () => {
    const site = refs[0]?.construct;
    expect(site?.arguments).toHaveLength(1);
    const [arg] = site?.arguments ?? [];
    expect(arg !== undefined && ts.isStringLiteral(arg) ? arg.text : undefined).toBe(PY_WORKER_URL);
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
