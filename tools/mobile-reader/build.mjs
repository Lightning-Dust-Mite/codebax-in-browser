// Builds the static mobile reader: node tools/mobile-reader/build.mjs [outDir]   (default tools/mobile-reader/dist)
// Network is used here, at build time only: one unauthenticated GET per pinned tarball from codeload.github.com, cached under
// ~/.cache/codebax-mobile/. The output (index.html, reader.js, data.json, data-tomli.json) makes no request except to those two data
// files on its own origin.
//
// Two data sets, each produced by the REAL RefWing indexer for its language; nothing is hand-written:
//  - typescript: developit/mitt, analyzerHost (apps/extension/src/indexer/ts)        -> data.json       (unchanged)
//  - python:     hukkin/tomli 2.0.1, the extension's Python indexer over the pinned Pyright engine (apps/extension/py-engine.lock.json,
//                files built into ~/.cache/codebax-eval/pyengine-1.1.415, sha256 verified here) -> data-tomli.json (EXPERIMENTAL)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { resolveStamp } from "./buildStamp.mjs";
import { bundle } from "./bundle.mjs";
import { SETS as DEFAULT_SETS } from "./sets.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
// Optional overrides used by tools/py-usages-accuracy (same indexer code path, other pinned subjects); unset = unchanged behaviour.
//  CBX_SETS_MODULE: an ES module exporting `SETS` in the shape of sets.mjs; CBX_CACHE_DIR: tarball cache; CBX_DATA_ONLY=1: write only
//  the data files (no reader bundle, no index.html).
const SETS = process.env.CBX_SETS_MODULE
  ? (await import(pathToFileURL(path.resolve(process.env.CBX_SETS_MODULE)).href)).SETS
  : DEFAULT_SETS;
const cache = process.env.CBX_CACHE_DIR ?? path.join(os.homedir(), ".cache", "codebax-mobile");
const out = path.resolve(process.argv[2] ?? path.join(here, "dist"));
const MAX_FILE = 300_000;
const ENGINE_DIR =
  process.env.CODEBAX_PYENGINE_DIR ?? path.join(os.homedir(), ".cache", "codebax-eval", "pyengine-1.1.415");

fs.mkdirSync(cache, { recursive: true });
fs.mkdirSync(out, { recursive: true });

async function fetchSource(set) {
  const tgz = path.join(cache, `${set.repo.split("/")[1]}-${set.revision}.tgz`);
  if (!fs.existsSync(tgz)) {
    const res = await fetch(`https://codeload.github.com/${set.repo}/tar.gz/${set.revision}`);
    if (!res.ok) throw new Error(`tarball fetch failed: HTTP ${res.status}`);
    fs.writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
  }
  const work = fs.mkdtempSync(path.join(cache, "src-"));
  execFileSync("tar", ["xzf", tgz, "-C", work]);
  const top = path.join(work, fs.readdirSync(work)[0]);
  if (!top.endsWith(set.revision)) throw new Error("tarball does not contain the pinned revision");
  const sources = new Map();
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== ".git" && e.name !== "node_modules" && e.name !== ".github") walk(p);
      } else if (/\.(ts|json|py)$/.test(e.name) && fs.statSync(p).size <= MAX_FILE) {
        sources.set(path.relative(top, p).split(path.sep).join("/"), fs.readFileSync(p));
      }
    }
  })(top);
  return { sources, work };
}

const b64 = (u8) => Buffer.from(u8).toString("base64");
const dec = new TextDecoder();

// The REAL indexers, bundled for node.
const indexerDir = fs.mkdtempSync(path.join(cache, "indexer-")); // per build: other worktrees build concurrently
const indexerFile = path.join(indexerDir, "indexer.mjs");
await bundle(path.join(here, "indexerEntry.ts"), indexerFile, { format: "es", node: true });
const indexer = await import(pathToFileURL(indexerFile).href);
fs.rmSync(indexerDir, { recursive: true, force: true });

function buildTypescript(set, sources) {
  const tsDir = path.dirname(createRequire(path.join(root, "apps", "extension", "package.json")).resolve("typescript"));
  const libFiles = new Map(
    fs
      .readdirSync(tsDir)
      .filter((n) => /^lib\..*\.d\.ts$/.test(n))
      .map((n) => [n, fs.readFileSync(path.join(tsDir, n), "utf8")]),
  );
  const files = new Map(
    [...sources].filter(([p]) => p === "tsconfig.json" || p === "package.json" || p.endsWith(".ts")),
  );
  const verdict = indexer.analyze({ language: "typescript", files, inputComplete: true, libFiles });
  if (verdict.status !== "complete" || verdict.refs === undefined) {
    throw new Error(`index is not complete with usages: ${verdict.status} ${JSON.stringify(verdict.reasons ?? "")}`);
  }
  return {
    schema: 1,
    repo: set.repo,
    revision: set.revision,
    language: "typescript",
    coverage: { index: verdict.coverage.files, refs: verdict.refCoverage },
    files: Object.fromEntries([...files].filter(([p]) => p.endsWith(".ts")).map(([p, b]) => [p, dec.decode(b)])),
    defs: Object.fromEntries([...verdict.shards].map(([p, b]) => [p, b64(b)])),
    refs: Object.fromEntries([...verdict.refs].map(([p, b]) => [p, b64(b)])),
  };
}

