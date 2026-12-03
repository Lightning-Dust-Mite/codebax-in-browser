import ts from "typescript";
import { describe, expect, it } from "vitest";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { createSnapshotVfs, globSegment, LIB_DIR, MAX_FILE_BYTES, normalizeSnapshotPath } from "./host";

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

describe("hostile patterns and inputs", () => {
  const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`a/b/c/d/e/f${i}.ts`, ""]));
  const vfs = createSnapshotVfs(snapshotOf(many), new Map());
  const timed = (fn: () => unknown): number => {
    const t = performance.now();
    fn();
    return performance.now() - t;
  };

  it("matches 12 consecutive `**` plus a literal that never matches in well under 100 ms (include)", () => {
    const include = `${"**/".repeat(12)}nomatch.ts`;
    let out: readonly string[] = ["x"];
    expect(timed(() => (out = vfs.parseHost.readDirectory("/", [".ts"], undefined, [include])))).toBeLessThan(100);
    expect(out).toEqual([]);
  });
  it("does the same for an exclude (prefix matching)", () => {
    const exclude = `${"**/".repeat(12)}nomatch`;
    let out: readonly string[] = [];
    expect(timed(() => (out = vfs.parseHost.readDirectory("/", [".ts"], [exclude], ["**/*"])))).toBeLessThan(100);
    expect(out).toHaveLength(300);
  });
  it("globs a 200-character segment with 8 stars in linear time", () => {
    const pattern = `${"a*".repeat(8)}b`;
    const text = "a".repeat(200);
    expect(timed(() => expect(globSegment(pattern, text)).toBe(false))).toBeLessThan(20);
    expect(globSegment("a*b?d", "aXXbcd")).toBe(true);
    expect(globSegment("*.ts", "x.ts")).toBe(true);
    expect(globSegment("*.ts", "x.tsx")).toBe(false);
  });
  it("refuses patterns beyond the limits (counted, nothing matched) instead of evaluating them", () => {
    const v = createSnapshotVfs(snapshotOf({ "a.ts": "" }), new Map());
    expect(v.parseHost.readDirectory("/", [".ts"], undefined, [`${"a/".repeat(100)}*`])).toEqual([]);
    expect(v.parseHost.readDirectory("/", [".ts"], undefined, [`${"a".repeat(2000)}`])).toEqual([]);
    expect(
      v.parseHost.readDirectory(
        "/",
        [".ts"],
        undefined,
        Array.from({ length: 300 }, () => "*"),
      ),
    ).toEqual([]);
    expect(v.patternLimitHits()).toBe(3);
  });
  it("stops enumerating when asked to", () => {
    const v = createSnapshotVfs(
      snapshotOf(Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`f${i}.ts`, ""]))),
      new Map(),
      () => true,
    );
    expect(v.parseHost.readDirectory("/", [".ts"], undefined, ["**/*"])).toEqual([]);
  });
  it("refuses a file above the size cap and reports it", () => {
    const v = createSnapshotVfs(new Map([["big.ts", new Uint8Array(MAX_FILE_BYTES + 1)]]), new Map());
    expect(v.compilerHost.readFile("/big.ts")).toBeUndefined();
    expect(v.refused().tooLarge.has("big.ts")).toBe(true);
  });
  it("turns a parser exception into an undefined source file", () => {
    const v = createSnapshotVfs(snapshotOf({ "deep.ts": `${"(".repeat(200000)}1${")".repeat(200000)};` }), new Map());
    expect(v.compilerHost.getSourceFile("/deep.ts", ts.ScriptTarget.ES2022)).toBeUndefined();
    expect(v.refused().parseError.has("deep.ts")).toBe(true);
  });
  it("charges glob work to the step budget: a long segment against a many-star pattern is refused, not evaluated", () => {
    const long = `${"a".repeat(250)}.ts`;
    const v = createSnapshotVfs(
      snapshotOf(
        Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`${long}${i}`.replace(".ts", `${i}.ts`), ""])),
      ),
      new Map(),
    );
    const pattern = `${"*a".repeat(60)}*b`;
    const t = performance.now();
    const out = v.parseHost.readDirectory("/", [".ts"], undefined, [pattern, pattern, pattern]);
    expect(performance.now() - t).toBeLessThan(2000);
    expect(out).toEqual([]);
  });
  it("polls the stop signal while evaluating patterns", () => {
    let polls = 0;
    const v = createSnapshotVfs(
      snapshotOf(Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`d${i}/f.ts`, ""]))),
      new Map(),
      () => ++polls > 0,
    );
    expect(v.parseHost.readDirectory("/", [".ts"], undefined, ["**/*", "**/f.ts"])).toEqual([]);
    expect(polls).toBeGreaterThan(0);
  });
});
