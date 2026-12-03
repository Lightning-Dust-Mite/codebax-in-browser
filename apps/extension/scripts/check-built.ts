// Runs the manifest lint and the size gate against the built extension (.output/chrome-mv3). Executed by `pnpm build`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { lintChunk, lintManifest, lintOffscreenDocument } from "../src/gates/manifest-lint.ts";
import { evaluateChunkSize, evaluateSize, LAZY_CHUNK_FILE } from "../src/gates/size-gate.ts";

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".output", "chrome-mv3");
const manifest: unknown = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));

const lintErrors = lintManifest(manifest, (rel) => fs.readFileSync(path.join(outDir, rel), "utf8"));
for (const e of lintErrors) console.error(`manifest lint: ${e}`);
if (lintErrors.length === 0) console.log("manifest lint: ok");

// The offscreen document is required (permission `offscreen` is granted for it) and its scripts must have no network access.
const offscreenFile = path.join(outDir, "offscreen.html");
const offscreenErrors = fs.existsSync(offscreenFile)
  ? lintOffscreenDocument(fs.readFileSync(offscreenFile, "utf8"), (rel) =>
      fs.readFileSync(path.join(outDir, rel), "utf8"),
    )
  : ["offscreen.html is missing from the build"];
for (const e of offscreenErrors) console.error(`manifest lint: ${e}`);
if (offscreenErrors.length === 0) console.log("offscreen lint: ok");

const size = evaluateSize(manifest, (rel) => {
  const file = path.join(outDir, rel);
  return fs.existsSync(file) ? zlib.gzipSync(new Uint8Array(fs.readFileSync(file)), { level: 9 }).length : null;
});
for (const l of size.lines) console.log(`size gate: ${l}`);
for (const e of size.errors) console.error(`size gate: ${e}`);
if (size.ok) console.log(`size gate: ok (${size.totalGz} B)`);

// Lazy chunk artifact (required, separately gated). Not declared in the manifest and never loaded at runtime yet.
const gzipOf = (rel: string): number | null => {
  const file = path.join(outDir, rel);
  return fs.existsSync(file) ? zlib.gzipSync(new Uint8Array(fs.readFileSync(file)), { level: 9 }).length : null;
};
const chunk = evaluateChunkSize(gzipOf, size.totalGz);
const chunkLint = fs.existsSync(path.join(outDir, LAZY_CHUNK_FILE))
  ? lintChunk(fs.readFileSync(path.join(outDir, LAZY_CHUNK_FILE), "utf8")).map((e) => `${LAZY_CHUNK_FILE}: ${e}`)
  : [];
for (const e of chunkLint) console.error(`manifest lint: ${e}`);
for (const l of chunk.lines) console.log(`size gate: ${l}`);
for (const e of chunk.errors) console.error(`size gate: ${e}`);
if (chunk.ok) console.log(`size gate: bootstrap + lazy chunk ok (${chunk.totalGz} B)`);

process.exitCode =
  lintErrors.length === 0 && offscreenErrors.length === 0 && chunkLint.length === 0 && size.ok && chunk.ok ? 0 : 1;
