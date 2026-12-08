// Project discovery for the TypeScript indexer (CIB-28, ADR-0006 section 2): find every tsconfig.json / jsconfig.json in the
// snapshot, parse it through the read-only host, decide which config owns which file, and put files that no config owns into an
// inferred project. Nothing here reads outside the snapshot, and options that could pull in outside state are overwritten.

import ts from "typescript";
import {
  MAX_PATTERN_CHARS,
  MAX_PATTERN_SEGMENTS,
  MAX_PATTERNS,
  normalizeSnapshotPath,
  type SnapshotVfs,
  SOURCE_EXTENSION,
} from "./host";

export type ConfigProject = {
  /** Snapshot key of the config file. */
  path: string;
  kind: "tsconfig" | "jsconfig";
  /** Parsed and sanitised compiler options. */
  options: ts.CompilerOptions;
  /** Root files in virtual absolute form (`/src/a.ts`), as the config's include/files/exclude selected them. */
  rootNames: string[];
  /** True when the config could not be honoured completely: package `extends`, missing extends/reference, config diagnostics. */
  partial: boolean;
  partialReasons: string[];
};

export type ProjectPlan = {
  /** Sorted by config path. */
  configs: ConfigProject[];
  /** Snapshot key of a source file -> key of the config that owns it. Files absent here belong to the inferred project. */
  owner: ReadonlyMap<string, string>;
  /** Sorted source files no config owns. */
  inferred: string[];
  inferredOptions: ts.CompilerOptions;
  /** Configs found but not parsed because the count exceeded MAX_CONFIGS (their files fall to the inferred project). */
  configsDropped: number;
};

/** Most configs one snapshot may bring into play; the rest are counted, not parsed. */
export const MAX_CONFIGS = 200;

/** Lib files the inferred project asks for unless the caller overrides them: modern ECMAScript and the DOM. */
export const DEFAULT_INFERRED_LIB: readonly string[] = ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"];

/** Options that would let the compiler look outside the snapshot or run repository-selected code are overwritten, never trusted. */
export function sanitizeOptions(options: ts.CompilerOptions): ts.CompilerOptions {
  const out: ts.CompilerOptions = { ...options };
  delete out.plugins; // language-service plugins are code loaded from node_modules: never
  return {
    ...out,
    types: [],
    typeRoots: [],
    noEmit: true,
    libReplacement: false,
    skipLibCheck: true,
  };
}

export function inferredOptions(lib: readonly string[]): ts.CompilerOptions {
  return sanitizeOptions({
    allowJs: true,
    checkJs: false,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    resolveJsonModule: true,
    esModuleInterop: true,
    allowImportingTsExtensions: true,
    lib: [...lib],
  });
}

function dirOf(key: string): string {
  const i = key.lastIndexOf("/");
  return i < 0 ? "" : key.slice(0, i);
}

/** Only `./x` and `../x`: a bare `.` or `..` is resolved by TypeScript as a package or directory lookup, so it is treated as non-relative. */
const isRelative = (spec: string): boolean => spec.startsWith("./") || spec.startsWith("../");

type RawConfig = { extends?: unknown; [k: string]: unknown };

/** Most package.json files, bytes per file and total bytes read to prove a package name unique; past any of them nothing is resolved. */
export const MAX_PACKAGE_JSONS = 5000;
export const MAX_PACKAGE_JSON_BYTES = 256 * 1024;
export const MAX_PACKAGE_JSON_TOTAL = 8 * 1024 * 1024;

type PackageJson = { name?: unknown; version?: unknown; exports?: unknown; [k: string]: unknown };
type PackageIndex = {
  /** False when some package.json could not be read or parsed, or a cap was hit: uniqueness of a name is then unknown. */
  complete: boolean;
  /** Snapshot key of package.json -> parsed content. */
  byPath: Map<string, PackageJson>;
  /** `name` -> keys of the package.json files that declare it. */
  byName: Map<string, string[]>;
};

function indexPackages(vfs: SnapshotVfs): PackageIndex {
  // a key the snapshot dropped (invalid or reserved path, duplicate after normalisation) could have been a package.json of the same name
  const dropped = Object.values(vfs.skipped).some((n) => (n ?? 0) > 0);
  const idx: PackageIndex = { complete: !dropped, byPath: new Map(), byName: new Map() };
  const files = vfs.paths.filter((p) => p === "package.json" || p.endsWith("/package.json"));
  if (files.length > MAX_PACKAGE_JSONS) return { ...idx, complete: false };
  let total = 0;
  for (const p of files) {
    const text = vfs.readText(p);
    total += text?.length ?? 0;
    if (text === undefined || text.length > MAX_PACKAGE_JSON_BYTES || total > MAX_PACKAGE_JSON_TOTAL) {
      idx.complete = false;
      continue;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      idx.complete = false;
      continue;
    }
    if (typeof json !== "object" || json === null || Array.isArray(json)) {
      idx.complete = false;
      continue;
    }
    const pkg = json as PackageJson;
    idx.byPath.set(p, pkg);
    if (typeof pkg.name === "string") idx.byName.set(pkg.name, [...(idx.byName.get(pkg.name) ?? []), p]);
  }
  return idx;
}

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SUBPATH_SEGMENT = /^[A-Za-z0-9_@][A-Za-z0-9._@-]*$/;