/** Loads the pinned Pyright engine and typeshed stdlib after checking them against apps/extension/py-engine.lock.json. */
function loadPythonEngine() {
  const lock = JSON.parse(fs.readFileSync(path.join(root, "apps", "extension", "py-engine.lock.json"), "utf8"));
  const ctx = vm.createContext({ console, TextDecoder, TextEncoder, URL, setTimeout, clearTimeout, queueMicrotask });
  ctx.self = ctx;
  for (const [name, pin] of Object.entries(lock.files)) {
    const bytes = fs.readFileSync(path.join(ENGINE_DIR, name));
    const sha = createHash("sha256").update(bytes).digest("hex");
    if (sha !== pin.sha256 || bytes.length !== pin.bytes) {
      throw new Error(
        `BLOCKED: ${name} does not match py-engine.lock.json (sha256 ${sha.slice(0, 12)}…, ${bytes.length} bytes)`,
      );
    }
    vm.runInContext(bytes.toString("utf8"), ctx, { filename: name });
  }
  const factory = ctx.codebaxEngine?.createCodebaxEngine;
  if (typeof factory !== "function") throw new Error("BLOCKED: the engine file defines no createCodebaxEngine");
  const stdlib = new Map(Object.entries(ctx.codebaxTypeshedStdlib ?? {}));
  if (!stdlib.has("VERSIONS")) throw new Error("BLOCKED: the typeshed stdlib has no VERSIONS");
  return { create: (repo) => factory.call(ctx.codebaxEngine, { repo, stdlib }), pyright: lock.pyright.version };
}

function buildPython(set, sources) {
  const engine = loadPythonEngine();
  const pyFiles = [...sources].filter(([p]) => set.include.test(p));
  if (pyFiles.length === 0) throw new Error("no Python files selected");
  const request = {
    type: "index",
    token: 0,
    files: pyFiles.map(([path, bytes]) => ({ path, bytes: new Uint8Array(bytes) })),
  };
  const { outcome } = indexer.runPyWorkerRequest(request, engine.create);
  if (outcome.coverage.files.indexed !== pyFiles.length || outcome.status !== "complete") {
    throw new Error(
      `BLOCKED: the real Python indexer returned ${outcome.status}: ${JSON.stringify(outcome.coverage.files)} (${pyFiles.length} files)`,
    );
  }
  const defs = new Map();
  for (const [p, bytes] of outcome.shards) {
    const d = indexer.decodeShard(bytes, p);
    if (!d.ok) throw new Error(`BLOCKED: shard ${p} does not decode`);
    defs.set(p, d.shard);
  }
  // Same derivation the extension's Python driver performs for a complete verdict.
  const derived = indexer.refsOf(defs, outcome.shards, outcome.coverage.occurrences.multiDeclaration);
  if (derived.refs === undefined) {
    throw new Error(`BLOCKED: usages were not derived (${derived.coverage.omitted ?? "unknown"})`);
  }
  return {
    schema: 1,
    repo: set.repo,
    revision: set.revision,
    language: "python",
    experimental: true,
    engine: { id: outcome.coverage.engine.id, version: outcome.coverage.engine.version },
    coverage: { index: outcome.coverage, refs: derived.coverage },
    files: Object.fromEntries(pyFiles.map(([p, b]) => [p, dec.decode(b)])),
    defs: Object.fromEntries([...outcome.shards].map(([p, b]) => [p, b64(b)])),
    refs: Object.fromEntries([...derived.refs].map(([p, b]) => [p, b64(b)])),
  };
}

const summary = [];
for (const set of SETS) {
  const { sources, work } = await fetchSource(set);
  const data = set.language === "python" ? buildPython(set, sources) : buildTypescript(set, sources);
  fs.writeFileSync(path.join(out, set.dataFile), JSON.stringify(data));
  fs.rmSync(work, { recursive: true, force: true });
  summary.push(
    `${set.repo}@${set.revision.slice(0, 12)} (${set.language}): ${Object.keys(data.files).length} files, ${Object.keys(data.refs).length} ref shards -> ${set.dataFile}`,
  );
}
if (process.env.CBX_DATA_ONLY === "1") {
  console.log(`data only -> ${out}\n${summary.join("\n")}`);
  process.exit(0);
}
// The commit of THIS checkout the page is built from (a clean committed checkout gives a clean stamp; see README).
const stamp = resolveStamp({
  env: process.env,
  git: (args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }),
});
await bundle(path.join(here, "reader.mjs"), path.join(out, "reader.js"), { format: "iife", node: false });
fs.writeFileSync(
  path.join(out, "index.html"),
  fs
    .readFileSync(path.join(here, "index.template.html"), "utf8")
    .replace("__REVISION__", SETS[0].revision)
    .replace("__BUILD__", stamp)
    .replace(
      "__SETS__",
      JSON.stringify(
        SETS.map(({ id, repo, revision, language, dataFile, label }) => ({
          id,
          repo,
          revision,
          language,
          dataFile,
          label,
        })),
      ).replaceAll("'", "&#39;"),
    ),
);
console.log(`built -> ${out}\nreader build stamp: ${stamp}\n${summary.join("\n")}`);
