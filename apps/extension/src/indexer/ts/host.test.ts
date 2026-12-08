import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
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
  // These bounds were proxies for "the matcher does a bounded amount of work": the per-call step budget (MATCH_STEP_BUDGET) is
  // what bounds it, and exhausting it is counted by patternLimitHits(). So a pattern that is cheap must not touch the budget.

  // The matcher collapses adjacent `**` and memoises on (pattern index, path index); it tests a non-`**` pattern segment for wildcards
  // once per cell it reaches, so the number of RegExp.test calls counts the cells visited (1801 measured for 300 files x 7 segments).
  // With both defences removed it is about 1.8 million.
  const regexTests = (fn: () => void): number => {
    const spy = vi.spyOn(RegExp.prototype, "test");
    try {
      fn();
      return spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
  };
  const CELLS = 300 * 8;

  it("matches 12 consecutive `**` plus a literal that never matches by visiting each cell once (include)", () => {
    const include = `${"**/".repeat(12)}nomatch.ts`;
    let out: readonly string[] = ["x"];
    const tests = regexTests(() => (out = vfs.parseHost.readDirectory("/", [".ts"], undefined, [include])));
    expect(tests).toBeLessThanOrEqual(CELLS);
    expect(out).toEqual([]);
    expect(vfs.patternLimitHits()).toBe(0);
  });
  it("does the same for an exclude (prefix matching)", () => {
    const exclude = `${"**/".repeat(12)}nomatch`;
    let out: readonly string[] = [];
    const tests = regexTests(() => (out = vfs.parseHost.readDirectory("/", [".ts"], [exclude], ["**/*"])));
    expect(tests).toBeLessThanOrEqual(3 * CELLS); // include `**/*` and the exclude each walk the cells (5401 measured)
    expect(out).toHaveLength(300);
    expect(vfs.patternLimitHits()).toBe(0);
  });
  it("globs a 200-character segment with 8 stars in linear time: a bounded number of character reads", () => {
    const pattern = `${"a*".repeat(8)}b`;
    const text = "a".repeat(200);
    // Count every read of the pattern and the text (and throw past a cap so a super-linear matcher fails fast instead of hanging).
    const CAP = 10 * (pattern.length + text.length);
    let reads = 0;
    const counted = (s: string): string =>
      new Proxy(new String(s), {
        get(target, prop) {
          if (++reads > CAP) throw new Error(`globSegment read more than ${CAP} characters: not linear`);
          const v = Reflect.get(target, prop) as unknown;
          return typeof v === "function" ? v.bind(target) : v;
        },
      }) as unknown as string;
    expect(globSegment(counted(pattern), counted(text))).toBe(false);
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
    const long = "a".repeat(250);
    // (the keys must end in .ts: the earlier spelling produced keys ending in a digit, so the extension filter skipped every file)
    const v = createSnapshotVfs(
      snapshotOf(Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`${long}${i}.ts`, ""]))),
      new Map(),
    );
    const pattern = `${"*a".repeat(60)}*b`;
    const out = v.parseHost.readDirectory("/", [".ts"], undefined, [pattern, pattern, pattern]);
    expect(out).toEqual([]);
    expect(v.patternLimitHits()).toBe(1); // refused by the step budget (charged before globSegment runs), not an empty match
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
