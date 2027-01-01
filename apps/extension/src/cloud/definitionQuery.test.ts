import { describe, expect, it } from "vitest";
import {
  definitionTarget,
  parseDefinitionBody,
  parseProviderBody,
  providerTarget,
  QUERY_LIMIT,
} from "./definitionQuery";

const SHA = "a".repeat(40);
const WANT = { sha: SHA, path: "src/a.ts" };
const OK = {
  state: "ok",
  locations: [{ path: "src/b.ts", line: 7, column: 2 }],
  truncated: false,
  completeness: "complete",
  sha: SHA,
  path: "src/a.ts",
  kind: "definition",
};

describe("request targets", () => {
  it("builds the provider target from a workspace id and the numeric repository id", () => {
    expect(providerTarget("w1", 42)).toBe("/w/w1/repos/42/provider");
  });

  it("emits every query parameter exactly once, in order, with the path percent-encoded", () => {
    const target = definitionTarget({
      workspaceId: "w1",
      repoId: 42,
      keyDigest: "k d&=#",
      path: "src/a b&c=d#e?.ts",
      line: 3,
      col: 4,
      rid: "rid-1",
    });
    expect(target.startsWith("/w/w1/repos/42/query?")).toBe(true);
    const u = new URL(target, "https://x.test");
    expect([...u.searchParams.keys()]).toEqual(["v", "kind", "key", "path", "line", "col", "rid", "limit"]);
    expect(Object.fromEntries(u.searchParams)).toEqual({
      v: "1",
      kind: "definition",
      key: "k d&=#",
      path: "src/a b&c=d#e?.ts",
      line: "3",
      col: "4",
      rid: "rid-1",
      limit: String(QUERY_LIMIT),
    });
    expect(u.hash).toBe("");
    expect(target).not.toMatch(/[ #]/);
  });

  it("asks for a small page", () => {
    expect(QUERY_LIMIT).toBe(10);
  });
});

describe("parseProviderBody", () => {
  it("accepts a cloud provider with a pin, and one without", () => {
    const pinned = { sha: SHA, keyDigest: "abc123" };
    expect(parseProviderBody({ provider: "cloud", disclosureVersion: 1, pinned })).toEqual({
      provider: "cloud",
      pinned,
    });
    expect(parseProviderBody({ provider: "cloud", disclosureVersion: 1 })).toEqual({ provider: "cloud" });
    expect(parseProviderBody({ provider: "local", disclosureVersion: 1 })).toEqual({ provider: "local" });
  });

  it.each([
    ["an extra key", { provider: "cloud", disclosureVersion: 1, extra: 1 }],
    ["an extra pinned key", { provider: "cloud", disclosureVersion: 1, pinned: { sha: SHA, keyDigest: "k", x: 1 } }],
    ["another provider", { provider: "remote", disclosureVersion: 1 }],
    ["no disclosure version", { provider: "cloud" }],
    ["a bad pinned sha", { provider: "cloud", disclosureVersion: 1, pinned: { sha: "abc", keyDigest: "k" } }],
    ["an empty key digest", { provider: "cloud", disclosureVersion: 1, pinned: { sha: SHA, keyDigest: "" } }],
    ["a hostile key digest", { provider: "cloud", disclosureVersion: 1, pinned: { sha: SHA, keyDigest: "a\nb" } }],
    [
      "an overlong key digest",
      { provider: "cloud", disclosureVersion: 1, pinned: { sha: SHA, keyDigest: "k".repeat(300) } },
    ],
    ["null", null],
    ["a string", "cloud"],
  ])("rejects %s", (_n, body) => {
    expect(parseProviderBody(body)).toBeNull();
  });
});

describe("parseDefinitionBody", () => {
  it("returns the one location of a complete answer for the requested commit and file", () => {
    expect(parseDefinitionBody(OK, WANT)).toEqual({ path: "src/b.ts", line: 7, column: 2 });
  });

  it.each([
    ["an extra key", { ...OK, extra: 1 }],
    ["a missing sha", { ...OK, sha: undefined }],
    ["a sha that is not the pinned one", { ...OK, sha: "b".repeat(40) }],
    ["a path that is not the requested one", { ...OK, path: "src/else.ts" }],
    ["another kind", { ...OK, kind: "usages" }],
    ["no kind", { ...OK, kind: undefined }],
    ["a non-integer line", { ...OK, locations: [{ path: "src/b.ts", line: 1.5, column: 2 }] }],
    ["a string column", { ...OK, locations: [{ path: "src/b.ts", line: 7, column: "2" }] }],
    ["a line below the base", { ...OK, locations: [{ path: "src/b.ts", line: 0, column: 2 }] }],
    ["an extra location key", { ...OK, locations: [{ path: "src/b.ts", line: 7, column: 2, x: 1 }] }],
    ["two locations", { ...OK, locations: [OK.locations[0], OK.locations[0]] }],
    ["no location", { ...OK, locations: [] }],
    ["more locations than the limit", { ...OK, locations: Array.from({ length: 11 }, () => OK.locations[0]) }],
    ["a control character in the location path", { ...OK, locations: [{ path: "a\nb", line: 7, column: 2 }] }],
    ["an empty location path", { ...OK, locations: [{ path: "", line: 7, column: 2 }] }],
    ["a truncated answer", { ...OK, truncated: true }],
    ["a partial answer", { ...OK, completeness: "partial" }],
    ["an unknown completeness", { ...OK, completeness: "maybe" }],
    [
      "an ambiguous answer",
      {
        state: "ambiguous",
        candidates: OK.locations,
        truncated: false,
        sha: SHA,
        path: "src/a.ts",
        kind: "definition",
      },
    ],
    ["an unknown state", { ...OK, state: "not-found" }],
    ["an array", [OK]],
    ["undefined (the reply was not JSON)", undefined],
  ])("is no answer for %s", (_n, body) => {
    expect(parseDefinitionBody(body, WANT)).toBeNull();
  });
});
