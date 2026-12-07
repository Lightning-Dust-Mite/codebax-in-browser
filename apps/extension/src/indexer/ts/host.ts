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
  /** Number of include/exclude evaluations refused for exceeding the pattern limits (the config is then partial). */
  patternLimitHits(): number;
  /** Visible files with one of `extensions` that match ANY spec as a path or path prefix (exclude semantics: `src/*` covers `src/a/b.ts`). */
  matchPrefix(rootDir: string, extensions: readonly string[], specs: readonly string[]): string[];
  has(key: string): boolean;
  /** Source files whose text was refused (too large) or whose parse threw, by key. */
  refused(): { tooLarge: ReadonlySet<string>; parseError: ReadonlySet<string> };
  accessReport(): AccessReport;
  /**
   * Parse `fileName` ahead of `ts.createProgram` (CIB-154), so the long parse can be split by yields instead of running inside one
   * synchronous program build. The result is held until the program asks for the same file with the same parse options, then
   * handed over once (never shared between programs); a file that does not exist or is unreadable is not staged and leaves no trace
   * in the access report. Returns the staged source file, or undefined.
   */
  stage(fileName: string, params: ts.CreateSourceFileOptions): ts.SourceFile | undefined;
  /** Drop every source file still staged (those the program did not ask for). */
  clearStaged(): void;
};

const WILDCARD = /[*?]/;

/** Limits on repository-controlled include/exclude patterns: beyond them the config is partial, nothing is guessed. */
export const MAX_PATTERNS = 256;
export const MAX_PATTERN_SEGMENTS = 64;
export const MAX_PATTERN_CHARS = 1024;
/** Total (pattern segment x path segment) cells one readDirectory call may evaluate. */
export const MATCH_STEP_BUDGET = 20_000_000;
/** Largest file the host serves as text (ADR-0006 section 3: 4 MiB per file, abstain above). */
export const MAX_FILE_BYTES = 4 * 1024 * 1024;

