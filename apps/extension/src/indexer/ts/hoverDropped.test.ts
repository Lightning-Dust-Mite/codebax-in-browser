import { describe, expect, it, vi } from "vitest";
import { loadLibFiles, snapshotOf } from "../../../tests/support/tsLibs";
import { indexSnapshot } from "./indexSnapshot";

const fail = vi.hoisted(() => ({ on: false }));
vi.mock("../../hoverShard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../hoverShard")>();
  return {
    ...actual,
    encodeHoverShard: (...a: Parameters<typeof actual.encodeHoverShard>) => {
      if (fail.on) throw new RangeError("shard too large");
      return actual.encodeHoverShard(...a);
    },
  };
});

describe("a hover shard the codec refuses", () => {
  const files = { "a.ts": "export function f(): void {}\nf();", "b.ts": 'import { f } from "./a";\nf();' };
  const run = () =>
    indexSnapshot(snapshotOf(files), { libFiles: loadLibFiles(), inferredLib: ["lib.es5.d.ts"], hover: true });

  it("leaves the snapshot complete, keeps CBXS, drops only the hover and counts it", () => {
    fail.on = true;
    try {
      const out = run();
      if (out.status !== "complete") throw new Error(out.status);
      expect(out.shards.size).toBe(2);
      expect(out.hoverShards?.size).toBe(0);
      expect(out.coverage.hover).toMatchObject({ entries: 0, shards: 0, shardsDropped: 2 });
    } finally {
      fail.on = false;
    }
  });

  it("writes the hover shards when the codec accepts them", () => {
    const out = run();
    if (out.status !== "complete") throw new Error(out.status);
    expect(out.hoverShards?.size).toBe(2);
    expect(out.coverage.hover?.shardsDropped).toBe(0);
  });
});
