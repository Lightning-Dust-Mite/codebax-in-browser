// Node smoke of the built Pyright overlay bundle (CIB-29). NOT a browser run: a Worker, CSP and the 250 ms cancel are not exercised.
// Usage: node src/node-smoke.ts --bundle <dir with codebaxEngine.js and typeshed-stdlib.js> --manifest <manifest.json>
//          --fixture <tests/fixtures/semantic_sdk> --out <new empty result dir outside the repo> [--score <tools/scorer/score.py>]
// SECURITY: untrusted bundles must only be executed under the fail-closed isolation this script enforces (sandbox-exec profile plus
// node --permission, probes must bite). There is no override; do not run a bundle by any other route.
// The bundle is untrusted and is only executed after the containment layers have been PROVEN to deny what they must (probes below; any
// probe that does not bite aborts before the bundle is spawned). Without sandbox-exec on darwin the run is refused (no override
// flag exists). Both bundle files are read ONCE; the bytes that are hashed
// are the bytes that are written to the temp dir. The temp dirs are always removed.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assembleResults,
  buildQueries,
  buildReferenceQueries,
  type Containment,
  failedProbes,
  type LabelSymbol,
  type ProbeName,
  parseSmokeArgs,
  planContainment,
  prepareOutDir,
  readJsonCapped,
} from "./smoke-lib.ts";

// Pinned to the CI-built overlay recorded in the CIB-75 addendum of docs/discovery/py-engine/BUILD-OVERLAY-1.1.415.md; update with that record, never silently.
const PINNED_SHA256: Record<string, string> = {
  "codebaxEngine.js": "d5e0bda254e3a530fd2b6f0be40a6e72279bb747d08b1cbc9d3aab880a36c318",
  "typeshed-stdlib.js": "f69ae770715e5156d943410a01cb50eca1c607456343adfd12c67f03d8e9b0f8",
};
const MAX_RESULT_BYTES = 8 * 1024 * 1024;
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
let parsed: Map<string, string>;
try {
  parsed = parseSmokeArgs(process.argv.slice(2));
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(2); // usage error: unknown options are never ignored
}
const opt = (name: string): string | undefined => parsed.get(name);
const need = (name: string): string => {
  const v = opt(name);
  if (v === undefined) throw new Error(`usage error: missing ${name}`);
  return path.resolve(v);
};
const sha256 = (b: Buffer): string => crypto.createHash("sha256").update(b).digest("hex");
const tmp = (prefix: string): string => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

