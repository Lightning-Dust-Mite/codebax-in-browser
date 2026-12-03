// Node smoke of the built Pyright overlay bundle (CIB-29). NOT a browser run: a Worker, CSP and the 250 ms cancel are not exercised.
// Usage: node src/node-smoke.ts --bundle <dir with codebaxEngine.js and typeshed-stdlib.js> --manifest <manifest.json>
//          --fixture <tests/fixtures/semantic_sdk> --out <new empty result dir outside the repo> [--score <tools/scorer/score.py>]
// The bundle is untrusted. This parent verifies its sha256 against the manifest, copies it into a fresh temp dir, and runs
// node-smoke-child.ts there with a minimal env, no network (sandbox-exec profile sandbox-smoke.sb, macOS only) and `node --permission`
// limited to that dir. What was really enforced is printed in `enforcement`; a missing layer is reported, never assumed.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const argv = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  const v = i === -1 ? undefined : argv[i + 1];
  if (i !== -1 && (v === undefined || v.startsWith("--"))) throw new Error(`${name} needs a value`);
  return v;
};
const need = (name: string): string => {
  const v = opt(name);
  if (v === undefined) throw new Error(`missing ${name}`);
  return path.resolve(v);
};
const sha256 = (p: string): string => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");

const bundle = need("--bundle");
const manifestPath = need("--manifest");
const fixture = need("--fixture");
const out = need("--out");
const scorePy = opt("--score");

if (fs.existsSync(out) && fs.readdirSync(out).length > 0) throw new Error(`--out must be new or empty: ${out}`);
fs.mkdirSync(out, { recursive: true });
const outReal = fs.realpathSync(out);
if (outReal.startsWith(fs.realpathSync(path.resolve(here, "../../..")) + path.sep))
  throw new Error("--out must be outside the repository");

// 1. integrity: both emitted files must match the manifest exactly
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { files: { path: string; sha256: string }[] };
const names = ["codebaxEngine.js", "typeshed-stdlib.js"];
const hashes: Record<string, string> = {};
for (const n of names) {
  const want = manifest.files.find((f) => f.path === `dist/codebax/${n}`)?.sha256;
  const got = sha256(path.join(bundle, n));
  hashes[n] = got;
  if (want !== got) throw new Error(`sha256 mismatch for ${n}: manifest ${want}, file ${got}`);
}

// 2. temp work dir: bundle copy, snapshot, queries
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "codebax-smoke-")));
const files: Record<string, string> = {};
const collect = (dir: string): void => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) collect(p);
    else if (e.name.endsWith(".py"))
      files[path.relative(fixture, p).split(path.sep).join("/")] = fs.readFileSync(p, "utf8");
  }
};
collect(fixture);
type Loc = { file: string; line: number; token: string; nth: number };
type Sym = { id: string; def: Loc; refs: Loc[]; alias_refs?: Loc[] };
const labels = JSON.parse(fs.readFileSync(path.join(fixture, "labels.json"), "utf8")) as { symbols: Sym[] };
const queries: { id: string; at: Loc }[] = [];
const seen = new Set<string>();
for (const s of labels.symbols)
  for (const at of [s.def, ...s.refs, ...(s.alias_refs ?? [])]) {
    const k = `${at.file}:${at.line}:${at.token}:${at.nth}`;
    if (seen.has(k)) continue;
    seen.add(k);
    queries.push({ id: s.id, at });
  }
for (const n of names) fs.copyFileSync(path.join(bundle, n), path.join(work, n));
fs.writeFileSync(path.join(work, "snapshot.json"), JSON.stringify({ repo: files, queries }));

// 3. isolated child
const node = fs.realpathSync(process.execPath);
const child = path.join(here, "node-smoke-child.ts");
const nodeArgs = [
  "--permission",
  `--allow-fs-read=${work}`,
  `--allow-fs-write=${work}`,
  `--allow-fs-read=${child}`,
  child,
  work,
];
const env = { PATH: "/usr/bin:/bin", LANG: "C" };
const profile = path.join(here, "../sandbox-smoke.sb");
const haveSandbox = process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec");
const enforcement: Record<string, string> = {
  network: haveSandbox ? "denied by sandbox-exec (network*)" : "NOT ENFORCED (sandbox-exec unavailable)",
  fsWrites: haveSandbox
    ? "denied by sandbox-exec except the temp dir"
    : "limited only by node --permission (no --allow-fs-write)",
  fsReads: `node --permission: read only the temp dir and the child script, write only the temp dir${haveSandbox ? "; sandbox-exec also denies the home directory" : ""}`,
  env: "minimal: PATH and LANG only",
};
// Positive proof that each layer bites (a layer that was never shown to deny anything is only a claim).
const sandboxPrefix = haveSandbox
  ? [
      "/usr/bin/sandbox-exec",
      "-D",
      `HOME_DIR=${fs.realpathSync(os.homedir())}`,
      "-D",
      `NODE_PREFIX=${path.dirname(path.dirname(node))}`,
      "-D",
      `SCRATCH=${work}`,
      "-D",
      `TOOL_DIR=${here}`,
      "-f",
      profile,
    ]
  : [];
