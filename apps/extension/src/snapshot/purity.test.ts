// The snapshot extractor parses untrusted archives inside the analyzer zone, which must have no network and no browser APIs, and
// it must not be bundled into the always-loaded content script or background (threat model T1/T5, founder decision 2026-12-03).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { importSpecifiers, isShippedPath, reachableFiles, SCANNABLE, stripComments } from "../gates/boundaries";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string): string => fs.readFileSync(path.join(pkg, rel), "utf8");
const exists = (rel: string): boolean => fs.existsSync(path.join(pkg, rel));

function walk(dir: string): string[] {
  return fs.readdirSync(path.join(pkg, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    return e.isDirectory() ? walk(rel) : [rel];
  });
}

const snapshotSources = walk("src/snapshot").filter((f) => SCANNABLE.test(f) && isShippedPath(f));
const entrypoints = walk("entrypoints").filter((f) => SCANNABLE.test(f) && isShippedPath(f));

describe("src/snapshot purity", () => {
  it("finds the shipped snapshot sources (guards against an empty scan)", () => {
    expect(snapshotSources).toEqual(
      expect.arrayContaining(["src/snapshot/extract.ts", "src/snapshot/gunzip.ts", "src/snapshot/identity.ts"]),
    );
  });

  it("imports only relative modules that cannot reach the network, a browser API or the indexers", () => {
    const { files, unresolved } = reachableFiles(snapshotSources, read, exists);
    expect(unresolved).toEqual([]);
    for (const f of files) {
      expect(f, "network-capable module reachable from the extractor").not.toMatch(
        /(?:^|\/)(?:fetcher|githubApi|refResolver|snapshotLoader|swHandler)\.ts$/,
      );
      expect(f).not.toMatch(/^(?:entrypoints|src\/indexer)\//);
    }
    for (const f of snapshotSources) {
      for (const spec of importSpecifiers(read(f))) expect(spec.startsWith("."), `${f} imports ${spec}`).toBe(true);
    }
  });

  it("uses no network, messaging, storage or code-loading API", () => {
    const banned =
      /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|eval|chrome|browser|localStorage|indexedDB|postMessage)\b\s*[.(]|new\s+(?:Function|Worker|SharedWorker)\b/;
    for (const f of snapshotSources) expect(stripComments(read(f)), f).not.toMatch(banned);
  });

  // DELIBERATE EXCEPTION (CIB-26 F1): the service worker (background) loads snapshots through the verified extractor, so the
  // background bundle now contains src/snapshot/. That is allowed because the code is pure (no network, no chrome API, no
  // indexer, no TypeScript compiler: asserted above and by the analyzer-zone gate). Every other entrypoint, above all the
  // always-loaded content script, must still not reach it, and the background must reach exactly this set and nothing from the zone.
  const BACKGROUND = "entrypoints/background.ts";
  // The Firefox analyzer Worker (CIB-152) is the offscreen entry in a Worker: the same handler, in the analyzer zone, so it is
  // exempt exactly as the offscreen entry is.
  const FIREFOX_ANALYZER_WORKER = "entrypoints/analyzerWorker.ts";

  it("is not reachable from the content script or any non-background, non-analyzer-host entrypoint", () => {
    const entries = entrypoints.filter(
      (f) => !f.startsWith("entrypoints/offscreen/") && f !== BACKGROUND && f !== FIREFOX_ANALYZER_WORKER,
    );
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries.some((f) => f.startsWith("entrypoints/content"))).toBe(true);
    const { files, unresolved } = reachableFiles(entries, read, exists);
    expect(unresolved).toEqual([]);
    expect(files.filter((f) => f.startsWith("src/snapshot/"))).toEqual([]);
  });

  it("the background reaches the extractor only through snapshotLoader, and nothing of the analyzer zone", () => {
    const { files, unresolved } = reachableFiles([BACKGROUND], read, exists);
    expect(unresolved).toEqual([]);
    expect(files).toContain("src/snapshotLoader.ts");
    expect(files.filter((f) => f.startsWith("src/snapshot/")).sort()).toEqual([
      "src/snapshot/allowlist.ts",
      "src/snapshot/extract.ts",
      "src/snapshot/gunzip.ts",
      "src/snapshot/identity.ts",
    ]);
    expect(files.filter((f) => f.startsWith("src/indexer/") || f.startsWith("entrypoints/offscreen/"))).toEqual([]);
  });
});
