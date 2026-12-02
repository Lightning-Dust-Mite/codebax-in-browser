import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { tokenColumns } from "./pos.ts";
import { type Decl, type TsApi, tsFileFacts } from "./ts_facts.ts";

// These tests need a real TypeScript 5.x parser. Without TS_MODULE_DIR they are skipped (reported as skipped, never as
// passed): the repository pins no TypeScript 5.x and CI does not provide one.
const tsDir = process.env["TS_MODULE_DIR"];
const loadTs = (): TsApi => createRequire(path.join(tsDir ?? "", "noop.js"))("typescript") as TsApi;

const SRC = `import def, { a as b, c } from "./m";
import * as ns from "./n";
export interface Shape extends Base { area(): number; readonly name: string }
export class Circle extends Object implements Shape {
  #secret = 1;
  constructor(private radius: number, public label = "😀") { super(); }
  @log area(): number { return this.radius * this.radius; }
  grow(n: number): number;
  grow(n: string): string;
  grow(n: any): any { return n; }
}
export function make(größe: number) { const { x, y: z } = { x: 1, y: 2 }; return new Circle(größe + x + z); }
export { make as build };
type Id<T> = T;
enum Color { Red, Green }
`;

const names = (decls: Decl[], name: string): Decl[] => decls.filter((d) => d.name === name);

describe.skipIf(tsDir === undefined)("ts_facts", () => {
  // Loaded in beforeAll, never at collection time: skipped suites must not touch the parser (CI has no TS_MODULE_DIR).
  let ts: TsApi;
  let facts: ReturnType<typeof tsFileFacts>;
  beforeAll(() => {
    ts = loadTs();
    facts = tsFileFacts(ts, "m.ts", SRC);
  });

  it("parses cleanly and reports the parser version used", () => {
    expect(facts.parse_ok).toBe(true);
    expect(ts.version).toMatch(/^5\./);
  });

  it("extracts declaration kinds", () => {
    const kind = (n: string): string | undefined => names(facts.decls, n)[0]?.kind;
    expect(kind("Shape")).toBe("interface");
    expect(kind("Circle")).toBe("class");
    expect(kind("make")).toBe("function");
    expect(kind("radius")).toBe("parameter");
    expect(kind("Id")).toBe("type");
    expect(kind("Color")).toBe("enum");
    expect(kind("Red")).toBe("enum_member");
    expect(kind("def")).toBe("import");
    expect(kind("ns")).toBe("import");
  });

  it("binds the local name of an aliased import", () => {
    expect(names(facts.decls, "b")[0]?.kind).toBe("import");
    expect(names(facts.decls, "a")).toEqual([]);
  });

  it("flags overload signatures, parameter properties, private names and heritage", () => {
    const grows = names(facts.decls, "grow");
    expect(grows).toHaveLength(3);
    expect(grows.filter((d) => d.flags.includes("overload"))).toHaveLength(2);
    expect(names(facts.decls, "radius")[0]?.flags).toContain("parameter_property");
    expect(names(facts.decls, "#secret")[0]?.flags).toContain("private");
    expect(names(facts.decls, "Circle")[0]?.flags).toContain("has_bases");
    expect(names(facts.decls, "area").some((d) => d.flags.includes("decorated"))).toBe(true);
  });

  it("extracts destructured bindings as variables", () => {
    expect(names(facts.decls, "x")[0]?.kind).toBe("variable");
    expect(names(facts.decls, "z")[0]?.kind).toBe("variable");
  });

  it("marks attribute, import and export specifier sites", () => {
    const kindsOf = (token: string): string[] => facts.sites.filter((s) => s.token === token).map((s) => s.kind);
    expect(kindsOf("radius")).toContain("attr");
    expect(kindsOf("b")).toContain("import_spec");
    expect(kindsOf("build")).toContain("export_spec");
  });

  it("uses code point columns after astral characters and round-trips nth", () => {
    const lines = SRC.split("\n");
    const g = facts.sites.find((s) => s.token === "größe" && s.line === 12);
    expect(g).toBeDefined();
    for (const s of facts.sites) {
      const line = lines[s.line - 1] ?? "";
      expect(tokenColumns(line, s.token)[s.nth], JSON.stringify(s)).toBe(s.col_cp);
    }
    const label = names(facts.decls, "label")[0];
    expect(label?.flags).toContain("nonbmp_line");
    const line6 = lines[5] ?? "";
    expect([...line6].slice(label?.col_cp, (label?.col_cp ?? 0) + 5).join("")).toBe("label");
  });

  it("reports syntax errors but still returns facts", () => {
    const bad = tsFileFacts(ts, "bad.ts", "function ( { class");
    expect(bad.parse_ok).toBe(false);
  });
});

