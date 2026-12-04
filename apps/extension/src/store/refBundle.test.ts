import { describe, expect, it } from "vitest";
import { coverageOf, refShardOf, verdictWithRefs } from "../../tests/support/refFixtures";
import { isSafePath } from "../analyzer/protocol";
import {
  buildSnapshotShards,
  decodeCoverage,
  encodeCoverage,
  MAX_COVERAGE_BYTES,
  REF_COVERAGE_NAME,
  refShardName,
} from "./refBundle";

const names = (m: ReadonlyMap<string, Uint8Array>): string[] => [...m.keys()].sort();
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

describe("names", () => {
  it("cannot collide with a CBXS name: a shard name starting with / is never a safe path", () => {
    // Mutation: letting isSafePath accept a leading "/" makes a CBXS path able to shadow `/r/..` or `/c/refs`.
    expect(refShardName("src/a.ts")).toBe("/r/src/a.ts");
    expect(isSafePath(refShardName("src/a.ts"))).toBe(false);
    expect(isSafePath(REF_COVERAGE_NAME)).toBe(false);
  });
});

describe("coverage record", () => {
  it("round-trips with and without omitted, and its bytes do not depend on key order", () => {
    // Mutation: dropping `omitted` in encodeCoverage turns the second expectation red.
    expect(decodeCoverage(encodeCoverage(coverageOf({ abstained: 3, multi: 2 })))).toEqual(
      coverageOf({ abstained: 3, multi: 2 }),
    );
    const omitted = coverageOf({
      shardsComplete: 0,
      symbols: 0,
      omitted: "derivation-failed",
    });
    expect(decodeCoverage(encodeCoverage(omitted))).toEqual(omitted);
    const { multi, abstained, ...rest } = coverageOf();
    const reordered = { multi, abstained, ...rest };
    expect(encodeCoverage(reordered)).toEqual(encodeCoverage(coverageOf()));
  });

  const good = JSON.parse(new TextDecoder().decode(encodeCoverage(coverageOf()))) as Record<string, unknown>;
  it.each<[string, Uint8Array]>([
    ["oversize before parsing", new Uint8Array(MAX_COVERAGE_BYTES + 1).fill(32)],
    ["not UTF-8", Uint8Array.of(0xff, 0xfe, 0x7b)],
    ["not JSON", bytes("{")],
    ["an array", bytes("[]")],
    ["a missing counter", bytes(JSON.stringify({ ...good, multi: undefined }))],
    ["an unknown key (free text cannot ride in the record)", bytes(JSON.stringify({ ...good, line: "const x = 1" }))],
    ["a negative counter", bytes(JSON.stringify({ ...good, abstained: -1 }))],
    ["a fractional counter", bytes(JSON.stringify({ ...good, symbols: 1.5 }))],
    ["a string counter", bytes(JSON.stringify({ ...good, symbols: "1" }))],
    ["an unknown omitted reason", bytes(JSON.stringify({ ...good, omitted: "because" }))],
    [
      "inconsistent counters (partial shard without partial symbol)",
      bytes(JSON.stringify({ ...good, shardsPartial: 1 })),
    ],
  ])("refuses %s", (_name, b) => {
    // Mutation: reading the record with a bare JSON.parse cast instead of the wire validator turns every case red.
    expect(decodeCoverage(b)).toBeNull();
  });
});

