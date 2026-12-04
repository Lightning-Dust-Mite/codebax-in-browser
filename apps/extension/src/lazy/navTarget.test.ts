import { describe, expect, it } from "vitest";
import { decideNavigation, MAX_LINE, MAX_PATH, sameCommitUrl } from "./navTarget";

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

  it.each(["o#x", "o?x", "o\\x", "o%41", "o@x", "é", "o.x", "o_x", "abc-", "-abc", "octo\n", "o x"])(
    "refuses owner %j",
    (owner) => {
      expect(sameCommitUrl({ ...base, owner })).toBeNull();
    },
  );

  it("owner length: 1 and 39 pass, 40 is refused", () => {
    expect(sameCommitUrl({ ...base, owner: "a" })).toBe(`/a/hello.world/blob/${SHA}/src/a.py#L3`);
    expect(sameCommitUrl({ ...base, owner: "a".repeat(39) })).not.toBeNull();
    expect(sameCommitUrl({ ...base, owner: "a".repeat(40) })).toBeNull();
    expect(sameCommitUrl({ ...base, owner: `a${"-".repeat(37)}a` })).not.toBeNull();
  });

  it.each(["r#x", "r?x", "r\\x", "r%41", "r@x", "é", "...", "....", "repo\n"])("refuses repo %j", (repo) => {
    expect(sameCommitUrl({ ...base, repo })).toBeNull();
  });

  it("repo length: 100 passes, 101 is refused; dots inside a name are fine", () => {
    expect(sameCommitUrl({ ...base, repo: "a".repeat(100) })).not.toBeNull();
    expect(sameCommitUrl({ ...base, repo: "a".repeat(101) })).toBeNull();
    expect(sameCommitUrl({ ...base, repo: ".github" })).not.toBeNull();
    expect(sameCommitUrl({ ...base, repo: "a..b" })).not.toBeNull();
  });

  it("encodes a backslash and an astral character; refuses NUL and control characters", () => {
    expect(sameCommitUrl({ ...base, path: "a\\b.py" })).toBe(`${at("a%5Cb.py")}#L3`);
    expect(sameCommitUrl({ ...base, path: "\u{1F600}/a.py" })).toBe(`${at("%F0%9F%98%80/a.py")}#L3`);
    for (const path of ["a\u0000b", "a\nb", "a\tb", "a\u001fb", "a\u007fb"]) {
      expect(sameCommitUrl({ ...base, path })).toBeNull();
    }
  });

  it("refuses a lone low surrogate and a lone high surrogate inside text", () => {
    expect(sameCommitUrl({ ...base, path: "a\udc00b" })).toBeNull();
    expect(sameCommitUrl({ ...base, path: "x\ud800" })).toBeNull();
  });

  it("path length cap: MAX_PATH passes, one more is refused", () => {
    const ok = `${"a".repeat(MAX_PATH - 3)}.py`;
    expect(ok).toHaveLength(MAX_PATH);
    expect(sameCommitUrl({ ...base, path: ok })).toBe(`${at(ok)}#L3`);
    expect(sameCommitUrl({ ...base, path: `${ok}x` })).toBeNull();
  });

  it("refuses a sha with a trailing newline or surrounding space", () => {
    expect(sameCommitUrl({ ...base, sha: `${SHA}\n` })).toBeNull();
    expect(sameCommitUrl({ ...base, sha: `${SHA} ` })).toBeNull();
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

  it("returns null for a null or missing current or target", () => {
    expect(decideNavigation(null as never, { path: "a.py", line: 1 })).toBeNull();
    expect(decideNavigation(current, null as never)).toBeNull();
    expect(decideNavigation(undefined as never, undefined as never)).toBeNull();
  });

  it("returns null when the cross-file url cannot be built (invalid owner)", () => {
    expect(decideNavigation({ ...current, owner: "o/x" }, { path: "src/b.py", line: 1 })).toBeNull();
  });
});
