import { describe, expect, it } from "vitest";
import { groupFromDefs, groupFromRefs } from "../../tests/support/refQuery";
import { type DefShard, decodeShard, encodeShard, FLAG_ABSTAIN, FLAG_EXTERNAL } from "../defShard";
import { decodeRefShard, MAX_REF_PATHS, MAX_REF_SHARD_BYTES, type RefShard, SYM_PARTIAL, usagesOf } from "../refShard";
import { buildRefShards, DEFAULT_REF_CAPS } from "./usages";

type Ref = readonly [file: string, line: number, start: number] | "ext" | "abs";
type Occ = readonly [line: number, start: number, end: number, to: Ref];

/** A hand-made definition shard for `file`; occurrences must already be in (line, start) order. */
function def(file: string, occs: readonly Occ[]): DefShard {
  const paths = [file];
  const occ: number[] = [];
  const targets: number[] = [];
  const flags: number[] = [];
  for (const [line, start, end, to] of occs) {
    occ.push(line, start, end);
    if (to === "ext" || to === "abs") {
      targets.push(0, 0, 0);
      flags.push(to === "ext" ? FLAG_EXTERNAL : FLAG_ABSTAIN);
      continue;
    }
    let i = paths.indexOf(to[0]);
    if (i < 0) {
      i = paths.length;
      paths.push(to[0]);
    }
    targets.push(i, to[1], to[2]);
    flags.push(0);
  }
  const shard = {
    paths,
    occ: Uint32Array.from(occ),
    targets: Uint32Array.from(targets),
    flags: Uint8Array.from(flags),
  };
  const round = decodeShard(encodeShard(shard), file); // every fixture is a shard the real codec accepts
  if (!round.ok) throw new Error(round.reason);
  return round.shard;
}

const snap = (...shards: DefShard[]): Map<string, DefShard> => new Map(shards.map((s) => [s.paths[0] as string, s]));

function refOf(shards: ReadonlyMap<string, Uint8Array>, file: string): RefShard {
  const bytes = shards.get(file);
  if (bytes === undefined) throw new Error(`no CBXR for ${file}`);
  const d = decodeRefShard(bytes, file);
  if (!d.ok) throw new Error(d.reason);
  return d.shard;
}

/** Rows of the symbol declared at (line, start), as `path:line:start-end`; null when no such symbol. */
function usages(shard: RefShard, line: number, start: number): { rows: string[]; partial: boolean } | null {
  const u = usagesOf(shard, line, start);
  if (u === null) return null;
  const rows: string[] = [];
  for (let k = 0; k < u.rows.length; k += 4)
    rows.push(`${shard.paths[u.rows[k] as number]}:${u.rows[k + 1]}:${u.rows[k + 2]}-${u.rows[k + 3]}`);
  return { rows, partial: u.partial };
}

