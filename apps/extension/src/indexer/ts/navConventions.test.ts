// ADR-0004 (CIB-24) per-construct conventions pinned on the TypeScript indexer: scope-correct shadowing, member
// resolution on the static receiver type (overrides and interface members), and text that is not a reference.
import { describe, expect, it } from "vitest";
import { hitAt } from "../../../tests/support/shardQuery";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { indexSnapshot } from "./indexSnapshot";

const libFiles = loadLibFiles();

function run(files: Record<string, string>) {
  const out = indexSnapshot(snapshotOf(files), { libFiles, inferredLib: ["lib.es5.d.ts"] });
  if (out.status === "cancelled") throw new Error("cancelled");
  return { at: (f: string, l: number, t: string, n = 0) => hitAt(out.shards, files, f, l, t, n) };
}
const def = (path: string, line: number, start: number) => ({ kind: "definition", path, line, start });

describe("same name in different scopes (ADR-0004: scope-correct target, never merged by text)", () => {
  const files = {
    "s.ts": [
      "const x = 1;", // 1
      "function f(): number {", // 2
      "  const x = 2;", // 3
      "  return x;", // 4
      "}",
      "export const y = x + f();", // 6
    ].join("\n"),
  };
  const r = run(files);
  it("resolves an inner use to the inner declaration", () => {
    expect(r.at("s.ts", 4, "x")).toEqual(def("s.ts", 3, 8));
  });
  it("resolves an outer use to the outer declaration", () => {
    expect(r.at("s.ts", 6, "x")).toEqual(def("s.ts", 1, 6));
  });
});

describe("method override and interface member (ADR-0004: declaration on the static receiver type)", () => {
  const files = {
    "o.ts": [
      "class A {", // 1
      "  m(): number { return 1; }", // 2
      "}",
      "class B extends A {", // 4
      "  m(): number { return 2; }", // 5
      "}",
      "interface I {", // 7
      "  n(): void;", // 8
      "}",
      "class C implements I {", // 10
      "  n(): void {}", // 11
      "}",
      "const viaBase: A = new B();", // 13
      "viaBase.m();", // 14
      "const viaDerived = new B();", // 15
      "viaDerived.m();", // 16
      "const viaIface: I = new C();", // 17
      "viaIface.n();", // 18
    ].join("\n"),
  };
  const r = run(files);
  it("resolves a call on the base type to the base member, not the override", () => {
    expect(r.at("o.ts", 14, "m")).toEqual(def("o.ts", 2, 2));
  });
  it("resolves a call on the derived type to the override", () => {
    expect(r.at("o.ts", 16, "m")).toEqual(def("o.ts", 5, 2));
  });
  it("resolves a call on the interface type to the interface member, not the implementation", () => {
    expect(r.at("o.ts", 18, "n")).toEqual(def("o.ts", 8, 2));
  });
});

describe("text mentions are never references (ADR-0004 display rules)", () => {
  const files = {
    "t.ts": [
      "export function target(): void {}", // 1
      "// target is mentioned in a comment", // 2
      "/** target in a doc comment */", // 3
      'export const s = "target in a string";', // 4
      "export const t = `target in a template`;", // 5
      "target();", // 6
    ].join("\n"),
  };
  const r = run(files);
  it("records no occurrence for a mention in a line comment, doc comment, string or template", () => {
    expect(r.at("t.ts", 2, "target")).toBeNull();
    expect(r.at("t.ts", 3, "target")).toBeNull();
    expect(r.at("t.ts", 4, "target")).toBeNull();
    expect(r.at("t.ts", 5, "target")).toBeNull();
  });
  it("still resolves the real call", () => {
    expect(r.at("t.ts", 6, "target")).toEqual(def("t.ts", 1, 16));
  });
});
