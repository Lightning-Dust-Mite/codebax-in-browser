// Lists a build output directory WITHOUT following links, so a symlink (to a file or to a directory) is reported, not read through.
import fs from "node:fs";
import path from "node:path";
import type { BuildEntry } from "../src/gates/manifest-lint.ts";

export function listBuildEntries(root: string, dir = "."): BuildEntry[] {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((d): BuildEntry[] => {
    const rel = path.posix.join(dir, d.name).replace(/^\.\//, "");
    if (d.isSymbolicLink()) return [{ path: rel, kind: "symlink" }];
    if (d.isDirectory()) return [{ path: rel, kind: "dir" }, ...listBuildEntries(root, rel)];
    return [{ path: rel, kind: d.isFile() ? "file" : "other" }];
  });
}
