// Runtime boundary gate (CIB-40, threat model T10): code that ships in the extension must not depend on tooling, Node built-ins,
// or anything outside this package. Pure functions so the rules have unit tests; the real-tree scan lives in boundaries.test.ts.
// Lint-level static analysis: dynamic specifiers built at runtime are not detected.

/** Bare specifiers allowed in shipped code. Runtime dependencies stay empty; WXT's own helpers are build-time only. */
export const ALLOWED_BARE: readonly string[] = ["wxt/utils", "wxt/browser"];

const NODE_BUILTINS = new Set([
  "assert",
  "buffer",
  "child_process",
  "cluster",
  "crypto",
  "dgram",
  "dns",
  "events",
  "fs",
  "http",
  "http2",
  "https",
  "module",
  "net",
  "os",
  "path",
  "perf_hooks",
  "process",
  "readline",
  "stream",
  "tls",
  "url",
  "util",
  "v8",
  "vm",
  "worker_threads",
  "zlib",
]);

// Matches `from "x"`, `import "x"`, `import("x")`, `require("x")` with ", ' or ` quotes, anywhere in the (comment-stripped) source.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`]([^"'`]+)["'`]/g;

/** Removes // and /* *\/ comments so commented-out or prose "from 'x'" text is not treated as an import (strings are not parsed). */
export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

export function importSpecifiers(source: string): string[] {
  return [...stripComments(source).matchAll(SPECIFIER)].map((m) => m[1] ?? "").filter((s) => s !== "");
}

/** File extensions the scan can read. Anything else under `entrypoints/` must fail the scan, never be skipped silently. */
export const SCANNABLE = /\.(ts|tsx|js|jsx|mjs|mts|cts)$/;
const TEST_FILE = /\.(test|spec)\.[a-z]+$/;

/** Is this path (relative to the package root, `/`-separated) code that ships in the extension? Build gates and tests do not. */
export function isShippedPath(rel: string): boolean {
  if (rel.startsWith("src/gates/") || rel.startsWith("scripts/") || TEST_FILE.test(rel)) return false;
  return /^(entrypoints|src|utils|components|composables|hooks|modules|public)\//.test(rel);
}

/** Problems with one import specifier found in a shipped file whose directory depth below the package root is `depth`. */
export function boundaryProblem(specifier: string, depth: number): string | null {
  if (specifier.startsWith("node:") || NODE_BUILTINS.has(specifier.split("/")[0] ?? ""))
    return `Node built-in "${specifier}"`;
  if (/(^|\/)(tools|benchmarks|scripts)(\/|$)/.test(specifier)) return `tooling import "${specifier}"`;
  if (/(^|\/)gates(\/|$)/.test(specifier)) return `build-gate module import "${specifier}"`;
  if (/\.(test|spec)(\.[a-z]+)?$/.test(specifier)) return `test file import "${specifier}"`;
  if (specifier.startsWith(".")) {
    const ups = specifier.split("/").filter((p) => p === "..").length;
    return ups > depth ? `import "${specifier}" escapes the extension package` : null;
  }
  if (ALLOWED_BARE.some((a) => specifier === a || specifier.startsWith(`${a}/`))) return null;
  return `undeclared runtime dependency "${specifier}"`;
}

export function checkSource(source: string, depth: number): string[] {
  return importSpecifiers(source)
    .map((s) => boundaryProblem(s, depth))
    .filter((p): p is string => p !== null);
}

/** Bundle-level residue check: built output must not mention Node built-in schemes or tooling paths. */
export function bundleResidue(src: string): string[] {
  const problems: string[] = [];
  if (/["'`]node:[\w/]+["'`]/.test(src)) problems.push("bundle references a node: module");
  if (/tools\/bench|benchmarks\/(mvp|v2)/.test(src)) problems.push("bundle references tooling paths");
  return problems;
}