describe("buildRefShards inversion", () => {
  it("builds one CBXR per declaring file and lists the usages of every file, own file included", () => {
    const defs = snap(
      def("a.ts", [
        [1, 9, 10, ["a.ts", 1, 9]],
        [3, 0, 1, ["a.ts", 1, 9]],
      ]),
      def("b.ts", [
        [2, 0, 1, ["a.ts", 1, 9]],
        [5, 3, 4, ["a.ts", 1, 9]],
      ]),
      def("c.ts", [[4, 7, 8, ["a.ts", 1, 9]]]),
    );
    const out = buildRefShards(defs, DEFAULT_REF_CAPS);
    expect([...out.shards.keys()]).toEqual(["a.ts"]);
    expect(out.partialSymbols).toBe(0);
    const a = refOf(out.shards, "a.ts");
    expect(a.paths).toEqual(["a.ts", "b.ts", "c.ts"]);
    expect(usages(a, 1, 9)).toEqual({
      rows: ["a.ts:3:0-1", "b.ts:2:0-1", "b.ts:5:3-4", "c.ts:4:7-8"],
      partial: false,
    });
  });

  it("keeps same-named symbols apart by declaration position", () => {
    const defs = snap(
      def("a.ts", [
        [1, 6, 7, ["a.ts", 1, 6]],
        [2, 4, 5, ["a.ts", 2, 4]],
        [3, 2, 3, ["a.ts", 2, 4]],
        [5, 0, 1, ["a.ts", 1, 6]],
      ]),
    );
    const a = refOf(buildRefShards(defs, DEFAULT_REF_CAPS).shards, "a.ts");
    expect(usages(a, 1, 6)?.rows).toEqual(["a.ts:5:0-1"]);
    expect(usages(a, 2, 4)?.rows).toEqual(["a.ts:3:2-3"]);
  });

  it("excludes the declaration occurrence but keeps the other overload declaration sites as rows", () => {
    const defs = snap(
      def("a.ts", [
        [1, 9, 12, ["a.ts", 1, 9]],
        [2, 9, 12, ["a.ts", 1, 9]],
        [3, 9, 12, ["a.ts", 1, 9]],
      ]),
      def("b.ts", [[1, 0, 3, ["a.ts", 1, 9]]]),
    );
    const a = refOf(buildRefShards(defs, DEFAULT_REF_CAPS).shards, "a.ts");
    expect(usages(a, 1, 9)?.rows).toEqual(["a.ts:2:9-12", "a.ts:3:9-12", "b.ts:1:0-3"]);
  });

  it("keeps a declaration with no usages as a symbol with zero rows and no partial flag", () => {
    const a = refOf(buildRefShards(snap(def("a.ts", [[1, 0, 1, ["a.ts", 1, 0]]])), DEFAULT_REF_CAPS).shards, "a.ts");
    expect(usages(a, 1, 0)).toEqual({ rows: [], partial: false });
    expect(usages(a, 9, 9)).toBeNull();
  });

  it("produces nothing for external and abstained occurrences", () => {
    const defs = snap(
      def("a.ts", [
        [1, 0, 3, "ext"],
        [2, 0, 3, "abs"],
      ]),
    );
    expect(buildRefShards(defs, DEFAULT_REF_CAPS)).toEqual({
      shards: new Map(),
      partialSymbols: 0,
      coverage: {
        shardsComplete: 0,
        shardsPartial: 0,
        shardsOmittedCap: 0,
        shardsOmittedCodec: 0,
        symbols: 0,
        symbolsPartial: 0,
        abstained: 1,
      },
    });
  });

  it("orders referencing paths by UTF-16 code unit, not by UTF-8 byte", () => {
    const astral = "\u{10000}.ts"; // surrogate pair D800 DC00: sorts BEFORE U+E000 by code unit, after it by UTF-8 byte
    const bmp = ".ts";
    const defs = snap(
      def("a.ts", [[1, 0, 1, ["a.ts", 1, 0]]]),
      def(bmp, [[1, 0, 1, ["a.ts", 1, 0]]]),
      def(astral, [[1, 0, 1, ["a.ts", 1, 0]]]),
    );
    const a = refOf(buildRefShards(defs, DEFAULT_REF_CAPS).shards, "a.ts");
    expect(usages(a, 1, 0)?.rows).toEqual([`${astral}:1:0-1`, `${bmp}:1:0-1`]);
  });

  it("is independent of the input order of files", () => {
    const shards = [
      def("a.ts", [
        [1, 9, 10, ["a.ts", 1, 9]],
        [4, 0, 1, ["b.ts", 2, 2]],
      ]),
      def("b.ts", [
        [1, 0, 1, ["a.ts", 1, 9]],
        [2, 2, 3, ["b.ts", 2, 2]],
        [3, 0, 1, ["a.ts", 1, 9]],
      ]),
      def("c.ts", [
        [1, 0, 1, ["a.ts", 1, 9]],
        [2, 0, 1, ["b.ts", 2, 2]],
      ]),
      def("d.ts", [[1, 0, 1, ["c.ts", 7, 7]]]),
    ];
    const hex = (m: Map<string, Uint8Array>): [string, string][] =>
      [...m].map(([k, v]) => [k, Buffer.from(v).toString("hex")]);
    const baseline = hex(buildRefShards(snap(...shards), DEFAULT_REF_CAPS).shards);
    expect(baseline.map(([k]) => k)).toEqual(["a.ts", "b.ts", "c.ts"]);
    let seed = 12345;
    for (let round = 0; round < 20; round++) {
      const order = [...shards];
      for (let i = order.length - 1; i > 0; i--) {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
        const j = seed % (i + 1);
        [order[i], order[j]] = [order[j] as DefShard, order[i] as DefShard];
      }
      expect(hex(buildRefShards(snap(...order), DEFAULT_REF_CAPS).shards)).toEqual(baseline);
    }
  });

  it("keeps the current-file group derived from CBXS equal to the CBXR rows for that file", () => {
    const defs = snap(
      def("a.ts", [
        [1, 9, 12, ["a.ts", 1, 9]],
        [2, 9, 12, ["a.ts", 1, 9]],
        [4, 0, 1, "ext"],
        [5, 0, 1, ["b.ts", 3, 4]],
      ]),
      def("b.ts", [
        [1, 0, 3, ["a.ts", 1, 9]],
        [2, 0, 3, "abs"],
        [3, 4, 5, ["b.ts", 3, 4]],
        [6, 0, 1, ["b.ts", 3, 4]],
      ]),
    );
    const { shards } = buildRefShards(defs, DEFAULT_REF_CAPS);
    for (const [file, shard] of defs) expect(groupFromRefs(shards, file)).toEqual(groupFromDefs(shard));
  });
});

