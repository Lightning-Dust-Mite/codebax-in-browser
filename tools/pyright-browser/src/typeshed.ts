// The typeshed stdlib stubs as ONE script module (CIB-22): `self.codebaxTypeshedStdlib = { "<path under stdlib>": "<text>", ... }`.
// The host loads it and hands the map to the engine, which serves it read-only under /typeshed/stdlib. Pyright also reads
// `stdlib/VERSIONS` (module availability by Python version), so it is included next to the `.pyi` files.
import fs from "node:fs";
import path from "node:path";
import { listTree } from "./emitted.ts";

export const TYPESHED_MODULE = "typeshed-stdlib.js";
export const TYPESHED_GLOBAL = "codebaxTypeshedStdlib";

/** The pinned stdlib has 753 stubs; far fewer means a truncated or wrong directory. */
export const MIN_STDLIB_STUBS = 700;

/** `.pyi` files and `VERSIONS` under `stdlibDir`, keyed by `/`-separated path relative to it. Throws without VERSIONS or with fewer than `minStubs` stubs. */
export function collectStdlib(stdlibDir: string, minStubs = MIN_STDLIB_STUBS): Map<string, string> {
  const files = new Map<string, string>();
  for (const p of listTree(stdlibDir).keys()) {
    const rel = path.relative(stdlibDir, p).split(path.sep).join("/");
    if (rel.endsWith(".pyi") || rel === "VERSIONS") files.set(rel, fs.readFileSync(p, "utf8"));
  }
  const stubs = [...files.keys()].filter((k) => k.endsWith(".pyi")).length;
  if (!files.has("VERSIONS") || stubs < minStubs)
    throw new Error(
      `refusing: ${stdlibDir} has ${files.has("VERSIONS") ? "a" : "no"} VERSIONS file and ${stubs} stubs (need >= ${minStubs})`,
    );
  return files;
}

/** Deterministic: keys are sorted, so the same stubs always give the same bytes. `<` is escaped so the text can never close an inline `<script>`. */
export function renderTypeshedModule(files: ReadonlyMap<string, string>): string {
  const sorted = [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `self.${TYPESHED_GLOBAL} = ${JSON.stringify(Object.fromEntries(sorted)).replaceAll("<", "\\u003c")};\n`;
}
