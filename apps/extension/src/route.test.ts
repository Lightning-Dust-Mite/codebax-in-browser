import { describe, expect, it } from "vitest";
import { parseGithubUrl } from "./route";

const SHA = "3682a1ccd74447e69fc70d7df0cdbfcb81044fb7";

describe("parseGithubUrl", () => {
  it("extracts owner, repo, sha and path from a commit-pinned blob URL", () => {
    expect(parseGithubUrl(`https://github.com/pd4d10/octohint/blob/${SHA}/src/services/typescript.ts`)).toEqual({
      owner: "pd4d10",
      repo: "octohint",
      refAndPath: `${SHA}/src/services/typescript.ts`,
      sha: SHA,
      path: "src/services/typescript.ts",
      encodedPath: "src/services/typescript.ts",
    });
  });

  it("keeps a branch ref unsplit and gives no sha (branch names may contain slashes)", () => {
    const r = parseGithubUrl("https://github.com/o/r/blob/feature/x/src/a.py");
    expect(r).toEqual({ owner: "o", repo: "r", refAndPath: "feature/x/src/a.py" });
    expect(r?.sha).toBeUndefined();
  });

  it("does not treat a short or non-hex or uppercase 40-char ref as a sha", () => {
    expect(parseGithubUrl("https://github.com/o/r/blob/3682a1c/src/a.py")?.sha).toBeUndefined();
    expect(parseGithubUrl(`https://github.com/o/r/blob/${"g".repeat(40)}/a.py`)?.sha).toBeUndefined();
    expect(parseGithubUrl(`https://github.com/o/r/blob/${SHA.toUpperCase()}/a.py`)?.sha).toBeUndefined();
  });

  it("ignores query string and hash", () => {
    expect(parseGithubUrl(`https://github.com/o/r/blob/${SHA}/a.py?plain=1#L10-L12`)?.path).toBe("a.py");
  });

  it("decodes percent-encoded path segments once and offers a re-encoded path for building request URLs", () => {
    const r = parseGithubUrl(`https://github.com/o/r/blob/${SHA}/dir%20x/%E5%90%8D.py`);
    expect(r?.path).toBe("dir x/名.py");
    expect(r?.encodedPath).toBe("dir%20x/%E5%90%8D.py");
  });

  it("keeps delimiter characters encoded in encodedPath (no query/fragment injection)", () => {
    const r = parseGithubUrl(`https://github.com/o/r/blob/${SHA}/a%3Fb.py`);
    expect(r?.path).toBe("a?b.py");
    expect(r?.encodedPath).toBe("a%3Fb.py");
    expect(parseGithubUrl(`https://github.com/o/r/blob/${SHA}/a%23b.py`)?.encodedPath).toBe("a%23b.py");
  });

  it("does not decode twice", () => {
    const r = parseGithubUrl(`https://github.com/o/r/blob/${SHA}/x%252fy.py`);
    expect(r?.path).toBe("x%2fy.py");
    expect(r?.encodedPath).toBe("x%252fy.py");
  });

  it("follows the URL's own dot-segment normalization, never escaping the repo path", () => {
    expect(parseGithubUrl(`https://github.com/o/r/blob/${SHA}/a/../b.py`)?.path).toBe("b.py");
    expect(parseGithubUrl(`https://github.com/o/r/blob/${SHA}/a/%2e%2e/b.py`)?.path).toBe("b.py");
  });

  it("accepts consecutive hyphens inside an owner name (older accounts)", () => {
    expect(parseGithubUrl(`https://github.com/o--x/r/blob/${SHA}/a.py`)).not.toBeNull();
  });

  it("accepts owner names up to 39 characters and rejects 40", () => {
    expect(parseGithubUrl(`https://github.com/${"a".repeat(39)}/r/blob/${SHA}/a.py`)).not.toBeNull();
  });

  it.each([
    ["tree view", `https://github.com/o/r/tree/${SHA}/src`],
    ["blame", `https://github.com/o/r/blame/${SHA}/a.py`],
    ["raw", `https://github.com/o/r/raw/${SHA}/a.py`],
    ["pull request", "https://github.com/o/r/pull/12/files"],
    ["repo root", "https://github.com/o/r"],
    ["blob without file", `https://github.com/o/r/blob/${SHA}`],
    ["gist host", `https://gist.github.com/o/${SHA}`],
    ["lookalike host", `https://github.com.evil.example/o/r/blob/${SHA}/a.py`],
    ["subdomain", `https://www.github.com/o/r/blob/${SHA}/a.py`],
    ["http", `http://github.com/o/r/blob/${SHA}/a.py`],
    ["custom port", `https://github.com:8443/o/r/blob/${SHA}/a.py`],
    ["credentials", `https://u:p@github.com/o/r/blob/${SHA}/a.py`],
    ["dot-dot that collapses the path below <ref>/<file>", `https://github.com/o/r/blob/${SHA}/../x.py`],
    ["encoded dot-dot that collapses the path", `https://github.com/o/r/blob/${SHA}/%2e%2e/x.py`],
    ["NUL byte", `https://github.com/o/r/blob/${SHA}/a%00b.py`],
    ["newline", `https://github.com/o/r/blob/${SHA}/a%0Ab.py`],
    ["tab", `https://github.com/o/r/blob/${SHA}/a%09b.py`],
    ["DEL", `https://github.com/o/r/blob/${SHA}/a%7Fb.py`],
    ["encoded slash in the ref segment", "https://github.com/o/r/blob/feature%2Fx/a.py"],
    ["owner with trailing hyphen", `https://github.com/o-/r/blob/${SHA}/a.py`],
    ["encoded slash", `https://github.com/o/r/blob/${SHA}/a%2Fb.py`],
    ["encoded backslash", `https://github.com/o/r/blob/${SHA}/a%5Cb.py`],
    ["invalid percent escape", `https://github.com/o/r/blob/${SHA}/%E0%A4%A.py`],
    ["empty segment", `https://github.com/o/r/blob/${SHA}//a.py`],
    ["bad owner", `https://github.com/-bad/r/blob/${SHA}/a.py`],
    ["owner too long", `https://github.com/${"a".repeat(40)}/r/blob/${SHA}/a.py`],
    ["repo name that is a dot segment (collapses the path)", `https://github.com/o/../blob/${SHA}/a.py`],
    ["not a url", "not a url"],
    ["empty", ""],
  ])("rejects %s", (_name, href) => {
    expect(parseGithubUrl(href)).toBeNull();
  });
});