/** `name` or `name/sub/path.json` (scoped or not); anything else (no `.json`, `.`/`..` segments, odd characters) is not resolved. */
function parsePackageSpec(spec: string): { name: string; sub: string | null } | null {
  const parts = spec.split("/");
  const nameParts = spec.startsWith("@") ? 2 : 1;
  if (parts.length < nameParts) return null;
  const name = parts.slice(0, nameParts).join("/");
  if (!PACKAGE_NAME.test(name)) return null;
  const sub = parts.slice(nameParts);
  if (sub.length === 0) return { name, sub: null };
  if (!sub.every((x) => SUBPATH_SEGMENT.test(x) && x !== "." && x !== "..")) return null;
  if (!(sub[sub.length - 1] as string).endsWith(".json")) return null;
  return { name, sub: sub.join("/") };
}

type Version = [number, number, number];
/** Plain `x.y.z` only: prereleases, build metadata and anything else are not compared. */
function parseVersion(v: string): Version | null {
  const m = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.exec(v);
  return m === null ? null : [Number(m[1]), Number(m[2]), Number(m[3])];
}
const cmp = (a: Version, b: Version): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** Does `version` satisfy `range`? Only `*`, `x.y.z`, `^x.y.z` and `~x.y.z` are understood; anything else is not satisfied. */
export function rangeSatisfied(range: string, version: string): boolean {
  const v = parseVersion(version);
  if (v === null) return false;
  if (range === "*") return true;
  const op = range[0] === "^" || range[0] === "~" ? range[0] : "";
  const r = parseVersion(range.slice(op.length));
  if (r === null) return false;
  if (op === "") return cmp(v, r) === 0;
  if (cmp(v, r) < 0) return false;
  let upper: Version;
  if (op === "~") upper = [r[0], r[1] + 1, 0];
  else if (r[0] > 0) upper = [r[0] + 1, 0, 0];
  else if (r[1] > 0) upper = [0, r[1] + 1, 0];
  else upper = [0, 0, r[2] + 1];
  return cmp(v, upper) < 0;
}

/** Does one npm/yarn `workspaces` entry (segments, `*` within a segment, `**` for any depth) cover `dir`? null = not understood. */
function workspaceGlobCovers(pattern: string, dir: string): boolean | null {
  const segs = pattern.replace(/^\.\//, "").replace(/\/+$/, "").split("/");
  if (segs.length === 0 || segs.length > 16 || segs.some((x) => x === "" || x === "." || x === "..")) return null;
  for (const x of segs) {
    if (x === "**") continue;
    if (!/^[A-Za-z0-9._@*~-]+$/.test(x) || (x.match(/\*/g) ?? []).length > 2) return null;
  }
  const parts = dir === "" ? [] : dir.split("/");
  const memo = new Map<string, boolean>();
  const go = (pi: number, di: number): boolean => {
    const k = `${pi}:${di}`;
    const hit = memo.get(k);
    if (hit !== undefined) return hit;
    let r: boolean;
    const p = segs[pi];
    if (p === undefined) r = di === parts.length;
    else if (p === "**") r = go(pi + 1, di) || (di < parts.length && go(pi, di + 1));
    else if (di >= parts.length) r = false;
    else {
      const re = new RegExp(`^${p.replace(/[.@~+-]/g, "\\$&").replace(/\*/g, "[^/]*")}$`);
      r = re.test(parts[di] as string) && go(pi + 1, di + 1);
    }
    memo.set(k, r);
    return r;
  };
  return go(0, 0);
}

/** Root `workspaces` globs as an npm/yarn install reads them; null when absent or when anything (negation, braces) is not understood. */
function rootWorkspaceGlobs(root: PackageJson | undefined): string[] | null {
  const w = root?.workspaces;
  const list = Array.isArray(w)
    ? w
    : typeof w === "object" && w !== null && Array.isArray((w as { packages?: unknown }).packages)
      ? (w as { packages: unknown[] }).packages
      : null;
  if (list === null || list.length === 0 || list.length > 256) return null;
  return list.every((x): x is string => typeof x === "string") ? list : null;
}

/** The package.json at or above `dir` (nearest first), by snapshot key. */
function nearestPackageJson(vfs: SnapshotVfs, dir: string): string | undefined {
  for (let d = dir; ; d = dirOf(d)) {
    const p = d === "" ? "package.json" : `${d}/package.json`;
    if (vfs.has(p)) return p;
    if (d === "") return undefined;
  }
}

/** Declared ranges of `name` in the install-time dependency fields of one package.json. */
function declaredRanges(pkg: PackageJson | undefined, name: string): unknown[] {
  const out: unknown[] = [];
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const deps = pkg?.[field];
    if (typeof deps === "object" && deps !== null && !Array.isArray(deps) && name in deps)
      out.push((deps as Record<string, unknown>)[name]);
  }
  return out;
}

