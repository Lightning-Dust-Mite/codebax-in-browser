import type tsType from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hitAt, shardOf } from "../../../tests/support/shardQuery";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { createSnapshotVfs } from "./host";
import { type IndexOptions, type IndexOutcome, indexSnapshot } from "./indexSnapshot";
import { planProjects } from "./projects";

type Hooks = {
  createProgram:
    | ((real: typeof tsType.createProgram, ...a: Parameters<typeof tsType.createProgram>) => tsType.Program)
    | null;
  parseConfigFileTextToJson: (() => never) | null;
  /** Spec lists TypeScript itself asked the parse host to glob (`readDirectory` with includes) during parseJsonConfigFileContent. */
  tsGlobs: string[][];
  /** Spec lists the indexer's own matcher (`matchPrefix` / `readDirectory`) was handed. */
  matched: string[][];
};
// The compiler's exports are not configurable, so failures are injected through a module-level wrapper around two entry points.
const hooks = vi.hoisted(
  (): Hooks => ({ createProgram: null, parseConfigFileTextToJson: null, tsGlobs: [], matched: [] }),
);
vi.mock("typescript", async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof tsType }>();
  const real = actual.default;
  const wrapped = {
    ...real,
    createProgram: (...a: Parameters<typeof real.createProgram>) =>
      hooks.createProgram ? hooks.createProgram(real.createProgram, ...a) : real.createProgram(...a),
    parseConfigFileTextToJson: (...a: Parameters<typeof real.parseConfigFileTextToJson>) =>
      hooks.parseConfigFileTextToJson ? hooks.parseConfigFileTextToJson() : real.parseConfigFileTextToJson(...a),
    parseJsonConfigFileContent: (...a: Parameters<typeof real.parseJsonConfigFileContent>) => {
      const [json, host, ...rest] = a;
      const spy: tsType.ParseConfigHost = {
        ...host,
        readDirectory: (rootDir, extensions, excludes, includes, depth) => {
          if (includes !== undefined && includes.length > 0) hooks.tsGlobs.push([...includes]);
          return host.readDirectory(rootDir, extensions, excludes, includes, depth);
        },
      };
      return real.parseJsonConfigFileContent(json, spy, ...rest);
    },
  };
  return { ...actual, default: wrapped };
});
vi.mock("./host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./host")>();
  return {
    ...actual,
    createSnapshotVfs: (...a: Parameters<typeof actual.createSnapshotVfs>) => {
      const vfs = actual.createSnapshotVfs(...a);
      return {
        ...vfs,
        matchPrefix: (rootDir, extensions, specs) => {
          hooks.matched.push([...specs]);
          return vfs.matchPrefix(rootDir, extensions, specs);
        },
        parseHost: {
          ...vfs.parseHost,
          readDirectory: (rootDir, extensions, excludes, includes, depth) => {
            if (includes !== undefined && includes.length > 0) hooks.matched.push([...includes]);
            return vfs.parseHost.readDirectory(rootDir, extensions, excludes, includes, depth);
          },
        },
      } satisfies typeof vfs;
    },
  };
});

beforeEach(() => {
  hooks.tsGlobs.length = 0;
  hooks.matched.length = 0;
});

const libFiles = loadLibFiles();
const SMALL_LIB = ["lib.es5.d.ts"] as const;

function run(files: Record<string, string>, extra: Partial<IndexOptions> = {}) {
  const out = indexSnapshot(snapshotOf(files), { libFiles, inferredLib: SMALL_LIB, ...extra });
  if (out.status === "cancelled") throw new Error("cancelled");
  return {
    shards: out.shards,
    coverage: out.coverage,
    at: (f: string, l: number, t: string, n = 0) => hitAt(out.shards, files, f, l, t, n),
  };
}
const def = (path: string, line: number, start: number) => ({ kind: "definition", path, line, start });

