import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listTree, selectEmitted } from "../src/emitted.ts";

describe("selectEmitted", () => {
  it("keeps new and changed files of every extension, including .pyi and extensionless ones", () => {
    const before = new Map([
      ["a/old.ts", 1],
      ["a/changed.ts", 1],
    ]);
    const after = new Map([
      ["a/old.ts", 1],
      ["a/changed.ts", 2],
      ["dist/typeshed-fallback/stdlib/os.pyi", 3],
      ["dist/typeshed-fallback/LICENSE/LICENSE", 3],
      ["dist/typeshed-fallback/stdlib/VERSIONS", 3],
      ["dist/worker.js", 3],
    ]);
    expect(selectEmitted(before, after).sort()).toEqual([
      "a/changed.ts",
      "dist/typeshed-fallback/LICENSE/LICENSE",
      "dist/typeshed-fallback/stdlib/VERSIONS",
      "dist/typeshed-fallback/stdlib/os.pyi",
      "dist/worker.js",
    ]);
  });
  it("returns nothing when no file changed", () => {
    const m = new Map([["a", 1]]);
    expect(selectEmitted(m, m)).toEqual([]);
  });
});

describe("listTree", () => {
  it("lists regular files and skips symlinks, node_modules and .git", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "listtree-"));
    try {
      fs.writeFileSync(path.join(dir, "real.pyi"), "x");
      fs.mkdirSync(path.join(dir, "node_modules"));
      fs.writeFileSync(path.join(dir, "node_modules", "m.js"), "x");
      fs.symlinkSync(path.join(dir, "real.pyi"), path.join(dir, "link.pyi"));
      fs.symlinkSync(dir, path.join(dir, "dirlink"));
      expect([...listTree(dir).keys()]).toEqual([path.join(dir, "real.pyi")]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
