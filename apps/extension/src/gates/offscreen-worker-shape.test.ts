import { describe, expect, it } from "vitest";
import {
  lintOffscreenBundle,
  lintPyWorkerBundle,
  OFFSCREEN_PROFILE,
  PY_WORKER_PROFILE,
  PY_WORKER_URL,
  scanOffscreenBundle,
  TYPESCRIPT_PIN,
} from "../../scripts/offscreenAstLint.ts";
import { PY_WORKER_FILE } from "../indexer/py/pyWorkerFiles.ts";

// The one `Worker` construction the offscreen profile may recognise (ADR-0010 decision 5, founder decision 2026-12-04, Option A):
// `new Worker("/pyWorker.js")`. These tests pin the SHAPE RECOGNISER (a scan result), not the honouring of it, so every other
// construction, reference or spelling of `Worker` must leave no recognised site and an unexempted finding. Mutants and a non-vacuity
// control are required by founder condition C1: removing any one check of the recogniser turns a test red.
const SITE = 'new Worker("/pyWorker.js")';
const wrap = (...parts: string[]): string => `(function(){"use strict";${parts.join(";")}})();`;

function outcome(src: string, profile = OFFSCREEN_PROFILE) {
  const scan = scanOffscreenBundle(src, TYPESCRIPT_PIN.version, profile);
  expect(scan.parseProblem).toBeUndefined();
  const recognised = scan.findings.filter((f) => f.exemption === "offscreen-py-worker-construct");
  const unexempted = scan.findings.filter((f) => f.exemption === undefined);
  return { recognised: recognised.length, unexempted: unexempted.map((f) => f.detail) };
}
const accepted = (src: string): boolean => {
  const o = outcome(src);
  return o.recognised === 1 && o.unexempted.length === 0;
};

describe("the pinned URL comes from the shared constant", () => {
  it("is the root-relative published path of the built worker", () => {
    expect(PY_WORKER_FILE).toBe("pyWorker.js");
    expect(PY_WORKER_URL).toBe("/pyWorker.js");
    expect(SITE).toBe(`new Worker(${JSON.stringify(PY_WORKER_URL)})`);
  });
});

describe("offscreen Worker shape: positive", () => {
  it.each([
    ["a bare construction", wrap(`var w=${SITE}`)],
    ["a construction returned from a factory", wrap(`var f=()=>${SITE}`)],
    ["single quotes", wrap("var w=new Worker('/pyWorker.js')")],
    ["a substitution-free template literal", wrap("var w=new Worker(`/pyWorker.js`)")],
    ["an expression statement", wrap(SITE)],
  ])("recognises exactly one site in %s", (_n, src) => {
    expect(outcome(src)).toEqual({ recognised: 1, unexempted: [] });
  });
});

describe("offscreen Worker shape: non-vacuity (the recogniser is what accepts it)", () => {
  it("recognises nothing when the profile flag is off", () => {
    const o = outcome(wrap(`var w=${SITE}`), { ...OFFSCREEN_PROFILE, workerConstructShape: false });
    expect(o.recognised).toBe(0);
    expect(o.unexempted).toEqual(["reference to Worker"]);
  });
  it("is not recognised by the pyWorker profile, and the pyWorker lint fails the construction", () => {
    const src = wrap(`var w=${SITE}`);
    expect(outcome(src, PY_WORKER_PROFILE).recognised).toBe(0);
    expect(lintPyWorkerBundle(src).join("\n")).toContain("reference to Worker");
  });
  it("is reported as an error by the lint until something honours the shape", () => {
    expect(lintOffscreenBundle(wrap(`var w=${SITE}`)).join("\n")).toContain("reference to Worker");
  });
});

describe("offscreen Worker shape: mutants stay findings", () => {
  const mutants: [string, string][] = [
    ["no argument list", "new Worker"],
    ["parenthesized callee", 'new (Worker)("/pyWorker.js")'],
    ["no arguments", "new Worker()"],
    ["a variable URL", "new Worker(u)"],
    ["an options argument", 'new Worker("/pyWorker.js",{type:"module"})'],
    ["an undefined options argument", 'new Worker("/pyWorker.js",void 0)'],
    ["a spread argument", "new Worker(...a)"],
    ["a template with a substitution", `new Worker(\`/pyWorker.\${e}\`)`],
    ["a concatenated URL", 'new Worker("/py"+"Worker.js")'],
    ["a folded fromCharCode URL", "new Worker(String.fromCharCode(47)+u)"],
    ["a different URL", 'new Worker("/other.js")'],
    ["a relative URL", 'new Worker("pyWorker.js")'],
    ["a URL with a query", 'new Worker("/pyWorker.js?x")'],
    ["an absolute extension URL", 'new Worker("chrome-extension://abc/pyWorker.js")'],
    ["a remote URL", 'new Worker("https://evil.example/pyWorker.js")'],
    ["a different case", 'new Worker("/pyworker.js")'],
    ["an empty URL", 'new Worker("")'],
    ["a new URL form", 'new Worker(new URL("/pyWorker.js",location.href))'],
    ["a tagged template", "new Worker`/pyWorker.js`"],
    ["a call without new", 'Worker("/pyWorker.js")'],
    ["a typeof reference", "typeof Worker"],
    ["globalThis.Worker", 'new globalThis.Worker("/pyWorker.js")'],
    ["self.Worker", 'new self.Worker("/pyWorker.js")'],
    ["a computed member", 'new self["Worker"]("/pyWorker.js")'],
    ["a folded member name", 'new self["Wor"+"ker"]("/pyWorker.js")'],
    ["an alias then a construction", `var W=Worker;new W("/pyWorker.js")`],
    ["Reflect.construct", 'Reflect.construct(Worker,["/pyWorker.js"])'],
    ["a bare reference", "g(Worker)"],
    ["SharedWorker", 'new SharedWorker("/pyWorker.js")'],
    ["a shadowing parameter", 'function f(Worker){return new Worker("/pyWorker.js")}'],
    ["a shadowing variable", 'var Worker=function(){};new Worker("/pyWorker.js")'],
    ["a shadowing let in a block", '{let Worker=1;new Worker("/pyWorker.js")}'],
    ["a shadowing catch variable", 'try{}catch(Worker){new Worker("/pyWorker.js")}'],
    ["a shadowing class", 'class Worker{}new Worker("/pyWorker.js")'],
    ["a shadowing destructure", 'var{Worker}=g;new Worker("/pyWorker.js")'],
    ["a with statement redirecting the name", 'with(o){new Worker("/pyWorker.js")}'],
    ["a string naming Worker", 'g("Worker")'],
    ["an object key", "g({Worker:1})"],
  ];
  it.each(mutants)("rejects %s", (_n, code) => {
    expect(accepted(wrap(code))).toBe(false);
  });
  it("rejects a mutant even beside the one good site (it must not borrow the exemption)", () => {
    for (const [, code] of mutants) expect(accepted(wrap(SITE, code))).toBe(false);
  });
  it("counts a second construction of the approved shape as two recognised sites (the build requires exactly one)", () => {
    expect(outcome(wrap(SITE, SITE))).toEqual({ recognised: 2, unexempted: [] });
  });
});
