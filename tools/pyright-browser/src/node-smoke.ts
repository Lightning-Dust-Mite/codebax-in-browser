// Node smoke of the built Pyright overlay bundle (CIB-29). NOT a browser run: a Worker, CSP and the 250 ms cancel are not exercised.
// Usage: node src/node-smoke.ts --bundle <dir with codebaxEngine.js and typeshed-stdlib.js> --manifest <manifest.json>
//          --fixture <tests/fixtures/semantic_sdk> --out <new empty result dir outside the repo> [--score <tools/scorer/score.py>]
// SECURITY: untrusted bundles must only be executed under the fail-closed isolation this script enforces (sandbox-exec profile plus
// node --permission, probes must bite). There is no override; do not run a bundle by any other route.
// CI-only alternative (CIB-75): `--containment hosted-linux-ci --expect-engine-sha256 <hex> --expect-stdlib-sha256 <hex>` on a GitHub-hosted
// linux runner only (see hosted-containment.ts); the environment check refuses it anywhere else, so a developer Mac can never select it.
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
import { BEHAVIOUR_REPO, behaviourOps, judgeBehaviour, type Out } from "./behaviour.ts";
import { haveHostedTools, hostedWrap, NOBODY } from "./hosted-containment.ts";
import {
  assembleResults,
  buildQueries,
  buildReferenceQueries,
  type Containment,
  EXPECTED_PROBES,
  EXPECTED_PROBES_HOSTED,
  failedProbes,
  type LabelSymbol,
  parseSmokeArgs,
  planContainment,
  planHostedContainment,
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
  const requested = opt("--containment");
  if (requested !== undefined && requested !== "hosted-linux-ci")
    throw new Error(`usage error: unknown --containment ${requested}`);
  const containment: Containment =
    requested === "hosted-linux-ci"
      ? planHostedContainment(process.platform, process.env, haveHostedTools())
      : planContainment(process.platform, process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec"));
  const hosted = containment.mode === "hosted-linux-ci";
  const expectedHashes: Record<string, string | undefined> = {
    "codebaxEngine.js": opt("--expect-engine-sha256"),
    "typeshed-stdlib.js": opt("--expect-stdlib-sha256"),
  };
  if (hosted && Object.values(expectedHashes).some((h) => h === undefined || !/^[0-9a-f]{64}$/.test(h)))
    throw new Error(
      "usage error: hosted-linux-ci needs --expect-engine-sha256 and --expect-stdlib-sha256 (64 hex digits)",
    );
  const node = fs.realpathSync(process.execPath);
  let toolDir = here;
  const env = { PATH: "/usr/bin:/bin", LANG: "C" };
  const dirs: string[] = [];
  let server: net.Server | undefined;
  let tcpServer: net.Server | undefined;
  let canary: string | undefined;
  try {
    const outReal = prepareOutDir(need("--out"), repoRoot);

    // 1. integrity: read once; hash the bytes that will be written; compare with the manifest AND the pinned value
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { files: { path: string; sha256: string }[] };
    const bytes: Record<string, Buffer> = {};
    const hashes: Record<string, string> = {};
    const pinnedMismatch: string[] = [];
    for (const n of Object.keys(PINNED_SHA256)) {
      bytes[n] = fs.readFileSync(path.join(bundle, n));
      hashes[n] = sha256(bytes[n]);
      const fromManifest = manifest.files.find((f) => f.path === `dist/codebax/${n}`)?.sha256;
      // Sandbox mode: the pinned value gates the run. Hosted mode: the build job's hash gates the run AND the pinned value is checked below,
      // both BEFORE the bundle is spawned. The chain (build job hash, manifest, pin) is an integrity check between jobs, not a trust proof.
      const gate = hosted ? expectedHashes[n] : PINNED_SHA256[n];
      if (hashes[n] !== fromManifest || hashes[n] !== gate)
        throw new Error(
          `sha256 mismatch for ${n}: file ${hashes[n]}, manifest ${fromManifest}, ${hosted ? "expected from the build job" : "pinned"} ${gate}`,
        );
      if (hashes[n] !== PINNED_SHA256[n]) pinnedMismatch.push(n);
    }
    if (pinnedMismatch.length > 0)
      throw new Error(
        `the built bundle differs from PINNED_SHA256 (${pinnedMismatch.join(", ")}): update the pin and the docs from this build; the bundle was NOT run`,
      );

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
        else if (e.name.endsWith(".py")) {
          const text = fs.readFileSync(p, "utf8");
          // score.py counts columns in code points and the engine in UTF-16 units: they agree only on BMP text, so refuse anything else.
          if ([...text].some((ch) => (ch.codePointAt(0) ?? 0) > 0xffff))
            throw new Error(`fixture file ${p} has a non-BMP character: scorer and engine columns would differ`);
          files[path.relative(fixture, p).split(path.sep).join("/")] = text;
        }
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
    fs.writeFileSync(
      path.join(work, "snapshot.json"),
      JSON.stringify({
        repo: files,
        queries,
        refQueries,
        pctChecks,
        behaviourRepo: BEHAVIOUR_REPO,
        behaviourOps: behaviourOps(),
      }),
    );

    if (hosted) {
      // The child runs as nobody: it may read the tool dir (owned by this user) and read and write the work dir only.
      toolDir = tmp("codebax-smoke-tool-");
      dirs.push(toolDir);
      for (const f of ["node-smoke-child.ts", "smoke-probes.ts"])
        fs.copyFileSync(path.join(here, f), path.join(toolDir, f));
      fs.writeFileSync(path.join(toolDir, "package.json"), '{"type":"module"}\n');
      fs.chmodSync(toolDir, 0o755);
      fs.chmodSync(work, 0o777);
    }
    const child = path.join(toolDir, "node-smoke-child.ts");

    // 3. the one place the contained command line is built
    const home = fs.realpathSync(os.homedir());
    const sandboxWrap = (inner: string[]): [string, string[]] => [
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
    const wrap = (inner: string[]): [string, string[]] => (hosted ? hostedWrap(inner) : sandboxWrap(inner));

    // 4. prove each layer bites BEFORE the bundle is spawned; any probe that does not deny what it must aborts the run
    server = net.createServer();
    const sock = path.join(outside, "s.sock");
    await new Promise<void>((resolve, reject) => {
      server?.once("error", reject);
      server?.listen(sock, () => resolve());
    });
    const probeOut = (code: string, extra: string[] = [], contained = true): string => {
      const [cmd, args] = contained ? wrap([node, ...extra, "-e", code]) : [node, [...extra, "-e", code]];
      const r = spawnSync(cmd, args, { cwd: work, env, encoding: "utf8", timeout: 30_000 });
      return `${r.stdout}${r.stderr}`.trim().split("\n").pop() ?? "";
    };
    const errCode = (stmt: string): string =>
      `try{${stmt};console.log('NO ERROR')}catch(e){console.log('code='+e.code)}`;
    const sockCode = (target: string): string =>
      `const s=require('net').connect(${target});s.on('error',e=>console.log('code='+e.code));s.on('connect',()=>{console.log('CONNECTED');process.exit()})`;
    const writeCode = (file: string): string =>
      `try{require('fs').writeFileSync(${JSON.stringify(file)},'x');console.log('WROTE')}catch(e){console.log('code='+e.code)}`;
    const probes: Record<string, string> = {
      permissionReadOutside: probeOut(errCode("require('fs').readFileSync('/etc/hosts')"), ["--permission"]),
      permissionSpawn: probeOut(errCode("require('child_process').execSync('echo hi')"), ["--permission"]),
    };
    let expectedProbes: Record<string, { expect: string }> = EXPECTED_PROBES;
    if (hosted) {
      // Linux: a real listener in this (outer) network namespace, an owner-only unix socket and an owner-only home canary. Each denial probe
      // has an uncontained control that must succeed, so a denial cannot be a broken probe.
      expectedProbes = EXPECTED_PROBES_HOSTED;
      tcpServer = net.createServer();
      await new Promise<void>((resolve, reject) => {
        tcpServer?.once("error", reject);
        tcpServer?.listen(0, "127.0.0.1", () => resolve());
      });
      const port = (tcpServer.address() as net.AddressInfo).port;
      canary = path.join(home, `.codebax-smoke-canary-${process.pid}`);
      fs.writeFileSync(canary, "secret", { mode: 0o600 });
      const readCode = `try{require('fs').readFileSync(${JSON.stringify(canary)});console.log('READ')}catch(e){console.log('code='+e.code)}`;
      probes.tcpConnect = probeOut(sockCode(`${port},'127.0.0.1'`));
      probes.tcpControl = probeOut(sockCode(`${port},'127.0.0.1'`), [], false);
      probes.unixSocketConnect = probeOut(sockCode(JSON.stringify(sock)));
      probes.unixSocketControl = probeOut(sockCode(JSON.stringify(sock)), [], false);
      probes.readHomeFile = probeOut(readCode);
      probes.readHomeControl = probeOut(readCode, [], false);
    } else {
      const homeCandidates = [".zshrc", ".bash_profile", ".profile", ".gitconfig"]
        .map((f) => path.join(home, f))
        .filter((p) => fs.existsSync(p));
      const homeFile =
        homeCandidates[0] ?? (repoRoot.startsWith(home + path.sep) ? path.join(repoRoot, "package.json") : undefined);
      probes.tcpConnect = probeOut(sockCode("9,'127.0.0.1'"));
      probes.unixSocketConnect = probeOut(sockCode(JSON.stringify(sock)));
      if (homeFile) probes.readHomeFile = probeOut(errCode(`require('fs').readFileSync(${JSON.stringify(homeFile)})`));
    }
    probes.writeOutsideTemp = probeOut(
      errCode(`require('fs').writeFileSync(${JSON.stringify(path.join(outside, "x"))},'x')`),
    );
    probes.writeInsideTempControl = probeOut(writeCode(path.join(work, "control")));
    fs.rmSync(path.join(work, "control"), { force: true });
    const failed = failedProbes(probes, expectedProbes);
    if (failed.length > 0)
      throw new Error(`containment probes did not bite; the bundle was NOT run:\n  ${failed.join("\n  ")}`);

    // Observed, NOT gating: what uid separation and node --permission do with a WORLD-readable file and with a symlink inside the work dir
    // that points at one. node --permission follows a symlink out of a granted path, so only ownership protects non-world-readable files.
    const observedProbes: Record<string, string> = {};
    if (hosted) {
      const pub = tmp("codebax-smoke-pub-");
      dirs.push(pub);
      fs.chmodSync(pub, 0o755);
      fs.writeFileSync(path.join(pub, "w.txt"), "public", { mode: 0o644 });
      fs.symlinkSync(path.join(pub, "w.txt"), path.join(work, "link-to-pub"));
      const readCode = (f: string): string =>
        `try{require('fs').readFileSync(${JSON.stringify(f)});console.log('READ')}catch(e){console.log('code='+e.code)}`;
      const grant = [`--allow-fs-read=${work}`];
      observedProbes.worldReadableWithoutPermission = probeOut(readCode(path.join(pub, "w.txt")));
      observedProbes.worldReadableUnderPermission = probeOut(readCode(path.join(pub, "w.txt")), [
        "--permission",
        ...grant,
      ]);
      observedProbes.symlinkInWorkUnderPermission = probeOut(readCode(path.join(work, "link-to-pub")), [
        "--permission",
        ...grant,
      ]);
      fs.rmSync(path.join(work, "link-to-pub"), { force: true });
    }

    // 5. run the bundle in the isolated child
    const [cmd, args] = wrap([
      node,
      "--experimental-vm-modules", // required so the guest dynamic-import hook is honoured (the hook only rejects); see smoke-probes.ts
      "--permission",
      `--allow-fs-read=${work}`,
      `--allow-fs-write=${work}`,
      `--allow-fs-read=${child}`,
      `--allow-fs-read=${path.join(toolDir, "smoke-probes.ts")}`,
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
    // The work dir is writable by the untrusted child: never follow what it left there (symlink, hard link, FIFO) and never echo its content.
    let childResult: Record<string, unknown> | null = null;
    let childResultRejected: string | null = null;
    try {
      childResult = readJsonCapped(resultFile, MAX_RESULT_BYTES, hosted ? NOBODY : undefined) as Record<
        string,
        unknown
      >;
    } catch (e) {
      childResultRejected = (e as Error).message.slice(0, 200);
    }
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
    const verdicts = judgeBehaviour((childResult?.behaviourOutputs ?? {}) as Record<string, Out>);
    const behaviourFailed = verdicts.filter((v) => !v.pass);
    const summary = {
      behaviour: { total: verdicts.length, failed: behaviourFailed.length, verdicts },
      sha256: hashes,
      expectedSha256: hosted ? expectedHashes : undefined,
      pinnedSha256Matches: pinnedMismatch.length === 0,
      pinnedSha256Mismatch: pinnedMismatch,
      containment,
      enforcementProbes: probes,
      observedProbes,
      childExit: {
        status: run.status,
        signal: run.signal,
        error: run.error ? `${run.error.name}: ${run.error.message}` : null,
      },
      wallMs,
      childResultRejected,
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
            ? {
                ...childResult,
                answers: undefined,
                referenceAnswers: undefined,
                analyze: undefined,
                behaviourOutputs: undefined,
              }
            : null,
        },
        null,
        2,
      ),
    );
    return run.status === 0 &&
      childResult &&
      childResult.negativeTestsPassed === true &&
      pinnedMismatch.length === 0 &&
      behaviourFailed.length === 0
      ? 0
      : 1;
  } finally {
    server?.close();
    tcpServer?.close();
    // Cleanup must never hide the evidence already written: a nobody-owned leftover that cannot be removed is reported, not thrown.
    for (const p of [...(canary ? [canary] : []), ...dirs]) {
      try {
        fs.rmSync(p, { recursive: true, force: true });
      } catch (e) {
        console.error(`cleanup of ${path.basename(p)} failed: ${(e as NodeJS.ErrnoException).code ?? "error"}`);
      }
    }
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  },
);
