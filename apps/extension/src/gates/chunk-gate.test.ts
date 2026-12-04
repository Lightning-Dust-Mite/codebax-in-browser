import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EXPECTED_CONTENT_SECURITY_POLICY } from "./extensionPagesCsp.ts";
import { contentImportProblems, lazyImportCount, lintChunk, lintManifest } from "./manifest-lint.ts";
import { CHUNK_BUDGET_GZ_BYTES, evaluateChunkSize, LAZY_CHUNK_FILE } from "./size-gate.ts";

describe("evaluateChunkSize", () => {
  it("accepts bootstrap + chunk within 50 KiB", () => {
    const r = evaluateChunkSize((rel) => (rel === LAZY_CHUNK_FILE ? 2000 : null), 3000);
    expect(r.ok).toBe(true);
    expect(r.totalGz).toBe(5000);
  });
  it("accepts exactly the budget and rejects one byte over (negative control)", () => {
    expect(evaluateChunkSize(() => CHUNK_BUDGET_GZ_BYTES - 100, 100).ok).toBe(true);
    const over = evaluateChunkSize(() => CHUNK_BUDGET_GZ_BYTES - 99, 100);
    expect(over.ok).toBe(false);
    expect(over.errors.join()).toContain("exceed");
  });
  it("rejects a chunk that alone exceeds the budget even with a tiny bootstrap", () => {
    expect(evaluateChunkSize(() => CHUNK_BUDGET_GZ_BYTES + 1, 0).ok).toBe(false);
  });
  it("fails closed when the chunk artifact is missing", () => {
    const r = evaluateChunkSize(() => null, 100);
    expect(r.ok).toBe(false);
    expect(r.errors.join()).toContain(LAZY_CHUNK_FILE);
  });
});

// Credential-shaped fixtures are assembled at run time: the CI tracked-file scan rejects these literals in source.
const FAKE = {
  ghp: ["gh", "p_", "abcdefghijklmnopqrstuvwxyz0123456789"].join(""),
  pat: ["github", "_pat_", "abcdefghijklmnopqrstuvwxyz_0123"].join(""),
  aws: ["AK", "IA", "ABCDEFGHIJKLMNOP"].join(""),
  key: ["-----BEGIN ", "RSA PRIVATE KEY", "-----"].join(""),
};

