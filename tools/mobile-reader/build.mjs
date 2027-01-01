// Builds the static mobile reader: node tools/mobile-reader/build.mjs [outDir]   (default tools/mobile-reader/dist)
// Network is used here, at build time only: one unauthenticated GET of the pinned tarball from codeload.github.com, cached under
// ~/.cache/codebax-mobile/. The output (index.html, reader.js, data.json) makes no request except data.json from its own origin.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bundle } from "./bundle.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = "developit/mitt";
const REVISION = "6b41670516ed8e8b738612f60491995470aa63b3";
const cache = path.join(os.homedir(), ".cache", "codebax-mobile");
const out = path.resolve(process.argv[2] ?? path.join(here, "dist"));
const MAX_FILE = 300_000;

fs.mkdirSync(cache, { recursive: true });
const tgz = path.join(cache, `${REPO.split("/")[1]}-${REVISION}.tgz`);
if (!fs.existsSync(tgz)) {
  const res = await fetch(`https://codeload.github.com/${REPO}/tar.gz/${REVISION}`);
  if (!res.ok) throw new Error(`tarball fetch failed: HTTP ${res.status}`);
  fs.writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
}
const work = fs.mkdtempSync(path.join(cache, "src-"));
execFileSync("tar", ["xzf", tgz, "-C", work]);
const top = path.join(work, fs.readdirSync(work)[0]);
if (!top.endsWith(REVISION)) throw new Error("tarball does not contain the pinned revision");

const sources = new Map();
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== ".git" && e.name !== "node_modules" && e.name !== ".github") walk(p);
    } else if (/\.(ts|json)$/.test(e.name) && fs.statSync(p).size <= MAX_FILE) {
      sources.set(path.relative(top, p).split(path.sep).join("/"), fs.readFileSync(p));
    }
  }
})(top);

// The REAL indexer (apps/extension/src/indexer/ts), bundled for node.
fs.mkdirSync(out, { recursive: true });
const indexerFile = path.join(cache, "indexer.mjs");
await bundle(path.join(here, "indexerEntry.ts"), indexerFile, { format: "es", node: true });
const { analyze } = await import(pathToFileURL(indexerFile).href);
const tsDir = path.dirname(
  createRequire(path.join(here, "..", "..", "apps", "extension", "package.json")).resolve("typescript"),
);
const libFiles = new Map(
  fs
    .readdirSync(tsDir)
    .filter((n) => /^lib\..*\.d\.ts$/.test(n))
    .map((n) => [n, fs.readFileSync(path.join(tsDir, n), "utf8")]),
);
const files = new Map([...sources].filter(([p]) => p === "tsconfig.json" || p === "package.json" || p.endsWith(".ts")));
const verdict = analyze({ language: "typescript", files, inputComplete: true, libFiles });
if (verdict.status !== "complete" || verdict.refs === undefined) {
  throw new Error(`index is not complete with usages: ${verdict.status} ${JSON.stringify(verdict.reasons ?? "")}`);
}

const b64 = (u8) => Buffer.from(u8).toString("base64");
const dec = new TextDecoder();
const data = {
  schema: 1,
  repo: REPO,
  revision: REVISION,
  language: "typescript",
  coverage: { index: verdict.coverage.files, refs: verdict.refCoverage },
  files: Object.fromEntries([...files].filter(([p]) => p.endsWith(".ts")).map(([p, b]) => [p, dec.decode(b)])),
  defs: Object.fromEntries([...verdict.shards].map(([p, b]) => [p, b64(b)])),
  refs: Object.fromEntries([...verdict.refs].map(([p, b]) => [p, b64(b)])),
};
fs.writeFileSync(path.join(out, "data.json"), JSON.stringify(data));
await bundle(path.join(here, "reader.mjs"), path.join(out, "reader.js"), { format: "iife", node: false });
fs.writeFileSync(
  path.join(out, "index.html"),
  fs.readFileSync(path.join(here, "index.template.html"), "utf8").replace("__REVISION__", REVISION),
);
fs.rmSync(work, { recursive: true, force: true });
console.log(
  `built ${REPO}@${REVISION.slice(0, 12)}: ${Object.keys(data.files).length} files, ${Object.keys(data.refs).length} ref shards -> ${out}`,
);
