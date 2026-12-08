// Runtime boundary gate (CIB-40, threat model T10): code that ships in the extension must not depend on tooling, Node built-ins,
// or anything outside this package. Pure functions so the rules have unit tests; the real-tree scan lives in boundaries.test.ts.
// Lint-level static analysis: dynamic specifiers built at runtime are not detected.

/** Bare specifiers allowed in shipped code. Runtime dependencies stay empty; WXT's own helpers are build-time only. */
export const ALLOWED_BARE: readonly string[] = ["wxt/utils", "wxt/browser"];

/**
 * Runtime dependencies allowed ONLY inside the analyzer zone (ADR-0006, founder decision 2026-12-03): the TypeScript compiler is
 * 1.6 MB gz and must never be reachable from the always-loaded content script or the background service worker. Path prefixes are
 * relative to the package root; a file outside them importing the package is a boundary violation even with a type-only import.
 * `entrypoints/analyzerWorker.ts` is the Firefox form of the offscreen entry (CIB-152, ADR-0008 section 14): the same handler in a
 * dedicated Worker of the event page, built for Firefox only. The entry is named as a file, not a directory: the rest of
 * `entrypoints/` stays outside the zone.
 */
export const ANALYZER_ZONE: readonly string[] = [
  "src/indexer/ts/",
  "entrypoints/offscreen/",
  "entrypoints/analyzerWorker.ts",
];
export const SCOPED_BARE: Readonly<Record<string, readonly string[]>> = { typescript: ANALYZER_ZONE };

/** Is this package-relative path inside the analyzer zone? */
export function inAnalyzerZone(rel: string): boolean {
  return ANALYZER_ZONE.some((z) => rel.startsWith(z));
}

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
/** The options page document (ADR-0011): the one allowed HTML outside the analyzer zone. Built output is linted by options-gate.ts. */
export const OPTIONS_HTML = "entrypoints/options/index.html";

/**
 * The only non-script shipped files the scan accepts: HTML documents inside the analyzer zone, and the options page. Their `<script src>` targets are
 * relative module files (scanned like any other entry) and they must carry no inline script or remote script.
 */
export const ALLOWED_HTML: readonly string[] = ["entrypoints/offscreen/index.html", OPTIONS_HTML];

/** Problems with an allowed HTML document: inline scripts, remote scripts, or no script reference at all. */
export function htmlProblems(html: string): string[] {
  const problems: string[] = [];
  const srcs = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1] ?? "");
  if (/<script\b(?![^>]*\bsrc\s*=)[^>]*>/i.test(html)) problems.push("inline script");
  for (const s of srcs) if (!s.startsWith("./")) problems.push(`script src must be a ./relative module, got "${s}"`);
  if (srcs.length === 0) problems.push("no script reference");
  return problems;
}

const TEST_FILE = /\.(test|spec)\.[a-z]+$/;

/** Is this path (relative to the package root, `/`-separated) code that ships in the extension? Build gates and tests do not. */
export function isShippedPath(rel: string): boolean {
  if (rel.startsWith("src/gates/") || rel.startsWith("scripts/") || TEST_FILE.test(rel)) return false;
  return /^(entrypoints|src|utils|components|composables|hooks|modules|public)\//.test(rel);
}

/** Problems with one import specifier found in a shipped file whose directory depth below the package root is `depth`. */
export function boundaryProblem(specifier: string, depth: number, rel?: string): string | null {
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
  for (const [pkg, zones] of Object.entries(SCOPED_BARE)) {
    if (specifier !== pkg && !specifier.startsWith(`${pkg}/`)) continue;
    return rel !== undefined && zones.some((z) => rel.startsWith(z))
      ? null
      : `"${specifier}" is allowed only inside ${zones.join(", ")}`;
  }
  return `undeclared runtime dependency "${specifier}"`;
}

export function checkSource(source: string, depth: number, rel?: string): string[] {
  return importSpecifiers(source)
    .map((s) => boundaryProblem(s, depth, rel))
    .filter((p): p is string => p !== null);
}

