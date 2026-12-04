// Deterministic synthetic ~25k LOC TypeScript snapshot (100 modules x 50 functions) recording the CBXH/CBXS byte ratio of ADR-0012
// section 6. A MEASUREMENT, not a size gate: the ratio is printed as `CBX_HOVER_RATIO` for the pull request and the assertions are
// structural. The shape is invented, so the ratio indicates this fixture only: NOT_VERIFIED on a real corpus.
import { describe, expect, it } from "vitest";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { indexSnapshot } from "./indexSnapshot";

const MODULES = 100;
const FUNCS = 50;

function synthetic(): Record<string, string> {
  const files: Record<string, string> = {};
  for (let m = 0; m < MODULES; m++) {
    const lines: string[] = [];
    const calls = (f: number): string[] =>
      [1, 2, 3].filter((d) => m - d >= 0).map((d) => `f${m - d}_${(f * d + 7) % FUNCS}`);
    const imports = new Map<number, Set<string>>();
    for (let f = 0; f < FUNCS; f++)
      for (const name of calls(f)) {
        const from = Number(name.slice(1, name.indexOf("_")));
        imports.set(from, (imports.get(from) ?? new Set<string>()).add(name));
      }
    for (const [from, names] of [...imports].sort((a, b) => a[0] - b[0]))
      lines.push(`import { ${[...names].sort().join(", ")} } from "./m${from}";`);
    for (let f = 0; f < FUNCS; f++) {
      lines.push(`export function f${m}_${f}(a: number, b: number): number {`);
      lines.push(`  const t = a + b + ${f};`);
      lines.push(`  const u = t * ${f + 1};`);
      lines.push(
        `  return u${calls(f)
          .map((c) => ` + ${c}(t, u)`)
          .join("")};`,
      );
      lines.push("}");
    }
    files[`src/m${m}.ts`] = `${lines.join("\n")}\n`;
  }
  return files;
}

describe("synthetic 25k LOC snapshot", () => {
  it("records the CBXH/CBXS byte ratio", () => {
    const files = synthetic();
    const loc = Object.values(files).reduce((n, t) => n + t.split("\n").length - 1, 0);
    const out = indexSnapshot(snapshotOf(files), {
      libFiles: loadLibFiles(),
      inferredLib: ["lib.es5.d.ts"],
      hover: true,
    });
    if (out.status !== "complete") throw new Error(out.status);
    const sum = (m: ReadonlyMap<string, Uint8Array> | undefined): number =>
      [...(m?.values() ?? [])].reduce((n, b) => n + b.length, 0);
    const cbxs = sum(out.shards);
    const cbxh = sum(out.hoverShards);
    console.log(
      `CBX_HOVER_RATIO loc=${loc} cbxsFiles=${out.shards.size} cbxhFiles=${out.hoverShards?.size} cbxsBytes=${cbxs} cbxhBytes=${cbxh} ratio=${cbxh / cbxs} coverage=${JSON.stringify(out.coverage.hover)}`,
    );
    expect(loc).toBeGreaterThanOrEqual(25_000);
    expect(out.coverage.hover?.shardsDropped).toBe(0);
    expect(out.hoverShards?.size).toBe(MODULES);
  }, 300_000);
});
