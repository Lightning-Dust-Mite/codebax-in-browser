// CIB-32 static network and telemetry review (no browser): the egress surface of the shipped sources matches the allowlist.
// A real network capture (idle zero requests, analyzer context zero requests) is NOT covered here and stays NOT_RUN.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALLOWED_HOSTS } from "./fetcher";
import { isShippedPath, SCANNABLE, stripComments } from "./gates/boundaries";
import { EXTENSION_PAGES_CSP } from "./gates/extensionPagesCsp";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function walk(dir: string): string[] {
  const abs = path.join(pkg, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    return e.isDirectory() ? (e.name === "node_modules" ? [] : walk(rel)) : [rel];
  });
}
const shipped = ["entrypoints", "src", "utils", "public"]
  .flatMap(walk)
  .filter((f) => SCANNABLE.test(f) && isShippedPath(f) && !/\.test\.[a-z]+$/.test(f));
const shippedHtml = ["entrypoints", "public"].flatMap(walk).filter((f) => /\.html?$/.test(f));
const allowed = new Set(["github.com", ...ALLOWED_HOSTS]);
const GLOBALS = "(?:globalThis|window|self)";
/** Calls of the global fetch, bare or qualified by globalThis/window/self (or bracket access). */
const FETCH_CALL = new RegExp(
  `(?<![.\\w])fetch\\s*\\(|\\?\\?\\s*fetch\\b|\\b${GLOBALS}\\s*(?:\\.\\s*fetch\\b|\\[\\s*["']fetch["']\\s*\\])`,
);
/** Other network primitives, bare or qualified by globalThis/window/self. */
const OTHER_NETWORK = new RegExp(
  `\\bXMLHttpRequest\\b|\\bsendBeacon\\b|\\bRTCPeerConnection\\b|\\bnew\\s+(?:${GLOBALS}\\s*\\.\\s*)?(?:WebSocket|EventSource)\\b`,
);
/** Remote hosts an HTML document would load from (resource attributes and inline handlers), outside `allowed`. */
function remoteHtmlHosts(html: string, allowed: Set<string>): string[] {
  const hosts: string[] = [];
  const attr = /\b(?:src|href|action|formaction|data|poster|srcset|ping)\s*=\s*["']?\s*(?:https?:)?\/\/([a-z0-9.-]+)/gi;
  const handler = /\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*')/gi;
  for (const m of html.matchAll(attr)) hosts.push((m[1] ?? "").toLowerCase());
  for (const h of html.matchAll(handler)) {
    for (const m of h[0].matchAll(/(?:https?:)?\/\/([a-z0-9.-]+)/gi)) hosts.push((m[1] ?? "").toLowerCase());
  }
  return hosts.filter((h) => !allowed.has(h));
}
const code = (rel: string): string => stripComments(fs.readFileSync(path.join(pkg, rel), "utf8"));

describe("static egress review of shipped sources", () => {
  it("finds the shipped files (guards against an empty scan)", () => {
    expect(shipped.length).toBeGreaterThan(20);
  });

  // CIB-228: src/sw/swCloudRoute.ts is a deliberate third entry. It hands the worker's global fetch to the Cloud sign-in client, and only in a build that
  // has a Cloud API origin (the default build folds its call site away); the origin is then in connect-src and optional_host_permissions.
  it("calls the global fetch only from the approved adapters, and uses no other network primitive", () => {
    const callers = shipped.filter((f) => FETCH_CALL.test(code(f))).sort();
    expect(callers).toEqual(["src/fetcher.ts", "src/githubApi.ts", "src/sw/swCloudRoute.ts"]);
    expect(shipped.filter((f) => OTHER_NETWORK.test(code(f)))).toEqual([]);
  });

  it("references no http(s) URL host outside github.com, api.github.com and codeload.github.com", () => {
    const bad: string[] = [];
    for (const f of shipped) {
      for (const m of code(f).matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
        if (!allowed.has((m[1] ?? "").toLowerCase())) bad.push(`${f}: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("contains no telemetry or analytics vendor, remote script or tag string", () => {
    const vendor =
      /google-analytics|googletagmanager|gtag\(|sentry|mixpanel|segment\.(?:com|io)|posthog|amplitude|plausible|datadog|hotjar|newrelic|bugsnag|logrocket/i;
    expect(shipped.filter((f) => vendor.test(code(f)))).toEqual([]);
    expect(shipped.filter((f) => /<script[^>]+src\s*=\s*["']?(?:https?:)?\/\//i.test(code(f)))).toEqual([]);
  });
});

describe("static egress review of shipped HTML", () => {
  it("finds the shipped HTML documents", () => {
    expect(shippedHtml).toEqual(
      expect.arrayContaining(["entrypoints/offscreen/index.html", "entrypoints/options/index.html"]),
    );
  });

  it("loads no remote script, stylesheet, image, frame or form target from any shipped HTML", () => {
    const bad = shippedHtml.flatMap((f) =>
      remoteHtmlHosts(fs.readFileSync(path.join(pkg, f), "utf8"), allowed).map((h) => `${f}: ${h}`),
    );
    expect(bad).toEqual([]);
  });
});

describe("scanner negatives (synthetic sources)", () => {
  const flagged = (src: string): boolean => FETCH_CALL.test(src) || OTHER_NETWORK.test(src);

  it.each([
    "fetch('https://evil.example/x')",
    "globalThis.fetch('https://evil.example/x')",
    "window.fetch(u)",
    "self . fetch(u)",
    "globalThis['fetch'](u)",
    "navigator.sendBeacon(u, d)",
    "window.navigator.sendBeacon(u)",
    "new WebSocket(u)",
    "new globalThis.WebSocket(u)",
    "new self.EventSource(u)",
    "new XMLHttpRequest()",
  ])("flags %s", (src) => {
    expect(flagged(src)).toBe(true);
  });

  it.each(["deps.fetch(u)", "this.fetcher.fetch(u)", "const prefetch = 1", "// no calls here"])(
    "does not flag %s",
    (src) => {
      expect(flagged(src)).toBe(false);
    },
  );

  it.each([
    '<script src="https://evil.example/a.js"></script>',
    "<script src=//evil.example/a.js></script>",
    '<link rel="stylesheet" href="https://cdn.evil.example/a.css">',
    '<img src="http://evil.example/p.png">',
    '<iframe src="https://evil.example/"></iframe>',
    '<form action="https://evil.example/post">',
    `<body onload="fetch('https://evil.example/x')">`,
  ])("flags remote HTML %s", (html) => {
    expect(remoteHtmlHosts(html, allowed)).not.toEqual([]);
  });

  it.each(['<script src="./options.js"></script>', '<a href="https://github.com/x">x</a>'])(
    "does not flag local or allowed HTML %s",
    (html) => {
      expect(remoteHtmlHosts(html, allowed)).toEqual([]);
    },
  );
});

describe("CSP and fetch allowlist agree", () => {
  const directive = (name: string): string[] =>
    (
      EXTENSION_PAGES_CSP.split(";")
        .map((d) => d.trim().split(/\s+/))
        .find((d) => d[0] === name) ?? [name]
    ).slice(1);

  it("connect-src lists exactly the https origins of ALLOWED_HOSTS", () => {
    expect([...directive("connect-src")].sort()).toEqual(ALLOWED_HOSTS.map((h) => `https://${h}`).sort());
  });

  it("denies by default and grants no eval, wasm eval, inline or wildcard source", () => {
    expect(directive("default-src")).toEqual(["'none'"]);
    expect(directive("script-src")).toEqual(["'self'"]);
    expect(EXTENSION_PAGES_CSP).not.toMatch(/unsafe-eval|wasm-unsafe-eval|unsafe-inline|\*|\bdata:|\bblob:|\bhttp:/);
  });
});
