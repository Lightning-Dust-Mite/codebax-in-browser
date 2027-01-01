import { describe, expect, it } from "vitest";
import { BUILD_REVISION_ENV, buildRevisionFromEnv, parseBuildRevision } from "./buildRevision.ts";

const SHA40 = "4ca19efb4dcc0123456789abcdef0123456789ab";

describe("parseBuildRevision", () => {
  it("treats undefined and empty as no revision", () => {
    expect(parseBuildRevision(undefined)).toEqual({ ok: true, revision: null });
    expect(parseBuildRevision("")).toEqual({ ok: true, revision: null });
  });

  it("accepts 12 lower-case hex digits unchanged", () => {
    expect(parseBuildRevision("4ca19efb4dcc")).toEqual({ ok: true, revision: "4ca19efb4dcc" });
  });

  it("shortens a 40-digit sha to its first 12 digits", () => {
    expect(parseBuildRevision(SHA40)).toEqual({ ok: true, revision: "4ca19efb4dcc" });
  });

  it.each([
    ["upper case", "4CA19EFB4DCC"],
    ["11 digits", "4ca19efb4dc"],
    ["13 digits", "4ca19efb4dcc0"],
    ["39 digits", SHA40.slice(0, 39)],
    ["41 digits", `${SHA40}0`],
    ["non-hex", "4ca19efb4dcg"],
    ["leading space", " 4ca19efb4dcc"],
    ["trailing newline", "4ca19efb4dcc\n"],
    ["a markup payload", "<b>4ca19efb4d</b>"],
    ["a short prefix of a label", "v1.2.3"],
  ])("refuses %s", (_name, raw) => {
    expect(parseBuildRevision(raw).ok).toBe(false);
  });
});

describe("buildRevisionFromEnv", () => {
  it("returns null when the variable is unset or empty", () => {
    expect(buildRevisionFromEnv({})).toBeNull();
    expect(buildRevisionFromEnv({ [BUILD_REVISION_ENV]: "" })).toBeNull();
  });

  it("returns the 12-digit revision", () => {
    expect(buildRevisionFromEnv({ [BUILD_REVISION_ENV]: SHA40 })).toBe("4ca19efb4dcc");
  });

  it("throws, naming the variable, on an invalid value so the build fails", () => {
    expect(() => buildRevisionFromEnv({ [BUILD_REVISION_ENV]: "nope" })).toThrow(/CBX_BUILD_REVISION is invalid/);
  });
});
