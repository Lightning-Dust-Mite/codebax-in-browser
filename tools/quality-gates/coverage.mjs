import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export const LINTABLE = /\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/;

// Known model mismatch: Biome 2 applies include/negation patterns in order, while this audit treats any
// negation as final. That errs toward loud failure (a file reported as unlinted), never a silent pass.
// Fail closed: only the two Biome include forms this repository uses are understood.
function compile(pattern) {
  const negated = pattern.startsWith("!");
  const body = negated ? pattern.slice(1) : pattern;
  const dir = /^([A-Za-z0-9._/-]+)\/\*\*$/.exec(body);
  if (dir && !negated) return { negated, test: (f) => f.startsWith(`${dir[1]}/`) };
  const seg = /^\*\*\/([A-Za-z0-9._-]+)$/.exec(body);
  if (seg && negated) return { negated, test: (f) => f.split("/").includes(seg[1]) };
  throw new Error(`unsupported biome include pattern: ${pattern}`);
}

export function isLinted(file, includes) {
  const rules = includes.map(compile);
  const included = rules.some((r) => !r.negated && r.test(file));
  return included && !rules.some((r) => r.negated && r.test(file));
}

export function matchesExclusion(file, entry) {
  return entry.path.endsWith("/") ? file.startsWith(entry.path) : file === entry.path;
}

export function audit(files, includes, entries) {
  const candidates = files.filter((f) => LINTABLE.test(f));
  const unclassified = [];
  const linted_and_excluded = [];
  const used = new Set();
  for (const file of candidates) {
    const hits = entries.filter((e) => matchesExclusion(file, e));
    for (const h of hits) used.add(h);
    if (isLinted(file, includes)) {
      if (hits.length > 0) linted_and_excluded.push(file);
    } else if (hits.length !== 1) {
      unclassified.push(file);
    }
  }
  const stale = entries.filter((e) => !used.has(e)).map((e) => e.path);
  return { unclassified, linted_and_excluded, stale };
}

export function loadRepo(root) {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  const includes = JSON.parse(readFileSync(`${root}/biome.json`, "utf8")).files.includes;
  const entries = JSON.parse(readFileSync(`${root}/tools/quality-gates/exclusions.json`, "utf8")).entries;
  return { files, includes, entries };
}
