// Before/after comparison of the extension build output (CIB-84): a manifest of every file (path, size, sha256) and a diff of two manifests.
// Procedure: docs/engineering/website-isolation-before-after.md. Pure helpers are unit-tested on fixture dirs; the real builds are run by a person or CI.
// Usage: node scripts/outputManifest.ts write <build-dir> <manifest.json> | node scripts/outputManifest.ts compare <base.json> <pr.json>
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { listBuildEntries } from "./buildEntries.ts";

export interface ManifestEntry {
  path: string;
  size: number;
  sha256: string;
}

export function buildOutputManifest(root: string): ManifestEntry[] {
  return listBuildEntries(root)
    .filter((e) => e.kind === "file")
    .map((e) => {
      const bytes = fs.readFileSync(path.join(root, e.path));
      return { path: e.path, size: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Differences between a base and a PR manifest; empty means the outputs are byte-identical file for file. */
export function compareManifests(base: readonly ManifestEntry[], pr: readonly ManifestEntry[]): string[] {
  const b = new Map(base.map((e) => [e.path, e]));
  const p = new Map(pr.map((e) => [e.path, e]));
  const out: string[] = [];
  for (const [file, e] of b) {
    const q = p.get(file);
    if (!q) out.push(`removed: ${file}`);
    else if (q.sha256 !== e.sha256) out.push(`changed: ${file} (${e.size} -> ${q.size} bytes)`);
  }
  for (const file of p.keys()) if (!b.has(file)) out.push(`added: ${file}`);
  return out.sort();
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === "write" && a && b) {
    const m = buildOutputManifest(a);
    fs.writeFileSync(b, `${JSON.stringify(m, null, 2)}\n`);
    console.log(`manifest: ${m.length} files -> ${b}`);
  } else if (cmd === "compare" && a && b) {
    const diff = compareManifests(
      JSON.parse(fs.readFileSync(a, "utf8")) as ManifestEntry[],
      JSON.parse(fs.readFileSync(b, "utf8")) as ManifestEntry[],
    );
    for (const d of diff) console.log(d);
    console.log(`compare: ${diff.length} difference(s)`);
    process.exit(diff.length === 0 ? 0 : 1);
  } else {
    console.error("usage: outputManifest.ts write <build-dir> <manifest.json> | compare <base.json> <pr.json>");
    process.exit(2);
  }
}
