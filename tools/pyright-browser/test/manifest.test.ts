import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { assertPinnedCommit, buildManifest, PYRIGHT_COMMIT } from "../src/manifest.ts";

describe("assertPinnedCommit", () => {
  it("accepts the pinned sha, with whitespace and case differences", () => {
    expect(() => assertPinnedCommit(`${PYRIGHT_COMMIT}\n`)).not.toThrow();
    expect(() => assertPinnedCommit(PYRIGHT_COMMIT.toUpperCase())).not.toThrow();
  });
  it("refuses any other sha, a prefix, and an empty value", () => {
    for (const bad of ["0".repeat(40), PYRIGHT_COMMIT.slice(0, 12), ""]) {
      expect(() => assertPinnedCommit(bad)).toThrow(/refusing/);
    }
  });
});

describe("buildManifest", () => {
  it("records sorted files with raw/gz sizes and sha256, and totals", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "manifest-"));
    try {
      const data = Buffer.from("console.log(1);".repeat(50));
      fs.mkdirSync(path.join(dir, "sub"));
      fs.writeFileSync(path.join(dir, "sub", "b.js"), data);
      fs.writeFileSync(path.join(dir, "a.wasm"), "x");
      const m = buildManifest(dir, ["sub/b.js", "a.wasm"], { builtAt: "t", node: "v", tools: { npm: "1" } });
      expect(m.files.map((f) => f.path)).toEqual(["a.wasm", "sub/b.js"]);
      expect(m.files[1]).toEqual({
        path: "sub/b.js",
        rawBytes: data.length,
        gzBytes: zlib.gzipSync(data, { level: 9 }).length,
        sha256: crypto.createHash("sha256").update(data).digest("hex"),
      });
      expect(m.totals.rawBytes).toBe(data.length + 1);
      expect(m.commit).toBe(PYRIGHT_COMMIT);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it("records overlay descriptions beside the bundle files, empty when there is no overlay", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "manifest-"));
    try {
      fs.writeFileSync(path.join(dir, "a.js"), "x");
      const meta = { builtAt: "t", node: "v", tools: {} };
      expect(buildManifest(dir, ["a.js"], meta).overlay).toEqual([]);
      const overlay = [{ path: "codebaxEngine.ts", rawBytes: 3, gzBytes: 23, sha256: "ab".repeat(32) }];
      const m = buildManifest(dir, ["a.js"], { ...meta, overlay });
      expect(m.overlay).toEqual(overlay);
      expect(m.files.map((f) => f.path)).toEqual(["a.js"]);
      expect(m.totals.rawBytes).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
