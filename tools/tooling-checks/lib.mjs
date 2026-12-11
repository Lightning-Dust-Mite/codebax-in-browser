import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Tooling gate checks that do not live in tools/quality-gates (CIB-38). Pure functions over (files, read) so that tests can
// seed violations in memory; the real tree is read through git only in the test files.

// Deliberately self-contained: tools/quality-gates/tool-boundaries.mjs forbids one tool importing another tool's internals, and
// its allow-list is protected. The few helpers below mirror it; tool-boundaries.mjs remains the owner of the import rules.

/** Build-time import aliases (mirrors ALIASES in tool-boundaries.mjs; `@lazy/` is mapped by tools/fixture-preview/build.mjs). */
const ALIASES = { "@lazy/": "apps/extension/src/lazy/" };

const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

/** JS/TS files scanned for bare imports: tools/<name>/ and extension build scripts, minus the copied-in pyright overlay. */
const inScope = (file) =>
  /\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/.test(file) &&
  (/^tools\/[^/]+\//.test(file) || file.startsWith("apps/extension/scripts/")) &&
  !file.startsWith("tools/pyright-browser/overlay/");

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));

export function trackedFiles() {
  return execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter(Boolean);
}

export const readRepo = (file) => readFileSync(path.join(ROOT, file), "utf8");

/** Manifest entries match an exact file, or a directory when the entry ends with `/`. */
export const entryMatches = (entry, file) =>
  entry.path.endsWith("/") ? file.startsWith(entry.path) : file === entry.path;

/** Every entry needs a non-empty reason; every file must match exactly one entry; every entry must match at least one file. */
export function manifestProblems(label, entries, files) {
  const problems = [];
  for (const e of entries) {
    if (typeof e.reason !== "string" || e.reason.trim().length < 10) problems.push(`${label}: ${e.path} has no reason`);
    if (!files.some((f) => entryMatches(e, f))) problems.push(`${label}: stale entry ${e.path} matches no file`);
  }
  for (const f of files) {
    const n = entries.filter((e) => entryMatches(e, f)).length;
    if (n > 1) problems.push(`${label}: ${f} matches ${n} entries`);
  }
  return problems;
}