describe("plain references", () => {
  const files = {
    "a.ts": [
      "export function add(x: number, y: number): number {", // 1
      "  return x + y;", // 2
      "}",
      "export const total = add(1, 2);", // 4
      "export class Counter {", // 5
      "  count = 0;", // 6
      "  inc(): void {", // 7
      "    this.count += total;", // 8
      "  }",
      "}",
      "const c = new Counter();", // 11
      "c.inc();", // 12
      "c.count;", // 13
    ].join("\n"),
  };
  const r = run(files);
  it("maps function, variable, parameter and member uses to their declarations", () => {
    expect(r.at("a.ts", 4, "add")).toEqual(def("a.ts", 1, 16));
    expect(r.at("a.ts", 2, "x")).toEqual(def("a.ts", 1, 20));
    expect(r.at("a.ts", 8, "total")).toEqual(def("a.ts", 4, 13));
    expect(r.at("a.ts", 8, "count")).toEqual(def("a.ts", 6, 2));
    expect(r.at("a.ts", 12, "inc")).toEqual(def("a.ts", 7, 2));
    expect(r.at("a.ts", 13, "count")).toEqual(def("a.ts", 6, 2));
    expect(r.at("a.ts", 12, "c")).toEqual(def("a.ts", 11, 6));
  });
  it("maps a constructor call to the CLASS declaration", () => {
    expect(r.at("a.ts", 11, "Counter")).toEqual(def("a.ts", 5, 13));
  });
  it("answers declaration sites with themselves", () => {
    expect(r.at("a.ts", 1, "add")).toEqual(def("a.ts", 1, 16));
  });
  it("reports coverage as a typed record", () => {
    expect(r.coverage.files).toEqual({ indexed: 1, skipped: 0, skippedByReason: {}, inferred: 1 });
    const o = r.coverage.occurrences;
    expect(o.total).toBe(o.answered + o.external + o.abstained);
    expect(o.abstained).toBe(0);
    expect(r.coverage.cancelled).toBe(false);
  });
});

describe("imports and re-exports (mirrors tests/fixtures/semantic/ts/reexport)", () => {
  const files = {
    "a.ts":
      "export function util(n: number): number {\n  return n * 2;\n}\nexport function util2(n: number): number {\n  return n;\n}\n",
    "index.ts": 'export { util as renamed } from "./a";\nexport * from "./a";\n',
    "use.ts":
      'import { renamed, util2 } from "./index";\n\nexport const r = renamed(1) + util2(2);\nconst s = "😀" + renamed(3);\nexport { s };\n',
  };
  const r = run(files);
  it("resolves alias tokens through the chain to the original declaration", () => {
    expect(r.at("index.ts", 1, "util")).toEqual(def("a.ts", 1, 16));
    expect(r.at("index.ts", 1, "renamed")).toEqual(def("a.ts", 1, 16));
    expect(r.at("use.ts", 1, "renamed")).toEqual(def("a.ts", 1, 16));
    expect(r.at("use.ts", 3, "renamed")).toEqual(def("a.ts", 1, 16));
    expect(r.at("use.ts", 1, "util2")).toEqual(def("a.ts", 4, 16));
    expect(r.at("use.ts", 3, "util2")).toEqual(def("a.ts", 4, 16));
  });
  it("resolves a local export specifier to the local declaration", () => {
    expect(r.at("use.ts", 5, "s")).toEqual(def("use.ts", 4, 6));
  });
  it("uses UTF-16 columns after an astral character", () => {
    // `const s = "😀" + renamed(3);`: the emoji is two UTF-16 units, one code point
    expect(files["use.ts"].split("\n")[3]?.indexOf("renamed")).toBe(17);
    expect(r.at("use.ts", 4, "renamed")).toEqual(def("a.ts", 1, 16));
    const sh = shardOf(r.shards, "use.ts");
    const i = [...sh.flags].findIndex((_, k) => sh.occ[3 * k] === 4 && sh.occ[3 * k + 1] === 17);
    expect(sh.occ[3 * i + 2]).toBe(24);
  });
});