describe("ts_facts source guard", () => {
  it("never uses the program, checker or language service APIs", () => {
    const source = fs.readFileSync(path.join(import.meta.dirname, "ts_facts.ts"), "utf8");
    for (const forbidden of ["createProgram", "getTypeChecker", "createLanguageService", "LanguageService"]) {
      expect(source.includes(forbidden), forbidden).toBe(false);
    }
  });
});

describe.skipIf(tsDir === undefined)("ts_facts robustness", () => {
  let ts: TsApi;
  beforeAll(() => {
    ts = loadTs();
  });
  const run = (file: string, text: string) => tsFileFacts(ts, file, text);

  it("treats CRLF, lone CR and a BOM like Python universal newlines", () => {
    const crlf = run("a.ts", "const a = 1;\r\nconst b = a;\r\n");
    const lone = run("b.ts", "\ufeffconst a = 1;\rconst b = a;\r");
    expect(crlf.sites.filter((x) => x.token === "a").map((x) => x.line)).toEqual([1, 2]);
    expect(lone.sites.filter((x) => x.token === "a").map((x) => x.line)).toEqual([1, 2]);
    expect(lone.skipped).toEqual({ escaped_identifiers: 0, unplaceable: 0 });
  });

  it("does not split lines on U+2028 or U+2029 inside strings", () => {
    const r = run("c.ts", 'const s = "x\u2028y"; const t = s;\n');
    expect(r.sites.filter((x) => x.token === "s")).toHaveLength(2);
    expect(r.skipped.unplaceable).toBe(0);
  });

  it("skips and counts identifiers written with unicode escapes instead of losing the file", () => {
    const r = run("d.ts", "const \\u0061bc = 1; const ok = 2;\n");
    expect(r.skipped.escaped_identifiers).toBeGreaterThan(0);
    expect(names(r.decls, "ok")).toHaveLength(1);
  });

  it("marks ambient declarations by modifier or declaration-file kind, not as overloads", () => {
    const r = run(
      "e.ts",
      "declare function amb(): void;\nfunction ov(a: string): void;\nfunction ov(a: number): void;\nfunction ov(a: any) {}\n",
    );
    expect(names(r.decls, "amb")[0]?.flags).not.toContain("overload");
    expect(names(r.decls, "amb")[0]?.flags).toContain("ambient");
    expect(names(r.decls, "ov").filter((d) => d.flags.includes("overload"))).toHaveLength(2);
    const mts = run("f.d.mts", "export declare function g(): void;\n");
    expect(names(mts.decls, "g")[0]?.flags).not.toContain("overload");
  });

  it("records imports and re-exports with their module specifier and default exports", () => {
    const r = run(
      "i.ts",
      'import def, { a as b, c } from "./m";\nimport * as ns from "./n";\nexport { x as y } from "./o";\nexport * from "./p";\nexport * as q from "./r";\nexport default function dflt() {}\n',
    );
    const key = (i: { local: string; orig: string | null; module: string }) => `${i.local}|${i.orig}|${i.module}`;
    expect(r.imports.map(key).sort()).toEqual(
      ["*|*|./p", "b|a|./m", "c|c|./m", "def|default|./m", "ns|null|./n", "q|null|./r", "y|x|./o"].sort(),
    );
    expect(names(r.decls, "dflt")[0]?.flags).toContain("default_export");
  });

  it("records local export aliases as imports of the file from itself", () => {
    const r = run(
      "dir/loc.ts",
      "const X = 1;\nconst b = 2;\nexport default X;\nexport { b as e, X as default };\nexport { b };\n",
    );
    const key = (i: { local: string; orig: string | null; module: string }) => `${i.local}|${i.orig}|${i.module}`;
    expect(r.imports.map(key).sort()).toEqual(["default|X|./loc", "default|X|./loc", "e|b|./loc"].sort());
  });

  it("flags parameters of body-less functions but not of functions with a body", () => {
    const r = run(
      "bl.ts",
      "function ov(a: string): void;\nfunction ov(a: number): void;\nfunction ov(a: any) {}\ndeclare function d(q: number): void;\nclass C { m(z: number) {} abstract n(w: number): void; }\n",
    );
    const has = (n: string) => names(r.decls, n).map((d) => d.flags.includes("bodyless_parameter"));
    expect(has("a")).toEqual([true, true, false]);
    expect(has("q")).toEqual([true]);
    expect(has("z")).toEqual([false]);
    expect(has("w")).toEqual([true]);
    const c = run(
      "bc.ts",
      "class K { constructor(c1: string);\nconstructor(c2: number);\nconstructor(c3: any) {}\nabstract set ag(asv: number);\nm({ d1 }: any): void; m(x: any) {} }\n",
    );
    const hasC = (n: string) => names(c.decls, n).map((d) => d.flags.includes("bodyless_parameter"));
    expect(hasC("c1")).toEqual([true]);
    expect(hasC("c2")).toEqual([true]);
    expect(hasC("c3")).toEqual([false]);
    expect(hasC("asv")).toEqual([true]);
    expect(hasC("d1")).toEqual([true]);
  });

  it("covers named function expressions, object literal properties, export * as and qualified type names", () => {
    const r = run(
      "g.ts",
      "const o = { p: 1, sh, m() {}, f: function named() {} };\nexport * as ns from './x';\ntype T = Q.R.S;\n",
    );
    expect(names(r.decls, "named")[0]?.kind).toBe("function");
    expect(names(r.decls, "p")[0]?.kind).toBe("object_property");
    expect(names(r.decls, "sh")[0]?.kind).toBe("object_property");
    expect(names(r.decls, "ns")[0]?.kind).toBe("reexport");
    const kinds = r.sites.filter((x) => ["R", "S"].includes(x.token)).map((x) => x.kind);
    expect(kinds).toEqual(["attr", "attr"]);
  });

  it("gives declarations a scope: module, function span, or block span for variables", () => {
    const src = [
      "const top = 1;", // 1
      "function f(arg: number) {", // 2
      "  const inner = arg;", // 3
      "  if (inner) {", // 4
      "    const blockLocal = 2;", // 5
      "  }", // 6
      "  return inner;", // 7
      "}", // 8
      "for (const i of [1]) { top; }", // 9
      "class K { m(p: string) { return p; } prop = 1; }", // 10
    ].join("\n");
    const r = run("k.ts", src);
    const scope = (n: string) => names(r.decls, n)[0]?.scope;
    expect(scope("top")).toBe("module");
    expect(scope("f")).toBe("module");
    expect(scope("arg")).toEqual([2, 8]);
    expect(scope("inner")).toEqual([2, 8]);
    expect(scope("blockLocal")).toEqual([4, 6]);
    expect(scope("i")).toEqual([9, 9]);
    expect(scope("K")).toBe("module");
    expect(scope("m")).toBe("module");
    expect(scope("prop")).toBe("module");
    expect(scope("p")).toEqual([10, 10]);
  });

  it("scopes var to the function and flags type-level parameters", () => {
    const src = [
      "function f(a: boolean) {", // 1
      "  if (a) { var hoisted = 1; let blk = 2; }", // 2
      "  var hoisted = 2;", // 3
      "  return hoisted;", // 4
      "}", // 5
      "type Cb = (name: string) => void;", // 6
      "interface I { m(id: number): void; (cb: number): void }", // 7
    ].join("\n");
    const r = run("v.ts", src);
    const hoisted = names(r.decls, "hoisted");
    expect(hoisted.map((d) => d.scope)).toEqual([
      [1, 5],
      [1, 5],
    ]);
    expect(names(r.decls, "blk")[0]?.scope).toEqual([2, 2]);
    for (const n of ["name", "id", "cb"]) expect(names(r.decls, n)[0]?.flags, n).toContain("type_level");
    expect(names(r.decls, "a")[0]?.flags).not.toContain("type_level");
  });

  it("flags destructured parameters, which call sites name outside the function", () => {
    const src =
      "function f({ title, nested: [first] }, plain) { const { local } = plain; return title; }\nf({ title: 1 });\n";
    const f = tsFileFacts(ts, "p.ts", src);
    expect(names(f.decls, "title")[0]?.flags).toContain("parameter_binding");
    expect(names(f.decls, "first")[0]?.flags).toContain("parameter_binding");
    expect(names(f.decls, "local")[0]?.flags).not.toContain("parameter_binding");
    expect(names(f.decls, "plain")[0]?.flags).not.toContain("parameter_binding");
  });

  it("flags members of a namespace, which stay reachable outside an enclosing function", () => {
    const src =
      "function make() { namespace N { export const m = 1; export var v = 2; } const loc = 1; return N; }\nnamespace Top { export const t = 1; }\n";
    const f = tsFileFacts(ts, "n.ts", src);
    expect(names(f.decls, "m")[0]?.flags).toContain("namespace_member");
    expect(names(f.decls, "v")[0]?.flags).toContain("namespace_member");
    expect(names(f.decls, "t")[0]?.flags).toContain("namespace_member");
    expect(names(f.decls, "loc")[0]?.flags).not.toContain("namespace_member");
  });

  it("is linear on a long single line and on large files", () => {
    const longLine = `const x = [${Array.from({ length: 4000 }, (_, i) => `n${i}`).join(", ")}];\n`;
    let t0 = Date.now();
    expect(run("h.ts", longLine).sites.length).toBeGreaterThanOrEqual(4000);
    expect(Date.now() - t0).toBeLessThan(5000);
    const big = `const x = [\n${Array.from({ length: 20000 }, (_, i) => `  a${i}, b${i}, c${i}`).join(",\n")}\n];\n`;
    t0 = Date.now();
    expect(run("i.ts", big).sites.length).toBeGreaterThanOrEqual(60000);
    expect(Date.now() - t0).toBeLessThan(15000);
  });

  it("agrees with the real score.resolve for every site", () => {
    const text = "const größe = 1; class C { #p = 2; m() { return this.#p + größe + $x; } }\r\nconst s = '😀'; s;\n";
    const r = run("j.ts", text);
    const scorer = path.resolve(import.meta.dirname);
    const script = [
      "import sys, json, tempfile, pathlib",
      `sys.path.insert(0, ${JSON.stringify(scorer)})`,
      "from score import resolve",
      "d = json.load(sys.stdin)",
      "root = pathlib.Path(tempfile.mkdtemp())",
      "(root / 'j.ts').write_text(d['text'], encoding='utf-8')",
      "bad = [s for s in d['sites'] if resolve(root, {'file': 'j.ts', 'line': s['line'], 'token': s['token'], 'nth': s['nth']}) != 'j.ts:%d:%d' % (s['line'], s['col_cp'])]",
      "print(json.dumps(bad))",
    ].join("\n");
    const out = spawnSync("python3", ["-c", script], {
      input: JSON.stringify({ text, sites: r.sites }),
      encoding: "utf8",
    });
    expect(out.status, out.stderr).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual([]);
    expect(r.sites.length).toBeGreaterThanOrEqual(9);
  });

  it("runs as a CLI from a symlinked directory whose name contains #", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "tsf#"));
    const real = path.join(base, "real");
    fs.mkdirSync(real);
    fs.writeFileSync(path.join(real, "a.ts"), "export const a = 1;\n");
    const link = path.join(base, "link#dir");
    fs.symlinkSync(real, link);
    const list = path.join(base, "files.json");
    fs.writeFileSync(list, JSON.stringify(["a.ts"]));
    for (const script of [path.join(import.meta.dirname, "ts_facts.ts")]) {
      const out = spawnSync("node", [script, link, list], {
        env: { ...process.env, TS_MODULE_DIR: tsDir ?? "" },
        encoding: "utf8",
      });
      expect(out.status, out.stderr).toBe(0);
      expect(JSON.parse(out.stdout).decls.map((d: Decl) => d.name)).toEqual(["a"]);
    }
  });
});
