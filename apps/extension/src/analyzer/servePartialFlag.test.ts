import { describe, expect, it } from "vitest";
import {
  parseServePartialReport,
  SERVE_PARTIAL_DEFINE,
  SERVE_PARTIAL_LITERAL,
  servePartialFlagFromEnv,
  servePartialFlagProblems,
} from "../../scripts/servePartialFlag.ts";
import { SERVE_PARTIAL_TIER_A } from "./swWiring.ts";

// ADR-0016 section 6.2: serving a Tier A hit from a partial index is a BUILD-TIME switch, default OFF (release builds keep it off until the
// section 6.2 conditions hold). The flag is defined into the bundle from CODEBAX_SERVE_PARTIAL_TIER_A=1 and recorded in a sidecar report;
// check-built asserts the recorded flag equals the environment, that the define was replaced everywhere, and prints the state.
describe("SERVE_PARTIAL_TIER_A in source", () => {
  it("is false when the bundler defines nothing (unit tests, any unbuilt use)", () => {
    expect(SERVE_PARTIAL_TIER_A).toBe(false);
  });
});

describe("servePartialFlagFromEnv", () => {
  it("is ON only for exactly 1; anything else, or nothing, is OFF", () => {
    expect(servePartialFlagFromEnv({ CODEBAX_SERVE_PARTIAL_TIER_A: "1" })).toBe(true);
    for (const v of [undefined, "", "0", "true", "yes", " 1", "1 ", "on"])
      expect(servePartialFlagFromEnv({ CODEBAX_SERVE_PARTIAL_TIER_A: v })).toBe(false);
    expect(servePartialFlagFromEnv({})).toBe(false);
  });
});

describe("parseServePartialReport", () => {
  it("reads only a well-formed report", () => {
    expect(parseServePartialReport({ schema: 1, enabled: true })).toBe(true);
    expect(parseServePartialReport({ schema: 1, enabled: false })).toBe(false);
    expect(parseServePartialReport(undefined)).toBeUndefined();
    expect(parseServePartialReport({ schema: 2, enabled: true })).toBeUndefined();
    expect(parseServePartialReport({ schema: 1, enabled: "true" })).toBeUndefined();
  });
});

describe("check-built reads the literal the built background.js carries", () => {
  const base = { unreplaced: [] as string[] };
  it("passes when exactly one literal equals the recorded flag", () => {
    expect(servePartialFlagProblems({ ...base, enabled: false, literals: ["!1"] }, false).errors).toEqual([]);
    expect(servePartialFlagProblems({ ...base, enabled: true, literals: ["!0"] }, true).errors).toEqual([]);
  });
  it("fails on none, several, or a literal that disagrees with the report", () => {
    expect(servePartialFlagProblems({ ...base, enabled: false, literals: [] }, false).errors).toHaveLength(1);
    expect(servePartialFlagProblems({ ...base, enabled: false, literals: ["!1", "!1"] }, false).errors).toHaveLength(1);
    expect(servePartialFlagProblems({ ...base, enabled: false, literals: ["!0"] }, false).errors).toHaveLength(1);
    expect(servePartialFlagProblems({ ...base, enabled: true, literals: ["!1"] }, true).errors).toHaveLength(1);
  });
  it("the pattern finds the minified deps literal and nothing else", () => {
    expect(
      [..."a,servePartialTierA:!1};b servePartialTierA:!0}".matchAll(SERVE_PARTIAL_LITERAL)].map((m) => m[1]),
    ).toEqual(["!1", "!0"]);
    expect([..."servePartialTierA:x}".matchAll(SERVE_PARTIAL_LITERAL)]).toEqual([]);
  });
});

describe("check-built flag assertion (servePartialFlagProblems)", () => {
  const none: readonly string[] = [];
  it("passes OFF with OFF requested and ON with ON requested, and says which state the build is in", () => {
    expect(servePartialFlagProblems({ enabled: false, unreplaced: none }, false)).toEqual({ errors: [], state: "OFF" });
    expect(servePartialFlagProblems({ enabled: true, unreplaced: none }, true)).toEqual({
      errors: [],
      state: "ON (developer preview: accuracy NOT_VERIFIED, never a release build)",
    });
  });
  it("fails when the build's flag differs from the environment, both directions", () => {
    expect(servePartialFlagProblems({ enabled: true, unreplaced: none }, false).errors).toHaveLength(1);
    expect(servePartialFlagProblems({ enabled: false, unreplaced: none }, true).errors).toHaveLength(1);
  });
  it("fails on a missing report and on a script that still names the define", () => {
    expect(servePartialFlagProblems({ enabled: undefined, unreplaced: none }, false).errors).toHaveLength(1);
    const r = servePartialFlagProblems({ enabled: false, unreplaced: ["background.js"] }, false);
    expect(r.errors).toEqual([`serve partial: ${SERVE_PARTIAL_DEFINE} was not replaced in background.js`]);
  });
});
