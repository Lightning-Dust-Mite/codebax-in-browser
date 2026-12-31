// CIB-32 token handling (static, no browser): the extension supports no token, so the shipped sources hold no credential,
// no credential storage and no logging sink. "Unreadable from the content-script context" holds vacuously while no token
// exists; if a token is ever added this test must fail first and the real isolation criterion applies (NOT_RUN today).
// Source scan only: it finds the spellings below, not every way to build a credential at runtime.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isShippedPath, SCANNABLE, stripComments } from "./gates/boundaries";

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
  .filter((f) => SCANNABLE.test(f) && isShippedPath(f) && !/\.test\.[a-z]+$/.test(f) && !f.startsWith("src/gates/"));
const code = (rel: string): string => stripComments(fs.readFileSync(path.join(pkg, rel), "utf8"));

/** Credential-bearing request headers, secret-looking identifiers, and credential or key-value storage APIs. */
const CREDENTIAL_SURFACE =
  /\bauthorization\b|\bbearer\b|\bapi[_-]?key\b|\bsecret\b|\baccess[_-]?token\b|\b(?:github|gh|personal[_-]?access)[_-]?token\b|\bdocument\s*\.\s*cookie\b|\blocalStorage\b|\bsessionStorage\b|\b(?:chrome|browser)\s*\.\s*(?:storage|cookies|identity)\b|credentials\s*:\s*["'`](?:include|same-origin)/i;
/** Logging sinks: nothing is logged, so a future token cannot be logged by accident either. */
const LOG_SINK = /\bconsole\s*\.\s*(?:log|debug|info|warn|error|trace|dir)\b/;

describe("no token, credential storage or logging in shipped sources", () => {
  it("finds the shipped files (guards against an empty scan)", () => {
    expect(shipped.length).toBeGreaterThan(20);
  });

  it("holds no credential header, secret identifier or credential storage API", () => {
    // The unwired cloud client (CIB-228) is the one allowed holder of a bearer header; cloudClient.imports.test.ts proves nothing
    // shipped imports it. Wiring it in must remove this exemption and replace this guard with the real isolation criterion.
    const unwired = new Set(["src/cloud/cloudClient.ts"]);
    expect(shipped.filter((f) => !unwired.has(f) && CREDENTIAL_SURFACE.test(code(f)))).toEqual([]);
  });

  it("has no console logging sink", () => {
    expect(shipped.filter((f) => LOG_SINK.test(code(f)))).toEqual([]);
  });

  it("sends every outbound request with credentials omitted", () => {
    for (const f of ["src/fetcher.ts", "src/githubApi.ts"]) {
      const src = code(f);
      expect((src.match(/credentials\s*:\s*"omit"/g) ?? []).length, f).toBeGreaterThanOrEqual(1);
      expect(src, f).not.toMatch(/\bheaders\s*:\s*\{[^}]*\b(?:authorization|cookie)\b/i);
    }
  });
});

describe("scanner negatives (synthetic sources)", () => {
  it.each([
    'headers: { Authorization: "Bearer abc" }',
    "const githubToken = read()",
    "localStorage.setItem('t', v)",
    "chrome.storage.local.set({ t })",
    "browser.storage.session.get('t')",
    "document.cookie = x",
    "fetch(u, { credentials: 'include' })",
    "const apiKey = 1",
  ])("flags credential surface %s", (src) => {
    expect(CREDENTIAL_SURFACE.test(src)).toBe(true);
  });

  it.each(["credentials: 'omit'", "const token = tokenAt(line, col)", "indexedDB.open('shards')"])(
    "does not flag %s",
    (src) => {
      expect(CREDENTIAL_SURFACE.test(src)).toBe(false);
    },
  );

  it.each(["console.log(x)", "console . warn(x)", "console.error(e)"])("flags logging sink %s", (src) => {
    expect(LOG_SINK.test(src)).toBe(true);
  });
});
