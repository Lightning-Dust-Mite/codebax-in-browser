import { describe, expect, it } from "vitest";
import { decideNavigation, MAX_LINE, sameCommitUrl } from "./navTarget";

const SHA = "a".repeat(40);
const base = { owner: "octo", repo: "hello.world", sha: SHA, path: "src/a.py", line: 3 };
const at = (path: string) => `/octo/hello.world/blob/${SHA}/${path}`;

describe("sameCommitUrl", () => {
  it("builds the blob permalink with a line anchor", () => {
    expect(sameCommitUrl(base)).toBe(`${at("src/a.py")}#L3`);
  });

  it.each([
    ["a b/c#d?e%f.py", "a%20b/c%23d%3Fe%25f.py"],
    ["é/ü.py", "%C3%A9/%C3%BC.py"],
    ["100%.py", "100%25.py"],
    ["dir/file name.py", "dir/file%20name.py"],
    ["a..b/c.py", "a..b/c.py"],
  ])("percent-encodes every segment of %j", (path, encoded) => {
    expect(sameCommitUrl({ ...base, path })).toBe(`${at(encoded)}#L3`);
  });

  it.each(["", "a/../b", "../a", "a/..", "./a", "a/./b", "a//b", "/a", "a/", "\ud800.py"])(
    "refuses path %j",
    (path) => {
      expect(sameCommitUrl({ ...base, path })).toBeNull();
    },
  );

  it.each([
    "main",
    "HEAD",
    "A".repeat(40),
    "a".repeat(39),
    "a".repeat(41),
    "g".repeat(40),
    "",
    `${" "}${"a".repeat(39)}`,
  ])("refuses sha %j (40 lowercase hex only, never a ref name)", (sha) => {
    expect(sameCommitUrl({ ...base, sha })).toBeNull();
  });

  it("bounds the line: 1 and MAX_LINE pass, everything else is refused", () => {
    expect(sameCommitUrl({ ...base, line: 1 })).toBe(`${at("src/a.py")}#L1`);
    expect(sameCommitUrl({ ...base, line: MAX_LINE })).toBe(`${at("src/a.py")}#L${MAX_LINE}`);
    for (const line of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_LINE + 1, "3" as unknown as number]) {
      expect(sameCommitUrl({ ...base, line })).toBeNull();
    }
  });

  it.each([
    ["owner", "o/x"],
    ["owner", ""],
    ["owner", "-o"],
    ["repo", ""],
    ["repo", ".."],
    ["repo", "."],
    ["repo", "a/b"],
    ["repo", "a b"],
  ])("refuses %s %j", (key, value) => {
    expect(sameCommitUrl({ ...base, [key]: value })).toBeNull();
  });

  it("returns null for a non-object or non-string fields", () => {
    expect(sameCommitUrl(null as never)).toBeNull();
    expect(sameCommitUrl({ ...base, path: 5 as never })).toBeNull();
    expect(sameCommitUrl({ ...base, owner: undefined as never })).toBeNull();
  });
});

describe("decideNavigation", () => {
  const current = { owner: "octo", repo: "hello.world", sha: SHA, path: "src/a.py" };

  it("same path is a same-file jump with the target line and no url", () => {
    expect(decideNavigation(current, { path: "src/a.py", line: 42 })).toEqual({ kind: "same-file", line: 42 });
  });

  it("a different path is a cross-file permalink at the displayed sha", () => {
    expect(decideNavigation(current, { path: "pkg/b c.py", line: 7 })).toEqual({
      kind: "cross-file",
      url: `${at("pkg/b%20c.py")}#L7`,
    });
  });

  it("is case-sensitive on paths: a case-different path is a different file", () => {
    expect(decideNavigation(current, { path: "src/A.py", line: 1 })?.kind).toBe("cross-file");
  });

  it.each(["main", "A".repeat(40), "a".repeat(39), ""])(
    "never decides without a verified sha (%j), same file included",
    (sha) => {
      expect(decideNavigation({ ...current, sha }, { path: "src/a.py", line: 1 })).toBeNull();
      expect(decideNavigation({ ...current, sha }, { path: "src/b.py", line: 1 })).toBeNull();
    },
  );

  it("returns null for an invalid line or path", () => {
    expect(decideNavigation(current, { path: "src/b.py", line: 0 })).toBeNull();
    expect(decideNavigation(current, { path: "src/a.py", line: MAX_LINE + 1 })).toBeNull();
    expect(decideNavigation(current, { path: "../x.py", line: 1 })).toBeNull();
    expect(decideNavigation(current, { path: "a//b.py", line: 1 })).toBeNull();
    expect(decideNavigation({ ...current, path: "a/../b.py" }, { path: "src/a.py", line: 1 })).toBeNull();
  });

  it("returns null when the cross-file url cannot be built (invalid owner)", () => {
    expect(decideNavigation({ ...current, owner: "o/x" }, { path: "src/b.py", line: 1 })).toBeNull();
  });
});
