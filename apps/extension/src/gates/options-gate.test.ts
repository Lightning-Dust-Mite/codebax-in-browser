import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CHUNK_SEND, chunkCallCounts, withoutAllowed } from "./manifest-lint.ts";
import {
  lintOptionsBundle,
  OPTIONS_BUDGET_GZ_BYTES,
  OPTIONS_SEND_ALLOWANCE,
  type OptionsBuild,
  optionsBuildProblems,
  optionsHtmlProblems,
  PERMISSION_CALLS,
} from "./options-gate.ts";

const SCRIPT = "chunks/options-AbC123.js";
const GOOD_HTML =
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark">' +
  '<meta name="manifest.open_in_tab" content="true"><title>RefWing index storage</title>' +
  `<script type="module" crossorigin src="/${SCRIPT}"></script></head><body><main id="app"></main></body></html>`;
// Shape of minified output for the page: IndexedDB access and text-node rendering, nothing else.
const GOOD_JS =
  'var e=indexedDB.open("codebax-shards",1);function t(n,r){const o=document.createElement(n);return o.textContent=r,o}' +
  'document.getElementById("app")?.replaceChildren(t("h1","x"));';
const manifest = {
  manifest_version: 3,
  permissions: ["offscreen"],
  content_scripts: [{ matches: ["https://github.com/*"], js: ["content-scripts/content.js"] }],
  options_ui: { page: "options.html", open_in_tab: true },
};

function build(files: Record<string, string>, gz = 1000): OptionsBuild {
  return { read: (rel) => files[rel] ?? null, gzip: (rel) => (rel in files ? gz : null) };
}
const good = { "options.html": GOOD_HTML, [SCRIPT]: GOOD_JS };

describe("optionsHtmlProblems", () => {
  it("accepts the built page (vite adds crossorigin and an absolute src)", () => {
    expect(optionsHtmlProblems(GOOD_HTML)).toEqual([]);
  });
  it.each([
    ["an inline script", GOOD_HTML.replace(/<script[^>]*><\/script>/, "<script>1</script>"), "inline script"],
    ["a remote script", GOOD_HTML.replace(`/${SCRIPT}`, "https://evil.example/a.js"), "must not load a remote script"],
    ["a protocol-relative script", GOOD_HTML.replace(`/${SCRIPT}`, "//evil.example/a.js"), "remote script"],
    ["a data: script", GOOD_HTML.replace(`/${SCRIPT}`, "data:text/javascript,1"), "remote script"],
    ["a parent-path script", GOOD_HTML.replace(`/${SCRIPT}`, "../x.js"), "must not leave the extension root"],
    ["a classic script", GOOD_HTML.replace(' type="module"', ""), "must be type=module"],
    [
      "a second script",
      GOOD_HTML.replace("</head>", `<script type="module" src="/b.js"></script></head>`),
      "exactly one script, found 2",
    ],
    ["no script", GOOD_HTML.replace(/<script[^>]*><\/script>/, ""), "exactly one script, found 0"],
    ["an img tag", GOOD_HTML.replace("<main", '<img src="https://x/y.png"><main'), "<img>"],
    ["a link tag", GOOD_HTML.replace("</head>", '<link rel="stylesheet" href="x.css"></head>'), "<link>"],
    ["a style tag", GOOD_HTML.replace("</head>", "<style>a{}</style></head>"), "<style>"],
    ["an iframe", GOOD_HTML.replace("<main", '<iframe src="x"></iframe><main'), "<iframe>"],
    ["a base tag", GOOD_HTML.replace("</head>", '<base href="https://x/"></head>'), "<base>"],
    ["a form", GOOD_HTML.replace("<main", "<form></form><main"), "<form>"],
    [
      "meta http-equiv",
      GOOD_HTML.replace("</head>", '<meta http-equiv="refresh" content="0;url=x"></head>'),
      "http-equiv",
    ],
    ["an inline event handler", GOOD_HTML.replace("<main", '<main onclick="x()"'), "inline event handler"],
    ["an inline style attribute", GOOD_HTML.replace("<main", '<main style="color:red"'), "style, formaction or srcdoc"],
  ])("rejects %s", (_name, html, fragment) => {
    expect(optionsHtmlProblems(html).join("\n")).toContain(fragment);
  });
});

