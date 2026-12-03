import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { lintChunk, lintManifest } from "./manifest-lint.ts";
import { CHUNK_BUDGET_GZ_BYTES, evaluateChunkSize, LAZY_CHUNK_FILE } from "./size-gate.ts";

describe("evaluateChunkSize", () => {
  it("accepts bootstrap + chunk within 50 KiB", () => {
    const r = evaluateChunkSize((rel) => (rel === LAZY_CHUNK_FILE ? 2000 : null), 3000);
    expect(r.ok).toBe(true);
    expect(r.totalGz).toBe(5000);
  });
  it("accepts exactly the budget and rejects one byte over (negative control)", () => {
    expect(evaluateChunkSize(() => CHUNK_BUDGET_GZ_BYTES - 100, 100).ok).toBe(true);
    const over = evaluateChunkSize(() => CHUNK_BUDGET_GZ_BYTES - 99, 100);
    expect(over.ok).toBe(false);
    expect(over.errors.join()).toContain("exceed");
  });
  it("rejects a chunk that alone exceeds the budget even with a tiny bootstrap", () => {
    expect(evaluateChunkSize(() => CHUNK_BUDGET_GZ_BYTES + 1, 0).ok).toBe(false);
  });
  it("fails closed when the chunk artifact is missing", () => {
    const r = evaluateChunkSize(() => null, 100);
    expect(r.ok).toBe(false);
    expect(r.errors.join()).toContain(LAZY_CHUNK_FILE);
  });
});

describe("lintChunk", () => {
  it("accepts a plain bundle", () => {
    expect(lintChunk("(function(){return 1})()")).toEqual([]);
  });
  it.each([
    ["node module", 'require("node:fs")', "node:"],
    ["typescript residue", "ts.createProgram(x)", "TypeScript"],
    ["eval", "eval(x)", "eval"],
    ["fetch", "fetch(u)", "network"],
    ["postMessage", "window.postMessage(1,'*')", "network"],
    ["XMLHttpRequest", "new XMLHttpRequest()", "network"],
  ])("rejects %s", (_n, src, fragment) => {
    expect(lintChunk(src).join()).toContain(fragment);
  });
});

describe("lazy.js is not exposed", () => {
  it("manifest lint rejects web_accessible_resources, so lazy.js cannot be web accessible", () => {
    const m = {
      manifest_version: 3,
      permissions: [],
      content_scripts: [{ matches: ["https://github.com/*"], js: ["content-scripts/content.js"] }],
      web_accessible_resources: [{ resources: [LAZY_CHUNK_FILE], matches: ["https://github.com/*"] }],
    };
    const bundle = 'noScriptStartedPostMessage:!0;noScriptStartedPostMessage||window.postMessage("x","*");';
    expect(lintManifest(m, () => bundle).join()).toContain("web_accessible_resources");
  });
  it("the built manifest does not declare lazy.js (checked when a build exists)", () => {
    const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.output/chrome-mv3/manifest.json");
    if (!fs.existsSync(file)) return;
    const text = fs.readFileSync(file, "utf8");
    expect(text).not.toContain(LAZY_CHUNK_FILE);
    expect(text).not.toContain("web_accessible_resources");
  });
});