describe("buildSnapshotShards", () => {
  it("publishes only CBXS when the producer made no refs", () => {
    const built = buildSnapshotShards({ shards: verdictWithRefs().shards });
    expect(built.refs).toBe("none");
    expect(names(built.shards)).toEqual(["a.ts", "b.ts"]);
  });

  it("puts CBXS, one /r/ per refs entry and the coverage record into ONE map, byte for byte", () => {
    // Mutation: building two maps (one per kind) lets a caller put them in two transactions; here one map is the contract.
    const v = verdictWithRefs();
    const built = buildSnapshotShards(v);
    expect(built.refs).toBe("stored");
    expect(names(built.shards)).toEqual(["/c/refs", "/r/a.ts", "a.ts", "b.ts"]);
    expect(built.shards.get("/r/a.ts")).toEqual(v.refs?.[0]?.bytes);
    expect(decodeCoverage(built.shards.get(REF_COVERAGE_NAME) as Uint8Array)).toEqual(coverageOf());
  });

  it("never produces a hover name", () => {
    expect(names(buildSnapshotShards(verdictWithRefs()).shards).some((n) => n.startsWith("/h/"))).toBe(false);
  });

  it("an empty refs set with zero counters is stored as a coverage record alone", () => {
    const zero = coverageOf({ shardsComplete: 0, symbols: 0 });
    const built = buildSnapshotShards(verdictWithRefs({ refs: [], refCoverage: zero }));
    expect(built.refs).toBe("stored");
    expect(names(built.shards)).toEqual(["/c/refs", "a.ts", "b.ts"]);
  });

  it("keeps the producer's omitted reason but normalises the counters to zero", () => {
    // Mutation: storing the producer's record as is lets a size-dependent counter reach the consumer (ADR-0012 section 5a).
    const noisy = coverageOf({ abstained: 5, multi: 2, shardsOmittedCap: 3, omitted: "derivation-failed" });
    const { refs: _unused, ...rest } = verdictWithRefs();
    const built = buildSnapshotShards({ ...rest, refCoverage: noisy });
    expect(built.refs).toBe("omitted");
    expect(decodeCoverage(built.shards.get(REF_COVERAGE_NAME) as Uint8Array)).toEqual(
      coverageOf({ shardsComplete: 0, symbols: 0, omitted: "derivation-failed" }),
    );
  });

  it("the withheld map is CBXS plus an over-budget record with all-zero counters, and no CBXR", () => {
    // Mutation: copying the real counters into the withheld record makes a size-dependent number reach the wire/consumer.
    const { withheld } = buildSnapshotShards(verdictWithRefs());
    expect(names(withheld)).toEqual(["/c/refs", "a.ts", "b.ts"]);
    expect(decodeCoverage(withheld.get(REF_COVERAGE_NAME) as Uint8Array)).toEqual(
      coverageOf({ shardsComplete: 0, symbols: 0, omitted: "over-budget" }),
    );
  });

  const refA = (users: string[] = ["b.ts"], partial = false) => ({
    path: "a.ts",
    bytes: refShardOf("a.ts", users, partial),
  });
  type Case = [string, Parameters<typeof verdictWithRefs>[0]];
  const cases: Case[] = [
    ["refs without a coverage record", { refCoverage: undefined }],
    ["a coverage record with counters but no refs and no omitted", { refs: undefined }],
    ["a refused CBXR (bad magic)", { refs: [{ path: "a.ts", bytes: Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0) }] }],
    ["a CBXR stored under another declaring path", { refs: [{ path: "b.ts", bytes: refShardOf("a.ts", ["b.ts"]) }] }],
    ["a CBXR for a file without a CBXS", { refs: [{ path: "c.ts", bytes: refShardOf("c.ts", ["b.ts"]) }] }],
    [
      "a duplicated declaring path",
      { refs: [refA(), refA()], refCoverage: coverageOf({ shardsComplete: 2, symbols: 2 }) },
    ],
    ["a shard count that disagrees", { refCoverage: coverageOf({ shardsComplete: 2, symbols: 2 }) }],
    ["a symbol count that disagrees", { refCoverage: coverageOf({ symbols: 2 }) }],
    ["a partial symbol the coverage does not count", { refs: [refA(["b.ts"], true)] }],
    ["an omitted record beside delivered refs", { refCoverage: coverageOf({ omitted: "over-budget" }) }],
    ["a coverage record with free text", { refCoverage: { ...coverageOf(), line: "const secret = 1" } as never }],
  ];
  it.each(cases)("publishes CBXS only for %s", (_name, over) => {
    // Mutation per case: dropping the matching check in `consistent` / `buildSnapshotShards` publishes the refs and turns it red.
    const built = buildSnapshotShards(verdictWithRefs(over));
    expect(built.refs).toBe("invalid");
    expect(names(built.shards)).toEqual(["a.ts", "b.ts"]);
  });

  it("a consistent partial shard is accepted when the coverage counts it", () => {
    const v = verdictWithRefs({
      refs: [refA(["b.ts"], true)],
      refCoverage: coverageOf({ shardsComplete: 0, shardsPartial: 1, symbolsPartial: 1 }),
    });
    expect(buildSnapshotShards(v).refs).toBe("stored");
  });
});
