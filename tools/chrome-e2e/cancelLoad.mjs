// Pure helpers of the `cancelLoad` phase of tierATiming.mjs (CIB-26): cancel latency of a real index job while the tarball is DOWNLOADING and
// while it is EXTRACTING, in a real Chrome with the built extension. Kept apart from the driver so they can be tested without a browser.
// Tooling only; it imports nothing from the extension (tool-boundaries).
import { tarGz } from "./tarball.mjs";

/** A fixed-seed generator (mulberry32) so the same inputs always give the same archive bytes. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * `count` small TypeScript files of exactly `bytesPerFile` ASCII bytes each, `src/d<NN>/f<NNNNN>.ts`, with pseudo-random identifiers so the
 * archive does not compress past the extractor's inflate ratio (200). Deterministic in (count, bytesPerFile, seed).
 */
export function makeFiles({ count, bytesPerFile, seed = 1 }) {
  if (!Number.isInteger(count) || count < 1) throw new Error("count must be a positive integer");
  if (!Number.isInteger(bytesPerFile) || bytesPerFile < 16) throw new Error("bytesPerFile must be an integer >= 16");
  const next = rng(seed);
  const word = () => Math.floor(next() * 0xffffffff).toString(36);
  const files = {};
  for (let i = 0; i < count; i++) {
    const name = `src/d${String(i % 100).padStart(2, "0")}/f${String(i).padStart(5, "0")}.ts`;
    let text = "";
    let line = 0;
    while (text.length < bytesPerFile) text += `export const v${word()}_${line++} = "${word()}${word()}";\n`;
    files[name] = `${text.slice(0, bytesPerFile - 1).replace(/\n/g, " ")}\n`;
  }
  return files;
}

/** The gzipped codeload-shaped tarball of `makeFiles(...)` under the wrapper directory `root` (`<repo>-<40 hex>`). */
export function manyFilesTarball({ root, count, bytesPerFile, seed = 1 }) {
  return tarGz(root, makeFiles({ count, bytesPerFile, seed }));
}