/** `workspace:<x.y.z>` naming exactly the package's own plain `x.y.z` version (founder decision 2026-12-08, ADR-0016 section 6.5). */
function exactWorkspaceVersion(range: unknown, version: unknown): boolean {
  if (typeof range !== "string" || typeof version !== "string" || !range.startsWith("workspace:")) return false;
  const want = range.slice("workspace:".length);
  return parseVersion(want) !== null && want === version;
}

/** Is `pkgDir` covered by the root package.json `workspaces` globs, every one understood, and outside any node_modules? */
function coveredByRootWorkspaces(idx: PackageIndex, pkgDir: string): boolean {
  const globs = rootWorkspaceGlobs(idx.byPath.get("package.json"));
  if (globs === null || pkgDir.split("/").includes("node_modules")) return false;
  let covered = false;
  for (const g of globs) {
    const m = workspaceGlobCovers(g, pkgDir);
    if (m === null) return false;
    covered ||= m;
  }
  return covered;
}

/** Does anything in the snapshot show that `node_modules/<name>` next to `configKey` is a link to the workspace package? */
function workspaceLinked(
  ctx: ChainContext,
  idx: PackageIndex,
  configKey: string,
  name: string,
  pkgKey: string,
): boolean {
  const pkg = idx.byPath.get(pkgKey);
  const nearestKey = nearestPackageJson(ctx.vfs, dirOf(configKey));
  const nearest = nearestKey === undefined ? undefined : idx.byPath.get(nearestKey);
  const ranges = declaredRanges(nearest, name);
  if (ranges.length === 0) return false;
  // pnpm/yarn berry/bun: `workspace:*` links the package into the declaring package's node_modules
  if (ranges.every((r) => r === "workspace:*")) return true;
  // `workspace:<x.y.z>` equal to the package's own version links it too, but only when the root `workspaces` globs also prove the
  // directory a member (pnpm-workspace.yaml is not read, so a pnpm-only repository stays partial); `workspace:^`/`~` are refused
  if (ranges.every((r) => r === "workspace:*" || exactWorkspaceVersion(r, pkg?.version)))
    return coveredByRootWorkspaces(idx, dirOf(pkgKey));
  // npm/yarn classic: every workspace is linked at the root, and a declared range must be satisfied by the workspace itself
  // (otherwise the manager installs the registry version); pnpm never links that way, so a pnpm-workspace.yaml rules it out
  if (ctx.vfs.has("pnpm-workspace.yaml") || typeof pkg?.version !== "string") return false;
  return (
    coveredByRootWorkspaces(idx, dirOf(pkgKey)) &&
    ranges.every((r) => typeof r === "string" && rangeSatisfied(r, pkg.version as string))
  );
}

/**
 * Snapshot key of the config file a workspace-package `extends` names, or undefined when it cannot be proven. The package is
 * found by `name` among the snapshot's own package.json files and must be unique, have no `exports` map (TypeScript would apply
 * it) and no `typesVersions`; the base is its `tsconfig` field, else its root tsconfig.json, else the exact `.json` subpath.
 * Nothing is read from node_modules: the snapshot has none, and the link is established from package.json data only.
 */
