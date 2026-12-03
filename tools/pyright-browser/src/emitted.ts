import fs from "node:fs";
import path from "node:path";

/** New or modified files between two `path -> mtimeMs` snapshots. Every extension counts: the bundle includes `.pyi`, `LICENSE` and `VERSIONS`. */
export function selectEmitted(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>): string[] {
  return [...after].filter(([p, mtime]) => before.get(p) !== mtime).map(([p]) => p);
}

/** Keeps only the files under `dir` (the overlay build's own output; the rest of the checkout tree is not part of the bundle). */
export function underDir(files: readonly string[], dir: string): string[] {
  const prefix = dir.endsWith(path.sep) ? dir : dir + path.sep;
  return files.filter((p) => p.startsWith(prefix));
}

/** `path -> mtimeMs` of regular files under `dir`; symlinks (files or directories), `node_modules` and `.git` are skipped. */
export function listTree(dir: string): Map<string, number> {
  const m = new Map<string, number>();
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) m.set(p, fs.statSync(p).mtimeMs);
    }
  };
  walk(dir);
  return m;
}