describe("non-ASCII identifiers", () => {
  it("counts columns and target columns in UTF-16 code units", () => {
    const files = { "u.ts": 'const 𝒳 = 1;\nconst s = "日本語😀"; const ünï = 𝒳 + 1; ünï;\n' };
    const r = run(files);
    expect(r.at("u.ts", 2, "ünï", 1)).toEqual(def("u.ts", 2, 25));
    expect(r.at("u.ts", 2, "𝒳")).toEqual(def("u.ts", 1, 6));
  });
});

describe("abstention and external", () => {
  const files = {
    "a.ts": [
      'import { debounce } from "lodash";', // 1
      'import def from "./missing";', // 2
      "debounce(() => 1, 1);", // 3
      "def.go();", // 4
      "const o: any = {};", // 5
      "o.foo();", // 6
      "const arr = [1, 2].map((n) => n);", // 7
      "const p = new Array<number>();", // 8
      "function foo() {}", // 9
      "undefined;", // 10
    ].join("\n"),
  };
  const r = run(files);
  it("abstains for an unresolved package import and every use of it, with counts", () => {
    expect(r.at("a.ts", 1, "debounce")).toEqual({ kind: "abstain" });
    expect(r.at("a.ts", 3, "debounce")).toEqual({ kind: "abstain" });
    expect(r.at("a.ts", 2, "def")).toEqual({ kind: "abstain" });
    expect(r.at("a.ts", 4, "def")).toEqual({ kind: "abstain" });
    expect(r.coverage.occurrences.abstainedByReason["unresolved-alias"]).toBe(4);
    expect(r.coverage.unresolvedSpecifiers).toEqual({ package: 1, relative: 1, paths: 0 });
  });
  it("never guesses by lexical name: a member of `any` named like another symbol abstains", () => {
    expect(r.at("a.ts", 6, "foo")).toEqual({ kind: "abstain" });
    expect(r.at("a.ts", 6, "o")).toEqual(def("a.ts", 5, 6));
    expect(r.coverage.occurrences.abstainedByReason["no-symbol"]).toBeGreaterThanOrEqual(1);
  });
  it("marks lib symbols external and abstains for symbols without declarations", () => {
    expect(r.at("a.ts", 7, "map")).toEqual({ kind: "external" });
    expect(r.at("a.ts", 8, "Array")).toEqual({ kind: "external" });
    expect(r.at("a.ts", 10, "undefined")).toEqual({ kind: "abstain" });
    expect(r.coverage.occurrences.external).toBeGreaterThanOrEqual(2);
  });
  it("abstains for a lib symbol when the caller did not supply the lib", () => {
    const out = run(files, { libFiles: new Map() });
    expect(out.at("a.ts", 7, "map")).toEqual({ kind: "abstain" });
    expect(out.coverage.missingLibs).toContain("lib.es5.d.ts");
  });
});

describe("overloads and merged declarations", () => {
  it("maps to the first declaration and counts the multi-declaration occurrences", () => {
    const files = {
      "m.ts":
        "export function over(x: number): number;\nexport function over(x: string): string;\nexport function over(x: any): any {\n  return x;\n}\nover(1);\nover('a');\n",
    };
    const r = run(files);
    expect(r.at("m.ts", 6, "over")).toEqual(def("m.ts", 1, 16));
    expect(r.at("m.ts", 7, "over")).toEqual(def("m.ts", 1, 16));
    expect(r.coverage.occurrences.multiDeclaration).toBeGreaterThanOrEqual(2);
  });
});

