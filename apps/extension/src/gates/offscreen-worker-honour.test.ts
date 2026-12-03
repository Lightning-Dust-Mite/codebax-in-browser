import { describe, expect, it } from "vitest";
import {
  analyzeOffscreenBundle,
  builtOffscreenLint,
  lintOffscreenBundle,
  type OffscreenLintContext,
  TYPESCRIPT_PIN,
} from "../../scripts/offscreenAstLint.ts";

// Honouring the one `new Worker("/pyWorker.js")` (ADR-0010 decision 5, Option A, founder condition C1). The shape recogniser is pinned in
// offscreen-worker-shape.test.ts; here the AUTHORISATION is pinned: the site counts only against a verified pyWorker.js, exactly once,
// and never relaxes any other finding. The compiler is not bundled in these fixtures (its own counts are covered in
// offscreen-allowlist.test.ts), so compiler trust is not in play unless a test adds the markers.
const SITE = 'new Worker("/pyWorker.js")';
const wrap = (...parts: string[]): string => `(function(){"use strict";${parts.join(";")}})();`;
const VERIFIED: OffscreenLintContext = { pyWorkerVerified: true };
const WORKER_ID = "offscreen-py-worker-construct";

describe("honoured against a verified pyWorker.js", () => {
  it("accepts exactly one site and reports it as identity-bound evidence", () => {
    const a = analyzeOffscreenBundle(wrap(`var f=()=>${SITE}`), undefined, VERIFIED);
    expect(a.errors).toEqual([]);
    expect(a.evidence).toEqual([`exempt identity-bound shape "${WORKER_ID}": 1 (expected 1)`]);
  });
  it("logs the evidence line for CI through the build wiring", () => {
    const lines: string[] = [];
    const src = wrap(SITE);
    expect(builtOffscreenLint({ version: "x", librarySha256: "y" }, (l) => lines.push(l), VERIFIED)(src)).toEqual([]);
    expect(lines.at(-1)).toBe(`offscreen lint: exempt identity-bound shape "${WORKER_ID}": 1 (expected 1)`);
  });
});

describe("not honoured without a verified pyWorker.js", () => {
  it.each([
    ["no context (the default)", undefined],
    ["pyWorkerVerified false", { pyWorkerVerified: false }],
    ["requireWorkerSite only", { requireWorkerSite: true }],
    ["an empty context", {}],
  ] as const)("rejects the site with %s and says why", (_n, context) => {
    const errors = lintOffscreenBundle(wrap(SITE), undefined, context).join("\n");
    expect(errors).toContain("reference to Worker");
    expect(errors).toContain("pyWorker.js is in the build and passes its own lint profile");
  });
});

describe("the count is exact", () => {
  it("rejects a verified chunk with no site", () => {
    expect(lintOffscreenBundle(wrap("var a=1"), undefined, VERIFIED).join("\n")).toContain(
      `"${WORKER_ID}": found 0, expected 1`,
    );
  });
  it("rejects a chunk with no site when the build requires one, verified or not", () => {
    expect(lintOffscreenBundle(wrap("var a=1"), undefined, { requireWorkerSite: true }).join("\n")).toContain(
      `"${WORKER_ID}": found 0, expected 1`,
    );
  });
  it("does not demand a site from a plain chunk with no context", () => {
    expect(lintOffscreenBundle(wrap("var a=1"))).toEqual([]);
  });
  it("rejects two sites", () => {
    expect(lintOffscreenBundle(wrap(SITE, `var g=()=>${SITE}`), undefined, VERIFIED).join("\n")).toContain(
      `"${WORKER_ID}": found 2, expected 1`,
    );
  });
});

describe("the allowance is one shape only: everything else still fails with a verified pyWorker.js", () => {
  const mutants: [string, string][] = [
    ["an options argument", 'new Worker("/pyWorker.js",{type:"module"})'],
    ["another URL", 'new Worker("/other.js")'],
    ["a computed URL", "new Worker(u)"],
    ["a concatenated URL", 'new Worker("/py"+"Worker.js")'],
    ["no new", 'Worker("/pyWorker.js")'],
    ["globalThis.Worker", 'new globalThis.Worker("/pyWorker.js")'],
    ["an alias", "var W=Worker;new W('/pyWorker.js')"],
    ["SharedWorker", 'new SharedWorker("/pyWorker.js")'],
    ["a shadowing parameter", 'function f(Worker){return new Worker("/pyWorker.js")}'],
    ["a with statement", 'with(o){new Worker("/pyWorker.js")}'],
    ["importScripts", 'importScripts("/pyright/codebaxEngine.js")'],
    ["fetch", "fetch(u)"],
    ["eval", "eval(x)"],
    ["WebAssembly", "WebAssembly.instantiate(b)"],
  ];
  it.each(mutants)("rejects %s beside the one good site", (_n, code) => {
    expect(lintOffscreenBundle(wrap(SITE, code), undefined, VERIFIED).length).toBeGreaterThan(0);
  });
  it.each(mutants)("rejects %s alone, so it cannot stand in for the site", (_n, code) => {
    expect(lintOffscreenBundle(wrap(code), undefined, VERIFIED).length).toBeGreaterThan(0);
  });
});

describe("independent of compiler trust", () => {
  const MARKERS = `var a={createLanguageService:1,SyntaxKind:2};var v="${TYPESCRIPT_PIN.version}";`;
  it("keeps the compiler mismatch an error and does not let a good site hide it", () => {
    const errors = lintOffscreenBundle(`${MARKERS}${wrap(SITE)}`, undefined, VERIFIED).join("\n");
    expect(errors).toContain("does not match the pin");
    expect(errors).not.toContain("reference to Worker");
  });
});