/** Bundle-level residue check: built output must not mention Node built-in schemes or tooling paths. */
export function bundleResidue(src: string): string[] {
  const problems: string[] = [];
  if (/["'`]node:[\w/]+["'`]/.test(src)) problems.push("bundle references a node: module");
  if (/tools\/bench|benchmarks\/(mvp|v2)/.test(src)) problems.push("bundle references tooling paths");
  return problems;
}

const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".mjs", ".mts", "/index.ts", "/index.js"];

/** Package-relative path of a relative specifier imported from `fromRel`, resolved against the files that exist; null if none. */
export function resolveRelative(fromRel: string, specifier: string, exists: (rel: string) => boolean): string | null {
  const parts = fromRel.split("/").slice(0, -1);
  for (const seg of specifier.split("/")) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  const base = parts.join("/");
  for (const ext of EXTENSIONS) if (exists(base + ext) && SCANNABLE.test(base + ext)) return base + ext;
  return null;
}

/**
 * Every package-relative file reachable from `entries` through relative imports (static and dynamic). A relative import that does
 * not resolve is reported, never skipped: an unresolved edge could hide the path to the analyzer.
 */
export function reachableFiles(
  entries: readonly string[],
  read: (rel: string) => string,
  exists: (rel: string) => boolean,
): { files: string[]; unresolved: string[] } {
  const seen = new Set<string>();
  const unresolved: string[] = [];
  const stack = [...entries];
  while (stack.length > 0) {
    const rel = stack.pop() ?? "";
    if (seen.has(rel)) continue;
    seen.add(rel);
    for (const spec of importSpecifiers(read(rel))) {
      if (!spec.startsWith(".")) continue;
      const next = resolveRelative(rel, spec, exists);
      if (next === null) unresolved.push(`${rel} -> ${spec}`);
      else stack.push(next);
    }
  }
  return { files: [...seen].sort(), unresolved };
}

/** Compiler residue in a bundle that must not contain the TypeScript analyzer (content script, background). Lint, not a proof. */
export function typescriptResidue(src: string): string[] {
  const problems: string[] = [];
  if (/\bSyntaxKind\b|ts\.createProgram|createLanguageService|"typescript"|'typescript'/.test(src))
    problems.push("bundle contains TypeScript compiler residue");
  return problems;
}

/** Network-capable modules (package-relative). The analyzer zone (the offscreen document included) must never reach them. */
export const NETWORK_MODULES: readonly string[] = ["src/fetcher.ts", "src/snapshotLoader.ts"];

/**
 * Zone where network modules are banned: the analyzer zone, the Python indexer and the Python worker entrypoint (none of the last two
 * is in ANALYZER_ZONE: they must not gain the `typescript` allowance).
 */
export const NETWORK_BAN_ZONE: readonly string[] = [
  ...ANALYZER_ZONE,
  "src/indexer/py/",
  "entrypoints/pyWorker.ts",
  // ADR-0011: the options page manages the local store and must never reach a network module (it holds no host permission use).
  "entrypoints/options/",
  "src/options/",
];

/** Is this package-relative path inside the network-ban zone? */
export function inNetworkBanZone(rel: string): boolean {
  return NETWORK_BAN_ZONE.some((z) => rel.startsWith(z));
}

/**
 * Violations for the network ban, from the zone `entries`: network-capable modules reachable through relative imports (compared
 * case-insensitively, since the filesystem may be), plus every relative import that does not resolve (fails closed: `./fetcher.js`
 * or a case-mismatched path must not hide a network module).
 */
export function networkModulesReachable(
  entries: readonly string[],
  read: (rel: string) => string,
  exists: (rel: string) => boolean,
): string[] {
  const { files, unresolved } = reachableFiles(entries, read, exists);
  const banned = NETWORK_MODULES.map((m) => m.toLowerCase());
  return [
    ...files.filter((f) => banned.includes(f.toLowerCase())),
    ...unresolved.map((u) => `unresolved import (cannot rule out a network module): ${u}`),
  ];
}

/** The one file allowed a non-literal `import()` (ADR-0009): the bootstrap, loading the packaged lazy chunk through its WAR entry. */
export const LAZY_IMPORT_FILE = "entrypoints/content.ts";
/** The only non-literal import expression allowed in `LAZY_IMPORT_FILE`, once: `import(browser.runtime.getURL("/lazy.js"))`. */
const LAZY_IMPORT_CALL = /\bimport\s*\(\s*browser\.runtime\.getURL\(\s*(["'`])\/lazy\.js\1\s*\)\s*\)/g;

/**
 * Import forms the scan cannot follow: a shipped file using them could reach the analyzer zone unseen, so they are refused outright
 * (`import.meta.glob`, `new URL(<relative>, import.meta.url)`, `import(<non-literal>)`). Single exception (ADR-0009): when `rel` is
 * `LAZY_IMPORT_FILE`, exactly one `import(browser.runtime.getURL("/lazy.js"))` is accepted. The chunk it loads is `entrypoints/lazy.ts`,
 * which is itself scanned, so the edge it hides leads to a file the scan already covers. A second occurrence, another file or any
 * other argument stays an error.
 */
export function untraceableImportProblems(source: string, rel?: string): string[] {
  let src = stripComments(source);
  const problems: string[] = [];
  if (rel === LAZY_IMPORT_FILE) {
    let seen = 0;
    src = src.replace(LAZY_IMPORT_CALL, (m) => (++seen === 1 ? " " : m));
  }
  if (/import\.meta\.glob/.test(src)) problems.push("import.meta.glob cannot be traced by the boundary scan");
  if (/new\s+URL\s*\([^)]*import\.meta\.url/.test(src)) problems.push("new URL(..., import.meta.url) cannot be traced");
  if (/\bimport\s*\(\s*(?!["'`])|\bimport\s*\(\s*(?:"[^"]*"|'[^']*')\s*\+|\bimport\s*\(\s*`[^`]*\$\{/.test(src))
    problems.push("import() with a non-literal specifier cannot be traced");
  return problems;
}
