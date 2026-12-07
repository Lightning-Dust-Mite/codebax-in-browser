import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EXPECTED_CONTENT_SECURITY_POLICY } from "./extensionPagesCsp.ts";
import {
  CHUNK_ASSIGN,
  CHUNK_EXTENSION_API,
  CHUNK_EXTENSION_GLOBAL,
  CHUNK_LOCATION_OTHER,
  CHUNK_LOCATION_TARGET,
  CHUNK_NAVIGATION_DENY,
  CHUNK_RELOAD,
  CHUNK_SEND,
  type ChunkCallAllowance,
  chunkCallCounts,
  contentImportProblems,
  LAZY_CHUNK_CALLS,
  lazyImportCount,
  lintChunk,
  lintManifest,
  NO_CHUNK_CALLS,
} from "./manifest-lint.ts";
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

// The three approved call shapes (minified forms as the build is expected to emit them) and the allowance model of lintChunk.
const SEND = "e=>chrome.runtime.sendMessage(e)";
const ASSIGN = "e=>location.assign(e)";
const RELOAD = "()=>location.reload()";
const ALL_THREE = `var s=${SEND},a=${ASSIGN},r=${RELOAD};`;

describe("lintChunk allowance: the three approved calls (positive controls)", () => {
  it.each([
    ["the transport send", SEND],
    ["the navigation sink", ASSIGN],
    ["the Refresh reload", RELOAD],
    ["a send whose promise is chained", "e=>chrome.runtime.sendMessage(e).then(f,g)"],
    ["all three", ALL_THREE],
    ["none of them (the allowance is an upper bound)", "var x=1;"],
    ["all three next to plain location reads", `${ALL_THREE}var h=location.href,p=location.pathname,q=location.hash;`],
    ["a template-literal mode value (no bracket, no call)", "var o={mode:`open`};"],
    ["property names that only start like click/submit/open", "x.clickable;y.submitted;z.opener;w.reopen(1)"],
    ["a location comparison that looks like an assignment", "if(location.href==='x'||location.hash!==y)f()"],
    ["a parenthesized comparison", "var b=(location.href)==='y';"],
    ["a location read as an argument", "f(location.href);g(location.pathname+location.search)"],
    ["a location read inside an array literal", "var a=[location.href];"],
    ["a location read as an arrow default parameter", "var g=(e=location.href)=>e;"],
    ["a read in a condition", "if(location.href===x)f();"],
    ["a read before an indexed assignment in a statement list", "var u=location.href;y[0]=1;"],
    ["a read in a var list before an indexed assignment", "var u=location.href,n=e[0]=1;"],
    ["a read then a later array literal", "f(location.href,[1,2]);g([3])"],
    ["a read inside an object literal", "var o={u:location.href,k:[1]};"],
  ])("accepts %s with LAZY_CHUNK_CALLS", (_n, src) => {
    expect(lintChunk(src, LAZY_CHUNK_CALLS)).toEqual([]);
  });
  it("counts exactly the three shapes", () => {
    expect(chunkCallCounts(ALL_THREE)).toEqual({ send: 1, assign: 1, reload: 1 });
    expect(chunkCallCounts("var x=1;")).toEqual({ send: 0, assign: 0, reload: 0 });
    expect(chunkCallCounts(`${SEND};${SEND};${ASSIGN};${RELOAD};${RELOAD};${RELOAD}`)).toEqual({
      send: 2,
      assign: 1,
      reload: 3,
    });
  });
  it("the allowance constants are frozen and an invalid allowance fails closed", () => {
    expect(Object.isFrozen(LAZY_CHUNK_CALLS)).toBe(true);
    expect(Object.isFrozen(NO_CHUNK_CALLS)).toBe(true);
    for (const bad of [
      { send: 1 },
      { send: 1, assign: 1, reload: Number.NaN },
      { send: 1, assign: 1, reload: 1.5 },
      { send: 1, assign: -1, reload: 1 },
      { send: Number.POSITIVE_INFINITY, assign: 1, reload: 1 },
    ])
      expect(lintChunk("var x=1;", bad as unknown as ChunkCallAllowance).join()).toContain("non-negative integer");
  });
  it("the default allowance is none", () => {
    expect(lintChunk(SEND).join()).toContain("at most 0");
    expect(lintChunk(ASSIGN).join()).toContain("at most 0");
    expect(lintChunk(RELOAD).join()).toContain("at most 0");
    expect(lintChunk("var x=1;", NO_CHUNK_CALLS)).toEqual([]);
  });
});