describe("configs", () => {
  it("indexes each file by its owning config: extends, paths and references", () => {
    const files = {
      "tsconfig.base.json":
        '{"compilerOptions":{"baseUrl":".","paths":{"@core/*":["core/src/*"]},"lib":["es5"],"moduleResolution":"bundler","module":"esnext"}}',
      "core/tsconfig.json":
        '{"extends":"../tsconfig.base.json","compilerOptions":{"composite":true},"include":["src"]}',
      "core/src/x.ts": "export const x = 1;\n",
      "app/tsconfig.json": '{"extends":"../tsconfig.base.json","references":[{"path":"../core"}],"include":["src"]}',
      "app/src/y.ts":
        'import { x } from "@core/x";\nimport { x as x2 } from "../../core/src/x";\nexport const y = x + x2;\n',
    };
    const r = run(files);
    expect(r.at("app/src/y.ts", 1, "x")).toEqual(def("core/src/x.ts", 1, 13));
    expect(r.at("app/src/y.ts", 2, "x")).toEqual(def("core/src/x.ts", 1, 13));
    expect(r.at("app/src/y.ts", 3, "x2")).toEqual(def("core/src/x.ts", 1, 13));
    expect(r.coverage.configs.map((c) => [c.path, c.partial, c.files])).toEqual([
      ["app/tsconfig.json", false, 1],
      ["core/tsconfig.json", false, 1],
    ]);
    expect(r.coverage.files.inferred).toBe(0);
  });

  it("reports a package extends as a partial config", () => {
    const r = run({ "tsconfig.json": '{"extends":"@x/base","include":["."]}', "a.ts": "export const a = 1;\n" });
    expect(r.coverage.configs[0]).toMatchObject({ partial: true, partialReasons: ["extends-not-relative:@x/base"] });
  });

  it("indexes JavaScript under a jsconfig (allowJs) and in the inferred project", () => {
    const js = 'import { f } from "./lib.js";\nexport const g = f();\nconst { h } = require("./lib.js");\n';
    const lib = "export function f() { return 1; }\nmodule.exports = {};\n";
    const files = {
      "jsconfig.json": '{"compilerOptions":{"lib":["es5"]},"include":["src"]}',
      "src/app.js": js,
      "src/lib.js": lib,
      "tool.js": js,
    };
    const r = run({ ...files, "lib.js": lib });
    expect(r.at("src/app.js", 1, "f")).toEqual(def("src/lib.js", 1, 16));
    expect(r.at("src/app.js", 2, "f")).toEqual(def("src/lib.js", 1, 16));
    expect(r.at("tool.js", 2, "f")).toEqual(def("lib.js", 1, 16));
    expect(r.coverage.configs[0]).toMatchObject({ kind: "jsconfig", files: 2 });
    expect(r.coverage.files.inferred).toBe(2);
  });
});

describe("files the snapshot cannot give us", () => {
  it("skips non-UTF-8 and unsafe paths with explicit reasons", () => {
    const files = snapshotOf({ "a.ts": "export const a = 1;\n", "../evil.ts": "x", "__codebax_lib__/x.ts": "x" });
    files.set("bad.ts", Uint8Array.from([0xff, 0xfe, 0x41]));
    const out = indexSnapshot(files, { libFiles, inferredLib: SMALL_LIB });
    if (out.status !== "complete") throw new Error("cancelled");
    expect([...out.shards.keys()]).toEqual(["a.ts"]);
    expect(out.coverage.files.skippedByReason).toEqual({ "invalid-path": 1, "reserved-path": 1, "not-utf8": 1 });
    expect(out.coverage.files.skipped).toBe(3);
  });
});