describe("lintChunk", () => {
  it("accepts a plain bundle", () => {
    expect(lintChunk("(function(){return 1})()")).toEqual([]);
  });
  it.each([
    ["node module", 'require("node:fs")', "node:"],
    ["typescript residue", "ts.createProgram(x)", "TypeScript"],
    ["eval", "eval(x)", "eval"],
    ["fetch", "fetch(u)", "network"],
    ["postMessage", "window.postMessage(1,'*')", "network"],
    ["XMLHttpRequest", "new XMLHttpRequest()", "network"],
    ["EventSource", "new EventSource(u)", "network"],
    ["importScripts", "importScripts(u)", "network"],
    ["dynamic import()", 'import("./other.js")', "import()"],
    ["dynamic import() of a computed URL", "import(browser.runtime.getURL(p))", "import()"],
    ["minified dynamic import()", "a=()=>import(x)", "import()"],
    ["a comment mentioning import( (conservative: raw text is linted)", "var a=1;/* import(x) */", "import()"],
    ["hostile: regex literal ending in an escaped slash before import", "var r=/a\\//;import(u);", "import()"],
    ["hostile: regex literals with comment openers before import", "var r=/[/*]/;import(u);var q=/[*/]/;", "import()"],
    ["hostile: regex literal then eval", 'var r=/[/*]/;eval("1");var q=/[*/]/;', "eval/Function"],
    ["hostile: regex literal then fetch", "var r=/a\\//;fetch(u);", "network"],
    ["hostile: regex literal then location assignment", "var r=/a\\//;location.href=u;", "navigate"],
    ["hostile: regex literal then static import", 'var r=/a\\//;\nimport{a}from"./x.js";', "static import"],
    [
      "hostile: regex literal then window.fetch",
      "var r=/[/*]/;window.fetch(u);var q=/[*/]/;",
      "window/self/globalThis",
    ],
    [
      "hostile: regex literal then document.cookie",
      "var r=/[/*]/;var c=document.cookie;var q=/[*/]/;",
      "document.cookie",
    ],
    ["hostile: regex literal then extension API", "var r=/a\\//;chrome.runtime.id;", "extension APIs"],
    ["import with a block comment before the parenthesis", "a=()=>import/*x*/(u)", "import()"],
    ["import with a line comment and newline before the parenthesis", "a=()=>import //x\n(u)", "import()"],
    ["import with comments around a remote URL argument", 'import/**/(/*c*/"./x.js")', "import()"],
    ["window.fetch reference", "var f=window.fetch;f(u)", "window/self/globalThis"],
    ["self bracket fetch", 'self["fetch"](u)', "window/self/globalThis"],
    ["globalThis.eval", "globalThis.eval(x)", "window/self/globalThis"],
    ["globalThis.XMLHttpRequest", "new globalThis.XMLHttpRequest()", "window/self/globalThis"],
    ["window.open", "window.open(u)", "window/self/globalThis"],
    ["window.location access", "window.location=u", "window/self/globalThis"],
    ["bare Function(", "Function('return 1')()", "eval/Function"],
    ["indirect eval", "(0,eval)('1')", "eval/Function"],
    ["new Image beacon", "new Image().src=u", "network"],
    ["location.href assignment", "location.href=u", "navigate"],
    ["location assignment", "location=u", "navigate"],
    ["location.assign", "location.assign(u)", "navigate"],
    ["document.cookie", "var c=document.cookie", "document.cookie"],
    ["chrome.runtime", "chrome.runtime.sendMessage(1)", "extension APIs"],
    ["browser.runtime", 'browser.runtime.getURL("/x")', "extension APIs"],
    ["aliased runtime", "a.runtime.id", "extension APIs"],
    ["chrome.storage", "chrome.storage.local.get()", "extension APIs"],
    ["static import (line start)", 'import { a } from "./x.js";\nrun(a)', "static import"],
    ["static import (minified)", 'run();import{a}from"./x.js";', "static import"],
    ["static import (default)", 'x();import a from"./x.js"', "static import"],
    ["side-effect import", 'x();import"./x.js"', "static import"],
    ["namespace import", "x();import*as a from'./x.js'", "static import"],
    ["https URL", 'var u="https://api.github.com/repos"', "URL https://api.github.com/repos"],
    ["codeload URL", 'var u="https://codeload.github.com/o/r/tar.gz/x"', "URL"],
    ["wss URL", 'var u="wss://example.test/s"', "URL wss://example.test/s"],
    ["extension URL", 'var u="chrome-extension://abc/offscreen.html"', "URL chrome-extension://abc/offscreen.html"],
    ["GitHub token", `var t="${FAKE.ghp}"`, "credential"],
    ["fine-grained PAT", `var t="${FAKE.pat}"`, "credential"],
    ["AWS key id", `var t="${FAKE.aws}"`, "credential"],
    ["private key", `var t="${FAKE.key}"`, "credential"],
    ["bearer header value", 'var h="Bearer abcdef0123456789"', "credential"],
    ["Authorization header", 'h.set("Authorization",x)', "credential"],
    ["offscreen document", 'var f="offscreen.html"', "private extension files"],
    ["background worker", 'var f="background.js"', "private extension files"],
    ["indexer path", 'var f="src/indexer/ts/host"', "private extension files"],
    ["TypeScript lib file", 'var f="lib.es2022.d.ts"', "private extension files"],
    ["analyzer host identifier", "var a=analyzerHost", "private extension files"],
    ["shard store", "var a=shardStore", "private extension files"],
  ])("rejects %s", (_n, src, fragment) => {
    expect(lintChunk(src).join()).toContain(fragment);
  });
});

describe("lintChunk accepts what the chunk legitimately contains", () => {
  it.each([
    ["an object key named data", "var a={data:1,token:2};"],
    ["import.meta", "var u=import.meta.env;"],
    ["a word import in a string", 'var m="please import a file";'],
    ["property named imports", "var a=x.imports;"],
    ["a protocol check without a URL", 'if(u.protocol!=="https:")return null;'],
    ["a regex with slashes", "var r=/a\\/b\\//;"],
    ["a method named import", "x.import(y)"],
    ["location read", "var h=location.href;return h==='x'||location.hash==='y'"],
    ["an arrow function body", "var f=()=>({kind:'token',line:1});"],
  ])("accepts %s", (_n, src) => {
    expect(lintChunk(src)).toEqual([]);
  });
});

