// Deterministic synthetic ~25k LOC TypeScript snapshot (100 modules x 50 functions) that records the CBXR/CBXS byte ratio of ADR-0012
// section 6. It is a MEASUREMENT, not a size gate: the ratio is printed as `CBX_SIZE_RATIO` for the pull request, and the only
// assertions are structural. The shape (every function calls three functions of earlier modules) is invented, so the ratio is an
// indicator for this fixture, not a prediction for real repositories: NOT_VERIFIED on a real corpus.
import { describe, expect, it } from "vitest";
import { shardOf } from "../../../tests/support/shardQuery";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { buildRefShards, DEFAULT_REF_CAPS } from "../usages";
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
  it("records the CBXR/CBXS byte ratio", () => {
    const files = synthetic();
    const loc = Object.values(files).reduce((n, t) => n + t.split("\n").length - 1, 0);
    const out = indexSnapshot(snapshotOf(files), { libFiles: loadLibFiles(), inferredLib: ["lib.es5.d.ts"] });
    if (out.status !== "complete") throw new Error(out.status);
    const defs = new Map([...out.shards.keys()].map((k) => [k, shardOf(out.shards, k)]));
    const refs = buildRefShards(defs, DEFAULT_REF_CAPS);
    const again = buildRefShards(defs, DEFAULT_REF_CAPS);
    const sum = (m: ReadonlyMap<string, Uint8Array>): number => [...m.values()].reduce((n, b) => n + b.length, 0);
    const cbxs = sum(out.shards);
    const cbxr = sum(refs.shards);
    console.log(
      `CBX_SIZE_RATIO loc=${loc} cbxsFiles=${out.shards.size} cbxrFiles=${refs.shards.size} cbxsBytes=${cbxs} cbxrBytes=${cbxr} ratio=${cbxr / cbxs}`,
    );
    expect(loc).toBeGreaterThanOrEqual(25_000);
    expect(refs.partialSymbols).toBe(0);
    expect(refs.shards.size).toBe(MODULES);
    expect([...refs.shards].map(([k, v]) => [k, Buffer.from(v).toString("hex")])).toEqual(
      [...again.shards].map(([k, v]) => [k, Buffer.from(v).toString("hex")]),
    );
  }, 300_000);
});
