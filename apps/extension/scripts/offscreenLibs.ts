// Build step (CIB-28): pack the TypeScript lib .d.ts files the indexer needs into the offscreen bundle. The offscreen document is an
// extension page with no network API (lintOffscreen), so the compiler's lib files cannot be fetched at run time; they travel inside
// the offscreen script as one gzip+base64 string (src/indexer/ts/libCodec.ts decodes it). Packing also keeps their text, which
// mentions fetch, XMLHttpRequest and eval(), out of the script as plain strings: the offscreen lint reads the shipped text and must
// stay unweakened. Runs under Node at build time only; not shipped.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import zlib from "node:zlib";
import ts from "typescript";
import { LIB_BLOB_MAGIC } from "../src/indexer/ts/libCodec.ts";
import { libClosure } from "../src/indexer/ts/libSet.ts";
import { DEFAULT_INFERRED_LIB } from "../src/indexer/ts/projects.ts";

/** The libs a project without an explicit `lib` asks for, one per compiler target, plus the inferred project's own. */
export function libRoots(): string[] {
  const targets = Object.values(ts.ScriptTarget).filter((v): v is number => typeof v === "number" && v >= 1);
  const defaults = targets.map((target) => ts.getDefaultLibFileName({ target }));
  return [...new Set([...DEFAULT_INFERRED_LIB, ...defaults, ts.getDefaultLibFileName({})])].sort();
}

/** The shipped set: the reference closure of the roots, read from the installed `typescript` package's lib directory. */
export function bundledLibs(libDir: string): Map<string, string> {
  const read = (name: string): string | undefined => {
    const file = path.join(libDir, name);
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
  };
  const { names, missing } = libClosure(libRoots(), read);
  if (missing.length > 0) throw new Error(`lib files missing from ${libDir}: ${missing.join(", ")}`);
  return new Map(names.map((n) => [n, read(n) as string]));
}

export function packLibs(libs: ReadonlyMap<string, string>): string {
  const json = Buffer.from(JSON.stringify(Object.fromEntries([...libs].sort(([a], [b]) => (a < b ? -1 : 1)))), "utf8");
  return LIB_BLOB_MAGIC + zlib.gzipSync(json, { level: 9, mtime: 0 }).toString("base64");
}

const PLACEHOLDER = "src/indexer/ts/libBlob.ts";

/** Minimal structural Vite plugin (vite itself is not a direct dependency): replaces the placeholder module with the packed libs. */
export function offscreenLibsPlugin(): {
  name: string;
  enforce: "pre";
  configResolved(config: { root: string }): void;
  transform(code: string, id: string): { code: string; map: null } | null;
} {
  let root = process.cwd();
  return {
    name: "codebax-offscreen-libs",
    enforce: "pre",
    configResolved(config) {
      root = config.root;
    },
    transform(_code, id) {
      if (!id.split("?")[0]?.replaceAll("\\", "/").endsWith(`/${PLACEHOLDER}`)) return null;
      const tsDir = path.dirname(createRequire(path.join(root, "package.json")).resolve("typescript"));
      const blob = packLibs(bundledLibs(tsDir));
      return { code: `export const LIB_BLOB = ${JSON.stringify(blob)};\n`, map: null };
    },
  };
}
