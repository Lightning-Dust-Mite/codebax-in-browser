import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

// Import boundaries for tooling code (CIB-38, follow-up of CIB-40): the extension's runtime boundary lives in
// apps/extension/src/gates/boundaries.ts; this module covers the two zones that file does not scan, `tools/<name>/` and
// `apps/extension/scripts/`. Relative imports only (bare packages are governed by package.json). Lint-level: specifiers built
// at runtime are not seen. The specifier regex mirrors boundaries.ts (that file is TypeScript, not importable from plain node).
// Build-time aliases (ALIASES) are resolved to their repo path before the check, so an alias cannot be used to cross a boundary.

/** `tools/<name>` of a tools file, `apps/extension/scripts` for build scripts, else null (file is out of scope). */
export function zoneOf(file) {
  const t = /^tools\/([^/]+)\//.exec(file);
  if (t) return `tools/${t[1]}`;
  return file.startsWith("apps/extension/scripts/") ? "apps/extension/scripts" : null;
}

/** This gate's own test holds seeded violations as string fixtures; scanning it would report them as real. */
export const SELF_TEST = "tools/quality-gates/tool-boundaries.test.mjs";

/**
 * Exact directories skipped, each with its reason. pyright-browser/overlay is copied INTO the pyright source tree, so its
 * `../analyzer/...` imports do not resolve here. It is the only tracked JS/TS directory that needs a skip (no tracked
 * `fixtures/` holds JS/TS under tools/ or apps/extension/scripts/); the real-tree test fails if an entry goes stale.
 */
export const SKIP_DIRS = ["tools/pyright-browser/overlay/"];

/**
 * Import aliases used by tooling builds, as `specifier prefix` -> repo-relative directory. `@lazy/` is mapped by
 * tools/fixture-preview/build.mjs (vite `resolve.alias`); a bare package name is never an alias here.
 */
export const ALIASES = { "@lazy/": "apps/extension/src/lazy/" };

/** Files that are scanned. */
export function inScope(file) {
  return (
    /\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/.test(file) &&
    zoneOf(file) !== null &&
    file !== SELF_TEST &&
    !SKIP_DIRS.some((d) => file.startsWith(d))
  );
}

/**
 * Reviewed exceptions: `from` (a file) may import targets starting with one of `to`. Every entry must be used by the real tree
 * (a stale entry fails the test), so the list can only shrink or be consciously extended.
 */