describe("hostile configuration", () => {
  const files = {
    "tsconfig.json": JSON.stringify({
      extends: "../../../etc/evil.json",
      compilerOptions: {
        plugins: [{ name: "./evil-plugin" }],
        typeRoots: ["../../node_modules/@types", "/etc"],
        types: ["node", "../../evil"],
        lib: ["es5"],
        baseUrl: "../..",
        paths: { "*": ["../../../etc/*"] },
      },
      include: ["../**/*", "../../secret", "src"],
    }),
    "src/a.ts": 'import fs from "fs";\nimport x from "../../../etc/passwd";\nexport const v = process.env;\n',
  };
  it("never reads outside the Map: unknown paths are undefined and every served read is a snapshot or lib file", () => {
    const vfs = createSnapshotVfs(snapshotOf(files), libFiles);
    const plan = planProjects(vfs);
    const cfg = plan.configs[0];
    expect(cfg?.partial).toBe(true);
    expect(cfg?.options.types).toEqual([]);
    expect(cfg?.options.typeRoots).toEqual([]);
    expect(cfg?.options.plugins).toBeUndefined();
    expect(cfg?.partialReasons).toContain("extends-refused"); // the unresolvable extends refuses the config
    expect(cfg?.rootNames).toEqual([]);
    expect(vfs.compilerHost.readFile("/etc/passwd")).toBeUndefined();
    expect(vfs.compilerHost.readFile("/etc/evil.json")).toBeUndefined();
    const report = vfs.accessReport();
    const allowed = new Set(["/tsconfig.json", "/src/a.ts"]);
    expect(report.read.every((p) => allowed.has(p) || p.startsWith("/__codebax_lib__/"))).toBe(true);
    expect(report.read.length).toBeLessThanOrEqual(vfs.paths.length + libFiles.size);
    expect(report.missed).toContain("/etc/passwd");
  });
  it("indexes the file with the unresolved imports abstaining", () => {
    const r = run(files);
    expect(r.at("src/a.ts", 1, "fs")).toEqual({ kind: "abstain" });
    expect(r.at("src/a.ts", 3, "process")).toEqual({ kind: "abstain" });
    expect(r.at("src/a.ts", 3, "env")).toEqual({ kind: "abstain" });
    expect(r.coverage.files.indexed).toBe(1);
  });
});

describe("determinism", () => {
  it("gives byte-identical shards for the same snapshot, whatever the insertion order", () => {
    const a = {
      "b.ts": "import { x } from './a';\nexport const y = x;\n",
      "a.ts": "export const x = 1;\n",
      "tsconfig.json": '{"compilerOptions":{"lib":["es5"]}}',
    };
    const reversed = Object.fromEntries(Object.entries(a).reverse());
    const one = run(a);
    const two = run(reversed);
    expect([...one.shards.keys()]).toEqual([...two.shards.keys()]);
    for (const [k, v] of one.shards) expect(two.shards.get(k)).toEqual(v);
    expect(two.coverage).toEqual(one.coverage);
  });
});

describe("cancellation", () => {
  const files = { "a.ts": "export const a = 1;\n", "b.ts": "export const b = 2;\n", "c.ts": "export const c = 3;\n" };
  const snap = () => snapshotOf(files);
  it("stops before any work when cancelled up front", () => {
    const out: IndexOutcome = indexSnapshot(snap(), {
      libFiles,
      inferredLib: SMALL_LIB,
      cancel: { isCancellationRequested: () => true },
    });
    expect(out.status).toBe("cancelled");
    expect(out.coverage.cancelled).toBe(true);
    expect(out.coverage.files.indexed).toBe(0);
  });
  it("checks the token between files and returns no partial shards", () => {
    let calls = 0;
    // 1 check before the project, then one per file: cancel on the third check, i.e. after the first file was indexed
    const out = indexSnapshot(snap(), {
      libFiles,
      inferredLib: SMALL_LIB,
      cancel: { isCancellationRequested: () => ++calls >= 3 },
    });
    expect(out.status).toBe("cancelled");
    expect(out.coverage.files.indexed).toBe(1);
    expect("shards" in out).toBe(false);
  });
  it("completes when the token never fires", () => {
    const out = indexSnapshot(snap(), {
      libFiles,
      inferredLib: SMALL_LIB,
      cancel: { isCancellationRequested: () => false },
    });
    expect(out.status).toBe("complete");
  });
});

