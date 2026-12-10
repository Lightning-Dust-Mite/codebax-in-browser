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
const code = (rel: string): string => stripComments(fs.readFileSync(path.join(pkg, rel), "utf8"));

describe("static egress review of shipped sources", () => {
  it("finds the shipped files (guards against an empty scan)", () => {
    expect(shipped.length).toBeGreaterThan(20);
  });

  it("calls the global fetch only from the two approved adapters, and uses no other network primitive", () => {
    const callers = shipped.filter((f) => /(?<![.\w])fetch\s*\(|\?\?\s*fetch\b/.test(code(f))).sort();
    expect(callers).toEqual(["src/fetcher.ts", "src/githubApi.ts"]);
    const other = /\bXMLHttpRequest\b|\bsendBeacon\b|\bnew\s+WebSocket\b|\bnew\s+EventSource\b|\bRTCPeerConnection\b/;
    expect(shipped.filter((f) => other.test(code(f)))).toEqual([]);
  });

  it("references no http(s) URL host outside github.com, api.github.com and codeload.github.com", () => {
    const allowed = new Set(["github.com", ...ALLOWED_HOSTS]);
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
