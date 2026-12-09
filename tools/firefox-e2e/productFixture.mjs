// CIB-152: helpers for the product-background run (productRun.mjs). Tooling only, no dependencies, nothing here is product code.
// The REAL built Firefox background.js runs unmodified. The only change to the product extension directory is the manifest: one extra
// content script (probe.js) on https://github.com/*, so a message can be sent with the product's own runtime id (the background's sender
// check requires it). Every file of the product copy except manifest.json and probe.js is a byte-for-byte copy (checked by sha256).
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE_HOSTS = ["github.com", "api.github.com", "codeload.github.com"];
export const FIXTURE_OWNER = "fixture-owner";
export const FIXTURE_REPO = "fixture-repo";
export const FIXTURE_REPO_ID = 4242;
/** A fixed 40-hex commit id of the local fixture repository (not a real commit anywhere). */
export const FIXTURE_SHA = "0123456789abcdef0123456789abcdef01234567";
export const FIXTURE_FILE = "src/a.ts";

export const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

/** Every file under `dir` as a sorted list of relative posix paths. */
export function listFiles(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p, base));
    else out.push(path.relative(base, p).split(path.sep).join("/"));
  }
  return out.sort();
}

/** The product manifest plus one probe content script on github.com. Throws when the built manifest is not the expected shape. */
export function productProbeManifest(built) {
  const scripts = built?.content_scripts;
  if (!Array.isArray(scripts) || scripts.length !== 1 || scripts[0]?.matches?.join() !== "https://github.com/*")
    throw new Error(`unexpected content_scripts in the built manifest: ${JSON.stringify(scripts)}`);
  if (built.background?.scripts?.join() !== "background.js")
    throw new Error("the built manifest has no background.js event page");
  return {
    ...built,
    content_scripts: [...scripts, { matches: ["https://github.com/*"], js: ["probe.js"], run_at: "document_idle" }],
  };
}

/** Copy the built product to `outDir` (must not exist) with only the manifest changed and probe.js added. Returns the file digests. */
export function writeProductWithProbe({ builtDir, outDir }) {
  if (fs.existsSync(outDir)) throw new Error(`${outDir} already exists`);
  const manifest = productProbeManifest(JSON.parse(fs.readFileSync(path.join(builtDir, "manifest.json"), "utf8")));
  fs.cpSync(builtDir, outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest)}\n`);
  fs.copyFileSync(path.join(here, "extension", "probe.js"), path.join(outDir, "probe.js"));
  const digests = {};
  for (const f of listFiles(builtDir)) {
    if (f === "manifest.json") continue;
    const a = sha256(fs.readFileSync(path.join(builtDir, f)));
    const b = sha256(fs.readFileSync(path.join(outDir, f)));
    if (a !== b) throw new Error(`${f} differs between the build and the copy`);
    digests[f] = a;
  }
  return {
    backgroundSha256: digests["background.js"],
    analyzerWorkerSha256: digests["analyzerWorker.js"],
    files: Object.keys(digests).length,
  };
}

/**
 * A TypeScript repository as a codeload-shaped tar.gz (one top-level directory), built with the system `tar` in `workDir`.
 * `fileCount` (default 2: src/a.ts and src/b.ts) adds synthetic modules src/gen/m<i>.ts, each importing the previous one, so
 * extraction and indexing take real work. Synthetic data only: nothing from an analysed repository.
 */
export function buildFixtureTarball(workDir, fileCount = 2) {
  if (!Number.isInteger(fileCount) || fileCount < 2) throw new Error("fileCount must be an integer >= 2");
  const top = `${FIXTURE_REPO}-${FIXTURE_SHA}`;
  const root = path.join(workDir, "tree");
  fs.mkdirSync(path.join(root, top, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, top, "src", "a.ts"),
    'import { greet } from "./b";\nexport const hello = greet("world");\n',
  );
  fs.writeFileSync(
    path.join(root, top, "src", "b.ts"),
    'export function greet(name: string): string {\n  return "hi " + name;\n}\n',
  );
  if (fileCount > 2) fs.mkdirSync(path.join(root, top, "src", "gen"), { recursive: true });
  for (let i = 0; i < fileCount - 2; i++) {
    const prev = i === 0 ? '"../b"' : `"./m${i - 1}"`;
    const imp = i === 0 ? "greet" : `f${i - 1}`;
    fs.writeFileSync(
      path.join(root, top, "src", "gen", `m${i}.ts`),
      `import { ${imp} } from ${prev};\nexport function f${i}(x: string): string {\n  return ${imp}(x) + ":${i}";\n}\nexport class C${i} {\n  run(): string {\n    return f${i}("${i}");\n  }\n}\n`,
    );
  }
  const file = path.join(workDir, "fixture.tar.gz");
  execFileSync("tar", ["-czf", file, "-C", root, top]);
  return fs.readFileSync(file);
}

/** Split `buf` into at most `count` chunks that cover it exactly (the last chunks may be smaller). */
export function dripChunks(buf, count) {
  const size = Math.max(1, Math.ceil(buf.length / count));
  const out = [];
  for (let i = 0; i < buf.length; i += size) out.push(buf.subarray(i, Math.min(buf.length, i + size)));
  return out;
}

/** A throwaway self-signed certificate for the fixture hosts, written under `dir`. Needs the `openssl` CLI. */
export function makeSelfSigned(dir) {
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  const san = FIXTURE_HOSTS.map((h) => `DNS:${h}`).join(",");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=github.com",
      "-addext",
      `subjectAltName=${san}`,
    ],
    { stdio: "ignore" },
  );
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}