describe("hostile inputs do not abort the job", () => {
  it("skips a file the parser cannot handle and indexes the rest", () => {
    const files = { "ok.ts": "export const a = 1;\n", "deep.ts": `${"(".repeat(200000)}1${")".repeat(200000)};` };
    const r = run(files);
    expect([...r.shards.keys()]).toEqual(["ok.ts"]);
    expect(r.coverage.files.skippedByReason).toEqual({ "parse-error": 1 });
  });
  it("skips a file above the size cap with its own reason", () => {
    const files = snapshotOf({ "ok.ts": "export const a = 1;\n" });
    files.set("big.ts", new Uint8Array(5 * 1024 * 1024));
    const out = indexSnapshot(files, { libFiles, inferredLib: SMALL_LIB });
    expect(out.coverage.files.skippedByReason).toEqual({ "too-large": 1 });
  });
  it("returns partial, not complete, when a config's patterns were refused", () => {
    const include = Array.from({ length: 20 }, (_, i) => `a${i}`).join("/**/");
    const r = indexSnapshot(
      snapshotOf({ "tsconfig.json": JSON.stringify({ include: [`**/${include}/**/x.ts`] }), "a.ts": "export {};\n" }),
      {
        libFiles,
        inferredLib: SMALL_LIB,
      },
    );
    // The time bound was a proxy for "the refused spec is never globbed, by TypeScript or by the indexer's matcher".
    expect(hooks.tsGlobs).toEqual([]);
    expect(hooks.matched).toEqual([]);
    expect(r.status).toBe("partial");
    expect(r.coverage.configs[0]?.partialReasons).toContain("pattern-limit");
  });
  it("reports the limits block", () => {
    expect(run({ "a.ts": "export {};\n" }).coverage.limits).toEqual({
      configsDropped: 0,
      programsDropped: 0,
      programsFailed: 0,
      aborted: false,
    });
  });
});

describe("failures inside the compiler", () => {
  const files = snapshotOf({
    "a.ts": "export const a = 1;\n",
    "b.ts": "export const b = a;\ndeclare const a: number;\n",
  });
  const opts = { libFiles, inferredLib: SMALL_LIB } as const;
  afterEach(() => {
    hooks.createProgram = null;
    hooks.parseConfigFileTextToJson = null;
  });

  it("counts a createProgram exception as a failed program and skips its files", () => {
    hooks.createProgram = () => {
      throw new RangeError("boom");
    };
    const out = indexSnapshot(files, opts);
    expect(out.status).toBe("partial");
    expect(out.coverage.limits.programsFailed).toBe(1);
    expect(out.coverage.files.skippedByReason).toEqual({ "program-error": 2 });
    expect(out.coverage.files.indexed).toBe(0);
  });

  it("treats a getTypeChecker exception like a program failure", () => {
    hooks.createProgram = (real, ...args) => {
      const program = real(...args);
      program.getTypeChecker = () => {
        throw new RangeError("checker");
      };
      return program;
    };
    const out = indexSnapshot(files, opts);
    expect(out.coverage.limits.programsFailed).toBe(1);
    expect(out.coverage.files.skippedByReason).toEqual({ "program-error": 2 });
  });

  it("skips only the file whose checker query throws", () => {
    hooks.createProgram = (real, ...args) => {
      const program = real(...args);
      const checker = program.getTypeChecker();
      const query = checker.getSymbolAtLocation.bind(checker);
      checker.getSymbolAtLocation = (node) => {
        if (node.getSourceFile().fileName === "/b.ts") throw new RangeError("deep");
        return query(node);
      };
      program.getTypeChecker = () => checker;
      return program;
    };
    const out = indexSnapshot(files, opts);
    expect(out.status).toBe("complete");
    expect(out.coverage.files.skippedByReason).toEqual({ "checker-error": 1 });
    if (out.status === "complete") expect([...out.shards.keys()]).toEqual(["a.ts"]);
  });

  it("turns any other exception into a partial outcome instead of throwing", () => {
    hooks.parseConfigFileTextToJson = () => {
      throw new Error("unexpected");
    };
    const out = indexSnapshot(snapshotOf({ "tsconfig.json": "{}", "a.ts": "export {};\n" }), opts);
    expect(out.status).toBe("partial");
    expect(out.coverage.limits.aborted).toBe(true);
  });
});

