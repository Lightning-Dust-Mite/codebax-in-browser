// Read-only virtual file system for the TypeScript indexer (CIB-28, ADR-0006 section 2). The whole world the compiler can see is
// a snapshot `Map<string, Uint8Array>` plus caller-supplied lib .d.ts texts: there is no real file system, no node_modules, no
// @types and no repository code is executed. Every lookup outside that world answers `undefined`/`false`, and every successful
// read is logged so a test (and a later audit) can prove nothing else was touched. Paths are case-sensitive; the compiler sees
// them under a virtual root `/`, the lib files under the reserved directory `LIB_DIR`.

import ts from "typescript";
import { MAX_PATH_BYTES } from "../../defShard";

/** Snapshot files as `snapshotLoader.ts` returns them: relative path -> bytes. */
export type SnapshotBytes = ReadonlyMap<string, Uint8Array>;
/** Lib .d.ts texts keyed by base name (`lib.es5.d.ts`), supplied by the caller; this module never loads them itself. */
export type LibFiles = ReadonlyMap<string, string>;

/** Virtual directory the lib files live in. Snapshot paths under it are refused so a repository cannot shadow a lib file. */
export const LIB_DIR = "/__codebax_lib__";
const LIB_KEY_PREFIX = "__codebax_lib__/";

export type PathSkip = "invalid-path" | "reserved-path";

/** TypeScript and JavaScript source extensions the indexer reads (declaration files included). */
export const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|[jt]sx)$/;

const encoder = new TextEncoder();
const strictDecoder = new TextDecoder("utf-8", { fatal: true });

/**
 * Normalised snapshot key (`/` separators, no leading `/` or `./`, no empty segment), or null when the path cannot be a CBXS path
 * (`..`, lone surrogate, non-NFC, newline, NUL, BOM, longer than the shard limit). Mirrors the shard's own path rules so a path
 * accepted here is encodable; `encodeShard` stays the final judge.
 */
export function normalizeSnapshotPath(raw: string): string | null {
  const segments = raw.replaceAll("\\", "/").split("/");
  const kept: string[] = [];
  for (const seg of segments) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") return null;
    kept.push(seg);
  }
  const path = kept.join("/");
  if (path === "" || path.includes("\n") || path.includes("\0") || path.includes("﻿")) return null;
  if (path !== path.toWellFormed() || path !== path.normalize("NFC")) return null;
  return encoder.encode(path).length <= MAX_PATH_BYTES ? path : null;
}

/** Record of what the compiler asked the host for: the proof that nothing outside the snapshot was read. */
export type AccessReport = {
  /** Snapshot keys and lib paths that were served. */
  read: string[];
  /** Paths that were asked for and answered `undefined` (unknown, hostile or outside the snapshot). */
  missed: string[];
};

export type SnapshotVfs = {
  /** Visible snapshot keys, sorted. */
  paths: readonly string[];
  skipped: Partial<Record<PathSkip, number>>;
  compilerHost: ts.CompilerHost;
  parseHost: ts.ParseConfigHost;
  /** Decoded UTF-8 text of a visible snapshot key (BOM stripped), or undefined if absent or not valid UTF-8. */
  readText(key: string): string | undefined;
  /** Lib files the compiler asked for that the caller did not supply. */
  missingLibs(): string[];
  accessReport(): AccessReport;
};

const WILDCARD = /[*?]/;
const REGEX_SPECIAL = /[.+^${}()|[\]\\]/g;
const segmentCache = new Map<string, RegExp>();

function segmentMatcher(pattern: string): RegExp {
  let re = segmentCache.get(pattern);
  if (re === undefined) {
    const src = [...pattern].map((c) => (c === "*" ? "[^/]*" : c === "?" ? "[^/]" : c.replace(REGEX_SPECIAL, "\\$&")));
    re = new RegExp(`^${src.join("")}$`, "u");
    segmentCache.set(pattern, re);
  }
  return re;
}

/** `**` never crosses dependency or hidden directories, as in TypeScript's own include matching. */
function traversable(seg: string): boolean {
  return !seg.startsWith(".") && seg !== "node_modules" && seg !== "bower_components" && seg !== "jspm_packages";
}

function matchSegments(
  pat: readonly string[],
  pi: number,
  path: readonly string[],
  si: number,
  prefix: boolean,
): boolean {
  if (pi === pat.length) return prefix || si === path.length;
  const p = pat[pi] as string;
  if (p === "**") {
    if (matchSegments(pat, pi + 1, path, si, prefix)) return true;
    const seg = path[si];
    return seg !== undefined && traversable(seg) && matchSegments(pat, pi, path, si + 1, prefix);
  }
  const seg = path[si];
  if (seg === undefined) return false;
  if (WILDCARD.test(p)) {
    if (/^[*?]/.test(p) && seg.startsWith(".")) return false;
    if (!segmentMatcher(p).test(seg)) return false;
  } else if (p !== seg) {
    return false;
  }
  return matchSegments(pat, pi + 1, path, si + 1, prefix);
}