/** Linear-time glob of one path segment (`*` any run, `?` one char): two pointers, no backtracking beyond the last star. */
export function globSegment(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    const c = pattern[p];
    if (c === "*") {
      star = p++;
      mark = t;
    } else if (c !== undefined && (c === "?" || c === text[t])) {
      p++;
      t++;
    } else if (star >= 0) {
      p = star + 1;
      t = ++mark;
    } else {
      return false;
    }
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

/** `**` never crosses dependency or hidden directories, as in TypeScript's own include matching. */
function traversable(seg: string): boolean {
  return !seg.startsWith(".") && seg !== "node_modules" && seg !== "bower_components" && seg !== "jspm_packages";
}

/** Adjacent `**` segments mean the same as one. */
function collapseStars(segs: readonly string[]): string[] {
  return segs.filter((s, i) => !(s === "**" && segs[i - 1] === "**"));
}

/**
 * Does the pattern match the path (or, with `prefix`, any leading part of it)? Memoised on (pattern index, path index): at most
 * P x S cells, so the cost is polynomial however many `**` the repository wrote. `budget.left` is decremented per call.
 */
function matchSegments(
  pat: readonly string[],
  path: readonly string[],
  prefix: boolean,
  budget: { left: number },
): boolean {
  const width = path.length + 1;
  budget.left -= (pat.length + 1) * width;
  if (budget.left < 0) return false;
  const memo = new Uint8Array((pat.length + 1) * width); // 0 unknown, 1 false, 2 true
  const go = (pi: number, si: number): boolean => {
    const at = pi * width + si;
    const known = memo[at];
    if (known !== 0) return known === 2;
    let ok: boolean;
    if (pi === pat.length) {
      ok = prefix || si === path.length;
    } else {
      const p = pat[pi] as string;
      const seg = path[si];
      if (p === "**") {
        ok = go(pi + 1, si) || (seg !== undefined && traversable(seg) && go(pi, si + 1));
      } else if (seg === undefined) {
        ok = false;
      } else if (WILDCARD.test(p)) {
        budget.left -= p.length * seg.length; // upper bound of globSegment's work, charged before it runs
        ok = budget.left >= 0 && !(/^[*?]/.test(p) && seg.startsWith(".")) && globSegment(p, seg) && go(pi + 1, si + 1);
      } else {
        ok = p === seg && go(pi + 1, si + 1);
      }
    }
    memo[at] = ok ? 2 : 1;
    return ok;
  };
  return go(0, 0);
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
export function createSnapshotVfs(files: SnapshotBytes, libFiles: LibFiles, shouldStop?: () => boolean): SnapshotVfs {
  let patternLimitHits = 0;
  let evaluations = 0; // shared across readDirectory calls so the stop signal is polled at a steady rate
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
  const tooLarge = new Set<string>();
  const parseError = new Set<string>();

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
    if (bytes !== undefined && bytes.length > MAX_FILE_BYTES) {
      tooLarge.add(key);
    } else if (bytes !== undefined) {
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
    const specs = [...includes, ...(excludes ?? [])];
    if (
      specs.length > MAX_PATTERNS ||
      specs.some((x) => x.length > MAX_PATTERN_CHARS || x.split("/").length > MAX_PATTERN_SEGMENTS)
    ) {
      patternLimitHits++;
      return [];
    }
    const root = resolveSegments([], rootDir);
    const inc = (includes.length > 0 ? includes : ["**/*"]).map((x) =>
      collapseStars(expandInclude(resolveSegments(root, x))),
    );
    const exc = (excludes ?? []).map((x) => collapseStars(resolveSegments(root, x)));
    const budget = { left: MATCH_STEP_BUDGET };
    const out: string[] = [];
    let stopped = false;
    const evaluate = (p: readonly string[], segs: readonly string[], prefix: boolean): boolean => {
      if (++evaluations % 1024 === 0 && shouldStop?.()) stopped = true;
      return !stopped && budget.left >= 0 && matchSegments(p, segs, prefix, budget);
    };
    for (const key of paths) {
      if (stopped) return [];
      if (extensions.length > 0 && !extensions.some((e) => key.endsWith(e))) continue;
      const segs = key.split("/");
      if (!inc.some((p) => evaluate(p, segs, false))) continue;
      if (exc.some((p) => evaluate(p, segs, true))) continue;
      if (budget.left < 0) break;
      out.push(`/${key}`);
    }
    if (stopped) return [];
    if (budget.left < 0) {
      patternLimitHits++;
      return [];
    }
    return out;
  };

  const matchPrefix = (rootDir: string, extensions: readonly string[], specs: readonly string[]): string[] => {
    if (
      specs.length > MAX_PATTERNS ||
      specs.some((x) => x.length > MAX_PATTERN_CHARS || x.split("/").length > MAX_PATTERN_SEGMENTS)
    ) {
      patternLimitHits++;
      return [];
    }
    const root = resolveSegments([], rootDir);
    const pats = specs.map((x) => collapseStars(resolveSegments(root, x)));
    const budget = { left: MATCH_STEP_BUDGET };
    const out: string[] = [];
    for (const key of paths) {
      if (++evaluations % 1024 === 0 && shouldStop?.()) return [];
      if (extensions.length > 0 && !extensions.some((e) => key.endsWith(e))) continue;
      const segs = key.split("/");
      if (pats.some((p) => budget.left >= 0 && matchSegments(p, segs, true, budget))) out.push(`/${key}`);
      if (budget.left < 0) break;
    }
    if (budget.left < 0) {
      patternLimitHits++;
      return [];
    }
    return out;
  };

  const staged = new Map<string, { sf: ts.SourceFile; params: ts.CreateSourceFileOptions }>();
  // `setExternalModuleIndicator` is not compared: the staged file was parsed with the one a dry program built from the same compiler options
  // (a pure function of them), and `CreateSourceFileOptions` has no other field in this TypeScript version (no package.json scope).
  const sameParse = (a: ts.CreateSourceFileOptions, b: ts.ScriptTarget | ts.CreateSourceFileOptions): boolean =>
    typeof b === "object" &&
    a.languageVersion === b.languageVersion &&
    a.impliedNodeFormat === b.impliedNodeFormat &&
    a.jsDocParsingMode === b.jsDocParsingMode;

  const compilerHost: ts.CompilerHost = {
    getSourceFile: (fileName, languageVersionOrOptions) => {
      const ahead = staged.get(fileName);
      if (ahead !== undefined) {
        staged.delete(fileName);
        if (sameParse(ahead.params, languageVersionOrOptions)) {
          // what a fresh read would have recorded
          read.add(fileName);
          return ahead.sf;
        }
      }
      const text = readFile(fileName);
      if (text === undefined) return undefined;
      try {
        return ts.createSourceFile(fileName, text, languageVersionOrOptions, true);
      } catch {
        // e.g. RangeError on deeply nested input: the file is skipped and reported, the job goes on
        parseError.add(fileName.replace(/^\/+/, ""));
        return undefined;
      }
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
    patternLimitHits: () => patternLimitHits,
    matchPrefix,
    has: (key) => entries.has(key),
    refused: () => ({ tooLarge, parseError }),
    stage: (fileName, params) => {
      if (!fileExists(fileName)) return undefined;
      const text = readFile(fileName);
      if (text === undefined) return undefined;
      try {
        const sf = ts.createSourceFile(fileName, text, params, true);
        staged.set(fileName, { sf, params });
        return sf;
      } catch {
        return undefined; // the real read reports it (parseError) when the program asks
      }
    },
    clearStaged: () => staged.clear(),
    accessReport: () => ({ read: [...read].sort(), missed: [...missed].sort() }),
  };
}
