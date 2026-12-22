import assert from "node:assert/strict";
import test from "node:test";
import { measure } from "./lazyGraph.mjs";

// CIB-121. Synthetic in-memory builds: a lazy baseline must PASS every check it can verify, and each deliberately eager variant
// (the negative controls) must FAIL the specific check that guards it. These prove the measurement, not a real build.

// Built from parts so the scanner of tool-to-tool imports does not read these fixture strings as real imports.
const imp = (rel) => `${"imp"}${"ort"}${JSON.stringify(rel)};`;
const dyn = (rel) => `${"imp"}${"ort"}(${JSON.stringify(rel)});`;
const enc = (s) => new TextEncoder().encode(s);
const TS = "function createSourceFile(){}function createProgram(){}";

function baseline() {
  return new Map(
    Object.entries({
      "manifest.json": JSON.stringify({
        background: { service_worker: "background.js" },
        content_scripts: [{ js: ["content-scripts/content.js"] }],
      }),
      "background.js": 'import{a}from"./chunks/sw-1.js";a();',
      "chunks/sw-1.js": "export const a=()=>1;",
      "content-scripts/content.js": '(()=>{chrome.runtime.getURL("lazy.js")})();',
      "lazy.js": "export const lazy=1;",
      "offscreen.html": '<!doctype html><script type="module" src="/chunks/offscreen-1.js"></script>',
      "chunks/offscreen-1.js": `${TS}new Worker("/pyWorker.js");`,
      "pyWorker.js": 'importScripts("/pyright/codebaxEngine.js","/pyright/typeshed-stdlib.js");',
      "pyright/codebaxEngine.js": "var engine=1;",
      "pyright/typeshed-stdlib.js": "var types=1;",
    }).map(([k, v]) => [k, enc(v)]),
  );
}

const status = (assets) => Object.fromEntries(measure(assets).results.map((r) => [r.id, r.status]));
const variant = (path, text) => {
  const a = baseline();
  a.set(path, enc(text));
  return status(a);
};

test("lazy baseline passes every check", () => {
  const s = status(baseline());
  for (const [id, v] of Object.entries(s)) assert.equal(v, "PASS", id);
  assert.equal(Object.keys(s).length, 9);
});

test("baseline sizes split initial from lazy and by role", () => {
  const r = measure(baseline());
  const by = Object.fromEntries(r.files.map((f) => [f.path, f]));
  assert.equal(by["chunks/offscreen-1.js"].role, "typescript");
  assert.equal(by["chunks/offscreen-1.js"].initial, true);
  assert.equal(by["pyWorker.js"].initial, false);
  assert.equal(by["pyright/codebaxEngine.js"].role, "python-engine");
  assert.ok(r.totals["python-engine"].lazyRaw > 0 && r.totals["python-engine"].initialRaw === 0);
});

test("minified template-literal spelling of the Worker site is still an edge", () => {
  const a = baseline();
  a.set("chunks/offscreen-1.js", enc(`${TS}x=()=>new Worker(\`/pyWorker.js\`);`));
  const s = status(a);
  assert.equal(s.A5, "PASS");
  a.set("chunks/offscreen-1.js", enc(TS));
  assert.equal(status(a).A5, "FAIL");
});

test("negative: content script statically imports the TypeScript chunk", () => {
  const s = variant("content-scripts/content.js", imp("../chunks/offscreen-1.js"));
  assert.equal(s.A1, "FAIL");
  assert.equal(s.A2, "FAIL");
});

test("negative: content script lazily loads the TypeScript chunk (dynamic import) is caught by A2 only", () => {
  const s = variant("content-scripts/content.js", dyn("../chunks/offscreen-1.js"));
  assert.equal(s.A1, "PASS");
  assert.equal(s.A2, "FAIL");
});

test("negative: service worker statically imports the TypeScript chunk", () => {
  assert.equal(variant("background.js", imp("./chunks/offscreen-1.js")).A3, "FAIL");
});

test("negative: TypeScript chunk statically imports the Python worker (eager Python on a TS page)", () => {
  const s = variant("chunks/offscreen-1.js", `${TS}${imp("../pyWorker.js")}`);
  assert.equal(s.A4, "FAIL");
  assert.equal(s.A5, "FAIL");
});

test("negative: Python engine is named by a file other than the worker", () => {
  assert.equal(variant("chunks/offscreen-1.js", `${TS}fetch("/pyright/codebaxEngine.js")`).A6, "FAIL");
});

test("negative: Python worker bundles the TypeScript compiler (eager TS on a Python page)", () => {
  assert.equal(variant("pyWorker.js", `${TS}importScripts("/pyright/codebaxEngine.js");`).A7, "FAIL");
});

