// Runs the manifest lint and the size gate against the built extension (.output/chrome-mv3). Executed by `pnpm build`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { evaluateBuilt } from "../src/gates/built-gate.ts";
import { lintOffscreenDocument, offscreenScriptSrcs } from "../src/gates/manifest-lint.ts";
import { LIB_BLOB_MAGIC } from "../src/indexer/ts/libCodec.ts";

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".output", "chrome-mv3");
const manifest: unknown = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));

// The offscreen document is required (permission `offscreen` is granted for it) and its scripts must have no network access.
const offscreenFile = path.join(outDir, "offscreen.html");
const offscreenErrors = fs.existsSync(offscreenFile)
  ? lintOffscreenDocument(fs.readFileSync(offscreenFile, "utf8"), (rel) =>
      fs.readFileSync(path.join(outDir, rel), "utf8"),
    )
  : ["offscreen.html is missing from the build"];
for (const e of offscreenErrors) console.error(`manifest lint: ${e}`);
if (offscreenErrors.length === 0) console.log("offscreen lint: ok");

// The offscreen bundle carries the TypeScript compiler and the packed lib files (scripts/offscreenLibs.ts). It must contain the packed
// libs (not the empty placeholder), and its size is printed unconditionally: raw and gzip of every script the document loads.
if (fs.existsSync(offscreenFile)) {
  const offscreenScripts = offscreenScriptSrcs(fs.readFileSync(offscreenFile, "utf8")).map((s) => s.replace(/^\//, ""));
  let packed = false;
  for (const rel of offscreenScripts) {
    const file = path.join(outDir, rel);
    if (!fs.existsSync(file)) continue;
    const bytes = fs.readFileSync(file);
    packed ||= bytes.includes(LIB_BLOB_MAGIC);
    const gz = zlib.gzipSync(new Uint8Array(bytes), { level: 9 }).length;
    console.log(`offscreen bundle: ${rel} = ${bytes.length} B raw, ${gz} B gzip`);
  }
  if (!packed) {
    offscreenErrors.push("the offscreen bundle does not contain the packed TypeScript lib files");
    console.error("manifest lint: the offscreen bundle does not contain the packed TypeScript lib files");
  }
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