describe("lintOptionsBundle", () => {
  it("accepts IndexedDB and text-node rendering", () => {
    expect(lintOptionsBundle(GOOD_JS)).toEqual([]);
  });
  it.each([
    ["fetch", 'fetch("x")', "network"],
    ["XMLHttpRequest", "new XMLHttpRequest()", "network"],
    ["WebSocket", 'new WebSocket("wss://x")', "network"],
    ["sendBeacon", 'navigator.sendBeacon("x")', "network"],
    ["postMessage", 'window.postMessage(1,"*")', "network"],
    ["a worker", 'new Worker("/pyWorker.js")', "worker"],
    ["importScripts", 'importScripts("a.js")', "network"],
    ["chrome.runtime", "chrome.runtime.sendMessage({})", "extension APIs"],
    ["browser.runtime", "browser.runtime.getURL('x')", "extension APIs"],
    ["a runtime property", "a.runtime.id", "extension APIs"],
    ["sendMessage", "port.sendMessage(1)", "extension APIs"],
    ["innerHTML", "a.innerHTML=b", "inject markup"],
    ["outerHTML", "a.outerHTML=b", "inject markup"],
    ["insertAdjacentHTML", "a.insertAdjacentHTML('beforeend',b)", "inject markup"],
    ["document.write", "document.write(a)", "inject markup"],
    ["DOMParser", "new DOMParser().parseFromString(a,'text/html')", "inject markup"],
    ["confirm", 'if(confirm("sure?"))go()', "browser dialog"],
    ["alert", 'alert("x")', "browser dialog"],
    ["prompt", 'prompt("x")', "browser dialog"],
    ["setInterval", "setInterval(f,1e3)", "poll"],
    ["eval", "eval(a)", "eval"],
    ["new Function", 'new Function("a")', "eval"],
    ["navigation", 'location.href="https://x"', "navigate"],
    ["document.cookie", "document.cookie", "document.cookie"],
    ["a dynamic import", 'import("./x.js")', "import()"],
    ["a static import", 'import{a}from"./x.js";a()', "static import"],
    ["a re-export", 'export{a}from"./x.js"', "export"],
    ["an export statement", "export{a}", "export"],
    ["a URL", 'var u="https://example.org/x";', "URL"],
    ["node: residue", 'require("node:fs")', "node: module"],
    ["compiler residue", "ts.createProgram(a)", "compiler residue"],
  ])("rejects %s", (_name, snippet, fragment) => {
    expect(lintOptionsBundle(`${GOOD_JS}${snippet}`).join("\n")).toContain(fragment);
  });
  it("does not flag identifiers that merely contain a dialog word", () => {
    expect(lintOptionsBundle("var confirmingAll=!1,alertText='a',promptly=2;")).toEqual([]);
  });
});

describe("lintOptionsBundle: extension API access outside chrome.<api> (ADR-0011 options gate)", () => {
  it.each([
    ["an aliased global", "const c=chrome;c.permissions.getAll();"],
    ["optional chaining", "chrome?.permissions.getAll();"],
    ["a bracketed global", 'globalThis["chrome"].permissions.getAll();'],
    ["a browser alias", "const b=browser;b.permissions.getAll();"],
    ["a permissions property on any receiver", "x.permissions.getAll();"],
    ["an aliased global with no permissions access", "const c=chrome;c.storage.local.get(1);"],
    ["optional chaining with no permissions access", "chrome?.storage.local.get(1);"],
    ["a bracketed global with no permissions access", 'globalThis["chrome"].storage.local.get(1);'],
    ["a browser alias with no permissions access", "const b=browser;b.storage.local.get(1);"],
  ])("rejects %s", (_name, snippet) => {
    expect(lintOptionsBundle(`${GOOD_JS}${snippet}`).join("\n")).toContain("extension APIs");
  });
});