export const ALLOW = [
  {
    from: "tools/chrome-e2e/swHarness.ts",
    to: ["apps/extension/src/analyzer/", "apps/extension/src/snapshot", "apps/extension/src/store/"],
    reason: "the service-worker harness drives the real analyzer client/port against a fixture runtime",
  },
  {
    from: "tools/panel-driver/run.mjs",
    to: ["tools/chrome-e2e/cdp.mjs"],
    reason: "shares the CDP client; cdp.mjs is the one module exported across tools",
  },
  {
    from: "tools/fixture-preview/main.ts",
    to: ["apps/extension/src/lazy/"],
    reason: "local-only preview of the real lazy views; never bundled",
  },
  {
    from: "tools/mobile-reader/e2e.mjs",
    to: ["tools/chrome-e2e/cdp.mjs"],
    reason:
      "shares the CDP client for the local-only emulated-touch run; cdp.mjs is the one module exported across tools",
  },
  {
    from: "tools/mobile-reader/indexerEntry.ts",
    to: [
      "apps/extension/src/defShard",
      "apps/extension/src/indexer/ts/analyzerHost",
      "apps/extension/src/indexer/py/workerSide",
      "apps/extension/src/indexer/refsOf",
    ],
    reason:
      "build-time only: runs the real TypeScript and Python indexers (the Python worker-side runner over the pinned Pyright engine, plus the extension's CBXR derivation) and the shard codec to precompute the reader's indexes; never shipped",
  },
  {
    from: "tools/py-usages-accuracy/extEntry.mjs",
    to: [
      "apps/extension/src/analyzer/refCoverage.ts",
      "apps/extension/src/defShard.ts",
      "apps/extension/src/refShard.ts",
    ],
    reason:
      "local-only measurement: asks the real shard decoders and the panel's own usagesState the same questions the panel asks; never shipped",
  },
  {
    from: "tools/py-usages-accuracy/measure.mjs",
    to: ["tools/mobile-reader/bundle.mjs"],
    reason:
      "local-only measurement: reuses the reader's bundler to load extEntry.mjs; bundle.mjs is shared by the tools that bundle extension code",
  },
  {
    from: "tools/mobile-reader/reader.mjs",
    to: ["apps/extension/src/defShard.ts", "apps/extension/src/refShard.ts"],
    reason:
      "the reader decodes the precomputed shards with the real codecs so definition and usages answers are the engine's",
  },
];

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`]([^"'`]+)["'`]/g;

export function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

export function relativeSpecifiers(source) {
  return [...stripComments(source).matchAll(SPECIFIER)].map((m) => m[1]).filter((s) => s.startsWith("."));
}

/** Every quoted specifier in the RAW source. Comments are NOT stripped: stripComments can swallow the tail of a specifier that contains `//`. */
export function rawSpecifiers(source) {
  return [...source.matchAll(SPECIFIER)].map((m) => m[1]);
}

/**
 * Problem for a relative or aliased specifier whose spelling defeats the lexical check, or null: a bare alias name (`@lazy`), `//`,
 * `%` (percent-encoding such as `%2e%2e`) or a backslash. LIMIT: the check is lexical; a tracked symlink under an allowed directory
 * would pass it, so the real-tree test also forbids tracked symlinks.
 */
export function specifierShapeProblem(spec) {
  const prefixes = Object.keys(ALIASES);
  if (prefixes.some((p) => spec === p.slice(0, -1))) return `"${spec}" is a bare alias; an alias needs a path`;
  if (!spec.startsWith(".") && !prefixes.some((p) => spec.startsWith(p))) return null;
  return /\/\/|%|\\/.test(spec) ? `"${spec}" contains "//", "%" or a backslash` : null;
}

/** Specifiers that start with an `ALIASES` prefix (`@lazy/...`). */
export function aliasSpecifiers(source) {
  const prefixes = Object.keys(ALIASES);
  return [...stripComments(source).matchAll(SPECIFIER)]
    .map((m) => m[1])
    .filter((s) => prefixes.some((p) => s.startsWith(p)));
}

/** Repo-relative target of a relative or aliased specifier, or null when it escapes the repository. */
export function resolveTarget(file, specifier) {
  const prefix = Object.keys(ALIASES).find((p) => specifier.startsWith(p));
  const target =
    prefix === undefined
      ? path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier))
      : path.posix.normalize(`${ALIASES[prefix]}${specifier.slice(prefix.length)}`);
  return target.startsWith("..") ? null : target;
}

/** Problem for one import, or null. `allow` entries have the shape of ALLOW; `used` (optional Set) records the entries that matched. */
export function importProblem(file, specifier, allow = ALLOW, used = new Set()) {
  const zone = zoneOf(file);
  const target = resolveTarget(file, specifier);
  if (target === null) return `"${specifier}" escapes the repository`;
  if (target === zone || target.startsWith(`${zone}/`)) return null;
  const entry = allow.find((a) => a.from === file && a.to.some((p) => target.startsWith(p)));
  if (entry) {
    used.add(entry);
    return null;
  }
  if (zone === "apps/extension/scripts") {
    return target.startsWith("apps/extension/src/")
      ? null
      : `build script imports "${specifier}" (${target}); scripts may use only apps/extension/src and scripts`;
  }
  if (target.startsWith("apps/"))
    return `tool imports extension code "${specifier}" (${target}) outside the allow-list`;
  if (target.startsWith("tools/")) return `tool imports another tool's internals "${specifier}" (${target})`;
  if (target.startsWith("benchmarks/")) return `tool imports archived benchmark code "${specifier}" (${target})`;
  return null;
}

/** Problems in `files` (repo-relative paths; `read(file)` returns source) and the allow entries no import used. */
export function scan(files, read, allow = ALLOW) {
  const problems = [];
  const used = new Set();
  for (const file of files.filter(inScope)) {
    const source = read(file);
    for (const spec of new Set(rawSpecifiers(source))) {
      const shape = specifierShapeProblem(spec);
      if (shape !== null) problems.push(`${file}: ${shape}`);
    }
    for (const spec of new Set([...relativeSpecifiers(source), ...aliasSpecifiers(source)])) {
      const p = importProblem(file, spec, allow, used);
      if (p !== null) problems.push(`${file}: ${p}`);
    }
  }
  return { problems, unused: allow.filter((a) => !used.has(a)).map((a) => a.from) };
}

export function loadRepo(root) {
  return execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
}

export function readRepoFile(root, file) {
  return readFileSync(path.join(root, file), "utf8");
}
