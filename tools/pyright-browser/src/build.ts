// Scripted, bounded, non-interactive build of the pinned Pyright browser bundle (CIB-22, ADR 0003 addendum).
// Usage: node src/build.ts --run [--out <dir under out/>] [--scratch <new dir>] [--audit] [--overlay]
// HEAVY (clone, npm ci, rspack build): run only after `scripts/memory-admission.py check --weight heavy` allows;
// without --run it only prints this usage. Never runs fixture or analysed-repo code. Install uses --ignore-scripts;
// the only code executed from the pinned checkout is its own `build:browser` script (the build itself), under a
// minimal environment and a timeout. With --overlay, `overlay/` is copied into the checkout only after the sha check, the codebax
// rspack config runs instead of `build:browser`, and `typeshed-stdlib.js` is generated from the checkout's typeshed stdlib.
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseBuildArgs } from "./args.ts";
import { listTree, selectEmitted, underDir } from "./emitted.ts";
import { copyLicences } from "./licences.ts";
import { assertPinnedCommit, buildManifest, PYRIGHT_COMMIT, PYRIGHT_REPO, PYRIGHT_TAG } from "./manifest.ts";
import { applyOverlay, OVERLAY_OUTPUT_DIR } from "./overlay.ts";
import { planPackageManager } from "./pm.ts";
import { collectStdlib, renderTypeshedModule, TYPESHED_MODULE } from "./typeshed.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const USAGE =
  "usage: build.ts --run [--out <dir under tools/pyright-browser/out>] [--scratch <new dir>] [--audit] [--overlay]   (heavy; check memory admission first)";
let parsed: ReturnType<typeof parseBuildArgs>;
try {
  parsed = parseBuildArgs(process.argv.slice(2), path.join(here, "..", "out"));
} catch (e) {
  console.error(`${(e as Error).message}\n${USAGE}`);
  process.exit(2);
}
if (!parsed.run) {
  console.error(USAGE);
  process.exit(2);
}

const MIN = 60_000;
const CLONE_TIMEOUT = 5 * MIN;
const INSTALL_TIMEOUT = 15 * MIN;
const BUILD_TIMEOUT = 15 * MIN;
const AUDIT_TIMEOUT = 5 * MIN;

const out = parsed.out;
const scratch = parsed.scratch ?? fs.mkdtempSync(path.join(os.tmpdir(), "pyright-browser-"));
const src = path.join(scratch, "pyright");

function run(cmd: string, args: string[], cwd: string, timeout: number): SpawnSyncReturns<string> {
  console.log(`$ ${cmd} ${args.join(" ")}   (cwd ${cwd}, timeout ${timeout / 1000}s)`);
  return spawnSync(cmd, args, {
    cwd,
    timeout,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH ?? "",
      HOME: scratch,
      CI: "1",
      GIT_TERMINAL_PROMPT: "0",
      COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
      npm_config_audit: "false",
      npm_config_fund: "false",
      npm_config_update_notifier: "false",
    },
  });
}

function must(r: SpawnSyncReturns<string>, what: string): string {
  if (r.error || r.status !== 0) {
    process.stderr.write(`${r.stdout ?? ""}${r.stderr ?? ""}`);
    throw new Error(`${what} failed (status ${r.status}, signal ${r.signal}, ${r.error?.message ?? "no spawn error"})`);
  }
  return r.stdout.trim();
}

fs.mkdirSync(scratch, { recursive: true });
console.log(`scratch ${scratch}\nout ${out}`);

must(
  run(
    "git",
    ["clone", "--depth", "1", "--branch", PYRIGHT_TAG, "--single-branch", PYRIGHT_REPO, src],
    scratch,
    CLONE_TIMEOUT,
  ),
  "git clone",
);
const head = must(run("git", ["rev-parse", "HEAD"], src, 30_000), "git rev-parse");
assertPinnedCommit(head);
console.log(`commit verified ${PYRIGHT_COMMIT}`);
const overlayFiles = parsed.overlay ? applyOverlay(src, head, path.join(here, "..", "overlay")) : [];
if (parsed.overlay) console.log(`overlay applied: ${overlayFiles.map((f) => f.path).join(", ")}`);