describe("lintOptionsBundle: on-demand Cloud permission (ADR-0011 options gate, CIB-228)", () => {
  const ORIGIN = "https://api.example.com";
  const PATTERN = `${ORIGIN}/*`;
  const ADAPTER =
    "const p={contains:q=>chrome.permissions.contains(q),request:q=>chrome.permissions.request(q),remove:q=>chrome.permissions.remove(q)};";
  const WITH = `${GOOD_JS}${ADAPTER}var o="${PATTERN}";`;
  it("accepts one contains, one request and one remove plus the one pattern when an origin is configured", () => {
    expect(lintOptionsBundle(WITH, OPTIONS_SEND_ALLOWANCE, ORIGIN)).toEqual([]);
  });
  it("accepts zero permission calls when an origin is configured", () => {
    expect(lintOptionsBundle(GOOD_JS, OPTIONS_SEND_ALLOWANCE, ORIGIN)).toEqual([]);
  });
  it("accepts the approved send together with the permission calls", () => {
    const send = "const s=e=>chrome.runtime.sendMessage(e);";
    expect(lintOptionsBundle(`${WITH}${send}`, OPTIONS_SEND_ALLOWANCE, ORIGIN)).toEqual([]);
  });
  it("negative control: the same bundle fails when no origin is configured", () => {
    const errors = lintOptionsBundle(WITH, OPTIONS_SEND_ALLOWANCE, null).join("\n");
    expect(errors).toContain("extension APIs");
    expect(errors).toContain("URL");
  });
  it("defaults to no permission allowance", () => {
    expect(lintOptionsBundle(`${GOOD_JS}${ADAPTER}`).join("\n")).toContain("extension APIs");
  });
  it.each([
    ["a second request", "const a=q=>chrome.permissions.request(q);"],
    ["a second contains", "const a=q=>chrome.permissions.contains(q);"],
    ["a second remove", "const a=q=>chrome.permissions.remove(q);"],
    ["getAll", "chrome.permissions.getAll();"],
    ["onAdded", "chrome.permissions.onAdded.addListener(f);"],
    ["onRemoved", "chrome.permissions.onRemoved.addListener(f);"],
    ["a window.chrome call", "window.chrome.permissions.request(q);"],
    ["a globalThis.chrome call", "globalThis.chrome.permissions.remove(q);"],
    ["an alias", "const c=chrome;c.permissions.request(q);"],
    ["optional chaining", "chrome?.permissions.request(q);"],
    ["a bracketed property", 'chrome["permissions"].request(q);'],
    ["a spaced receiver", "chrome . permissions.request(q);"],
    ["a spaced call", "chrome.permissions.request (q);"],
    ["a literal origin argument", 'chrome.permissions.request({origins:["https://other.example.com/*"]});'],
    ["an object argument", "chrome.permissions.request({origins:[o]});"],
    ["an extra argument", "chrome.permissions.request(q,r);"],
    ["a browser.permissions call", "browser.permissions.request(q);"],
    ["a second URL", 'var u="https://other.example.com/*";'],
    ["another origin's pattern", 'var u="https://api.other.com/*";'],
  ])("with an origin, still rejects %s", (_name, snippet) => {
    expect(lintOptionsBundle(`${WITH}${snippet}`, OPTIONS_SEND_ALLOWANCE, ORIGIN).length).toBeGreaterThan(0);
  });
  it("rejects the bare origin as a URL (only the optional host pattern is allowed)", () => {
    expect(lintOptionsBundle(`${GOOD_JS}var o="${ORIGIN}";`, OPTIONS_SEND_ALLOWANCE, ORIGIN).join("\n")).toContain(
      "URL",
    );
  });
  it("optionsBuildProblems passes the bundle with the origin and fails it without", () => {
    const files = { "options.html": GOOD_HTML, [SCRIPT]: WITH };
    expect(optionsBuildProblems(manifest, build(files), ORIGIN)).toEqual([]);
    expect(optionsBuildProblems(manifest, build(files), null).length).toBeGreaterThan(0);
    expect(optionsBuildProblems(manifest, build(files)).length).toBeGreaterThan(0);
  });
});

