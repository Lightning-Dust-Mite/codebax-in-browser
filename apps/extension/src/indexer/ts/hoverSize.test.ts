// Deterministic synthetic ~25k LOC TypeScript snapshot (100 modules x 50 functions) recording the CBXH/CBXS byte ratio of ADR-0012
// section 6. A MEASUREMENT, not a size gate: the ratio is printed as `CBX_HOVER_RATIO` for the pull request and the assertions are
// structural. The shape is invented, so the ratio indicates this fixture only: NOT_VERIFIED on a real corpus.
import { describe, expect, it } from "vitest";
import { MODULES, synthetic } from "../../../tests/support/syntheticSnapshot";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { indexSnapshot } from "./indexSnapshot";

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