const pkgDir = path.join(src, "packages", "pyright");
const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")) as {
  scripts?: Record<string, string>;
};
if (!pkg.scripts?.["build:browser"])
  throw new Error("refusing: packages/pyright has no build:browser script at the pinned commit");
const rootPkg = JSON.parse(fs.readFileSync(path.join(src, "package.json"), "utf8")) as { packageManager?: string };
const plan = planPackageManager(
  ["package-lock.json", "pnpm-lock.yaml"].filter((f) => fs.existsSync(path.join(src, f))),
  rootPkg.packageManager,
);
const [pmCmd, ...installArgs] = plan.install;

must(run(pmCmd as string, installArgs, src, INSTALL_TIMEOUT), `${plan.manager} install`);
let audit: unknown = "NOT_RUN (pass --audit)";
if (parsed.audit) {
  const [auditCmd, ...auditArgs] = plan.audit;
  const a = run(auditCmd as string, auditArgs, src, AUDIT_TIMEOUT); // exits non-zero when vulnerabilities exist; keep the JSON
  try {
    audit = JSON.parse(a.stdout);
  } catch {
    audit = `FAILED: ${a.error?.message ?? a.stderr.slice(0, 500)}`;
  }
}

const before = listTree(pkgDir);
const t0 = Date.now();
const buildLine = parsed.overlay ? plan.buildOverlay : plan.build;
const [buildCmd, ...buildArgs] = buildLine;
must(run(buildCmd as string, buildArgs, pkgDir, BUILD_TIMEOUT), buildLine.join(" "));
const buildMs = Date.now() - t0;
const allEmitted = selectEmitted(before, listTree(pkgDir));
const emitted = parsed.overlay ? underDir(allEmitted, path.join(pkgDir, OVERLAY_OUTPUT_DIR)) : allEmitted;
if (emitted.length === 0) throw new Error("build produced no new or changed files under packages/pyright");

fs.rmSync(out, { recursive: true, force: true });
const bundle = path.join(out, "bundle");
for (const p of emitted) {
  const dest = path.join(bundle, path.relative(pkgDir, p));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(p, dest);
}
const rels = emitted.map((p) => path.relative(pkgDir, p).split(path.sep).join("/"));
if (parsed.overlay) {
  const stdlib = collectStdlib(path.join(src, "packages", "pyright-internal", "typeshed-fallback", "stdlib"));
  const rel = `${OVERLAY_OUTPUT_DIR}/${TYPESHED_MODULE}`;
  fs.writeFileSync(path.join(bundle, rel), renderTypeshedModule(stdlib));
  rels.push(rel);
  console.log(`typeshed stdlib module: ${stdlib.size} file(s) -> ${rel}`);
}
const lock = buildManifest(src, [plan.lockfile], { builtAt: "", node: "", tools: {} }).files[0];
const tools = {
  [plan.manager]: must(run(plan.manager, ["--version"], src, 30_000), `${plan.manager} --version`),
  git: must(run("git", ["--version"], src, 30_000), "git --version"),
  lockfile: plan.lockfile,
  lockfileSha256: lock?.sha256 ?? "",
};
const manifest = {
  ...buildManifest(bundle, rels, {
    builtAt: new Date().toISOString(),
    node: process.version,
    tools,
    overlay: overlayFiles,
  }),
  buildMs,
};
if (parsed.overlay) console.log(`licence texts (outside bundle/): ${copyLicences(src, out).join(", ")}`);
fs.writeFileSync(path.join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
fs.writeFileSync(path.join(out, "npm-audit.json"), `${JSON.stringify(audit, null, 2)}\n`);
console.log(
  `wrote ${rels.length} file(s), raw ${manifest.totals.rawBytes} B, gz ${manifest.totals.gzBytes} B -> ${out}`,
);
console.log(
  `next: node src/inspect-cli.ts ${bundle} --json ${path.join(out, "inspect.json")} --manifest ${path.join(out, "manifest.json")}`,
);