describe("status reflects partial configs", () => {
  const status = (files: Record<string, string>) =>
    indexSnapshot(snapshotOf(files), { libFiles, inferredLib: SMALL_LIB }).status;
  it("is complete only when every config was honoured", () => {
    expect(status({ "tsconfig.json": '{"include":["."]}', "a.ts": "export {};\n" })).toBe("complete");
  });
  it("is partial for a package extends, a syntax error, a missing reference or a diagnostic", () => {
    expect(status({ "tsconfig.json": '{"extends":"@x/y"}', "a.ts": "export {};\n" })).toBe("partial");
    expect(status({ "tsconfig.json": "{ nope", "a.ts": "export {};\n" })).toBe("partial");
    expect(status({ "tsconfig.json": '{"references":[{"path":"./gone"}]}', "a.ts": "export {};\n" })).toBe("partial");
    expect(status({ "tsconfig.json": '{"compilerOptions":{"target":"nope"}}', "a.ts": "export {};\n" })).toBe(
      "partial",
    );
  });
  it("refuses a catastrophic exclude before any matching and reports partial", () => {
    const out = indexSnapshot(
      snapshotOf({
        "tsconfig.json": JSON.stringify({ include: ["a".repeat(1000)], exclude: ["*a*a*a*a*a*a*a*a*b"] }),
        "a.ts": "export {};\n",
      }),
      { libFiles, inferredLib: SMALL_LIB },
    );
    expect(hooks.tsGlobs).toEqual([]);
    expect(hooks.matched).toEqual([]);
    expect(out.status).toBe("partial");
    expect(out.coverage.configs[0]?.partialReasons).toContain("pattern-limit");
  });
});

describe("TypeScript never compiles a repository glob", () => {
  const run1 = (files: Record<string, string>) => {
    const out = indexSnapshot(snapshotOf(files), { libFiles, inferredLib: SMALL_LIB });
    return { out };
  };
  const jsonFiles = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`d/${"a".repeat(993)}${i}.json`, "{}"]));
  const jsonInclude = [...Array.from({ length: 20 }, () => "**/*a*b.json"), "**/*.json"];

  // These tests' time bounds were proxies for "TypeScript never compiles a repository glob": TypeScript is handed no spec to
  // glob (hooks.tsGlobs stays empty); only the indexer's own budgeted matcher sees the repository's specs.
  it("(a) json-only includes with resolveJsonModule never reach TypeScript's glob and still index the real sources", () => {
    const { out } = run1({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { resolveJsonModule: true, lib: ["es5"] },
        include: [...jsonInclude, "*.ts"],
      }),
      "a.ts": "export const a = 1;\n",
      ...jsonFiles,
    });
    expect(hooks.tsGlobs).toEqual([]);
    expect(hooks.matched.flat()).toContain("**/*a*b.json");
    expect(out.status).toBe("complete");
    expect(out.coverage.files.indexed).toBe(1);
  });
  it("(a) the same specs inherited from a base config", () => {
    const { out } = run1({
      "base.json": JSON.stringify({
        compilerOptions: { resolveJsonModule: true, lib: ["es5"] },
        include: [...jsonInclude, "*.ts"],
      }),
      "tsconfig.json": '{"extends":"./base.json"}',
      "a.ts": "export const a = 1;\n",
      ...jsonFiles,
    });
    expect(hooks.tsGlobs).toEqual([]);
    expect(hooks.matched.flat()).toContain("**/*a*b.json");
    expect(out.coverage.files.indexed).toBe(1);
  });
  it("(b) the many-star exclude is refused before any matching, whether in the config or a base", () => {
    for (const files of [
      { "tsconfig.json": JSON.stringify({ include: ["a".repeat(1000)], exclude: ["*a*a*a*a*a*a*a*a*b"] }) },
      {
        "base.json": JSON.stringify({ exclude: ["*a*a*a*a*a*a*a*a*b"] }),
        "tsconfig.json": '{"extends":"./base.json"}',
      },
    ]) {
      hooks.tsGlobs.length = 0;
      hooks.matched.length = 0;
      const { out } = run1({ ...files, "a.ts": "export {};\n", [`${"a".repeat(1000)}`]: "" });
      expect(hooks.tsGlobs).toEqual([]);
      expect(hooks.matched).toEqual([]);
      expect(out.status).toBe("partial");
      expect(out.coverage.configs[0]?.partialReasons).toContain("pattern-limit");
    }
  });
  it("(c) 20000 long `files` entries with 256 excludes are listed, not globbed", () => {
    // (150-character names keep the config under MAX_FILE_BYTES: at 900 characters it was about 18 MB, so it was refused as
    // config-unreadable and the test never reached the files list)
    const files = Array.from({ length: 20000 }, (_, i) => `${"f".repeat(150)}${i}.ts`);
    const exclude = Array.from({ length: 256 }, (_, i) => `dist${i}/**/*.test.ts`);
    const { out } = run1({
      "tsconfig.json": JSON.stringify({ files, exclude, compilerOptions: { lib: ["es5"] } }),
      "a.ts": "export {};\n",
    });
    expect(hooks.tsGlobs).toEqual([]);
    expect(hooks.matched).toEqual([]); // `files` entries are taken as listed: no glob, and `exclude` is not evaluated against them
    expect(out.coverage.configs[0]?.partialReasons).toEqual([]);
    expect(out.coverage.configs[0]?.files).toBe(0);
  });
  it("refuses a `files` list above the cap", () => {
    const files = Array.from({ length: 50_001 }, (_, i) => `f${i}.ts`);
    const { out } = run1({ "tsconfig.json": JSON.stringify({ files }), "a.ts": "export {};\n" });
    expect(out.status).toBe("partial");
    expect(out.coverage.configs[0]?.partialReasons).toContain("files-limit");
  });
  it("keeps the TypeScript semantics for files, include, exclude, outDir and inheritance", () => {
    const { out } = run1({
      "base.json": '{"include":["src"],"exclude":["src/skip"],"compilerOptions":{"outDir":"out","lib":["es5"]}}',
      "pkg/tsconfig.json": '{"extends":"../base.json","files":["only.ts"]}',
      "pkg/only.ts": "export {};\n",
      "pkg/src/a.ts": "export {};\n",
      "src/a.ts": "export {};\n",
      "src/skip/b.ts": "export {};\n",
      "src/c.js": "",
    });
    // pkg: own `files` wins, include/exclude come from base relative to the BASE dir (src/), outDir is not excluded since exclude is set
    const cfg = out.coverage.configs.find((c) => c.path === "pkg/tsconfig.json");
    expect(cfg?.files).toBe(2); // only.ts plus src/a.ts from the base's include (relative to base.json's dir)
    expect(out.status).toBe("complete");
  });
});