const probeCode = (code: string, extra: string[] = []): string => {
  const argv0 = [...sandboxPrefix, node, ...extra, "-e", code];
  const r = spawnSync(argv0[0] as string, argv0.slice(1), { cwd: work, env, encoding: "utf8", timeout: 30_000 });
  return `${r.stdout}${r.stderr}`.trim().split("\n").pop() ?? "";
};
const probes: Record<string, string> = {
  tcpConnectUnderSandbox: probeCode(
    "const s=require('net').connect(9,'127.0.0.1');s.on('error',e=>console.log('code='+e.code));s.on('connect',()=>{console.log('CONNECTED');process.exit()})",
  ),
  readHomeFileUnderSandbox: probeCode(
    `try{require('fs').readFileSync(${JSON.stringify(path.join(fs.realpathSync(os.homedir()), ".zshrc"))});console.log('READ OK')}catch(e){console.log('code='+e.code)}`,
  ),
  writeOutsideTempUnderSandbox: probeCode(
    `try{require('fs').writeFileSync(${JSON.stringify(path.join(path.dirname(here), "SMOKE_PROBE"))},'x');console.log('WROTE')}catch(e){console.log('code='+e.code)}`,
  ),
  permissionModelReadOutside: probeCode(
    "try{require('fs').readFileSync('/etc/hosts');console.log('READ OK')}catch(e){console.log('code='+e.code)}",
    ["--permission"],
  ),
  permissionModelSpawn: probeCode(
    "try{require('child_process').execSync('echo hi');console.log('SPAWNED')}catch(e){console.log('code='+e.code)}",
    ["--permission"],
  ),
};
const t0 = performance.now();
const run = haveSandbox
  ? spawnSync(
      "/usr/bin/sandbox-exec",
      [
        "-D",
        `HOME_DIR=${fs.realpathSync(os.homedir())}`,
        "-D",
        `NODE_PREFIX=${path.dirname(path.dirname(node))}`,
        "-D",
        `SCRATCH=${work}`,
        "-D",
        `TOOL_DIR=${here}`,
        "-f",
        profile,
        node,
        ...nodeArgs,
      ],
      { cwd: work, env, encoding: "utf8", timeout: 120_000 },
    )
  : spawnSync(node, nodeArgs, { cwd: work, env, encoding: "utf8", timeout: 120_000 });
const wallMs = Math.round(performance.now() - t0);

// 4. collect
const resultFile = path.join(work, "child-result.json");
const childResult = fs.existsSync(resultFile)
  ? (JSON.parse(fs.readFileSync(resultFile, "utf8")) as Record<string, unknown>)
  : null;
const answers = (childResult?.answers ?? {}) as Record<string, unknown>;
const results: Record<string, { definitions: Record<string, unknown>; references: null }> = {};
for (const s of labels.symbols) {
  const defs: Record<string, unknown> = {};
  for (const at of [s.def, ...s.refs, ...(s.alias_refs ?? [])]) {
    const text = (files[at.file] ?? "").split("\n")[at.line - 1] ?? "";
    const re = new RegExp(`(?<![\\w$])${at.token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`, "g");
    const hit = [...text.matchAll(re)][at.nth];
    if (hit) defs[`${at.file}:${at.line}:${hit.index}`] = answers[`${at.file}:${at.line}:${hit.index}`] ?? null;
  }
  results[s.id] = { definitions: defs, references: null }; // references are not produced by this smoke
}
fs.writeFileSync(path.join(outReal, "results.json"), `${JSON.stringify(results, null, 1)}\n`);
let score: unknown = "NOT_RUN (no --score)";
if (scorePy) {
  const r = spawnSync(
    "python3",
    ["-I", path.resolve(scorePy), fixture, path.join(outReal, "results.json"), "--detail"],
    { encoding: "utf8" },
  );
  score = r.status === 0 ? JSON.parse(r.stdout) : `score.py failed: ${r.stderr}`;
}
const summary = {
  sha256: hashes,
  enforcement,
  enforcementProbes: probes,
  childExit: { status: run.status, signal: run.signal },
  wallMs,
  childStdout: run.stdout.slice(0, 2000),
  childStderr: run.stderr.slice(0, 4000),
  child: childResult,
  score,
};
fs.writeFileSync(path.join(outReal, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
fs.rmSync(work, { recursive: true, force: true });
console.log(
  JSON.stringify(
    { ...summary, child: childResult ? { ...childResult, answers: undefined, analyze: undefined } : null },
    null,
    2,
  ),
);
process.exit(run.status === 0 && childResult ? 0 : 1);