describe("buildRefShards caps", () => {
  /** a.ts declares symbol 1:0; b.ts uses it `n` times. */
  const manyUses = (n: number): DefShard =>
    def(
      "b.ts",
      Array.from({ length: n }, (_, i): Occ => [i + 1, 0, 1, ["a.ts", 1, 0]]),
    );
  const decl = (): DefShard => def("a.ts", [[1, 0, 1, ["a.ts", 1, 0]]]);

  it("drops the rows of referencing paths past the path cap, flags the symbol and still builds the snapshot", () => {
    const defs = snap(
      decl(),
      def("b.ts", [[1, 0, 1, ["a.ts", 1, 0]]]),
      def("c.ts", [[1, 0, 1, ["a.ts", 1, 0]]]),
      def("d.ts", [[1, 0, 1, ["a.ts", 1, 0]]]),
      def("x.ts", [[1, 0, 1, ["y.ts", 1, 0]]]),
    );
    const out = buildRefShards(defs, { ...DEFAULT_REF_CAPS, maxPaths: 3 });
    const a = refOf(out.shards, "a.ts");
    expect(a.paths).toEqual(["a.ts", "b.ts", "c.ts"]);
    expect(usages(a, 1, 0)).toEqual({ rows: ["b.ts:1:0-1", "c.ts:1:0-1"], partial: true });
    expect(a.symFlags[0]).toBe(SYM_PARTIAL);
    expect(out.partialSymbols).toBe(1);
    expect(refOf(out.shards, "y.ts").paths).toEqual(["y.ts", "x.ts"]); // an unaffected file is still produced
  });

  it("drops rows from the symbol with the most rows when the shard would exceed the size cap", () => {
    // paths "a.ts\nb.ts" = 9 bytes; 22 + 9 + 2 symbols x 13 = 57; cap 137 leaves room for exactly 5 rows of 16 bytes.
    const big = def("b.ts", [
      ...Array.from({ length: 6 }, (_, i): Occ => [i + 1, 0, 1, ["a.ts", 1, 0]]),
      [7, 0, 1, ["a.ts", 2, 0]],
      [8, 0, 1, ["a.ts", 2, 0]],
    ]);
    const defs = snap(
      def("a.ts", [
        [1, 0, 1, ["a.ts", 1, 0]],
        [2, 0, 1, ["a.ts", 2, 0]],
      ]),
      big,
    );
    const out = buildRefShards(defs, { ...DEFAULT_REF_CAPS, maxShardBytes: 137 });
    const bytes = out.shards.get("a.ts") as Uint8Array;
    expect(bytes.length).toBeLessThanOrEqual(137);
    const a = refOf(out.shards, "a.ts");
    expect(usages(a, 1, 0)).toEqual({ rows: ["b.ts:1:0-1", "b.ts:2:0-1", "b.ts:3:0-1"], partial: true });
    expect(usages(a, 2, 0)).toEqual({ rows: ["b.ts:7:0-1", "b.ts:8:0-1"], partial: false });
    expect(out.partialSymbols).toBe(1);
  });

  it("leaves a shard untouched when it fits exactly in the cap", () => {
    const defs = snap(decl(), manyUses(4));
    const size = 22 + 9 + 13 + 4 * 16;
    const out = buildRefShards(defs, { ...DEFAULT_REF_CAPS, maxShardBytes: size });
    expect(out.shards.get("a.ts")?.length).toBe(size);
    expect(out.partialSymbols).toBe(0);
  });

  it("omits a shard that cannot fit even without rows, counts its symbols as partial, and keeps the others", () => {
    const defs = snap(decl(), manyUses(2), def("q.ts", [[1, 0, 1, ["q.ts", 1, 0]]]));
    const out = buildRefShards(defs, { ...DEFAULT_REF_CAPS, maxShardBytes: 40 });
    expect(out.shards.has("a.ts")).toBe(false);
    expect(out.partialSymbols).toBe(1);
    expect([...out.shards.keys()]).toEqual(["q.ts"]); // 22 + 4 + 13 = 39 <= 40 fits
  });

  it("trims equal-sized symbols from the earliest position first, whatever order they were first seen in", () => {
    // b.ts is listed first and references symbol 2:0 before symbol 1:0, so first-seen order is the reverse of position order.
    const defs = snap(
      def("b.ts", [
        ...Array.from({ length: 3 }, (_, i): Occ => [i + 1, 0, 1, ["a.ts", 2, 0]]),
        ...Array.from({ length: 3 }, (_, i): Occ => [i + 4, 0, 1, ["a.ts", 1, 0]]),
      ]),
      def("a.ts", [
        [1, 0, 1, ["a.ts", 1, 0]],
        [2, 0, 1, ["a.ts", 2, 0]],
      ]),
    );
    // 22 + 9 + 2 x 13 = 57; cap 121 leaves room for 4 of the 6 rows: the earlier symbol (1:0) loses 2, the other none.
    const a = refOf(buildRefShards(defs, { ...DEFAULT_REF_CAPS, maxShardBytes: 121 }).shards, "a.ts");
    expect(usages(a, 1, 0)).toEqual({ rows: ["b.ts:4:0-1"], partial: true });
    expect(usages(a, 2, 0)).toEqual({ rows: ["b.ts:1:0-1", "b.ts:2:0-1", "b.ts:3:0-1"], partial: false });
  });

  it("keeps the declaring file's own rows when the path cap drops every other path", () => {
    const defs = snap(
      def("a.ts", [
        [1, 0, 1, ["a.ts", 1, 0]],
        [3, 0, 1, ["a.ts", 1, 0]],
      ]),
      def("b.ts", [[1, 0, 1, ["a.ts", 1, 0]]]),
    );
    const a = refOf(buildRefShards(defs, { ...DEFAULT_REF_CAPS, maxPaths: 1 }).shards, "a.ts");
    expect(a.paths).toEqual(["a.ts"]);
    expect(usages(a, 1, 0)).toEqual({ rows: ["a.ts:3:0-1"], partial: true });
  });

  it("sorts symbols by declaration position, not by the order they are first seen", () => {
    // b.ts is listed first and references 9:0 before 2:0, so the symbols are created in the order 9:0, 2:0. Without the sort the
    // codec refuses the shard (bad-order) and refOf throws.
    const defs = snap(
      def("b.ts", [
        [1, 0, 1, ["a.ts", 9, 0]],
        [2, 0, 1, ["a.ts", 2, 0]],
      ]),
      def("a.ts", [
        [2, 0, 1, ["a.ts", 2, 0]],
        [9, 0, 1, ["a.ts", 9, 0]],
      ]),
    );
    const a = refOf(buildRefShards(defs, DEFAULT_REF_CAPS).shards, "a.ts");
    expect([...a.syms]).toEqual([2, 0, 1, 9, 0, 1]);
  });

  it("uses the codec bounds as defaults", () => {
    expect(DEFAULT_REF_CAPS).toEqual({ maxShardBytes: MAX_REF_SHARD_BYTES, maxPaths: MAX_REF_PATHS });
  });
});

