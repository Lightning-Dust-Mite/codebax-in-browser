import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Reproducible-build check (CIB-38, overlaps CIB-32): build twice from the same tree and compare the output byte for byte.
// Node stdlib only; the build itself is `pnpm --filter @codebax/extension build` by default. The output directory is
// snapshotted after the first build and the second build starts from a removed output directory, so a stale file cannot
// make the two builds look equal. A pass proves this machine reproduces itself, not that another machine or toolchain does.

/** Map of relative path -> sha256 of every regular file under `dir` (sorted, POSIX separators). */
export function hashTree(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = path.join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else
        out[path.relative(dir, p).split(path.sep).join("/")] = createHash("sha256")
          .update(readFileSync(p))
          .digest("hex");
    }
  };
  walk(dir);
  return out;
}

/** Human-readable differences between two hashTree maps (empty when identical and non-empty). */
export function diffTrees(a, b) {
  const problems = [];
  if (Object.keys(a).length === 0 && Object.keys(b).length === 0) problems.push("both builds produced no files");
  for (const f of Object.keys(a)) {
    if (!(f in b)) problems.push(`only in first build: ${f}`);
    else if (a[f] !== b[f]) problems.push(`differs: ${f}`);
  }
  for (const f of Object.keys(b)) if (!(f in a)) problems.push(`only in second build: ${f}`);
  return problems;
}

function main(argv) {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const dirArg = argv.indexOf("--dir");
  const out = path.join(root, dirArg >= 0 ? argv[dirArg + 1] : "apps/extension/.output/chrome-mv3");
  const build = () =>
    execFileSync("pnpm", ["--filter", "@codebax/extension", "build"], { cwd: root, stdio: "inherit" });
  const keep = mkdtempSync(path.join(tmpdir(), "cib-repro-"));
  try {
    rmSync(out, { recursive: true, force: true });
    build();
    const first = hashTree(out);
    cpSync(out, path.join(keep, "first"), { recursive: true });
    rmSync(out, { recursive: true, force: true });
    build();
    const problems = diffTrees(first, hashTree(out));
    if (problems.length > 0) {
      console.error(
        `NOT reproducible (${problems.length}):\n${problems.join("\n")}\nfirst build kept at ${keep}/first`,
      );
      process.exitCode = 1;
      return;
    }
    console.log(`reproducible: ${Object.keys(first).length} files identical across two builds`);
    rmSync(keep, { recursive: true, force: true });
  } catch (e) {
    console.error(`build failed: ${e.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