function resolveWorkspaceExtends(ctx: ChainContext, configKey: string, spec: string): string | undefined {
  const parsed = parsePackageSpec(spec);
  if (parsed === null) return undefined;
  if (ctx.packages === undefined) ctx.packages = indexPackages(ctx.vfs);
  const idx = ctx.packages;
  const hits = idx.byName.get(parsed.name);
  if (!idx.complete || hits === undefined || hits.length !== 1) return undefined;
  const pkgKey = hits[0] as string;
  const pkg = idx.byPath.get(pkgKey) as PackageJson;
  if ("exports" in pkg || "typesVersions" in pkg) return undefined;
  if (!workspaceLinked(ctx, idx, configKey, parsed.name, pkgKey)) return undefined;
  const pkgDir = dirOf(pkgKey);
  const inPackage = (rel: string): string | null => resolveInSnapshot(pkgDir, rel);
  let target: string | null;
  if (parsed.sub !== null) target = inPackage(parsed.sub);
  else if (pkg.tsconfig !== undefined) {
    // TypeScript joins the field onto the package directory with combinePaths, where a rooted second argument wins: only a plain
    // relative path to a .json file is read the same way here
    const field = pkg.tsconfig;
    const plain =
      typeof field === "string" &&
      field.endsWith(".json") &&
      !field.startsWith("/") &&
      !field.includes("\\") &&
      !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(field);
    target = plain ? inPackage(field) : null;
    if (target !== null && pkgDir !== "" && !target.startsWith(`${pkgDir}/`)) target = null;
  } else target = inPackage("tsconfig.json");
  return target !== null && ctx.vfs.has(target) ? target : undefined;
}

/** Path of `file` from directory `dir`, in the `./x` / `../x` form TypeScript treats as relative. */
function relativeSpec(dir: string, file: string): string {
  const from = dir === "" ? [] : dir.split("/");
  const to = file.split("/");
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  const up = from.length - i;
  return `${up === 0 ? "./" : "../".repeat(up)}${to.slice(i).join("/")}`;
}

/**
 * Rewrite each workspace-package `extends` entry that `resolveWorkspaceExtends` proves into the exact relative path of the base
 * file, so everything after this (the chain walk, the inherited fields, TypeScript's own re-anchoring of paths and `${configDir}`)
 * sees an ordinary relative `extends`. If the rewritten config's chain is refused (for instance the base itself extends a package:
 * leaf only), the original entries are restored and the config stays partial exactly as before.
 */
function rewriteWorkspaceExtends(ctx: ChainContext, key: string, json: RawConfig): void {
  const ext = json.extends;
  const list = typeof ext === "string" ? [ext] : Array.isArray(ext) ? ext : [];
  let changed = false;
  const next = list.map((e) => {
    if (typeof e !== "string" || isRelative(e)) return e;
    const file = resolveWorkspaceExtends(ctx, key, e);
    if (file === undefined) return e;
    changed = true;
    return relativeSpec(dirOf(key), file);
  });
  if (!changed) return;
  const original = json.extends;
  json.extends = typeof ext === "string" ? next[0] : next;
  if (chainRefused(ctx, key, json, 0, { nodes: 0, seen: new Set([key]) }) !== null) json.extends = original;
}

/** Keep only relative `extends` entries; the names of the others are returned so the config is marked partial. */
function stripPackageExtends(json: RawConfig): string[] {
  const dropped: string[] = [];
  const ext = json.extends;
  if (typeof ext === "string") {
    if (!isRelative(ext)) {
      dropped.push(ext);
      delete json.extends;
    }
  } else if (Array.isArray(ext)) {
    const kept = ext.filter((e): e is string => typeof e === "string" && isRelative(e));
    for (const e of ext) if (typeof e !== "string" || !isRelative(e)) dropped.push(String(e));
    if (kept.length === 0) delete json.extends;
    else json.extends = kept;
  } else if (ext !== undefined) {
    dropped.push(String(ext));
    delete json.extends;
  }
  return dropped;
}

/** Most `**` segments and wildcard characters one spec may keep: TypeScript compiles each spec into a backtracking regex. */
export const MAX_DOUBLE_STAR = 3;
export const MAX_WILDCARDS = 16;
/** Per path segment: a segment with many stars compiles into a regex that backtracks catastrophically against a long name. */
export const MAX_SEGMENT_WILDCARDS = 2;
export const MAX_SEGMENT_CHARS = 128;
const MAX_EXTENDS_DEPTH = 8;

/** The spec with adjacent `**` collapsed (same meaning), or null when it is too long, too deep or too wild to hand to TypeScript. */
export function boundedSpec(spec: unknown): string | null {
  if (typeof spec !== "string" || spec.length > MAX_PATTERN_CHARS) return null;
  const segs = spec.split("/");
  if (segs.length > MAX_PATTERN_SEGMENTS) return null;
  const collapsed = segs.filter((x, i) => !(x === "**" && segs[i - 1] === "**"));
  if (collapsed.filter((x) => x === "**").length > MAX_DOUBLE_STAR) return null;
  const wild = (x: string): number => (x.match(/[*?]/g) ?? []).length;
  if (collapsed.some((x) => x.length > MAX_SEGMENT_CHARS || (x !== "**" && wild(x) > MAX_SEGMENT_WILDCARDS)))
    return null;
  const out = collapsed.join("/");
  if ((out.match(/[*?]/g) ?? []).length > MAX_WILDCARDS) return null;
  return out;
}