/** Glob with `*` (one segment) and `**` (any depth) to a RegExp. Anything else in a path is literal. */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      re += ".*";
      i++;
      if (glob[i + 1] === "/") i++;
    } else if (c === "*") re += "[^/]*";
    else re += c.replace(/[.+^${}()|[\]\\?]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

// ---------------------------------------------------------------------------------------------------------------------
// 1. Type-check coverage: which tracked TypeScript files under tools/ are seen by a tsc run that the root `typecheck` runs.

const TS_FILE = /\.(?:[cm]?ts|tsx)$/;

/** tsconfig files that a package's `typecheck` script passes to tsc (`tsc --noEmit` means tsconfig.json). */
export function typecheckConfigs(pkgScripts) {
  const script = pkgScripts?.typecheck;
  if (typeof script !== "string") return [];
  const out = [];
  for (const part of script.split("&&")) {
    if (!/\btsc\b/.test(part)) continue;
    const m = /(?:-p|--project)\s+(\S+)/.exec(part);
    out.push(m ? m[1] : "tsconfig.json");
  }
  return out;
}

function includeMatches(base, pattern, file) {
  const rel = pattern.replace(/^\.\//, "");
  const full = `${base}/${rel}`;
  if (/[*]/.test(rel)) return globToRegExp(full).test(file);
  return file === full || file.startsWith(`${full}/`);
}

/** `files` the given tsconfig (at `configPath`, following `extends` only for an absent include/exclude) compiles. */
export function compiledBy(configPath, read, files) {
  const chain = [];
  let p = configPath;
  while (p) {
    const cfg = JSON.parse(read(p));
    chain.push({ cfg, base: path.posix.dirname(p) });
    p = typeof cfg.extends === "string" ? path.posix.join(path.posix.dirname(p), cfg.extends) : null;
  }
  const withInclude = chain.find((c) => Array.isArray(c.cfg.include));
  if (!withInclude) return [];
  const withExclude = chain.find((c) => Array.isArray(c.cfg.exclude));
  return files.filter(
    (f) =>
      TS_FILE.test(f) &&
      withInclude.cfg.include.some((i) => includeMatches(withInclude.base, i, f)) &&
      !(withExclude?.cfg.exclude ?? []).some((e) => includeMatches(withExclude.base, e, f)),
  );
}

/** Tracked TS files under tools/<pkg>/ that no `typecheck` tsc run covers (including packages without a typecheck script). */
export function untypedTsFiles(files, read) {
  const toolsTs = files.filter((f) => f.startsWith("tools/") && TS_FILE.test(f));
  const covered = new Set();
  const pkgs = new Set(files.filter((f) => /^tools\/[^/]+\/package\.json$/.test(f)));
  for (const pkgJson of pkgs) {
    const dir = path.posix.dirname(pkgJson);
    const configs = typecheckConfigs(JSON.parse(read(pkgJson)).scripts);
    for (const c of configs) for (const f of compiledBy(`${dir}/${c}`, read, toolsTs)) covered.add(f);
  }
  return toolsTs.filter((f) => !covered.has(f));
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. Test wiring: which tracked JS/TS test files a per-PR gate actually runs.

export const TEST_FILE = /\.test\.(?:[cm]?js|[cm]?ts)$/;

/** Test-file globs a `node --test <globs>` command in a workflow file runs. */
export function nodeTestGlobs(workflowText) {
  const globs = [];
  for (const line of workflowText.split("\n")) {
    const m = /\bnode\s+--test\s+(.*)$/.exec(line);
    if (!m) continue;
    for (const tok of m[1].split(/\s+/)) if (/^tools\//.test(tok)) globs.push(tok);
  }
  return globs;
}

/** vitest packages that the root `test` script runs (a package.json whose `test` script is `vitest run`). */
export function vitestDirs(files, read) {
  return files
    .filter((f) => /^tools\/[^/]+\/package\.json$/.test(f))
    .filter((f) => /\bvitest\b/.test(JSON.parse(read(f)).scripts?.test ?? ""))
    .map((f) => path.posix.dirname(f));
}

/**
 * Classify tool test files. `perPr`: run by ci.yml's node --test lines or by a vitest package. `otherWorkflow`: only by another
 * workflow's node --test (path-filtered or manual, so not every PR). `none`: run by nothing.
 */
export function classifyTests(files, read, workflowFiles) {
  const tests = files.filter((f) => f.startsWith("tools/") && TEST_FILE.test(f));
  const perPrGlobs = nodeTestGlobs(read(".github/workflows/ci.yml")).map(globToRegExp);
  const otherGlobs = workflowFiles
    .filter((w) => w !== ".github/workflows/ci.yml")
    .flatMap((w) => nodeTestGlobs(read(w)).map((g) => [w, globToRegExp(g)]));
  const vdirs = vitestDirs(files, read);
  const result = {};
  for (const f of tests) {
    if (perPrGlobs.some((r) => r.test(f)) || vdirs.some((d) => f.startsWith(`${d}/`))) result[f] = { kind: "perPr" };
    else {
      const w = [...new Set(otherGlobs.filter(([, r]) => r.test(f)).map(([name]) => name))];
      result[f] = w.length > 0 ? { kind: "otherWorkflow", workflows: w } : { kind: "none" };
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// 3. Bare-package policy for tools: a non-relative import must be a Node built-in, a build alias, or declared in the tool's
// own package.json; anything else needs a reviewed manifest entry.

const IMPORT_SPEC =
  /\bimport\s+(?:[^"'`;]*?\sfrom\s*)?["'`]([^"'`]+)["'`]|\bexport\s+[^"'`;]*?\sfrom\s*["'`]([^"'`]+)["'`]|\bimport\s*\(\s*["'`]([^"'`]+)["'`]|\brequire\s*\(\s*["'`]([^"'`]+)["'`]/g;

export function bareSpecifiers(source) {
  return [...stripComments(source).matchAll(IMPORT_SPEC)]
    .map((m) => m[1] ?? m[2] ?? m[3] ?? m[4])
    .filter((s) => PACKAGE_SPEC.test(s));
}

/** A specifier that can name an npm package (rules out URLs, regex and concatenation fragments seen inside string fixtures). */
const PACKAGE_SPEC = /^(?:@[a-z0-9][a-z0-9~._-]*\/)?[a-z0-9][a-z0-9~._-]*(?:\/[A-Za-z0-9~._/-]*)?$/;

function nearestPackageJson(file, files) {
  for (let d = path.posix.dirname(file); d !== "."; d = path.posix.dirname(d))
    if (files.includes(`${d}/package.json`)) return `${d}/package.json`;
  return null;
}

function declaredDeps(read, pkgPath) {
  const pkg = JSON.parse(read(pkgPath));
  return ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap((k) =>
    Object.keys(pkg[k] ?? {}),
  );
}

export const packageName = (spec) =>
  spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];

const BUILTINS = new Set(builtinModules);

/** Problems for bare imports in the scanned tool files; `allow` holds reviewed `{from, spec, reason}` exceptions. */
/** This module's own test holds seeded imports as strings; scanning it would report them as real. */
export const SELF_TEST = "tools/tooling-checks/gates.test.mjs";

export function barePackageProblems(files, read, allow) {
  const problems = [];
  const used = new Set();
  for (const f of files.filter((x) => inScope(x) && x !== SELF_TEST)) {
    const pkgPath = nearestPackageJson(f, files);
    const dir = pkgPath ? path.posix.dirname(pkgPath) : null;
    const declared = new Set([...declaredDeps(read, "package.json"), ...(pkgPath ? declaredDeps(read, pkgPath) : [])]);
    for (const spec of bareSpecifiers(read(f))) {
      const name = packageName(spec);
      if (spec.startsWith("node:") || BUILTINS.has(spec) || BUILTINS.has(name)) continue;
      if (Object.keys(ALIASES).some((a) => spec.startsWith(a))) continue;
      if (declared.has(name)) continue;
      const i = allow.findIndex((a) => a.from === f && a.spec === spec);
      if (i >= 0) used.add(i);
      else
        problems.push(
          `${f}: bare import "${spec}" is not a built-in, an alias or a declared dependency of ${dir ?? "?"}`,
        );
    }
  }
  allow.forEach((a, i) => {
    if (typeof a.reason !== "string" || a.reason.trim().length < 10)
      problems.push(`bare allow ${a.from} ${a.spec}: no reason`);
    if (!used.has(i)) problems.push(`bare allow ${a.from} ${a.spec}: stale (no such import)`);
  });
  return problems;
}
