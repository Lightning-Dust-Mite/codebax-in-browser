// Project discovery for the TypeScript indexer (CIB-28, ADR-0006 section 2): find every tsconfig.json / jsconfig.json in the
// snapshot, parse it through the read-only host, decide which config owns which file, and put files that no config owns into an
// inferred project. Nothing here reads outside the snapshot, and options that could pull in outside state are overwritten.

import ts from "typescript";
import { type SnapshotVfs, SOURCE_EXTENSION } from "./host";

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

const isRelative = (spec: string): boolean =>
  spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..";

type RawConfig = { extends?: unknown; [k: string]: unknown };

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

type Parsed = { project: ConfigProject; references: string[] };

function parseConfig(vfs: SnapshotVfs, key: string): Parsed {
  const kind = key.endsWith("jsconfig.json") ? "jsconfig" : "tsconfig";
  const reasons: string[] = [];
  const empty: Parsed = {
    project: { path: key, kind, options: sanitizeOptions({}), rootNames: [], partial: true, partialReasons: reasons },
    references: [],
  };
  const text = vfs.readText(key);
  if (text === undefined) {
    reasons.push("config-unreadable");
    return empty;
  }
  const abs = `/${key}`;
  const read = ts.parseConfigFileTextToJson(abs, text);
  if (read.error !== undefined || typeof read.config !== "object" || read.config === null) {
    reasons.push("config-syntax");
    return empty;
  }
  const json = read.config as RawConfig;
  for (const spec of stripPackageExtends(json)) reasons.push(`extends-not-relative:${spec}`);
  const dir = `/${dirOf(key)}`.replace(/\/$/, "") || "/";
  const limitsBefore = vfs.patternLimitHits();
  const parsed = ts.parseJsonConfigFileContent(json, vfs.parseHost, dir, undefined, abs);
  if (vfs.patternLimitHits() > limitsBefore) reasons.push("pattern-limit");
  for (const d of parsed.errors) {
    if (d.code === 18003) continue; // "no inputs were found": an empty project, not a partial one
    reasons.push(`diagnostic:TS${d.code}`);
  }
  const references: string[] = [];
  for (const ref of parsed.projectReferences ?? []) {
    const p = ref.path.replace(/^\/+/, "");
    if (vfs.has(p)) references.push(p);
    else if (vfs.has(`${p}/tsconfig.json`)) references.push(`${p}/tsconfig.json`);
    else reasons.push(`reference-missing:${ref.path}`);
  }
  const rootNames = parsed.fileNames.filter((f) => SOURCE_EXTENSION.test(f));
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
export function planProjects(vfs: SnapshotVfs, inferredLib: readonly string[] = DEFAULT_INFERRED_LIB): ProjectPlan {
  const queue: string[] = [];
  const dirsWithTsconfig = new Set(vfs.paths.filter((p) => p.endsWith("tsconfig.json")).map(dirOf));
  for (const p of vfs.paths) {
    const base = p.slice(p.lastIndexOf("/") + 1);
    if (base === "tsconfig.json" || (base === "jsconfig.json" && !dirsWithTsconfig.has(dirOf(p)))) queue.push(p);
  }
  const seen = new Set<string>();
  const projects = new Map<string, ConfigProject>();
  let configsDropped = 0;
  for (let qi = 0; qi < queue.length; qi++) {
    const key = queue[qi] as string;
    if (seen.has(key)) continue;
    seen.add(key);
    if (projects.size >= MAX_CONFIGS) {
      configsDropped++;
      continue;
    }
    const { project, references } = parseConfig(vfs, key);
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