/** Replace include/exclude by their bounded form in place; false if any spec is refused or there are too many. */
function boundSpecs(json: RawConfig): boolean {
  let ok = true;
  for (const field of ["include", "exclude"] as const) {
    const v = json[field];
    if (!Array.isArray(v)) continue;
    const out: string[] = [];
    for (const spec of v) {
      const b = boundedSpec(spec);
      if (b === null) ok = false;
      else out.push(b);
    }
    if (v.length > MAX_PATTERNS) ok = false;
    json[field] = out;
  }
  return ok;
}

/** Longest `extends` array and most config files one chain walk may read (the rest of the graph is refused, not followed). */
export const MAX_EXTENDS_LIST = 8;
export const MAX_CHAIN_NODES = 64;

/** Shared across one planProjects run: the stop signal and the cache that makes TypeScript parse each base config once. */
type Refusal = "pattern-limit" | "extends-refused" | "files-limit" | "config-bytes-limit";

/** Total config text one plan may parse (root configs and bases): TypeScript's JSON parser runs at a few MB/s. */
export const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
type ChainContext = {
  vfs: SnapshotVfs;
  extendedConfigCache: Map<string, ts.ExtendedConfigCacheEntry>;
  shouldStop: (() => boolean) | undefined;
  /** Parsed base configs by snapshot key, shared by the safety walk and the field inheritance; never mutated. */
  parsed: Map<string, RawConfig | null>;
  bytes: { parsed: number };
  /** Every package.json of the snapshot, read on the first package `extends`; never mutated. */
  packages?: PackageIndex;
};

function overBytes(ctx: ChainContext): boolean {
  return ctx.bytes.parsed > MAX_CONFIG_BYTES;
}

/** A base config as JSON, parsed once per plan: null if unreadable, malformed or the byte budget is spent. */
function loadBase(ctx: ChainContext, file: string): RawConfig | null {
  const known = ctx.parsed.get(file);
  if (known !== undefined) return known;
  const text = overBytes(ctx) ? undefined : ctx.vfs.readText(file);
  let cfg: RawConfig | null = null;
  if (text !== undefined) {
    ctx.bytes.parsed += text.length;
    const read = ts.parseConfigFileTextToJson(`/${file}`, text);
    if (read.error === undefined && typeof read.config === "object" && read.config !== null)
      cfg = read.config as RawConfig;
  }
  ctx.parsed.set(file, cfg);
  return cfg;
}

/** Snapshot key of `spec` resolved against `dir` the way a path normaliser does (`..` pops); null if it climbs above the root. */
function resolveInSnapshot(dir: string, spec: string): string | null {
  const out = dir === "" ? [] : dir.split("/");
  for (const seg of spec.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.pop() === undefined) return null;
    } else {
      out.push(seg);
    }
  }
  return out.length === 0 ? null : normalizeSnapshotPath(out.join("/"));
}

/** Snapshot key of the config file a relative `extends` names (`<path>`, `<path>.json`, `<path>/tsconfig.json`), if it exists. */
function resolveExtends(ctx: ChainContext, key: string, spec: string): string | undefined {
  const base = resolveInSnapshot(dirOf(key), spec);
  return base === null ? undefined : [base, `${base}.json`, `${base}/tsconfig.json`].find((f) => ctx.vfs.has(f));
}

/** A base config's specs are compiled raw by TypeScript, so they must already be in bounded form: no rewrite is possible. */
function rawSpecsOk(cfg: RawConfig): boolean {
  if (Array.isArray(cfg.files) && cfg.files.length > MAX_FILES_LIST) return false;
  for (const field of ["include", "exclude"] as const) {
    const v = cfg[field];
    if (!Array.isArray(v)) continue;
    if (v.length > MAX_PATTERNS) return false;
    for (const spec of v) if (boundedSpec(spec) !== spec) return false;
  }
  return true;
}

/**
 * Is anything in the relative `extends` graph of this config unsafe to hand to TypeScript? TypeScript reads those files itself and
 * compiles their RAW specs, so each is checked in raw form. Refused (true): an `extends` that cannot be resolved inside the snapshot
 * or is unparseable, raw specs beyond the bounds, an `extends` list or chain longer than the caps, a stop request. Each file is
 * seen once per walk: a base reachable by two paths (a diamond or a cycle) is refused, so the walk is a tree of at most 64 files.
 */
