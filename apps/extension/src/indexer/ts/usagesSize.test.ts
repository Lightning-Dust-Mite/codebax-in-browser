// Deterministic synthetic ~25k LOC TypeScript snapshot (100 modules x 50 functions) that records the CBXR/CBXS byte ratio of ADR-0012
// section 6. It is a MEASUREMENT, not a size gate: the ratio is printed as `CBX_SIZE_RATIO` for the pull request, and the only
// assertions are structural. The shape (every function calls three functions of earlier modules) is invented, so the ratio is an
// indicator for this fixture, not a prediction for real repositories: NOT_VERIFIED on a real corpus.
import { describe, expect, it } from "vitest";
import { shardOf } from "../../../tests/support/shardQuery";
import { MODULES, synthetic } from "../../../tests/support/syntheticSnapshot";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { buildRefShards, DEFAULT_REF_CAPS } from "../usages";
import { indexSnapshot } from "./indexSnapshot";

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