describe("lintOptionsBundle: the one approved send (CIB-227)", () => {
  const SEND = "const s=e=>chrome.runtime.sendMessage(e);";
  it("accepts exactly one chrome.runtime.sendMessage(<identifier>)", () => {
    expect(lintOptionsBundle(`${GOOD_JS}${SEND}`)).toEqual([]);
  });
  it("still accepts the bundle with zero calls", () => {
    expect(lintOptionsBundle(GOOD_JS)).toEqual([]);
  });
  it("has an allowance of one", () => {
    expect(OPTIONS_SEND_ALLOWANCE).toBe(1);
  });
  it("negative control: with the allowance reverted to zero the same bundle fails", () => {
    expect(lintOptionsBundle(`${GOOD_JS}${SEND}`, 0).join("\n")).toContain("extension APIs");
  });
  it.each([
    ["two calls", `${SEND}const t=e=>chrome.runtime.sendMessage(e);`, "at most 1 allowed"],
    ["a window.chrome call", `${SEND}window.chrome.runtime.sendMessage(x);`, "extension APIs"],
    ["a window.chrome call alone", "window.chrome.runtime.sendMessage(x);", "extension APIs"],
    ["an object argument", "chrome.runtime.sendMessage({a:1});", "extension APIs"],
    ["a spaced receiver", "chrome . runtime.sendMessage(x);", "extension APIs"],
    ["a literal argument", 'chrome.runtime.sendMessage("x");', "extension APIs"],
    ["an extra argument", "chrome.runtime.sendMessage(x,y);", "extension APIs"],
    ["an alias", "const c=chrome;c.runtime.sendMessage(x);", "extension APIs"],
    ["chrome.storage", `${SEND}chrome.storage.local.get(1);`, "extension APIs"],
    ["chrome.runtime.connect", `${SEND}chrome.runtime.connect();`, "extension APIs"],
    ["an onMessage receiver", `${SEND}chrome.runtime.onMessage.addListener(f);`, "extension APIs"],
    ["browser.runtime.sendMessage", `${SEND}browser.runtime.sendMessage(x);`, "extension APIs"],
    ["setInterval", `${SEND}setInterval(f,1e3);`, "poll"],
    ["requestIdleCallback", `${SEND}requestIdleCallback(f);`, "poll"],
    ["fetch", `${SEND}fetch(x);`, "network"],
    ["eval", `${SEND}eval(x);`, "eval"],
  ])("rejects %s", (_name, snippet, fragment) => {
    expect(lintOptionsBundle(`${GOOD_JS}${snippet}`).join("\n")).toContain(fragment);
  });
});

