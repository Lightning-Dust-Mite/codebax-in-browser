// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { assignSink } from "./sink";

const SHA = "a".repeat(40);
const OK = `/o/r/blob/${SHA}/src/b.ts#L7`;

function page(pathname: string) {
  const assign = vi.fn();
  vi.stubGlobal("location", { pathname, assign });
  return assign;
}

afterEach(() => vi.unstubAllGlobals());

describe("assignSink", () => {
  it("assigns a permalink in the repository the page shows, once", () => {
    const assign = page("/o/r/blob/main/src/a.ts");
    assignSink(OK);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(OK);
  });

  it("compares owner and repo case-insensitively (GitHub canonicalises the case)", () => {
    const assign = page("/O/R/blob/main/src/a.ts");
    assignSink(OK);
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["another repository", `/x/y/blob/${SHA}/src/b.ts#L7`],
    ["another owner", `/p/r/blob/${SHA}/src/b.ts#L7`],
    ["a branch name instead of a SHA", "/o/r/blob/main/src/b.ts#L7"],
    ["a short SHA", `/o/r/blob/${"a".repeat(39)}/src/b.ts#L7`],
    ["an upper-case SHA", `/o/r/blob/${"A".repeat(40)}/src/b.ts#L7`],
    ["an absolute URL", `https://github.com/o/r/blob/${SHA}/src/b.ts#L7`],
    ["a protocol-relative URL", `//evil.example/o/r/blob/${SHA}/src/b.ts#L7`],
    ["a javascript URL", "javascript:alert(1)"],
    ["no line anchor", `/o/r/blob/${SHA}/src/b.ts`],
    ["line zero", `/o/r/blob/${SHA}/src/b.ts#L0`],
    ["a query", `/o/r/blob/${SHA}/src/b.ts?raw=1#L7`],
    ["a backslash", `/o/r/blob/${SHA}/src\\b.ts#L7`],
    ["a dot-dot segment that would resolve to another repository", `/o/r/blob/${SHA}/../../../x/y/blob/main/f#L1`],
    ["a dot-dot segment at the end", `/o/r/blob/${SHA}/src/..#L1`],
    ["a single-dot segment", `/o/r/blob/${SHA}/src/./b.ts#L7`],
    ["an empty segment", `/o/r/blob/${SHA}/src//b.ts#L7`],
    ["an encoded dot-dot", `/o/r/blob/${SHA}/%2e%2e/%2E%2E/x#L1`],
    ["an encoded slash", `/o/r/blob/${SHA}/src%2Fb.ts#L7`],
    ["an encoded percent", `/o/r/blob/${SHA}/src/100%25.ts#L7`],
    ["an encoded NUL", `/o/r/blob/${SHA}/src/b%00.ts#L7`],
    ["a dot-dot-semicolon segment", `/o/r/blob/${SHA}/src/..;/x/b.ts#L7`],
    ["an encoded backslash", `/o/r/blob/${SHA}/src%5Cb.ts#L7`],
    ["a control character", `/o/r/blob/${SHA}/src/b\u0001.ts#L7`],
    ["an empty string", ""],
    ["a non-string", 7 as unknown as string],
  ])("refuses %s and never assigns", (_name, url) => {
    const assign = page("/o/r/blob/main/src/a.ts");
    expect(() => assignSink(url)).toThrow("refused");
    expect(assign).not.toHaveBeenCalled();
  });

  it("refuses when the page itself is not at a repository path", () => {
    const assign = page("/");
    expect(() => assignSink(OK)).toThrow("refused");
    expect(assign).not.toHaveBeenCalled();
  });
});