describe("buildRefShards coverage (ADR-0012 section 5a)", () => {
  const zero = {
    shardsComplete: 0,
    shardsPartial: 0,
    shardsOmittedCap: 0,
    shardsOmittedCodec: 0,
    symbols: 0,
    symbolsPartial: 0,
    abstained: 0,
  };
  const decl = (): DefShard => def("a.ts", [[1, 0, 1, ["a.ts", 1, 0]]]);
  const uses = (file: string, n = 1): DefShard =>
    def(
      file,
      Array.from({ length: n }, (_, i): Occ => [i + 1, 0, 1, ["a.ts", 1, 0]]),
    );

  it("counts a symbol with no usages as an emitted complete symbol, not as an omission", () => {
    const out = buildRefShards(snap(decl()), DEFAULT_REF_CAPS);
    expect(out.coverage).toEqual({ ...zero, shardsComplete: 1, symbols: 1 });
  });

  it("has no shard counters when nothing is answered; abstained occurrences are counted, external ones are not", () => {
    const defs = snap(
      def("a.ts", [
        [1, 0, 1, "abs"],
        [2, 0, 1, "ext"],
      ]),
    );
    const out = buildRefShards(defs, DEFAULT_REF_CAPS);
    expect(out.shards.size).toBe(0);
    expect(out.coverage).toEqual({ ...zero, abstained: 1 });
    expect(buildRefShards(new Map(), DEFAULT_REF_CAPS).coverage).toEqual(zero);
  });

  it("changes only the abstained count when abstained occurrences are added (they mark no symbol partial)", () => {
    const plain = buildRefShards(snap(decl(), uses("b.ts")), DEFAULT_REF_CAPS);
    const withAbstain = buildRefShards(
      snap(
        decl(),
        def("b.ts", [
          [1, 0, 1, ["a.ts", 1, 0]],
          [2, 0, 1, "abs"],
        ]),
      ),
      DEFAULT_REF_CAPS,
    );
    expect(plain.coverage.abstained).toBe(0);
    expect(withAbstain.coverage).toEqual({ ...plain.coverage, abstained: 1 });
  });

  it("counts a shard whose referencing paths hit the path cap as partial, with the symbol that lost rows", () => {
    const defs = snap(decl(), uses("b.ts"), uses("c.ts"), uses("d.ts"));
    const out = buildRefShards(defs, { ...DEFAULT_REF_CAPS, maxPaths: 3 });
    expect(out.coverage).toEqual({ ...zero, shardsPartial: 1, symbols: 1, symbolsPartial: 1 });
  });

  it("counts a shard whose rows were dropped for size as partial, and one that fits exactly as complete", () => {
    const defs = snap(decl(), uses("b.ts", 4));
    const fit = 22 + 9 + 13 + 4 * 16;
    expect(buildRefShards(defs, { ...DEFAULT_REF_CAPS, maxShardBytes: fit }).coverage).toEqual({
      ...zero,
      shardsComplete: 1,
      symbols: 1,
    });
    expect(buildRefShards(defs, { ...DEFAULT_REF_CAPS, maxShardBytes: fit - 1 }).coverage).toEqual({
      ...zero,
      shardsPartial: 1,
      symbols: 1,
      symbolsPartial: 1,
    });
  });

  it("separates partial symbols from complete ones inside the same partial shard", () => {
    const big = def("b.ts", [
      ...Array.from({ length: 6 }, (_, i): Occ => [i + 1, 0, 1, ["a.ts", 1, 0]]),
      [7, 0, 1, ["a.ts", 2, 0]],
    ]);
    const a = def("a.ts", [
      [1, 0, 1, ["a.ts", 1, 0]],
      [2, 0, 1, ["a.ts", 2, 0]],
    ]);
    const out = buildRefShards(snap(a, big), { ...DEFAULT_REF_CAPS, maxShardBytes: 137 });
    expect(out.coverage).toEqual({ ...zero, shardsPartial: 1, symbols: 2, symbolsPartial: 1 });
    expect(out.partialSymbols).toBe(1);
  });

  it("counts a shard that cannot fit even without rows as omitted for size, and keeps the others counted", () => {
    const defs = snap(decl(), uses("b.ts", 2), def("q.ts", [[1, 0, 1, ["q.ts", 1, 0]]]));
    const out = buildRefShards(defs, { ...DEFAULT_REF_CAPS, maxShardBytes: 40 });
    expect(out.coverage).toEqual({ ...zero, shardsComplete: 1, shardsOmittedCap: 1, symbols: 1 });
    expect(out.partialSymbols).toBe(1);
  });

  it("counts a shard the codec refuses as a codec omission, apart from the size omission, and still builds the rest", () => {
    // Hand-made (no CBXS round trip): a declaring path with a backslash is something encodeRefShard refuses.
    const hostile: DefShard = {
      paths: ["bad\\x.ts"],
      occ: Uint32Array.from([1, 0, 1]),
      targets: Uint32Array.from([0, 1, 0]),
      flags: Uint8Array.from([0]),
    };
    const out = buildRefShards(snap(hostile, decl()), DEFAULT_REF_CAPS);
    expect([...out.shards.keys()]).toEqual(["a.ts"]);
    expect(out.coverage).toEqual({ ...zero, shardsComplete: 1, shardsOmittedCodec: 1, symbols: 1 });
    expect(out.partialSymbols).toBe(1);
  });

  it("accounts for every declaring file exactly once: emitted shards equal complete plus partial", () => {
    const defs = snap(
      decl(),
      uses("b.ts", 3),
      def("q.ts", [[1, 0, 1, ["q.ts", 1, 0]]]),
      def("r.ts", [[1, 0, 1, ["r.ts", 1, 0]]]),
    );
    for (const maxShardBytes of [10_000, 62, 61, 40, 10]) {
      const out = buildRefShards(defs, { ...DEFAULT_REF_CAPS, maxShardBytes });
      const c = out.coverage;
      expect(c.shardsComplete + c.shardsPartial).toBe(out.shards.size);
      expect(c.shardsComplete + c.shardsPartial + c.shardsOmittedCap + c.shardsOmittedCodec).toBe(3);
    }
  });
});
