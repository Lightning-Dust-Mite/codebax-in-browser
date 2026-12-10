// CIB-32 content-script surface (static, no browser): everything that runs in the github.com content-script world
// (the dormant bootstrap and the packaged lazy chunk) is a closed import set that reaches no network adapter, store,
// analyzer, indexer or snapshot module, and touches no extension-privileged or persistent-storage API.
// Import graph and source scan only; the real isolated-world behaviour is NOT_RUN (needs a browser).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { importSpecifiers, reachableFiles, stripComments } from "./gates/boundaries";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => fs.readFileSync(path.join(pkg, rel), "utf8");
const exists = (rel: string): boolean => fs.existsSync(path.join(pkg, rel));
const ENTRIES = ["entrypoints/content.ts", "entrypoints/lazy.ts"];

const FORBIDDEN_MODULE =
  /^(?:src\/(?:fetcher|githubApi|snapshot|snapshotLoader|tar|swHandler|background)\b|src\/(?:store|analyzer|indexer|sw|snapshot)\/|entrypoints\/(?:background|offscreen|options|analyzerWorker|pyWorker)\b)/;
/** Persistent storage and privileged extension APIs the content world must not use. */
const PRIVILEGED_API =
  /\bindexedDB\b|\bcaches\s*\.|\b(?:chrome|browser)\s*\.\s*(?:storage|cookies|tabs|scripting|webRequest|declarativeNetRequest|identity|offscreen|downloads|permissions)\b|\bnew\s+(?:Shared)?Worker\b|\bimportScripts\b/;

describe("content-script world import closure", () => {
  const { files, unresolved } = reachableFiles(ENTRIES, read, exists);

  it("resolves every relative import and is not trivially small", () => {
    expect(unresolved).toEqual([]);
    expect(files.length).toBeGreaterThan(10);
    expect(files).toEqual(expect.arrayContaining(ENTRIES));
  });

  it("reaches no network adapter, store, analyzer, indexer, snapshot or privileged-entry module", () => {
    // src/analyzer/refCoverage.ts is the one analyzer-directory file allowed: pure, import-free counters shared with the lazy chunk.
    expect(files.filter((f) => FORBIDDEN_MODULE.test(f) && f !== "src/analyzer/refCoverage.ts")).toEqual([]);
  });

  it("keeps the analyzer-directory exception pure and import-free", () => {
    expect(importSpecifiers(read("src/analyzer/refCoverage.ts"))).toEqual([]);
  });

  it("uses no persistent storage or privileged extension API", () => {
    expect(files.filter((f) => PRIVILEGED_API.test(stripComments(read(f))))).toEqual([]);
  });
});

describe("scanner negatives (synthetic)", () => {
  it.each([
    "src/fetcher.ts",
    "src/githubApi.ts",
    "src/snapshotLoader.ts",
    "src/store/idb.ts",
    "src/analyzer/client.ts",
    "src/indexer/ts/host.ts",
    "src/sw/indexJobs.ts",
    "entrypoints/background.ts",
    "entrypoints/offscreen/main.ts",
  ])("forbids module %s", (rel) => {
    expect(FORBIDDEN_MODULE.test(rel)).toBe(true);
  });

  it.each(["src/lazy/boot.ts", "src/githubDom.ts", "src/intent.ts", "entrypoints/content.ts", "entrypoints/lazy.ts"])(
    "allows module %s",
    (rel) => {
      expect(FORBIDDEN_MODULE.test(rel)).toBe(false);
    },
  );

  it.each([
    "indexedDB.open('x')",
    "chrome.storage.local.get()",
    "browser.tabs.query({})",
    "chrome.scripting.executeScript(a)",
    "new Worker(u)",
    "importScripts(u)",
    "caches.open('c')",
  ])("flags privileged API %s", (src) => {
    expect(PRIVILEGED_API.test(src)).toBe(true);
  });

  it.each(["chrome.runtime.sendMessage(m)", "browser.runtime.getURL('/lazy.js')"])("allows %s", (src) => {
    expect(PRIVILEGED_API.test(src)).toBe(false);
  });
});
