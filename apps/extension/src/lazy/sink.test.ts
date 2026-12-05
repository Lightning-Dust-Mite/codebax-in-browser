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