test("negative: TypeScript chunk statically imports the engine", () => {
  assert.equal(variant("chunks/offscreen-1.js", `${TS}${imp("../pyright/codebaxEngine.js")}`).A8, "FAIL");
});

test("negative: Python worker loads the engine from two sites", () => {
  assert.equal(
    variant("pyWorker.js", 'importScripts("/pyright/codebaxEngine.js");importScripts("/pyright/typeshed-stdlib.js");')
      .A9,
    "FAIL",
  );
});

test("engine-less build: engine checks are NOT_VERIFIED, never PASS", () => {
  const a = baseline();
  a.delete("pyright/codebaxEngine.js");
  a.delete("pyright/typeshed-stdlib.js");
  const s = status(a);
  assert.equal(s.A6, "NOT_VERIFIED");
  assert.equal(measure(a).engineInBuild, false);
});

test("missing Python worker and manifest scripts give NOT_VERIFIED, not PASS", () => {
  const a = baseline();
  a.delete("pyWorker.js");
  a.set("manifest.json", enc("{}"));
  const s = status(a);
  for (const id of ["A1", "A2", "A3", "A4", "A5", "A7", "A9"]) assert.equal(s[id], "NOT_VERIFIED", id);
});

// Declared-root completeness: a root the manifest names but the build lacks must never let a check report PASS.
const withoutFile = (p) => {
  const a = baseline();
  a.delete(p);
  return a;
};
const manifestWith = (a, m) => a.set("manifest.json", enc(JSON.stringify(m)));

test("absent declared content script: A1, A2, A4 are NOT_VERIFIED naming the root, never PASS", () => {
  const r = measure(withoutFile("content-scripts/content.js"));
  const by = Object.fromEntries(r.results.map((x) => [x.id, x]));
  for (const id of ["A1", "A2", "A4"]) {
    assert.equal(by[id].status, "NOT_VERIFIED", id);
    assert.match(by[id].note, /content-scripts\/content\.js/, id);
  }
  assert.equal(by.A3.status, "PASS");
});

test("absent declared service worker: A3, A4 are NOT_VERIFIED naming the root, never PASS", () => {
  const r = measure(withoutFile("background.js"));
  const by = Object.fromEntries(r.results.map((x) => [x.id, x]));
  for (const id of ["A3", "A4"]) {
    assert.equal(by[id].status, "NOT_VERIFIED", id);
    assert.match(by[id].note, /background\.js/, id);
  }
  assert.equal(by.A1.status, "PASS");
});

test("mixed roots: a real offender in a present content script still FAILs while another root is missing", () => {
  const a = baseline();
  manifestWith(a, {
    background: { service_worker: "background.js" },
    content_scripts: [{ js: ["content-scripts/content.js", "content-scripts/gone.js"] }],
  });
  a.set("content-scripts/content.js", enc(imp("../chunks/offscreen-1.js")));
  const s = status(a);
  assert.equal(s.A1, "FAIL");
  assert.equal(s.A2, "FAIL");
});

test("mixed roots: clean present root plus a missing one is NOT_VERIFIED, not PASS", () => {
  const a = baseline();
  manifestWith(a, {
    background: { service_worker: "background.js" },
    content_scripts: [{ js: ["content-scripts/content.js", "content-scripts/gone.js"] }],
  });
  const by = Object.fromEntries(measure(a).results.map((x) => [x.id, x]));
  assert.equal(by.A1.status, "NOT_VERIFIED");
  assert.match(by.A1.note, /gone\.js/);
});

test("mixed roots: offender reached from the service worker FAILs A3 and A4 while a content root is missing", () => {
  const a = withoutFile("content-scripts/content.js");
  a.set("background.js", enc(imp("./chunks/offscreen-1.js") + imp("./pyWorker.js")));
  const s = status(a);
  assert.equal(s.A3, "FAIL");
  assert.equal(s.A4, "FAIL");
});

test("A4: worker absent but a present engine is statically reachable from a remaining root FAILs naming the engine", () => {
  const a = withoutFile("pyWorker.js");
  a.delete("content-scripts/content.js");
  a.set("background.js", enc(imp("./pyright/codebaxEngine.js")));
  const a4 = measure(a).results.find((x) => x.id === "A4");
  assert.equal(a4.status, "FAIL");
  assert.deepEqual(a4.offenders, ["pyright/codebaxEngine.js"]);
});

test("A4: worker absent with no engine offender stays NOT_VERIFIED", () => {
  const a4 = measure(withoutFile("pyWorker.js")).results.find((x) => x.id === "A4");
  assert.equal(a4.status, "NOT_VERIFIED");
  assert.match(a4.note, /pyWorker\.js/);
});
