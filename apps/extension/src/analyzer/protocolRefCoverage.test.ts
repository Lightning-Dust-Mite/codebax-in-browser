// The optional `refCoverage` record of a complete verdict (ADR-0012 section 5a). Mutation style: each negative changes ONE thing of an
// accepted verdict, and positive controls prove the base verdicts are what is accepted.
import { describe, expect, it } from "vitest";
import { CHANNEL, LIMITS, PROTOCOL_VERSION, parseOffscreenToSw } from "./protocol";

const ID = "req-0001-abcdef";
const entry = (path: string): { path: string; bytes: Uint8Array } => ({ path, bytes: new Uint8Array(3) });
const counts = {
  shardsComplete: 1,
  shardsPartial: 0,
  shardsOmittedCap: 0,
  shardsOmittedCodec: 0,
  symbols: 1,
  symbolsPartial: 0,
  abstained: 0,
  multi: 0,
};
const verdict = (extra: Record<string, unknown>): Record<string, unknown> => ({
  status: "complete",
  shards: [entry("a.py")],
  coverage: { indexed: 1, skipped: 0 },
  ...extra,
});
const parse = (v: Record<string, unknown>) =>
  parseOffscreenToSw({ channel: CHANNEL, v: PROTOCOL_VERSION, type: "result", id: ID, verdict: v });
const withCounts = (patch: Record<string, unknown>) =>
  verdict({ refs: [entry("a.py")], refCoverage: { ...counts, ...patch } });

describe("refCoverage: accepted shapes", () => {
  it("accepts refs with matching counters and returns the record unchanged", () => {
    const r = parse(verdict({ refs: [entry("a.py")], refCoverage: counts }));
    expect(
      r.ok && r.value.type === "result" && "refCoverage" in r.value.verdict && r.value.verdict.refCoverage,
    ).toEqual(counts);
  });
  it("accepts an empty delivered set with all-zero counters", () => {
    const zero = { ...counts, shardsComplete: 0, symbols: 0 };
    expect(parse(verdict({ refs: [], refCoverage: zero })).ok).toBe(true);
  });
  it("accepts partial shards, omitted shards and partial symbols that agree with each other", () => {
    const c = {
      ...counts,
      shardsComplete: 0,
      shardsPartial: 1,
      shardsOmittedCap: 2,
      shardsOmittedCodec: 1,
      symbols: 4,
      symbolsPartial: 3,
    };
    expect(parse(verdict({ refs: [entry("a.py")], refCoverage: c })).ok).toBe(true);
  });
  it.each(["derivation-failed", "over-budget"] as const)("accepts a withheld set that names why: %s", (omitted) => {
    expect(parse(verdict({ refCoverage: { ...counts, omitted } })).ok).toBe(true);
  });
  it("accepts a positive abstained count (a complete verdict with abstentions)", () => {
    expect(parse(withCounts({ abstained: 5 })).ok).toBe(true);
    expect(parse(withCounts({ abstained: 2 ** 31 - 1 })).ok).toBe(true);
  });
  it("accepts a positive multi count", () => {
    expect(parse(withCounts({ multi: 4 })).ok).toBe(true);
  });
  it("still accepts refs without refCoverage (older producer) and neither key", () => {
    expect(parse(verdict({ refs: [entry("a.py")] })).ok).toBe(true);
    expect(parse(verdict({})).ok).toBe(true);
  });
});

describe("refCoverage: rejected shapes", () => {
  it("rejects an unknown key, a missing key and a prototype-polluting key", () => {
    expect(parse(withCounts({ extra: 1 })).ok).toBe(false);
    const { symbols: _s, ...missing } = counts;
    expect(parse(verdict({ refs: [entry("a.py")], refCoverage: missing })).ok).toBe(false);
    const polluted = JSON.parse(
      `{"shardsComplete":1,"shardsPartial":0,"shardsOmittedCap":0,"shardsOmittedCodec":0,"symbols":1,"__proto__":{"x":1}}`,
    );
    expect(parse(verdict({ refs: [entry("a.py")], refCoverage: polluted })).ok).toBe(false);
  });
  it.each([
    "shardsComplete",
    "shardsPartial",
    "shardsOmittedCap",
    "shardsOmittedCodec",
    "symbols",
    "symbolsPartial",
    "abstained",
    "multi",
  ])("rejects a bad %s: negative, fractional, string, NaN, over the cap", (k) => {
    for (const bad of [-1, 1.5, "1", Number.NaN, 2 ** 31 + 1, null])
      expect(parse(verdict({ refs: [entry("a.py")], refCoverage: { ...counts, [k]: bad } })).ok).toBe(false);
  });
  it("rejects shard counters that together exceed the file cap", () => {
    expect(parse(withCounts({ shardsOmittedCap: LIMITS.maxFiles })).ok).toBe(false);
    expect(
      parse(verdict({ refCoverage: { ...counts, shardsOmittedCap: LIMITS.maxFiles, omitted: "over-budget" } })).ok,
    ).toBe(false);
  });
  it("rejects an unknown, empty, wrongly typed or undefined omitted value", () => {
    for (const omitted of ["nope", "", 1, null, undefined, "over-budget "])
      expect(parse(verdict({ refCoverage: { ...counts, omitted } })).ok).toBe(false);
  });
  it("rejects inconsistent counters", () => {
    expect(parse(withCounts({ symbolsPartial: 2 })).ok).toBe(false); // more partial symbols than symbols
    expect(parse(withCounts({ shardsPartial: 1 })).ok).toBe(false); // a partial shard with no partial symbol
    expect(parse(withCounts({ symbolsPartial: 1 })).ok).toBe(false); // a partial symbol with no partial shard
    expect(parse(withCounts({ symbols: 0 })).ok).toBe(false); // an emitted shard with no symbol
  });
  it("rejects refs whose length disagrees with the counters, in either direction", () => {
    expect(parse(verdict({ refs: [entry("a.py"), entry("b.py")], refCoverage: counts })).ok).toBe(false);
    expect(parse(verdict({ refs: [], refCoverage: counts })).ok).toBe(false);
  });
  it("rejects coverage that claims delivery while refs is absent", () => {
    expect(parse(verdict({ refCoverage: counts })).ok).toBe(false);
  });
  it("rejects coverage that names an omission while refs is present", () => {
    expect(parse(verdict({ refs: [entry("a.py")], refCoverage: { ...counts, omitted: "over-budget" } })).ok).toBe(
      false,
    );
  });
  it("rejects refCoverage on a partial verdict and on an unavailable verdict", () => {
    const partial = {
      status: "partial",
      reasons: ["files-skipped"],
      shards: [entry("a.py")],
      coverage: { indexed: 1, skipped: 1 },
    };
    expect(parse(partial).ok).toBe(true);
    expect(parse({ ...partial, refCoverage: counts }).ok).toBe(false);
    expect(parse({ status: "unavailable", reason: "analyzer-error", refCoverage: counts }).ok).toBe(false);
  });
  it("rejects a non-object or array record", () => {
    for (const bad of [null, 1, "x", [], [counts]])
      expect(parse(verdict({ refs: [entry("a.py")], refCoverage: bad })).ok).toBe(false);
  });
});
