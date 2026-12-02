// Runtime boundary gate (CIB-40, threat model T10): code that ships in the extension must not depend on tooling, Node built-ins,
// or anything outside this package. Pure functions so the rules have unit tests; the real-tree scan lives in boundaries.test.ts.
// Lint-level static analysis: dynamic specifiers built at runtime are not detected.

/** Bare specifiers allowed in shipped code. Runtime dependencies stay empty; WXT's own helpers are build-time only. */
export const ALLOWED_BARE: readonly string[] = ["wxt"];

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

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm;

export function importSpecifiers(source: string): string[] {
  return [...source.matchAll(SPECIFIER)].map((m) => m[1] ?? "").filter((s) => s !== "");
}

/** Problems with one import specifier found in a shipped file whose directory depth below the package root is `depth`. */
export function boundaryProblem(specifier: string, depth: number): string | null {
  if (specifier.startsWith("node:") || NODE_BUILTINS.has(specifier.split("/")[0] ?? ""))
    return `Node built-in "${specifier}"`;
  if (/(^|\/)(tools|benchmarks|scripts)(\/|$)/.test(specifier)) return `tooling import "${specifier}"`;
  if (/(^|\/)gates(\/|$)/.test(specifier)) return `build-gate module import "${specifier}"`;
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
  if (/["']node:[a-z_]+["']/.test(src)) problems.push("bundle references a node: module");
  if (/tools\/bench|benchmarks\/(mvp|v2)/.test(src)) problems.push("bundle references tooling paths");
  return problems;
}
