import { describe, expect, it } from "vitest";
import { classify, descendants, parseFootprint, parsePs } from "../src/proc.js";

const PS = `  100     1 /Applications/Chrome --headless=new
  101   100 /Chrome Helper --type=gpu-process
  102   100 /Chrome Helper --type=renderer --extension-process
  103   102 /Chrome Helper --type=utility
  200     1 /usr/bin/other
garbage line
`;

describe("parsePs", () => {
  it("parses rows and ignores non-process lines", () => {
    expect(parsePs(PS).map((r) => r.pid)).toEqual([100, 101, 102, 103, 200]);
  });
});

describe("descendants", () => {
  it("returns the root first and every transitive child, excluding unrelated processes", () => {
    expect(descendants(100, parsePs(PS)).map((r) => r.pid)).toEqual([100, 101, 102, 103]);
  });
  it("is empty when the root is not running", () => {
    expect(descendants(999, parsePs(PS))).toEqual([]);
  });
  it("survives a parent cycle", () => {
    const rows = parsePs("1 2 a\n2 1 b\n");
    expect(
      descendants(1, rows)
        .map((r) => r.pid)
        .sort(),
    ).toEqual([1, 2]);
  });
});

describe("classify", () => {
  it("marks the root, types and extension processes", () => {
    expect(classify("x", true)).toBe("browser");
    expect(classify("a --type=gpu-process", false)).toBe("gpu-process");
    expect(classify("a --type=renderer --extension-process", false)).toBe("renderer+ext");
    expect(classify("plain", false)).toBe("other");
  });
});

describe("parseFootprint", () => {
  it("converts units to MB", () => {
    expect(parseFootprint("Footprint: 512 KB")).toBeCloseTo(0.5);
    expect(parseFootprint("x\nFootprint: 21 MB\n")).toBe(21);
    expect(parseFootprint("Footprint: 1.5 GB")).toBe(1536);
  });
  it("returns null, never 0, when the line is missing or malformed", () => {
    expect(parseFootprint("")).toBeNull();
    expect(parseFootprint("Footprint: lots")).toBeNull();
  });
});
