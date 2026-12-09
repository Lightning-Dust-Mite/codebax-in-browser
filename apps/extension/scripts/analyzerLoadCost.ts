// Per-analyzer load cost of a BUILT extension (CIB-121). Read-only: it lists the built files, their raw and gzip sizes (level 9, the
// same as check-built), the analyzer role of each, and which other built file names it. It changes no build, budget or behaviour and
// never executes the output. Usage (after `pnpm build`): `node scripts/analyzerLoadCost.ts [--browser chrome|edge|firefox] [--json]`.
// The size is the only number measured here; whether an asset loads lazily is proven by src/analyzer/lazyProviderLoading.test.ts and
// src/offscreenLazyProviders.test.ts, and `trigger` below is a documented description of those, not a measurement.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { PY_ENGINE_FILES, PY_WORKER_FILE } from "../src/indexer/py/pyWorkerFiles.ts";
import { browserFromArgs, outputDirFor } from "./targetBrowser.ts";

export type AnalyzerRole = "typescript" | "python-worker" | "python-engine" | "other";
export type BuiltAsset = { path: string; bytes: Uint8Array };
export type AssetCost = {
  path: string;
  role: AnalyzerRole;
  raw: number;
  gzip: number;
  /** Built files whose text names this file (by published path or by file name), excluding itself. */
  referencedBy: string[];
  /** What loads it, per the lazy-loading tests; a description, not a measurement. */
  trigger: string;
};

const TEXT = /\.(?:js|mjs|html|json)$/;
const dec = new TextDecoder("utf-8");

/** The analyzer role of a built path. The TypeScript compiler and its libs live in the offscreen (or Firefox host worker) chunk. */
export function roleOf(p: string): AnalyzerRole {
  if (p === PY_WORKER_FILE) return "python-worker";
  if ((PY_ENGINE_FILES as readonly string[]).includes(p)) return "python-engine";
  if (/^chunks\/offscreen-[\w-]+\.js$/.test(p) || p === "analyzerWorker.js") return "typescript";
  return "other";
}

const TRIGGERS: Record<AnalyzerRole, string> = {
  typescript:
    "offscreen document start-up (compiler parsed; libs decoded at boot even for Python: finding F1, ADR-0018 G5)",
  "python-worker": "first python analyze request (new Worker in the offscreen chunk); not for TypeScript",
  "python-engine": "first request inside the Python worker (one importScripts); never for TypeScript",
  other: "not an analyzer asset",
};

export function measureBuild(assets: readonly BuiltAsset[]): AssetCost[] {
  const texts = assets.filter((a) => TEXT.test(a.path)).map((a) => ({ path: a.path, text: dec.decode(a.bytes) }));
  return assets
    .map((a): AssetCost => {
      const role = roleOf(a.path);
      const base = path.posix.basename(a.path);
      const referencedBy = texts
        .filter((t) => t.path !== a.path && (t.text.includes(a.path) || t.text.includes(base)))
        .map((t) => t.path)
        .sort();
      return {
        path: a.path,
        role,
        raw: a.bytes.length,
        gzip: zlib.gzipSync(a.bytes, { level: 9 }).length,
        referencedBy,
        trigger: TRIGGERS[role],
      };
    })
    .sort((x, y) => x.path.localeCompare(y.path));
}

/** Sum raw and gzip per role. */
export function totalsByRole(costs: readonly AssetCost[]): Record<AnalyzerRole, { raw: number; gzip: number }> {
  const out: Record<AnalyzerRole, { raw: number; gzip: number }> = {
    typescript: { raw: 0, gzip: 0 },
    "python-worker": { raw: 0, gzip: 0 },
    "python-engine": { raw: 0, gzip: 0 },
    other: { raw: 0, gzip: 0 },
  };
  for (const c of costs) {
    out[c.role].raw += c.raw;
    out[c.role].gzip += c.gzip;
  }
  return out;
}

export function readBuild(root: string, dir = "."): BuiltAsset[] {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((d): BuiltAsset[] => {
    const rel = path.posix.join(dir, d.name).replace(/^\.\//, "");
    if (d.isSymbolicLink()) return [];
    if (d.isDirectory()) return readBuild(root, rel);
    return d.isFile() ? [{ path: rel, bytes: new Uint8Array(fs.readFileSync(path.join(root, rel))) }] : [];
  });
}

function main(): void {
  const argv = process.argv.slice(2);
  const browser = browserFromArgs(argv);
  const outDir = outputDirFor(browser);
  if (!fs.existsSync(outDir)) throw new Error(`no build at ${outDir}; run pnpm build first`);
  const costs = measureBuild(readBuild(outDir));
  if (argv.includes("--json")) {
    console.log(JSON.stringify({ browser, costs, totals: totalsByRole(costs) }, null, 2));
    return;
  }
  const rev = execFileSync("git", ["rev-parse", "HEAD"], { cwd: outDir }).toString().trim();
  console.log(`# analyzer load cost: ${browser}, revision ${rev}, n=1`);
  console.log(`engine present in build: ${costs.some((c) => c.role === "python-engine")}`);
  for (const c of costs)
    console.log(`${c.path}\t${c.role}\traw ${c.raw}\tgzip ${c.gzip}\tnamed by: ${c.referencedBy.join(", ") || "-"}`);
  const t = totalsByRole(costs);
  for (const [role, v] of Object.entries(t)) console.log(`total ${role}: raw ${v.raw} gzip ${v.gzip}`);
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main();