async function main(): Promise<number> {
  const bundle = need("--bundle");
  const manifestPath = need("--manifest");
  const fixture = need("--fixture");
  const scorePy = opt("--score");
  const containment: Containment = planContainment(
    process.platform,
    process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec"),
  );
  const node = fs.realpathSync(process.execPath);
  const child = path.join(here, "node-smoke-child.ts");
  const env = { PATH: "/usr/bin:/bin", LANG: "C" };
  const dirs: string[] = [];
  let server: net.Server | undefined;
  try {
    const outReal = prepareOutDir(need("--out"), repoRoot);

    // 1. integrity: read once; hash the bytes that will be written; compare with the manifest AND the pinned value
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { files: { path: string; sha256: string }[] };
    const bytes: Record<string, Buffer> = {};
    const hashes: Record<string, string> = {};
    for (const n of Object.keys(PINNED_SHA256)) {
      bytes[n] = fs.readFileSync(path.join(bundle, n));
      hashes[n] = sha256(bytes[n]);
      const fromManifest = manifest.files.find((f) => f.path === `dist/codebax/${n}`)?.sha256;
      if (hashes[n] !== fromManifest || hashes[n] !== PINNED_SHA256[n])
        throw new Error(
          `sha256 mismatch for ${n}: file ${hashes[n]}, manifest ${fromManifest}, pinned ${PINNED_SHA256[n]}`,
        );
    }

    // 2. temp work dir: the verified bytes, a snapshot of the fixture, the queries
    const work = tmp("codebax-smoke-");
    const outside = tmp("codebax-smoke-outside-");
    dirs.push(work, outside);
    for (const [n, b] of Object.entries(bytes)) fs.writeFileSync(path.join(work, n), b);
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
    // Literal percent names (CIB-75): nothing may decode them, so definitions must resolve to the same literal keys.
    files["100%.py"] = "class Pct100:\n    pass\n";
    files["a%2e%2e.py"] = "def pct_dots():\n    return 1\n";
    const pctChecks = [
      { file: "100%.py", line: 1, col: 6 },
      { file: "a%2e%2e.py", line: 1, col: 4 },
    ];
    const labels = JSON.parse(fs.readFileSync(path.join(fixture, "labels.json"), "utf8")) as { symbols: LabelSymbol[] };
    const queries = buildQueries(labels.symbols, files);
    const refQueries = buildReferenceQueries(labels.symbols, files);
    fs.writeFileSync(path.join(work, "snapshot.json"), JSON.stringify({ repo: files, queries, refQueries, pctChecks }));

    // 3. the one place the sandbox-exec command line is built
    const home = fs.realpathSync(os.homedir());
    const wrap = (inner: string[]): [string, string[]] => [
      "/usr/bin/sandbox-exec",
      [
        "-D",
        `HOME_DIR=${home}`,
        "-D",
        `NODE_PREFIX=${path.dirname(path.dirname(node))}`,
        "-D",
        `SCRATCH=${work}`,
        "-D",
        `TOOL_DIR=${here}`,
        "-f",
        path.join(here, "../sandbox-smoke.sb"),
        ...inner,
      ],
    ];

    // 4. prove each layer bites BEFORE the bundle is spawned; any probe that does not deny what it must aborts the run
    server = net.createServer();
    const sock = path.join(outside, "s.sock");
    await new Promise<void>((resolve, reject) => {
      server?.once("error", reject);
      server?.listen(sock, () => resolve());
    });
    const probeOut = (code: string, extra: string[] = []): string => {
      const [cmd, args] = wrap([node, ...extra, "-e", code]);
      const r = spawnSync(cmd, args, { cwd: work, env, encoding: "utf8", timeout: 30_000 });
      return `${r.stdout}${r.stderr}`.trim().split("\n").pop() ?? "";
    };
    const errCode = (stmt: string): string =>
      `try{${stmt};console.log('NO ERROR')}catch(e){console.log('code='+e.code)}`;
    const homeCandidates = [".zshrc", ".bash_profile", ".profile", ".gitconfig"]
      .map((f) => path.join(home, f))
      .filter((p) => fs.existsSync(p));
    const homeFile =
      homeCandidates[0] ?? (repoRoot.startsWith(home + path.sep) ? path.join(repoRoot, "package.json") : undefined);
    const probes: Partial<Record<ProbeName, string>> = {
      permissionReadOutside: probeOut(errCode("require('fs').readFileSync('/etc/hosts')"), ["--permission"]),
      permissionSpawn: probeOut(errCode("require('child_process').execSync('echo hi')"), ["--permission"]),
    };
    const sockCode = (target: string): string =>
      `const s=require('net').connect(${target});s.on('error',e=>console.log('code='+e.code));s.on('connect',()=>{console.log('CONNECTED');process.exit()})`;
    probes.tcpConnect = probeOut(sockCode("9,'127.0.0.1'"));
    probes.unixSocketConnect = probeOut(sockCode(JSON.stringify(sock)));
    if (homeFile) probes.readHomeFile = probeOut(errCode(`require('fs').readFileSync(${JSON.stringify(homeFile)})`));
    probes.writeOutsideTemp = probeOut(
      errCode(`require('fs').writeFileSync(${JSON.stringify(path.join(outside, "x"))},'x')`),
    );
    probes.writeInsideTempControl = probeOut(
      `try{require('fs').writeFileSync(${JSON.stringify(path.join(work, "control"))},'x');console.log('WROTE')}catch(e){console.log('code='+e.code)}`,
    );
    fs.rmSync(path.join(work, "control"), { force: true });
    const failed = failedProbes(probes);
    if (failed.length > 0)
      throw new Error(`containment probes did not bite; the bundle was NOT run:\n  ${failed.join("\n  ")}`);

    // 5. run the bundle in the isolated child
    const [cmd, args] = wrap([
      node,
      "--experimental-vm-modules", // required so the guest dynamic-import hook is honoured (the hook only rejects); see smoke-probes.ts
      "--permission",
      `--allow-fs-read=${work}`,
      `--allow-fs-write=${work}`,
      `--allow-fs-read=${child}`,
      `--allow-fs-read=${path.join(here, "smoke-probes.ts")}`,
      child,
      work,
    ]);
    const t0 = performance.now();
    const run = spawnSync(cmd, args, {
      cwd: work,
      env,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const wallMs = Math.round(performance.now() - t0);

    // 6. collect (size-capped), assemble, score
    const resultFile = path.join(work, "child-result.json");
    const childResult = fs.existsSync(resultFile)
      ? (readJsonCapped(resultFile, MAX_RESULT_BYTES) as Record<string, unknown>)
      : null;
    const answers = (childResult?.answers ?? {}) as Record<string, unknown>;
    const referenceAnswers = (childResult?.referenceAnswers ?? {}) as Record<string, string[] | null>;
    fs.writeFileSync(
      path.join(outReal, "results.json"),
      `${JSON.stringify(assembleResults(labels.symbols, files, answers, referenceAnswers), null, 1)}\n`,
    );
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
      containment,
      enforcementProbes: probes,
      childExit: {
        status: run.status,
        signal: run.signal,
        error: run.error ? `${run.error.name}: ${run.error.message}` : null,
      },
      wallMs,
      childStdout: run.stdout.slice(0, 2000),
      childStderr: run.stderr.slice(0, 4000),
      child: childResult,
      score,
    };
    fs.writeFileSync(path.join(outReal, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
    console.log(
      JSON.stringify(
        {
          ...summary,
          child: childResult
            ? { ...childResult, answers: undefined, referenceAnswers: undefined, analyze: undefined }
            : null,
        },
        null,
        2,
      ),
    );
    return run.status === 0 && childResult && childResult.negativeTestsPassed === true ? 0 : 1;
  } finally {
    server?.close();
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  },
);
