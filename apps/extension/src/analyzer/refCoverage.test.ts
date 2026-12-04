// The consumer rule of ADR-0012 section 5a, fail closed: every input combination is one assertion, so a mutant that lets absence read
// as "no usages" fails a named test.
import { describe, expect, it } from "vitest";
import { type RefCoverage, type RefLookup, usagesState } from "./refCoverage";

const clean: RefCoverage = {
  shardsComplete: 1,
  shardsPartial: 0,
  shardsOmittedCap: 0,
  shardsOmittedCodec: 0,
  symbols: 1,
  symbolsPartial: 0,
  abstained: 0,
  multi: 0,
};
const sym = (rowCount: number, partial = false): RefLookup => ({ shard: true, symbol: { rowCount, partial } });
const noShard: RefLookup = { shard: false };
const noSymbol: RefLookup = { shard: true, symbol: null };

describe("usagesState: the five states of ADR-0012 section 5a", () => {
  it("(a) a genuine empty result: symbol present, zero rows, no partial flag, coverage present", () => {
    expect(usagesState(clean, sym(0))).toBe("none");
  });
  it("shows rows of a complete symbol as usages", () => {
    expect(usagesState(clean, sym(3))).toBe("usages");
  });
  it("(b) a capped symbol is partial whether or not rows survived", () => {
    expect(usagesState(clean, sym(0, true))).toBe("partial");
    expect(usagesState(clean, sym(2, true))).toBe("partial");
  });
  it("(b)(c) a whole set that was not delivered is unknown, whatever the lookup says", () => {
    for (const omitted of ["over-budget", "derivation-failed"] as const)
      for (const l of [noShard, noSymbol, sym(0), sym(2), sym(0, true)])
        expect(usagesState({ ...clean, omitted }, l)).toBe("unknown");
  });
  it("(e) no shard for the declaring file is unknown, never none, even with clean coverage", () => {
    expect(usagesState(clean, noShard)).toBe("unknown");
  });
  it("a symbol the shard does not hold is unknown (abstained or not tied to a symbol)", () => {
    expect(usagesState(clean, noSymbol)).toBe("unknown");
  });
  it("a shard omitted elsewhere does not change the answer for a symbol that is present", () => {
    const elsewhere = { ...clean, shardsOmittedCap: 2, shardsOmittedCodec: 1 };
    expect(usagesState(elsewhere, sym(0))).toBe("none");
    expect(usagesState(elsewhere, noShard)).toBe("unknown");
  });
});

describe("usagesState: abstentions block a provable no-usages", () => {
  it("zero rows with abstained > 0 is unknown, not none", () => {
    expect(usagesState({ ...clean, abstained: 1 }, sym(0))).toBe("unknown");
  });
  it("rows with abstained > 0 are partial: more usages may sit in an abstained occurrence", () => {
    expect(usagesState({ ...clean, abstained: 3 }, sym(2))).toBe("partial");
  });
  it("a capped symbol stays partial with or without abstentions", () => {
    expect(usagesState({ ...clean, abstained: 1 }, sym(0, true))).toBe("partial");
  });
  it("an absent abstained field at run time (a record from before the field) is treated as unknown", () => {
    const { abstained: _a, ...legacy } = clean;
    expect(usagesState(legacy as RefCoverage, sym(0))).toBe("unknown");
    expect(usagesState(legacy as RefCoverage, sym(2))).toBe("partial");
  });
});

describe("usagesState: multi-declaration bindings block a provable no-usages", () => {
  it("zero rows with multi > 0 is unknown, not none", () => {
    expect(usagesState({ ...clean, multi: 1 }, sym(0))).toBe("unknown");
  });
  it("rows with multi > 0 are partial: the other declarations' usages are not counted", () => {
    expect(usagesState({ ...clean, multi: 2 }, sym(2))).toBe("partial");
  });
  it("an absent multi field at run time is treated as unknown", () => {
    const { multi: _m, ...legacy } = clean;
    expect(usagesState(legacy as RefCoverage, sym(0))).toBe("unknown");
    expect(usagesState(legacy as RefCoverage, sym(2))).toBe("partial");
  });
});

describe("usagesState: absence of coverage fails closed", () => {
  it("never reports none without coverage, even for a present symbol with zero rows", () => {
    expect(usagesState(undefined, sym(0))).toBe("unknown");
    expect(usagesState(undefined, sym(0, true))).toBe("unknown");
  });
  it("shows rows found without coverage only as partial", () => {
    expect(usagesState(undefined, sym(2))).toBe("partial");
    expect(usagesState(undefined, sym(2, true))).toBe("partial");
  });
  it("is unknown without coverage and without a shard or symbol", () => {
    expect(usagesState(undefined, noShard)).toBe("unknown");
    expect(usagesState(undefined, noSymbol)).toBe("unknown");
  });
  it("only ever returns none for the one documented combination", () => {
    const covs: (RefCoverage | undefined)[] = [
      undefined,
      clean,
      { ...clean, abstained: 1 },
      { ...clean, multi: 1 },
      { ...clean, abstained: 1, multi: 1 },
      { ...clean, omitted: "over-budget" },
      { ...clean, omitted: "derivation-failed" },
    ];
    const lookups = [noShard, noSymbol, sym(0), sym(0, true), sym(1), sym(1, true)];
    const nones = covs.flatMap((c) => lookups.filter((l) => usagesState(c, l) === "none").map((l) => [c, l]));
    expect(nones).toEqual([[clean, sym(0)]]);
  });
});
