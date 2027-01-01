// Built-extension isolation check (CIB-40, ADR-0020): no emitted file of the extension may carry tooling code or an unbundled dependency.
// Pure over (path, text) pairs so the rules have unit tests; `check-built.ts` feeds it every file of the real build output.
// It is a text heuristic over emitted bytes: it never executes or imports them, and a minifier that builds a specifier at runtime
// defeats it. The source-level counterpart is `src/gates/boundaries.ts`; this one looks at what actually shipped.

/** Repository tools that must never be reachable from the extension. `tools/pyright-browser` is absent on purpose: the vendored Python engine copied into the build is produced there and may name its origin. */
export const TOOLING_NAMES: readonly string[] = [
  "bench",
  "campaign",
  "chrome-e2e",
  "firefox-e2e",
  "fixture-preview",
  "merge-policy",
  "mobile-reader",
  "panel-driver",
  "propagation",
  "py-usages-accuracy",
  "quality-gates",
  "scorer",
  "ticket-id",
  "tooling-checks",
  "website-audit",
];

/** Website-only packages (CIB-84, ADR-0015): the Docusaurus site's React and MDX toolchain must never reach the extension. A name matches as a package, not as a word. */
export const WEBSITE_ONLY_PACKAGES: readonly string[] = ["react", "react-dom", "@docusaurus", "@mdx-js", "mdx"];

/** True when a module specifier or package name is a website-only package or a subpath of one (`react`, `react/jsx-runtime`, `@docusaurus/core`). */
export function isWebsiteOnlySpecifier(spec: string): boolean {
  return WEBSITE_ONLY_PACKAGES.some((p) => spec === p || spec.startsWith(`${p}/`));
}

const WEBSITE_PKG_ALT = WEBSITE_ONLY_PACKAGES.map((p) => p.replace(/[/@-]/g, (c) => `\\${c}`)).join("|");
// A website package under node_modules, or the scoped website namespaces / workspace paths anywhere in emitted bytes.
const WEBSITE_NODE_MODULES = new RegExp(`node_modules[\\\\/](?:${WEBSITE_PKG_ALT})(?![\\w-])`);
// pnpm store directories name a package as `react@19`, `@docusaurus+core@3`, `@mdx-js+react@3` (the `/` of a scope becomes `+`).
const WEBSITE_PNPM_STORE = /\.pnpm[\\/](?:(?:react|react-dom|mdx)|(?:@docusaurus|@mdx-js)\+[\w.-]+)@/;
const WEBSITE_SCOPE = /@docusaurus[\\/]|@mdx-js[\\/]|@codebax[\\/]website(?![\w-])|apps[\\/]website(?![\w-])/;

/** Dependency names of the extension's package.json that are website-only. The extension's own import graph must start from its declared dependencies. */
export function websiteDependencyProblems(pkg: {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}): string[] {
  const problems: string[] = [];
  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const) {
    for (const name of Object.keys(pkg[field] ?? {})) {
      if (isWebsiteOnlySpecifier(name) || name === "@codebax/website")
        problems.push(`${field}: website-only package "${name}"`);
    }
  }
  return problems;
}

const TOOL_ALT = TOOLING_NAMES.join("|");
const TOOLING_PATH = new RegExp(`tools[\\\\/](?:${TOOL_ALT})(?![\\w-])`);
const TOOLING_PACKAGE = new RegExp(`@codebax/(?:${TOOL_ALT})(?![\\w-])`);
const BENCHMARKS_PATH = /benchmarks[\\/]/;
// A bare or node: specifier in a real import position: `import "x"`, `import a, {b} from "x"`, `export * from "x"` at a statement
// start (specifiers with `{` or `$` are template text, not modules), or `import("x")` / `require("x")`. Statement start keeps compiler diagnostic text (`from "mod"`) from matching.
const STATIC_IMPORT = /(?:^|[;}\n])\s*(?:import|export)\s*(?:[\w$*{][^;"'`]*?\bfrom\s*)?["'`]([^"'`\n{$]+)["'`]/g;
const CALL_IMPORT = /\b(?:import|require)\s*\(\s*["'`]([^"'`\n{$]+)["'`]\s*\)/g;
const TEXT_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".html", ".css", ".json"]);

export interface BuiltFile {
  /** Path relative to the build output root, with `/` separators. */
  path: string;
  /** Text of the file; only read for text extensions. */
  text: string;
}

function extOf(p: string): string {
  const i = p.lastIndexOf(".");
  return i === -1 ? "" : p.slice(i);
}

function isAllowedSpecifier(spec: string): boolean {
  // Emitted code may import its own sibling chunks and, in the browser, extension-root paths.
  return spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/");
}

/** Problems for the built extension files. Empty means the rules hold; it is not a proof of absence (see the header). */
export function bundleIsolationProblems(files: readonly BuiltFile[]): string[] {
  const problems: string[] = [];
  for (const f of files) {
    const ext = extOf(f.path);
    if (ext === ".map") {
      problems.push(`${f.path}: a source map is emitted; it would name source and tooling paths`);
      continue;
    }
    if (!TEXT_EXTENSIONS.has(ext)) continue;
    if (TOOLING_PATH.test(f.text)) problems.push(`${f.path}: references a tools/ directory (${TOOL_ALT})`);
    if (TOOLING_PACKAGE.test(f.text)) problems.push(`${f.path}: references a tooling workspace package`);
    if (WEBSITE_NODE_MODULES.test(f.text) || WEBSITE_PNPM_STORE.test(f.text) || WEBSITE_SCOPE.test(f.text))
      problems.push(`${f.path}: references website-only tooling (react, @docusaurus, mdx or apps/website)`);
    if (BENCHMARKS_PATH.test(f.text)) problems.push(`${f.path}: references the benchmarks/ directory`);
    if (ext === ".html" || ext === ".json" || ext === ".css") continue;
    for (const re of [STATIC_IMPORT, CALL_IMPORT]) {
      re.lastIndex = 0;
      for (const m of f.text.matchAll(re)) {
        const spec = m[1] as string;
        if (isWebsiteOnlySpecifier(spec)) problems.push(`${f.path}: imports website-only package "${spec}"`);
        else if (spec.startsWith("node:")) problems.push(`${f.path}: imports Node module "${spec}"`);
        else if (!isAllowedSpecifier(spec)) problems.push(`${f.path}: unbundled import of "${spec}"`);
      }
    }
  }
  return problems;
}

/** Every isolation problem for one built extension: the emitted files and the package.json the build came from. `check-built.ts` calls this so `pnpm build` fails on either. */
export function builtIsolationProblems(
  files: readonly BuiltFile[],
  pkg: Parameters<typeof websiteDependencyProblems>[0],
): string[] {
  return [...bundleIsolationProblems(files), ...websiteDependencyProblems(pkg).map((p) => `package.json: ${p}`)];
}
