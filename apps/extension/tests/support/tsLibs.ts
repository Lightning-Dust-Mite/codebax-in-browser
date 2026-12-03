// Test-only helper (not shipped: it lives outside src/ and entrypoints/): loads the lib .d.ts texts from the installed
// `typescript` package under node, the way the offscreen worker will later be handed its bundled assets by the caller.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

let cached: ReadonlyMap<string, string> | undefined;

export function loadLibFiles(): ReadonlyMap<string, string> {
  if (cached !== undefined) return cached;
  const dir = path.dirname(createRequire(import.meta.url).resolve("typescript"));
  const out = new Map<string, string>();
  for (const name of fs.readdirSync(dir).sort()) {
    if (/^lib\..*\.d\.ts$/.test(name)) out.set(name, fs.readFileSync(path.join(dir, name), "utf8"));
  }
  cached = out;
  return out;
}

/** Hand-written snapshot: path -> text. */
export function snapshotOf(files: Record<string, string>): Map<string, Uint8Array> {
  const enc = new TextEncoder();
  return new Map(Object.entries(files).map(([k, v]) => [k, enc.encode(v)]));
}
