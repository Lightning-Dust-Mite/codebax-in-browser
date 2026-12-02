import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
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
  const ts = loadTs();
  const facts = tsFileFacts(ts, "m.ts", SRC);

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
