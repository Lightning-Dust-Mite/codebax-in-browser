import ts from "typescript";
import { describe, expect, it } from "vitest";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { createSnapshotVfs, LIB_DIR, normalizeSnapshotPath } from "./host";

describe("normalizeSnapshotPath", () => {
  it.each([
    ["src/a.ts", "src/a.ts"],
    ["./src//a.ts", "src/a.ts"],
    ["/src/a.ts", "src/a.ts"],
    ["src\\a.ts", "src/a.ts"],
  ])("%s -> %s", (raw, want) => {
    expect(normalizeSnapshotPath(raw)).toBe(want);
  });
  it.each(["", "../a.ts", "a/../b.ts", "a\nb.ts", "a\0b.ts", "\uD800.ts", "é.ts"])("refuses %j", (raw) => {
    expect(normalizeSnapshotPath(raw)).toBeNull();
  });
});

describe("createSnapshotVfs", () => {
  const vfs = createSnapshotVfs(
    snapshotOf({
      "src/a.ts": "export const A = 1;",
      "src\\b.ts": "export const B = 2;",
      "../escape.ts": "x",
      "__codebax_lib__/lib.es5.d.ts": "declare var hijack: 1;",
      "bad.ts": "x",
    }),
    new Map([["lib.es5.d.ts", "interface Array<T> {}"]]),
  );
  it("keeps normalised keys, drops and counts the rest", () => {
    expect(vfs.paths).toEqual(["bad.ts", "src/a.ts", "src/b.ts"]);
    expect(vfs.skipped).toEqual({ "invalid-path": 1, "reserved-path": 1 });
  });
  it("is case-sensitive and answers undefined/false outside the world", () => {
    const h = vfs.compilerHost;
    expect(h.fileExists("/src/a.ts")).toBe(true);
    expect(h.fileExists("/src/A.ts")).toBe(false);
    expect(h.readFile("/etc/passwd")).toBeUndefined();
    expect(h.readFile("/../../etc/passwd")).toBeUndefined();
    expect(h.readFile("/node_modules/typescript/lib/lib.d.ts")).toBeUndefined();
    expect(h.directoryExists?.("/src")).toBe(true);
    expect(h.directoryExists?.("/node_modules")).toBe(false);
    expect(h.getDirectories?.("/")).toEqual(["src"]);
  });
  it("serves lib files only from the caller's map, and the repository cannot shadow them", () => {
    expect(vfs.compilerHost.readFile(`${LIB_DIR}/lib.es5.d.ts`)).toBe("interface Array<T> {}");
    expect(vfs.compilerHost.readFile(`${LIB_DIR}/lib.dom.d.ts`)).toBeUndefined();
    expect(vfs.missingLibs()).toEqual(["lib.dom.d.ts"]);
  });
  it("logs every served and refused read", () => {
    expect(vfs.compilerHost.readFile("/src/a.ts")).toBe("export const A = 1;");
    const r = vfs.accessReport();
    expect(r.read).toContain("/src/a.ts");
    expect(r.missed).toContain("/etc/passwd");
  });
  it("treats non-UTF-8 bytes as unreadable text", () => {
    const v = createSnapshotVfs(new Map([["a.ts", Uint8Array.from([0xff, 0xfe, 0x41])]]), new Map());
    expect(v.readText("a.ts")).toBeUndefined();
  });
});

describe("readDirectory", () => {
  const vfs = createSnapshotVfs(
    snapshotOf({
      "tsconfig.json": "{}",
      "src/a.ts": "",
      "src/deep/b.tsx": "",
      "src/deep/c.js": "",
      "src/.hidden/d.ts": "",
      "node_modules/pkg/index.ts": "",
      "dist/e.ts": "",
      "other/f.ts": "",
    }),
    new Map(),
  );
  const exts = [".ts", ".tsx"];
  it("expands a directory include, skips dependency and hidden directories", () => {
    expect(vfs.parseHost.readDirectory("/", exts, undefined, ["src"])).toEqual(["/src/a.ts", "/src/deep/b.tsx"]);
    expect(vfs.parseHost.readDirectory("/", exts, ["dist"], ["**/*"])).toEqual([
      "/other/f.ts",
      "/src/a.ts",
      "/src/deep/b.tsx",
    ]);
  });
  it("applies wildcard excludes as path prefixes", () => {
    expect(vfs.parseHost.readDirectory("/", exts, ["src/**/deep"], ["src"])).toEqual(["/src/a.ts"]);
  });
  it("cannot reach above the virtual root with `..`", () => {
    expect(vfs.parseHost.readDirectory("/src", exts, undefined, ["../../../other"])).toEqual(["/other/f.ts"]);
  });
});

describe("the host drives the compiler without a file system", () => {
  it("creates a program over the snapshot and resolves a relative import", () => {
    const vfs = createSnapshotVfs(
      snapshotOf({ "a.ts": 'import { B } from "./b"; export const x: B = 1;', "b.ts": "export type B = number;" }),
      loadLibFiles(),
    );
    const program = ts.createProgram({
      rootNames: ["/a.ts"],
      options: { target: ts.ScriptTarget.ES2022, lib: ["lib.es5.d.ts"], types: [], noEmit: true },
      host: vfs.compilerHost,
    });
    expect(program.getSourceFile("/b.ts")).toBeDefined();
    expect(program.getSemanticDiagnostics()).toEqual([]);
    expect(vfs.accessReport().read.every((p) => p === "/a.ts" || p === "/b.ts" || p.startsWith(LIB_DIR))).toBe(true);
  });
});
