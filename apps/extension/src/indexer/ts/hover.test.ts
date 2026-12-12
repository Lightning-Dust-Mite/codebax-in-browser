import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { locate, shardOf } from "../../../tests/support/shardQuery";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { decodeHoverShard, hoverAt, MAX_HOVER_STRING_BYTES } from "../../hoverShard";
import { type IndexOutcome, indexSnapshot } from "./indexSnapshot";

const libFiles = loadLibFiles();
const LONG = "é".repeat(300); // 600 bytes of UTF-8: the header must be cut on a code-point boundary
const BAD = "\u202e\u0000\ud800"; // bidi override, NUL, lone surrogate (the source bytes carry U+FFFD for the last)

const FILES: Record<string, string> = {
  "a.ts": [
    "export function add(a: number, b: number): number {",
    "  const t = a + b;",
    "  return t;",
    "}",
    'export const k: string = "x" + "y";',
    "export class C<T> {",
    "  m(x: T): void {}",
    "}",
    "export interface I { p: number; }",
    "export type U = string |",
    "  number;",
    "export enum E { A, B }",
    "export function o(x: string): string;",
    "export function o(x: number): number;",
    "export function o(x: any): any { return x; }",
    `export function ${LONG}() {}`,
    `${LONG}();`,
  ].join("\n"),
  "c.ts": [
    `export function h(a: "<img onerror=alert(1)>", b: "</script>", c: "\${x}", d: "${BAD}"): void {}`,
    `h("<img onerror=alert(1)>", "</script>", "\${x}", "${BAD}");`,
    "export const arrow = (x: number): number => x * 2;",
    "arrow(1);",
    "export class K { constructor(public n: number) {} }",
    "new K(1);",
    "export class P { get v(): number { return 1; } }",
    "const pv = new P().v;",
    "export const { q, r: rr } = { q: 1, r: 2 };",
    "q;",
    "rr;",
  ].join("\n"),
  "b.ts": [
    'import { add, k, C, I, U, E, o } from "./a";',
    "add(1, 2); add(3, 4);",
    "const c = new C<number>(); c.m(1);",
    'let i: I; let u: U; E.A; o("s"); k;',
    'parseInt("1");',
    'import { zz } from "./nope";',
    "zz;",
  ].join("\n"),
};

function run(files: Record<string, string>, hover: boolean): Extract<IndexOutcome, { status: "complete" }> {
  const out = indexSnapshot(snapshotOf(files), { libFiles, inferredLib: ["lib.es5.d.ts"], hover });
  if (out.status !== "complete") throw new Error(out.status);
  return out;
}

function hoverOf(out: ReturnType<typeof run>, file: string, line: number, token: string, nth = 0): string | null {
  const bytes = out.hoverShards?.get(file);
  if (bytes === undefined) return null;
  const d = decodeHoverShard(bytes, file);
  if (!d.ok) throw new Error(d.reason);
  return hoverAt(d.shard, shardOf(out.shards, file), line, locate(FILES[file] as string, line, token, nth));
}