describe("optionsBuildProblems", () => {
  it("accepts a complete, clean build", () => {
    expect(optionsBuildProblems(manifest, build(good))).toEqual([]);
  });
  it("requires options_ui in the built manifest", () => {
    const { options_ui: _o, ...without } = manifest;
    expect(optionsBuildProblems(without, build(good)).join("\n")).toContain("must declare options_ui");
  });
  it("reports a bad options_ui in the built manifest", () => {
    expect(
      optionsBuildProblems({ ...manifest, options_ui: { page: "options.html" } }, build(good)).join("\n"),
    ).toContain("open_in_tab must be true");
  });
  it("requires options.html", () => {
    expect(optionsBuildProblems(manifest, build({ [SCRIPT]: GOOD_JS })).join("\n")).toContain(
      "options.html is missing from the build",
    );
  });
  it("requires the script the page references", () => {
    expect(optionsBuildProblems(manifest, build({ "options.html": GOOD_HTML })).join("\n")).toContain(
      `${SCRIPT}: options script is missing`,
    );
  });
  it("accepts a build whose script carries the one approved send", () => {
    expect(
      optionsBuildProblems(
        manifest,
        build({ ...good, [SCRIPT]: `${GOOD_JS}const s=e=>chrome.runtime.sendMessage(e);` }),
      ),
    ).toEqual([]);
  });
  it("propagates document and script lint failures with their file", () => {
    const html = optionsBuildProblems(
      manifest,
      build({ ...good, "options.html": GOOD_HTML.replace("<main", "<img><main") }),
    );
    expect(html.join("\n")).toContain("options.html: options document must not contain <img>");
    const js = optionsBuildProblems(manifest, build({ ...good, [SCRIPT]: `${GOOD_JS}fetch("x")` }));
    expect(js.join("\n")).toContain(`${SCRIPT}: options bundle must not use network`);
  });
  it("fails a script that imports (a chunk shared with another entry)", () => {
    const shared = build({ ...good, [SCRIPT]: `import{a as o}from"./snapshot-9f.js";${GOOD_JS}` });
    expect(optionsBuildProblems(manifest, shared).join("\n")).toContain("static import");
  });
  it("enforces the size budget on the sum of the page scripts", () => {
    expect(optionsBuildProblems(manifest, build(good, OPTIONS_BUDGET_GZ_BYTES))).toEqual([]);
    expect(optionsBuildProblems(manifest, build(good, OPTIONS_BUDGET_GZ_BYTES + 1)).join("\n")).toContain("budget");
  });
  it("rejects an options file declared as a content script", () => {
    const m = { ...manifest, content_scripts: [{ matches: ["https://github.com/*"], js: [SCRIPT] }] };
    expect(optionsBuildProblems(m, build(good)).join("\n")).toContain("must not be declared as a content script");
  });
});

describe("the options sources in the tree", () => {
  const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const read = (rel: string): string => fs.readFileSync(path.join(pkg, rel), "utf8");
  const FORBIDDEN =
    /\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML|document\s*\.\s*write|\b(?:confirm|alert|prompt)\s*\(|\bsetInterval\b|\bfetch\b|XMLHttpRequest|WebSocket|sendBeacon|\bsendMessage\b|\b(?:chrome|browser)\s*\.|\bpostMessage\b|\beval\b/;

  it.each(["src/options/view.ts", "src/options/jobPanel.ts", "src/options/jobWire.ts"])(
    "%s uses no forbidden API",
    (rel) => {
      expect(FORBIDDEN.exec(read(rel))).toBeNull();
    },
  );
  it("entrypoints/options/main.ts uses no forbidden API besides the one approved send (CIB-227) and the three permission calls (CIB-228)", () => {
    const src = read("entrypoints/options/main.ts");
    expect(chunkCallCounts(src).send).toBe(OPTIONS_SEND_ALLOWANCE);
    // Each of contains/request/remove is named exactly once, as the mount's adapter (ADR-0011 options gate).
    for (const re of PERMISSION_CALLS) expect(src.match(re)?.length, String(re)).toBe(1);
    const rest = PERMISSION_CALLS.reduce(
      (acc, re) => withoutAllowed(acc, re, 1),
      withoutAllowed(src, CHUNK_SEND, OPTIONS_SEND_ALLOWANCE),
    );
    expect(FORBIDDEN.exec(rest)).toBeNull();
  });
  it("the options document is static, with one relative module script", () => {
    const html = read("entrypoints/options/index.html");
    expect(html).toContain('<meta name="manifest.open_in_tab" content="true" />');
    expect(optionsHtmlProblems(html)).toEqual([]);
    expect(html.match(/<script\b/g)?.length).toBe(1);
  });
});