describe("lintChunk allowance: negative controls", () => {
  const only = (k: keyof ChunkCallAllowance): ChunkCallAllowance => ({ ...NO_CHUNK_CALLS, [k]: 1 });
  type Row = [name: string, src: string, allow: ChunkCallAllowance, fragment: string];
  const rows: Row[] = [
    ["a second send", `${SEND};${SEND}`, LAZY_CHUNK_CALLS, "at most 1"],
    ["a second assign", `${ASSIGN};${ASSIGN}`, LAZY_CHUNK_CALLS, "at most 1"],
    ["a second reload", `${RELOAD};${RELOAD}`, LAZY_CHUNK_CALLS, "at most 1"],
    ["a send in a chunk whose send allowance is 0", SEND, { send: 0, assign: 1, reload: 1 }, "at most 0"],
    ["an assign in a chunk whose assign allowance is 0", ASSIGN, { send: 1, assign: 0, reload: 1 }, "at most 0"],
    ["a reload in a chunk whose reload allowance is 0", RELOAD, { send: 1, assign: 1, reload: 0 }, "at most 0"],
    ["a send when only assign is allowed", SEND, only("assign"), "at most 0"],
    ["an assign when only reload is allowed", ASSIGN, only("reload"), "at most 0"],
    ["a reload when only send is allowed", RELOAD, only("send"), "at most 0"],
    ["the allowance used up in an advanced-style chunk", ALL_THREE, NO_CHUNK_CALLS, "at most 0"],
  ];
  it.each(rows)("rejects %s", (_n, src, allow, fragment) => {
    expect(lintChunk(src, allow).join()).toContain(fragment);
  });

  // A dot followed by whitespace (or a newline) still makes the call a method of another receiver: the approved shapes must not match it,
  // so the location / extension-API rules see the real text. (Independent review of PR 247, B1.)
  it.each([
    ["opener. location.assign(u)", "opener. location.assign(u)"],
    ["top.\\nlocation.assign(u)", "top.\nlocation.assign(u)"],
    ["x.contentWindow.   location.assign(u)", "x.contentWindow.   location.assign(u)"],
    ["frames[0]?. location.assign(u)", "frames[0]?. location.assign(u)"],
    ["document. location.assign(u)", "document. location.assign(u)"],
    ["x. location.reload()", "x. location.reload()"],
    ["opener.\\t location.reload()", "opener.\t location.reload()"],
    ["opener. chrome.runtime.sendMessage(m)", "opener. chrome.runtime.sendMessage(m)"],
    ["window.\\nchrome.runtime.sendMessage(m)", "window.\nchrome.runtime.sendMessage(m)"],
  ])("rejects a spaced receiver: %s", (_n, src) => {
    expect(lintChunk(src, LAZY_CHUNK_CALLS).length).toBeGreaterThan(0);
    expect(chunkCallCounts(src)).toEqual({ send: 0, assign: 0, reload: 0 });
  });
  it("still allows the same calls after a statement separator, a block or a keyword", () => {
    expect(lintChunk(`a();\n${ASSIGN};if(x)${RELOAD};return ${SEND}`, LAZY_CHUNK_CALLS)).toEqual([]);
  });

  it.each([
    ["a literal send argument", 'chrome.runtime.sendMessage("x")'],
    ["a numeric send argument", "chrome.runtime.sendMessage(1)"],
    ["a member send argument", "chrome.runtime.sendMessage(a.b)"],
    ["an object send argument", "chrome.runtime.sendMessage({a:1})"],
    ["a call send argument", "chrome.runtime.sendMessage(f(e))"],
    ["no send argument", "chrome.runtime.sendMessage()"],
    ["a two-argument send (extension id first)", "chrome.runtime.sendMessage(i,e)"],
    ["a send with a callback", "chrome.runtime.sendMessage(e,function(r){})"],
    ["a send with options", "chrome.runtime.sendMessage(e,{})"],
    ["a send with a space before the parenthesis", "chrome.runtime.sendMessage (e)"],
    ["an aliased send", "var s=chrome.runtime.sendMessage;s(e)"],
    ["browser.runtime.sendMessage", "browser.runtime.sendMessage(e)"],
    ["runtime.connect", "chrome.runtime.connect()"],
    ["runtime.onMessage", "chrome.runtime.onMessage.addListener(f)"],
    ["runtime.getURL", 'chrome.runtime.getURL("/x")'],
    ["chrome.storage", "chrome.storage.local.get()"],
    ["chrome.tabs", "chrome.tabs.create({})"],
    ["chrome.runtime.id next to an allowed send", `${SEND};var i=chrome.runtime.id`],
  ])("rejects %s even with LAZY_CHUNK_CALLS", (_n, src) => {
    expect(lintChunk(src, LAZY_CHUNK_CALLS).join()).toContain("extension APIs");
  });

  it.each([
    ["a literal assign argument", 'location.assign("/x")'],
    ["a member assign argument", "location.assign(a.b)"],
    ["an object assign argument", "location.assign({})"],
    ["a two-argument assign", "location.assign(e,1)"],
    ["document.location.assign", "document.location.assign(e)"],
    ["window.location.assign", "window.location.assign(e)"],
    ["a space before the parenthesis", "location.assign (e)"],
    ["location.replace", "location.replace(e)"],
    ["location.href assignment", "location.href=e"],
    ["location assignment", "location=e"],
  ])("rejects %s even with LAZY_CHUNK_CALLS", (_n, src) => {
    expect(lintChunk(src, LAZY_CHUNK_CALLS).length).toBeGreaterThan(0);
  });

  it.each([
    ["a reload argument", "location.reload(true)"],
    ["a reload identifier argument", "location.reload(e)"],
    ["a reload through a bracket", "location['reload']()"],
    ["an assign through a bracket", 'location["assign"](e)'],
    ["an assign through a template-literal bracket", "location[`assign`](e)"],
    ["a computed location member", "location[k](e)"],
    ["location aliased to a constant", "const l=location;l.assign(e)"],
    ["location aliased then reloaded", "var l=location;l.reload()"],
    ["location passed as an argument", "f(location)"],
    ["location hash assignment", 'location.hash="x"'],
    ["location hash compound assignment", 'location.hash+="x"'],
    ["location search assignment", 'location.search="?x"'],
    ["location pathname assignment", 'location.pathname="/x"'],
    ["location.href +=", 'location.href+="x"'],
    ["location.href -=", "location.href-=1"],
    ["location.href ||=", "location.href||=x"],
    ["location.href &&=", "location.href&&=x"],
    ["location.href ??=", "location.href??=x"],
    ["location.href *=", "location.href*=2"],
    ["location.href post-increment", "location.href++"],
    ["a location.replace call", "location.replace(e)"],
    ["document.location.assign", "document.location.assign(e)"],
  ])("rejects %s with LAZY_CHUNK_CALLS (location is read-only apart from the two allowed calls)", (_n, src) => {
    expect(lintChunk(src, LAZY_CHUNK_CALLS).join()).toContain("location only to read");
  });

  it.each([
    ["history.pushState", 'history.pushState(0,"",u)'],
    ["history.replaceState", 'history.replaceState(0,"",u)'],
    ["history.go", "history.go(-1)"],
    ["history bracket access", 'history["pushState"](0,"",u)'],
    ["an aliased pushState", 'var p=h.pushState;p.call(h,0,"",u)'],
    ["navigation.navigate", "navigation.navigate(u)"],
    ["navigation.reload", "navigation.reload()"],
    ["navigation.traverseTo", "navigation.traverseTo(k)"],
    ["navigation.back", "navigation.back()"],
    ["navigation.forward", "navigation.forward()"],
    ["window.navigation.navigate", "window.navigation.navigate(u)"],
    ["open(", "open(u)"],
    ["a method named open", "a.open(u)"],
    ["a.click()", "a.click()"],
    ["a.submit()", "f.submit()"],
    ["requestSubmit", "f.requestSubmit()"],
    ["prefix increment of a location property", "++location.href"],
    ["bracket access to click", 'a["click"]()'],
  ])("rejects %s with LAZY_CHUNK_CALLS", (_n, src) => {
    expect(lintChunk(src, LAZY_CHUNK_CALLS).join()).toContain("history or Navigation API");
  });

  it.each([
    ["history?.go", "history?.go(-1)"],
    ["history?.back", "history?.back()"],
    ["history?.forward", "history?.forward()"],
    ["history?.pushState", "history?.pushState(0,'',u)"],
    ["history with a comment before the dot", "history/**/.go()"],
    ["history with a line comment before the dot", "history//x\n.go()"],
    ["navigation?.navigate", "navigation?.navigate(u)"],
    ["navigation?.reload", "navigation?.reload()"],
    ["navigation?.back", "navigation?.back()"],
    ["window.navigation?.navigate", "window.navigation?.navigate(u)"],
    ["navigation with a comment before the dot", "navigation/**/.navigate(u)"],
    ["navigation with a comment after the dot", "navigation./**/navigate(u)"],
    ["a.click?.()", "a.click?.()"],
    ["f.submit?.()", "f.submit?.()"],
    ["f.requestSubmit?.()", "f.requestSubmit?.()"],
    ["a click through the prototype", "HTMLElement.prototype.click.call(a)"],
    ["a submit through the prototype", "HTMLFormElement.prototype.submit.call(f)"],
    ["a click with a comment before the dot", "a/**/.click()"],
    ["open?.()", "open?.(u)"],
    ["a.open?.()", "a.open?.(u)"],
    ["open with a comment before the parenthesis", "open/**/(u)"],
  ])("rejects %s with LAZY_CHUNK_CALLS", (_n, src) => {
    expect(lintChunk(src, LAZY_CHUNK_CALLS).join()).toContain("history or Navigation API");
  });

  it.each([
    ["destructuring-target assignment of a location property", "[location.href]=[x]"],
    ["object-pattern assignment of a location property", "({a:location.href}=o)"],
    ["for-loop target location.href", "for(location.href of x);"],
    ["for-loop target document.location", "for(document.location in o);"],
    ["a comment before an assignment operator", "location.href/**/=u"],
    ["a comment between location and the dot", "location/**/.assign(e)"],
  ])("rejects %s with LAZY_CHUNK_CALLS", (_n, src) => {
    expect(lintChunk(src, LAZY_CHUNK_CALLS).join()).toContain("location only to read");
  });

  it.each([
    ["a parenthesized assignment target", "(location.href)=x"],
    ["a parenthesized compound assignment target", "(location.href)+=x"],
    ["a nested array target", "[[location.href]]=x"],
    ["an array target after another element", "[a[0],location.href]=x"],
    ["a nested object-pattern target", "({a:{b:location.href}}=o)"],
    ["a doubly parenthesized target", "((location.hash))=x"],
    ["a read followed by a long comment and an assignment", `location.href/*${"x".repeat(150)}*/=u`],
    ["a read followed by a line comment and an assignment", "location.href//c\n=u"],
    ["an array target with a long body after location", `[location.href,${"a,".repeat(200)}]=x`],
    ["an object-pattern target with a long body after location", `({a:location.href,${"b:1,".repeat(100)}}=o)`],
    ["a parenthesized target then a long comment", `(location.href)/*${"x".repeat(150)}*/=x`],
    ["an array target then a long comment", `[location.href]/*${"x".repeat(150)}*/=x`],
    ["an object-pattern target then a long comment", `({a:location.href}/*${"x".repeat(150)}*/=o)`],
    ["a parenthesized target then a long line comment", `(location.href)//${"x".repeat(150)}\n=x`],
    ["a for target with a comment after for", "for/**/(location.href of x);"],
    ["a for target with a comment after the parenthesis", "for(/*5*/location.href of x);"],
    ["a for target with a long comment after for", `for/*${"x".repeat(150)}*/(location.href of x);`],
    ["a for target with a long comment after the parenthesis", `for(/*${"x".repeat(150)}*/location.href of x);`],
    ["a for await target", "for await(location.href of x);"],
    ["a for await target with a comment", "for await/**/(location.href of x);"],
    ["a for await target with a long comment", `for await/*${"x".repeat(150)}*/(location.href of x);`],
    ["an array target with a nested array after location", "[location.href,[b]]=x"],
    ["an array target with an indexed element after location", "[location.href,a[0]]=x"],
    ["an array target with several nested arrays", "[location.href,[1],[2]]=x"],
    ["an object-pattern target with a nested object", "({a:location.href,b:{c:1}}=o)"],
    ["an object-pattern target with a nested shorthand object", "({a:location.href,b:{c}}=o)"],
    ["location.hash with a nested array", "[location.hash,[b]]=x"],
    ["a nested array with an index inside it", "[location.href,[b[0]]]=x"],
    ["a nested array then a long body", `[location.href,[1],${"a,".repeat(200)}]=x`],
    [
      "a long head before location and a long tail after it",
      `[${"a,".repeat(200)}location.href,${"b,".repeat(200)}]=x`,
    ],
    ["a for target with a long line comment", `for(//${"x".repeat(150)}\nlocation.href of x);`],
  ])("rejects %s with LAZY_CHUNK_CALLS", (_n, src) => {
    expect(lintChunk(src, LAZY_CHUNK_CALLS).join()).toContain("location only to read");
  });

  const LONG = "x".repeat(150);
  it.each([
    ["a prefix increment of a parenthesized location property", "++(location.hash)"],
    ["a prefix increment of a doubly parenthesized location property", "++((location.hash))"],
    ["navigation then a long comment before the dot", `navigation/*${LONG}*/.navigate(u)`],
    ["history then a long comment before the dot", `history/*${LONG}*/.go()`],
    ["open then a long comment before the parenthesis", `open/*${LONG}*/(u)`],
    ["a dot then a long comment before click", `a./*${LONG}*/click()`],
    ["a dot then a line comment before submit", "f.//c\nsubmit()"],
  ])("rejects %s with LAZY_CHUNK_CALLS", (_n, src) => {
    expect(lintChunk(src, LAZY_CHUNK_CALLS).join()).toContain("history or Navigation API");
  });

  it.each([
    ["aliasing the chrome global", "var c=chrome;c.x"],
    ["destructuring from chrome", "var {runtime}=chrome;"],
    ["passing chrome as an argument", "f(chrome)"],
    ["aliasing the browser global", "var b=browser;"],
    ["an alias next to an allowed send", `${SEND};var c=chrome;`],
    ["an optional-chained chrome call", "chrome?.runtime?.sendMessage(e)"],
    ["a comment between chrome and the dot", "chrome/**/.runtime.sendMessage(e)"],
    ["a dotted chrome path (not an approved shape)", "globalThis.chrome.runtime.sendMessage(e)"],
    ["a dotted browser path", "x.browser.runtime.id"],
  ])(
    "rejects %s with LAZY_CHUNK_CALLS (the extension globals may only appear inside the one approved send)",
    (_n, src) => {
      expect(lintChunk(src, LAZY_CHUNK_CALLS).join()).toMatch(
        /extension APIs|chrome or browser global|window\/self\/globalThis/,
      );
    },
  );
  it.each([
    ["window bracket chrome", "window['chrome'].runtime.id", "window/self/globalThis"],
    ["self bracket browser", 'self["browser"]', "window/self/globalThis"],
    ["globalThis.chrome", "globalThis.chrome", "window/self/globalThis"],
    ["a bare chrome identifier", "var c=chrome;", "chrome or browser global"],
    ["a bare browser identifier", "f(browser)", "chrome or browser global"],
  ])("rejects %s with LAZY_CHUNK_CALLS", (_n, src, fragment) => {
    expect(lintChunk(src, LAZY_CHUNK_CALLS).join()).toContain(fragment);
  });

  it.each([
    ["self.location.reload", "self.location.reload()"],
    ["top.location.assign", "top.location.assign(e)"],
    ["window.open", "window.open(u)"],
  ])("rejects %s with LAZY_CHUNK_CALLS", (_n, src) => {
    expect(lintChunk(src, LAZY_CHUNK_CALLS).join()).toContain("window/self/globalThis");
  });

  describe("pathological inputs stay near-linear (2 MB each, 15 s bound per regex and input)", () => {
    const mb2 = (unit: string): string => unit.repeat(Math.ceil(2_000_000 / unit.length));
    const inputs: [string, string][] = [
      ["navigation/*", mb2("navigation/*")],
      ["history/*", mb2("history/*")],
      ["open/*", mb2("open/*")],
      ["chrome/*", mb2("chrome/*")],
      ["location/*", mb2("location/*")],
      ["location.a/*", mb2("location.a/*")],
      ["./ /", mb2(".//")],
      ["[a[a", mb2("[a[a")],
      ["{a{a", mb2("{a{a")],
      ["location.a)", `location.a${")".repeat(2_000_000)}`],
      ["[location.href,", mb2("[location.href,")],
      ["{a:location.href,", mb2("{a:location.href,")],
      ["a[", mb2("a[")],
      ["[location.href,[", mb2("[location.href,[")],
      ["{a:location.href,{", mb2("{a:location.href,{")],
      ["[location.href,[b]", mb2("[location.href,[b]")],
      ["for await/*", mb2("for await/*")],
      ["location.href]", mb2("location.href]")],
      ["spaces after history", `history${" ".repeat(2_000_000)}x`],
    ];
    const flat = (re: RegExp) => new RegExp(re.source, re.flags.replace("g", ""));
    const regexes: [string, RegExp][] = [
      ["SEND", CHUNK_SEND],
      ["ASSIGN", CHUNK_ASSIGN],
      ["RELOAD", CHUNK_RELOAD],
      ["LOCATION_OTHER", CHUNK_LOCATION_OTHER],
      ["LOCATION_TARGET", CHUNK_LOCATION_TARGET],
      ["NAVIGATION_DENY", CHUNK_NAVIGATION_DENY],
      ["EXTENSION_API", CHUNK_EXTENSION_API],
      ["EXTENSION_GLOBAL", CHUNK_EXTENSION_GLOBAL],
    ];
    // The test runs every regex, each bounded at 15 s; its timeout must cover them all or vitest's 5 s default would cap the whole loop
    // (it did under parallel load: serial 0.2-2 s per input, 6.2 s with 12 files in parallel).
    it.each(inputs)(
      "input %s",
      (_n, input) => {
        for (const [name, re] of regexes) {
          const t = performance.now();
          flat(re).test(input);
          expect(performance.now() - t, name).toBeLessThan(15_000);
        }
      },
      regexes.length * 15_000 + 15_000,
    );
  });

  describe("whitespace runs after for / after a dot are linear (PR 247 review B2: `for` + spaces was quadratic)", () => {
    const ws = (head: string, n: number, tail = ""): string => `${head}${" ".repeat(n)}${tail}`;
    const cases: [string, string][] = [
      ["for + 200000 spaces", ws("for", 200_000)],
      ["for + 200000 spaces + x", ws("for", 200_000, "x")],
      ["for await + 200000 spaces", ws("for await", 200_000)],
      ["for( + 200000 spaces", ws("for(", 200_000)],
      ["for + 200000 tabs", `for${"\t".repeat(200_000)}`],
      ["200000 spaces after a dot then location.assign(u)", ws(".", 200_000, "location.assign(u)")],
      ["20000 for+spaces pairs", "for ".repeat(20_000)],
    ];
    it.each(cases)("%s: lintChunk under 1 s", (_n, input) => {
      const t = performance.now();
      lintChunk(input, LAZY_CHUNK_CALLS);
      expect(performance.now() - t).toBeLessThan(1000);
    });
  });

  it("a reload hidden inside a string or comment still counts against the allowance (conservative raw-text lint)", () => {
    expect(lintChunk(`${RELOAD};/* location.reload() */`, LAZY_CHUNK_CALLS).join()).toContain("at most 1");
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