function chainRefused(
  ctx: ChainContext,
  key: string,
  json: RawConfig,
  depth: number,
  budget: { nodes: number; seen: Set<string> },
): Refusal | null {
  const ext = json.extends;
  const list = typeof ext === "string" ? [ext] : Array.isArray(ext) ? ext : [];
  if (list.length > MAX_EXTENDS_LIST) return "extends-refused";
  for (const e of list) {
    // TypeScript may resolve an entry the walker does not follow (package, bare dot, non-string): refuse rather than skip
    if (typeof e !== "string" || !isRelative(e)) return "extends-refused";
    if (depth >= MAX_EXTENDS_DEPTH || ctx.shouldStop?.()) return "extends-refused";
    const file = resolveExtends(ctx, key, e);
    if (file === undefined) return "extends-refused";
    if (budget.seen.has(file)) return "extends-refused";
    budget.seen.add(file);
    if (++budget.nodes > MAX_CHAIN_NODES) return "extends-refused";
    const cfg = loadBase(ctx, file);
    let refused: Refusal | null = null;
    if (cfg === null) refused = overBytes(ctx) ? "config-bytes-limit" : "extends-refused";
    else if (Array.isArray(cfg.files) && cfg.files.length > MAX_FILES_LIST) refused = "files-limit";
    else if (!rawSpecsOk(cfg)) refused = "pattern-limit";
    else refused = chainRefused(ctx, file, cfg, depth + 1, budget);
    if (refused !== null) return refused;
  }
  return null;
}

/** Most entries a `files` array may list; beyond it the config is refused (`files-limit`). */
export const MAX_FILES_LIST = 50_000;

/** Where TypeScript looks for sources: `.ts`-like always, JavaScript only with allowJs. JSON is never a root: it is not indexed. */
const TS_EXTENSIONS = [".ts", ".tsx", ".d.ts", ".mts", ".cts", ".d.mts", ".d.cts"];
const JS_EXTENSIONS = [".js", ".jsx", ".mjs", ".cjs"];
/** Priority order inside each module-kind family: the earlier extension shadows the later ones of the same stem. */
const EXTENSION_FAMILIES: readonly (readonly string[])[] = [
  [".ts", ".tsx", ".d.ts", ".js", ".jsx"],
  [".mts", ".d.mts", ".mjs"],
  [".cts", ".d.cts", ".cjs"],
];
const DEFAULT_EXCLUDE = ["node_modules", "bower_components", "jspm_packages"];

/** Like TypeScript, `f.ts` beats `f.d.ts`, and with allowJs `f.ts` beats `f.js`: a wildcard match is dropped if a higher-priority sibling exists. */
function shadowed(vfs: SnapshotVfs, abs: string, exts: readonly string[]): boolean {
  for (const family of EXTENSION_FAMILIES) {
    const order = family.filter((e) => exts.includes(e));
    const own = order.filter((e) => abs.endsWith(e)).sort((x, y) => y.length - x.length)[0];
    if (own === undefined) continue;
    const stem = abs.slice(1, abs.length - own.length);
    for (const e of order) {
      if (e === own) break;
      if (vfs.has(`${stem}${e}`)) return true;
    }
    return false;
  }
  return false;
}

/** Specs sharing one directory they are relative to (the config that defined them, or the extending config for `${configDir}`). */
type SpecGroup = { specs: string[]; dir: string };
/** One inherited field (`files`, `include` or `exclude`); an empty list of groups is a field that is defined but lists nothing. */
type Field = SpecGroup[];
type Effective = { files?: Field; include?: Field; exclude?: Field };

const stringsOf = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined;

/** TypeScript's `configDirTemplate`: a spec that starts with it (case-insensitively) is re-anchored at the extending config. */
const CONFIG_DIR_TEMPLATE = "$" + "{configDir}";
const startsWithConfigDir = (spec: string): boolean =>
  spec.slice(0, CONFIG_DIR_TEMPLATE.length).toLowerCase() === CONFIG_DIR_TEMPLATE.toLowerCase();

/**
 * Group a field's specs by the directory they are relative to. Like TypeScript, only a LEADING `${configDir}` is a template
 * (matched case-insensitively, replaced case-sensitively by `./`); it anchors at the config being planned (`rootDir`), every
 * other spec at the directory of the file that defined it.
 */
function groupSpecs(specs: string[], definedIn: string, rootDir: string): Field {
  const own: string[] = [];
  const root: string[] = [];
  for (const spec of specs) (startsWithConfigDir(spec) ? root : own).push(spec);
  const groups: Field = [];
  if (own.length > 0) groups.push({ specs: own, dir: definedIn });
  if (root.length > 0)
    groups.push({ specs: root.map((spec) => spec.replace(CONFIG_DIR_TEMPLATE, "./")), dir: rootDir });
  return groups;
}