describe("content bundle import() rule (ADR-0009)", () => {
  const ok = 'x.then(()=>import(Ne.runtime.getURL("/lazy.js")))';
  it("accepts no import at all, and exactly the getURL lazy import (any alias, any quote)", () => {
    expect(contentImportProblems("run()")).toEqual([]);
    expect(contentImportProblems(ok)).toEqual([]);
    expect(contentImportProblems("import(browser.runtime.getURL('/lazy.js'))")).toEqual([]);
    expect(contentImportProblems("import(a.b.runtime.getURL(`/lazy.js`))")).toEqual([]);
    expect(contentImportProblems("var u=import.meta.url")).toEqual([]);
  });
  it("a comment mentioning import() is reported (conservative: raw text, no comment stripping)", () => {
    expect(contentImportProblems("run();/* import(u) */").join()).toContain("other than");
  });
  it("the legit load after regex literals is still accepted and counted exactly once", () => {
    const src = `var r=/\\//g;var q=/[/*]/;${ok};var z=/[*/]/;`;
    expect(contentImportProblems(src)).toEqual([]);
    expect(lazyImportCount(src)).toBe(1);
  });
  it("counts lazy imports", () => {
    expect(lazyImportCount("run()")).toBe(0);
    expect(lazyImportCount(ok)).toBe(1);
    expect(lazyImportCount(`${ok};${ok}`)).toBe(2);
    expect(lazyImportCount(`/*${ok}*/`)).toBe(1); // conservative: raw text counts a commented-out copy
    expect(lazyImportCount('x=import/*c*/(Ne.runtime.getURL("/lazy.js"))')).toBe(1);
  });
  it.each([
    ["a second lazy import", `${ok};${ok}`, "more than one"],
    ["a comment between import and the parenthesis", "x=()=>import/*x*/(u)", "other than"],
    ["a line comment and newline between import and the parenthesis", "x=()=>import //x\n(u)", "other than"],
    ["a comment inside a second, hidden import", `${ok};import/**/(Ne.runtime.getURL("/lazy.js"))`, "more than one"],
    ["a commented-out lazy import does not excuse a real foreign one", `/*${ok}*/;import(u)`, "other than"],
    [
      "hostile: regex literal ending in an escaped slash before a foreign import",
      "var r=/a\\//;import(u);",
      "other than",
    ],
    [
      "hostile: regex literals with comment openers around a foreign import",
      "var r=/[/*]/;import(u);var q=/[*/]/;",
      "other than",
    ],
    ["hostile: regex literal before a static import", 'var r=/a\\//;\nimport{a}from"./x.js"', "static import"],
    ["hostile: foreign import after the legit load and a regex", `${ok};var r=/a\\//;import(u);`, "other than"],
    ["another path", 'import(Ne.runtime.getURL("/background.js"))', "other than"],
    ["a variable path", "import(Ne.runtime.getURL(p))", "other than"],
    ["a literal local import", 'import("./x.js")', "other than"],
    ["a remote import", 'import("https://evil.example/a.js")', "other than"],
    ["a computed import", "import(u)", "other than"],
    ["an expression around getURL", 'import(Ne.runtime.getURL("/lazy.js")+q)', "other than"],
    ["the lazy import plus another import", `${ok};import(u)`, "other than"],
    ["a static import", 'import{a}from"./x.js";run(a)', "static import"],
  ])("rejects %s", (_n, src, fragment) => {
    expect(contentImportProblems(src).join()).toContain(fragment);
  });
  it("lintManifest applies the rule to every declared content script", () => {
    const m = {
      manifest_version: 3,
      permissions: ["offscreen"],
      host_permissions: ["https://codeload.github.com/*"],
      content_security_policy: EXPECTED_CONTENT_SECURITY_POLICY,
      content_scripts: [{ matches: ["https://github.com/*"], js: ["content-scripts/content.js"] }],
      web_accessible_resources: [{ resources: ["lazy.js"], matches: ["https://github.com/*"], use_dynamic_url: true }],
    };
    const base = 'noScriptStartedPostMessage:!0;noScriptStartedPostMessage||window.postMessage("x","*");';
    expect(lintManifest(m, () => `${base}${ok}`)).toEqual([]);
    expect(lintManifest(m, () => `${base}import(u)`).join()).toContain(
      "content-scripts/content.js: content script contains an import()",
    );
  });
});

describe("lazy.js is the only web-accessible file", () => {
  const base = {
    manifest_version: 3,
    permissions: ["offscreen"],
    host_permissions: ["https://codeload.github.com/*"],
    content_security_policy: EXPECTED_CONTENT_SECURITY_POLICY,
    content_scripts: [{ matches: ["https://github.com/*"], js: ["content-scripts/content.js"] }],
  };
  const bundle = 'noScriptStartedPostMessage:!0;noScriptStartedPostMessage||window.postMessage("x","*");';
  const war = (resources: string[]) => [{ resources, matches: ["https://github.com/*"], use_dynamic_url: true }];
  it("accepts exactly lazy.js", () => {
    expect(lintManifest({ ...base, web_accessible_resources: war([LAZY_CHUNK_FILE]) }, () => bundle)).toEqual([]);
  });
  it("rejects any other web-accessible file, so nothing else can be exposed", () => {
    for (const r of ["offscreen.html", "background.js", "manifest.json", "*", "chunks/shared.js"])
      expect(lintManifest({ ...base, web_accessible_resources: war([r]) }, () => bundle).join(), r).toContain(
        "web_accessible_resources",
      );
  });
  it("rejects a manifest without the WAR entry (the chunk could not load)", () => {
    expect(lintManifest(base, () => bundle).join()).toContain("web_accessible_resources is required");
  });
  it("the built manifest lists exactly lazy.js (checked when a build exists)", () => {
    const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.output/chrome-mv3/manifest.json");
    if (!fs.existsSync(file)) return;
    const manifest = JSON.parse(fs.readFileSync(file, "utf8")) as { web_accessible_resources?: unknown };
    expect(manifest.web_accessible_resources).toEqual(war([LAZY_CHUNK_FILE]));
  });
});