/** Resolve `spec` against `base` segments inside the virtual root: `..` stops at the root, an absolute spec restarts there. */
function resolveSegments(base: readonly string[], spec: string): string[] {
  const out = spec.startsWith("/") ? [] : [...base];
  for (const seg of spec.replaceAll("\\", "/").split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out;
}

/** An include whose last segment has no dot or wildcard names a directory (`src` means `src/**` + `/*`), as TypeScript treats it. */
function expandInclude(segs: string[]): string[] {
  const last = segs[segs.length - 1];
  if (last === undefined || (!/[.*?]/.test(last) && last !== "**")) return [...segs, "**", "*"];
  return last === "**" ? [...segs, "*"] : segs;
}

/**
 * Build the read-only world. `files` keys are normalised; keys that cannot be normalised or sit under the reserved lib directory
 * are dropped and counted (never silently). Two keys that normalise to the same path keep the lexicographically first.
 */
export function createSnapshotVfs(files: SnapshotBytes, libFiles: LibFiles): SnapshotVfs {
  const skipped: Partial<Record<PathSkip, number>> = {};
  const bump = (r: PathSkip): void => {
    skipped[r] = (skipped[r] ?? 0) + 1;
  };
  const entries = new Map<string, Uint8Array>();
  for (const raw of [...files.keys()].sort()) {
    const key = normalizeSnapshotPath(raw);
    if (key === null) bump("invalid-path");
    else if (key.startsWith(LIB_KEY_PREFIX)) bump("reserved-path");
    else if (entries.has(key)) bump("invalid-path");
    else entries.set(key, files.get(raw) as Uint8Array);
  }
  const paths = [...entries.keys()].sort();

  const dirs = new Set<string>([""]);
  for (const key of paths) {
    const parts = key.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }

  const texts = new Map<string, string | undefined>();
  const read = new Set<string>();
  const missed = new Set<string>();
  const missingLibNames = new Set<string>();

  /** Virtual absolute path (`/a/b.ts`) -> snapshot key, lib base name, or null for anything else. */
  const classify = (p: string): { key: string } | { lib: string } | null => {
    const n = normalizeSnapshotPath(p);
    if (n === null) return null;
    if (n.startsWith(LIB_KEY_PREFIX)) {
      const name = n.slice(LIB_KEY_PREFIX.length);
      return name.includes("/") ? null : { lib: name };
    }
    return { key: n };
  };

  const readText = (key: string): string | undefined => {
    if (texts.has(key)) return texts.get(key);
    const bytes = entries.get(key);
    let text: string | undefined;
    if (bytes !== undefined) {
      try {
        text = strictDecoder.decode(bytes);
      } catch {
        text = undefined;
      }
    }
    texts.set(key, text);
    return text;
  };

  const readFile = (p: string): string | undefined => {
    const c = classify(p);
    let text: string | undefined;
    if (c !== null && "key" in c) text = readText(c.key);
    else if (c !== null) {
      text = libFiles.get(c.lib);
      if (text === undefined) missingLibNames.add(c.lib);
    }
    (text === undefined ? missed : read).add(p);
    return text;
  };

  const fileExists = (p: string): boolean => {
    const c = classify(p);
    if (c === null) return false;
    return "key" in c ? entries.has(c.key) : libFiles.has(c.lib);
  };

  const directoryExists = (p: string): boolean => {
    const n = p === "/" ? "" : normalizeSnapshotPath(p);
    if (n === null) return false;
    return dirs.has(n) || n === LIB_KEY_PREFIX.slice(0, -1);
  };

  const getDirectories = (p: string): string[] => {
    const n = p === "/" ? "" : normalizeSnapshotPath(p);
    if (n === null) return [];
    const prefix = n === "" ? "" : `${n}/`;
    const out = new Set<string>();
    for (const d of dirs)
      if (d !== "" && d.startsWith(prefix) && !d.slice(prefix.length).includes("/")) out.add(d.slice(prefix.length));
    return [...out].sort();
  };

  const readDirectory = (
    rootDir: string,
    extensions: readonly string[],
    excludes: readonly string[] | undefined,
    includes: readonly string[],
  ): string[] => {
    const root = resolveSegments([], rootDir);
    const inc = (includes.length > 0 ? includes : ["**/*"]).map((s) => expandInclude(resolveSegments(root, s)));
    const exc = (excludes ?? []).map((s) => resolveSegments(root, s));
    const out: string[] = [];
    for (const key of paths) {
      if (extensions.length > 0 && !extensions.some((e) => key.endsWith(e))) continue;
      const segs = key.split("/");
      if (!inc.some((p) => matchSegments(p, 0, segs, 0, false))) continue;
      if (exc.some((p) => matchSegments(p, 0, segs, 0, true))) continue;
      out.push(`/${key}`);
    }
    return out;
  };

  const compilerHost: ts.CompilerHost = {
    getSourceFile: (fileName, languageVersionOrOptions) => {
      const text = readFile(fileName);
      return text === undefined ? undefined : ts.createSourceFile(fileName, text, languageVersionOrOptions, true);
    },
    getDefaultLibFileName: (options) => `${LIB_DIR}/${ts.getDefaultLibFileName(options)}`,
    getDefaultLibLocation: () => LIB_DIR,
    writeFile: () => {
      // Read-only world: the indexer never emits.
    },
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists,
    readFile,
    directoryExists,
    getDirectories,
    readDirectory: (rootDir, extensions, excludes, includes) =>
      readDirectory(rootDir, extensions ?? [], excludes, includes ?? []),
    realpath: (p) => p,
    getEnvironmentVariable: () => undefined,
  };

  const parseHost: ts.ParseConfigHost = {
    useCaseSensitiveFileNames: true,
    readDirectory,
    fileExists,
    readFile,
  };

  return {
    paths,
    skipped,
    compilerHost,
    parseHost,
    readText,
    missingLibs: () => [...missingLibNames].sort(),
    accessReport: () => ({ read: [...read].sort(), missed: [...missed].sort() }),
  };
}