/**
 * The files/include/exclude a config ends up with after `extends`, computed here so TypeScript never compiles a glob: the own
 * definition wins, then the last extends entry that defines it, as in TypeScript's merge, and relative to the file that defined it.
 * Only called on a chain `chainRefused` accepted (a tree of at most 64 files, depth at most 8). `rootDir` is the directory of the
 * config being planned, which `${configDir}` stands for.
 */
function effectiveFields(ctx: ChainContext, key: string, json: RawConfig, depth: number, rootDir: string): Effective {
  const out: Effective = {};
  for (const f of ["files", "include", "exclude"] as const) {
    const specs = stringsOf(json[f]);
    if (specs !== undefined) out[f] = groupSpecs(specs, dirOf(key), rootDir);
  }
  const ext = json.extends;
  const list = typeof ext === "string" ? [ext] : Array.isArray(ext) ? ext : [];
  // TypeScript lets the LAST entry of an extends array win, so look from the end
  for (const e of [...list].reverse()) {
    if (typeof e !== "string" || !isRelative(e) || depth >= MAX_EXTENDS_DEPTH || ctx.shouldStop?.()) continue;
    const file = resolveExtends(ctx, key, e);
    const base = file === undefined ? null : loadBase(ctx, file);
    if (file === undefined || base === null) continue;
    const eff = effectiveFields(ctx, file, base, depth + 1, rootDir);
    for (const f of ["files", "include", "exclude"] as const) {
      const inherited = eff[f];
      if (out[f] === undefined && inherited !== undefined) out[f] = inherited;
    }
  }
  return out;
}

/**
 * Root files of a config by the indexer's own linear matcher (`host.readDirectory`: memoised, budgeted, stop-aware). TypeScript is
 * given empty files/include/exclude, so none of its glob regexes ever runs on repository text. `files` entries are taken as listed
 * (they ignore `exclude`); `include` defaults to everything when neither is given; the default exclude and `outDir` apply only
 * when no `exclude` is defined, as in TypeScript.
 */
function selectFiles(
  vfs: SnapshotVfs,
  key: string,
  eff: Effective,
  allowJs: boolean,
  outDirs: readonly string[],
): string[] {
  const exts = allowJs ? [...TS_EXTENSIONS, ...JS_EXTENSIONS] : TS_EXTENSIONS;
  const root = (dir: string): string => `/${dir}`;
  const names: string[] = [];
  const seen = new Set<string>();
  const add = (f: string): void => {
    if (!seen.has(f)) {
      seen.add(f);
      names.push(f);
    }
  };
  for (const g of eff.files ?? []) {
    for (const spec of g.specs) {
      const k = spec.length > MAX_PATTERN_CHARS ? null : resolveInSnapshot(g.dir, spec);
      if (k !== null && vfs.has(k) && SOURCE_EXTENSION.test(k)) add(`/${k}`);
    }
  }
  const include = eff.include ?? (eff.files === undefined ? [{ specs: ["**/*"], dir: dirOf(key) }] : undefined);
  if (include !== undefined) {
    const exclude = eff.exclude ?? [{ specs: DEFAULT_EXCLUDE, dir: dirOf(key) }];
    const excluded = new Set(
      exclude.flatMap((g) => (g.specs.length > 0 ? vfs.matchPrefix(root(g.dir), exts, g.specs) : [])),
    );
    for (const g of include) {
      if (g.specs.length === 0) continue;
      for (const f of vfs.parseHost.readDirectory(root(g.dir), exts, undefined, g.specs)) {
        const underOut = eff.exclude === undefined && outDirs.some((o) => f.startsWith(`${o}/`));
        if (!excluded.has(f) && !underOut && !shadowed(vfs, f, exts)) add(f);
      }
    }
  }
  return names;
}

type Parsed = { project: ConfigProject; references: string[] };