describe("TS hover producer (CBXH)", () => {
  const out = run(FILES, true);

  it("cuts the declaration header from the AST: no body, no initializer, whitespace collapsed", () => {
    expect(hoverOf(out, "b.ts", 2, "add", 0)).toBe("export function add(a: number, b: number): number");
    expect(hoverOf(out, "b.ts", 2, "add", 1)).toBe("export function add(a: number, b: number): number");
    expect(hoverOf(out, "a.ts", 1, "add")).toBe("export function add(a: number, b: number): number"); // the declaration site
    expect(hoverOf(out, "a.ts", 2, "a")).toBe("a: number");
    expect(hoverOf(out, "a.ts", 3, "t")).toBe("const t");
    expect(hoverOf(out, "b.ts", 4, "k")).toBe("export const k: string");
    expect(hoverOf(out, "b.ts", 3, "C")).toBe("export class C<T>");
    expect(hoverOf(out, "b.ts", 3, "m")).toBe("m(x: T): void");
    expect(hoverOf(out, "b.ts", 4, "I")).toBe("export interface I");
    expect(hoverOf(out, "b.ts", 4, "U")).toBe("export type U = string | number;");
    expect(hoverOf(out, "b.ts", 4, "A")).toBe("A");
  });

  it("uses the first overload declaration, the same target CBXS records", () => {
    expect(hoverOf(out, "b.ts", 4, "o")).toBe("export function o(x: string): string;");
  });

  it("gives a lib symbol its declaration header and an abstention nothing", () => {
    expect(hoverOf(out, "b.ts", 5, "parseInt")).toContain("function parseInt(string: string, radix?: number): number");
    expect(hoverOf(out, "b.ts", 7, "zz")).toBeNull();
    expect(out.coverage.occurrences.abstained).toBeGreaterThan(0);
  });

  it("clamps a long header to 512 bytes on a code-point boundary and counts it", () => {
    const h = hoverOf(out, "a.ts", 17, LONG) as string;
    expect(new TextEncoder().encode(h).length).toBeLessThanOrEqual(MAX_HOVER_STRING_BYTES);
    expect(h.endsWith("…")).toBe(true);
    expect(h).toContain("é");
    expect(out.coverage.hover?.truncated).toBeGreaterThanOrEqual(1);
  });

  it("returns hostile source text verbatim as inert plain text", () => {
    const h = hoverOf(out, "c.ts", 2, "h");
    expect(h).toBe(
      `export function h(a: "<img onerror=alert(1)>", b: "</script>", c: "\${x}", d: "\u202e\u0000\ufffd"): void`,
    );
    expect(typeof h).toBe("string");
  });

  it("documents today's headers for an arrow-function const, new C(), an accessor and destructured bindings", () => {
    expect(hoverOf(out, "c.ts", 4, "arrow")).toBe("export const arrow"); // the initializer is not part of the header
    expect(hoverOf(out, "c.ts", 6, "K")).toBe("export class K"); // `new K()` shows the class, not the constructor signature
    expect(hoverOf(out, "c.ts", 8, "v")).toBe("get v(): number");
    expect(hoverOf(out, "c.ts", 10, "q")).toBe("q");
    expect(hoverOf(out, "c.ts", 11, "rr")).toBe("r: rr"); // a renamed binding element starts at its property name
  });

  it("stores each distinct string once", () => {
    const d = decodeHoverShard(out.hoverShards?.get("b.ts") as Uint8Array, "b.ts");
    if (!d.ok) throw new Error(d.reason);
    expect(d.shard.entries.length / 3).toBeGreaterThan(d.shard.offsets.length - 1);
  });

  it("accounts every answered or external occurrence as an entry or as without a header", () => {
    const { occurrences, hover } = out.coverage;
    expect(hover?.shardsDropped).toBe(0);
    expect((hover?.entries ?? 0) + (hover?.withoutHeader ?? 0)).toBe(occurrences.answered + occurrences.external);
    expect(hover?.shards).toBe(out.hoverShards?.size);
  });
});

describe("hover is opt-in and leaves CBXS untouched", () => {
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../..",
    "tests/fixtures/semantic/ts",
  );
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      return e.isDirectory() ? walk(p) : [p];
    });
  const fixture: Record<string, string> = {};
  for (const f of walk(root)) fixture[path.relative(root, f).split(path.sep).join("/")] = fs.readFileSync(f, "utf8");

  it.each([
    ["the hand-made snapshot", FILES],
    ["the semantic TS fixtures", fixture],
  ])("writes byte-identical CBXS with hover on and off: %s", (_name, files) => {
    const on = run(files, true);
    const off = run(files, false);
    expect(on.shards.size).toBeGreaterThan(0);
    expect([...on.shards.keys()]).toEqual([...off.shards.keys()]);
    for (const [k, v] of on.shards)
      expect(Buffer.from(v).equals(Buffer.from(off.shards.get(k) as Uint8Array))).toBe(true);
    const { hover, ...rest } = on.coverage;
    expect(rest).toEqual(off.coverage);
    expect(hover?.shards).toBeGreaterThan(0);
  });

  it("adds neither hoverShards nor coverage.hover unless asked", () => {
    const off = run(FILES, false);
    expect(off.hoverShards).toBeUndefined();
    expect("hover" in off.coverage).toBe(false);
  });
});
