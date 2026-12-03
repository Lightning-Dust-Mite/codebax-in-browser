import { describe, expect, it } from "vitest";
import { lintChunk } from "./manifest-lint.ts";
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