function parseConfig(ctx: ChainContext, key: string): Parsed {
  const vfs = ctx.vfs;
  const kind = key.endsWith("jsconfig.json") ? "jsconfig" : "tsconfig";
  const reasons: string[] = [];
  const empty: Parsed = {
    project: { path: key, kind, options: sanitizeOptions({}), rootNames: [], partial: true, partialReasons: reasons },
    references: [],
  };
  const text = overBytes(ctx) ? undefined : vfs.readText(key);
  if (text === undefined) {
    reasons.push(overBytes(ctx) ? "config-bytes-limit" : "config-unreadable");
    return empty;
  }
  ctx.bytes.parsed += text.length;
  const abs = `/${key}`;
  const read = ts.parseConfigFileTextToJson(abs, text);
  if (read.error !== undefined || typeof read.config !== "object" || read.config === null) {
    reasons.push("config-syntax");
    return empty;
  }
  const json = read.config as RawConfig;
  rewriteWorkspaceExtends(ctx, key, json);
  for (const spec of stripPackageExtends(json)) reasons.push(`extends-not-relative:${spec}`);
  const tooManyFiles = Array.isArray(json.files) && json.files.length > MAX_FILES_LIST;
  const refusal: Refusal | null = tooManyFiles
    ? "files-limit"
    : boundSpecs(json)
      ? chainRefused(ctx, key, json, 0, { nodes: 0, seen: new Set([key]) })
      : "pattern-limit";
  if (refusal !== null) {
    // Refused, never guessed: the config owns nothing and is partial; its base configs are not read at all.
    reasons.push(refusal);
    json.include = [];
    json.exclude = [];
    json.files = [];
    delete json.extends;
  }
  const eff = effectiveFields(ctx, key, json, 0, dirOf(key));
  // TypeScript must never see a spec: it gets empty lists (which also stop it inheriting any from a base) and our own file list.
  json.include = [];
  json.exclude = [];
  json.files = [];
  const dir = `/${dirOf(key)}`.replace(/\/$/, "") || "/";
  const parsed = ts.parseJsonConfigFileContent(
    json,
    vfs.parseHost,
    dir,
    undefined,
    abs,
    undefined,
    undefined,
    ctx.extendedConfigCache,
  );
  for (const d of parsed.errors) {
    if (d.code === 18003 || d.code === 18002) continue; // "no inputs" / empty files list: we supplied the lists ourselves
    reasons.push(`diagnostic:TS${d.code}`);
  }
  const references: string[] = [];
  for (const ref of parsed.projectReferences ?? []) {
    const p = ref.path.replace(/^\/+/, "");
    if (vfs.has(p)) references.push(p);
    else if (vfs.has(`${p}/tsconfig.json`)) references.push(`${p}/tsconfig.json`);
    else reasons.push(`reference-missing:${ref.path}`);
  }
  const outDirs = [parsed.options.outDir, parsed.options.declarationDir].filter(
    (o): o is string => typeof o === "string",
  );
  const before = vfs.patternLimitHits();
  let rootNames = selectFiles(vfs, key, eff, parsed.options.allowJs === true, outDirs);
  if (vfs.patternLimitHits() > before) {
    reasons.push("pattern-limit"); // the budget ran out: nothing is guessed, the config owns nothing
    rootNames = [];
  }
  return {
    project: {
      path: key,
      kind,
      options: sanitizeOptions(parsed.options),
      rootNames,
      partial: reasons.length > 0,
      partialReasons: [...new Set(reasons)].sort(),
    },
    references,
  };
}

/**
 * Discover configs (default names plus anything a project reference points at), then assign every source file to the deepest
 * config whose file list contains it. Project references need no output files: a reference only adds the referenced config to
 * the set, and imports across it resolve to sources because the snapshot has nothing else.
 */
export function planProjects(
  vfs: SnapshotVfs,
  inferredLib: readonly string[] = DEFAULT_INFERRED_LIB,
  shouldStop?: () => boolean,
): ProjectPlan {
  const queue: string[] = [];
  const dirsWithTsconfig = new Set(vfs.paths.filter((p) => p.endsWith("tsconfig.json")).map(dirOf));
  for (const p of vfs.paths) {
    const base = p.slice(p.lastIndexOf("/") + 1);
    if (base === "tsconfig.json" || (base === "jsconfig.json" && !dirsWithTsconfig.has(dirOf(p)))) queue.push(p);
  }
  const seen = new Set<string>();
  const projects = new Map<string, ConfigProject>();
  let configsDropped = 0;
  const ctx: ChainContext = {
    vfs,
    extendedConfigCache: new Map(),
    shouldStop,
    parsed: new Map(),
    bytes: { parsed: 0 },
  };
  for (let qi = 0; qi < queue.length; qi++) {
    const key = queue[qi] as string;
    if (seen.has(key)) continue;
    seen.add(key);
    if (shouldStop?.()) break;
    if (projects.size >= MAX_CONFIGS) {
      configsDropped++;
      continue;
    }
    const { project, references } = parseConfig(ctx, key);
    projects.set(key, project);
    queue.push(...references);
  }
  const configs = [...projects.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const owner = new Map<string, string>();
  const depth = (p: string): number => dirOf(p).split("/").filter(Boolean).length;
  for (const c of configs) {
    for (const f of c.rootNames) {
      const key = f.slice(1);
      const prev = owner.get(key);
      if (prev === undefined || depth(c.path) > depth(prev) || (depth(c.path) === depth(prev) && c.path < prev))
        owner.set(key, c.path);
    }
  }
  const inferred = vfs.paths.filter((p) => SOURCE_EXTENSION.test(p) && !owner.has(p));
  return { configs, owner, inferred, inferredOptions: inferredOptions(inferredLib), configsDropped };
}
