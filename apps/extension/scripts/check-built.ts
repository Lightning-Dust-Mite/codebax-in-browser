// Runs the manifest lint and the size gate against the built extension (.output/chrome-mv3). Executed by `pnpm build`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { evaluateBuilt } from "../src/gates/built-gate.ts";
import { lintOffscreenDocument, offscreenScriptSrcs, uncoveredScriptFiles } from "../src/gates/manifest-lint.ts";
import { evaluateOffscreenSize } from "../src/gates/size-gate.ts";
import { LIB_BLOB_MAGIC } from "../src/indexer/ts/libCodec.ts";
import { builtOffscreenLint, observeInstalledTypescript } from "./offscreenAstLint.ts";

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".output", "chrome-mv3");
// The compiler identity is observed from the script, and every place that resolves `typescript` for the offscreen build must land on
// the same real file (the offscreen entry; the parser running here is checked inside), plus the frozen-lockfile tarball integrity.
const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installedTypescript = observeInstalledTypescript(
  import.meta.url,
  [new URL("../entrypoints/offscreen/main.ts", import.meta.url).href],
  path.resolve(pkgRoot, "..", "..", "pnpm-lock.yaml"),
);
const manifest: unknown = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));

// The offscreen document is required (permission `offscreen` is granted for it) and its scripts must have no network access.
const offscreenFile = path.join(outDir, "offscreen.html");
const offscreenErrors = fs.existsSync(offscreenFile)
  ? lintOffscreenDocument(
      fs.readFileSync(offscreenFile, "utf8"),
      (rel) => fs.readFileSync(path.join(outDir, rel), "utf8"),
      builtOffscreenLint(installedTypescript, (l) => console.log(l)),
    )
  : ["offscreen.html is missing from the build"];
// Every script in the build is covered by a lint (the offscreen chunk is self-contained: any import is an error in the AST lint).
const listFiles = (dir: string): string[] =>
  fs.readdirSync(path.join(outDir, dir), { withFileTypes: true }).flatMap((d) => {
    const rel = path.posix.join(dir, d.name);
    if (d.isSymbolicLink()) return [`${rel}!symlink`];
    return d.isDirectory() ? listFiles(rel) : [rel];
  });
const allFiles = listFiles(".");
offscreenErrors.push(
  ...allFiles
    .filter((f) => f.endsWith("!symlink"))
    .map((f) => `the build output must not contain a symlink: ${f.slice(0, -8)}`),
  ...uncoveredScriptFiles(
    manifest,
    fs.existsSync(offscreenFile) ? offscreenScriptSrcs(fs.readFileSync(offscreenFile, "utf8")) : [],
    allFiles,
  ),
);
for (const e of offscreenErrors) console.error(`manifest lint: ${e}`);
if (offscreenErrors.length === 0) console.log("offscreen lint: ok");

// The offscreen bundle carries the TypeScript compiler and the packed lib files (scripts/offscreenLibs.ts). It must contain the packed
// libs (not the empty placeholder) and stay within the offscreen budget (a separate budget: the content-script ones are unchanged).
// Every script the document loads is measured and printed unconditionally, so a CI log carries the number even when a gate fails.
if (fs.existsSync(offscreenFile)) {
  const rels = offscreenScriptSrcs(fs.readFileSync(offscreenFile, "utf8")).map((s) => s.replace(/^\//, ""));
  const present = rels.filter((rel) => fs.existsSync(path.join(outDir, rel)));
  const sizes = present.map((rel) => {
    const bytes = new Uint8Array(fs.readFileSync(path.join(outDir, rel)));
    return { path: rel, raw: bytes.length, gz: zlib.gzipSync(bytes, { level: 9 }).length };
  });
  const packed = present.some((rel) => fs.readFileSync(path.join(outDir, rel)).includes(LIB_BLOB_MAGIC));
  const size = evaluateOffscreenSize(sizes);
  for (const l of size.lines) console.log(`offscreen size: ${l}`);
  const extra = [
    ...size.errors,
    ...(packed ? [] : ["the offscreen bundle does not contain the packed TypeScript lib files"]),
  ];
  for (const e of extra) console.error(`offscreen gate: ${e}`);
  offscreenErrors.push(...extra);
}

// True lazy delivery (ADR-0009): the manifest must list exactly lazy.js as web accessible, the file must exist and be self-contained,
// the bootstrap must load it exactly once without inlining it, and bootstrap and chunk sizes are reported and gated separately.
const gzipOf = (rel: string): number | null => {
  const file = path.join(outDir, rel);
  return fs.existsSync(file) ? zlib.gzipSync(new Uint8Array(fs.readFileSync(file)), { level: 9 }).length : null;
};
const readOf = (rel: string): string | null => {
  const file = path.join(outDir, rel);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
};
// Measured sizes of every built script, printed unconditionally so a CI log carries the evidence even when a gate fails.
const walk = (dir: string): string[] =>
  fs.readdirSync(path.join(outDir, dir), { withFileTypes: true }).flatMap((d) => {
    const rel = path.posix.join(dir, d.name);
    return d.isDirectory() ? walk(rel) : [rel];
  });
for (const rel of walk(".").filter((f) => f.endsWith(".js") || f.endsWith(".html") || f.endsWith(".json")))
  console.log(`built file: ${rel} = ${fs.statSync(path.join(outDir, rel)).size} B raw, ${gzipOf(rel)} B gzip`);
const built = evaluateBuilt(manifest, { read: readOf, gzip: gzipOf });
for (const l of built.lines) console.log(`size gate: ${l}`);
for (const e of built.errors) console.error(`built gate: ${e}`);
if (built.ok) console.log(`built gate: ok (bootstrap ${built.bootstrapGz} B gzip, lazy chunk ${built.lazyGz} B gzip)`);

process.exitCode = offscreenErrors.length === 0 && built.ok ? 0 : 1;
