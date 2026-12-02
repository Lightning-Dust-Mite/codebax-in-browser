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

  it("decodes percent-encoded path segments", () => {
    expect(parseGithubUrl(`https://github.com/o/r/blob/${SHA}/dir%20x/%E5%90%8D.py`)?.path).toBe("dir x/名.py");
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
    ["dot-dot segment", `https://github.com/o/r/blob/${SHA}/../x.py`],
    ["encoded dot-dot", `https://github.com/o/r/blob/${SHA}/%2e%2e/x.py`],
    ["encoded slash", `https://github.com/o/r/blob/${SHA}/a%2Fb.py`],
    ["encoded backslash", `https://github.com/o/r/blob/${SHA}/a%5Cb.py`],
    ["invalid percent escape", `https://github.com/o/r/blob/${SHA}/%E0%A4%A.py`],
    ["empty segment", `https://github.com/o/r/blob/${SHA}//a.py`],
    ["bad owner", `https://github.com/-bad/r/blob/${SHA}/a.py`],
    ["owner too long", `https://github.com/${"a".repeat(40)}/r/blob/${SHA}/a.py`],
    ["dot repo", `https://github.com/o/../blob/${SHA}/a.py`],
    ["not a url", "not a url"],
    ["empty", ""],
  ])("rejects %s", (_name, href) => {
    expect(parseGithubUrl(href)).toBeNull();
  });
});