describe("onProgress", () => {
  const files = { "a.ts": "export const a = 1;\n", "b.ts": "export const b = 2;\n", "c.ts": "export const c = 3;\n" };

  it("reports real counts before each file and a final count equal to the total", () => {
    const calls: [number, number][] = [];
    run(files, { onProgress: (d, t) => void calls.push([d, t]) });
    expect(calls).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });
  it("never reports after a cancel and never claims the total", () => {
    const calls: [number, number][] = [];
    let seen = 0;
    const out = indexSnapshot(snapshotOf(files), {
      libFiles,
      inferredLib: SMALL_LIB,
      cancel: { isCancellationRequested: () => seen >= 2 },
      onProgress: (d, t) => {
        seen = d + 1;
        calls.push([d, t]);
      },
    });
    expect(out.status).toBe("cancelled");
    expect(calls.every(([d, t]) => d < t)).toBe(true);
  });
  it("sends no final count after a budget stop", () => {
    const calls: [number, number][] = [];
    let t = 0;
    const out = indexSnapshot(snapshotOf(files), {
      libFiles,
      inferredLib: SMALL_LIB,
      maxMillis: 500,
      now: () => t,
      onProgress: (d, total) => {
        calls.push([d, total]);
        t += 1000; // the budget is spent after the first count
      },
    });
    expect(out.status).toBe("partial");
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.some(([d, total]) => d === total)).toBe(false);
  });
  it("ignores a throwing hook", () => {
    const out = run(files, {
      onProgress: () => {
        throw new Error("observer");
      },
    });
    expect(out.coverage.files.indexed).toBe(3);
  });
});
