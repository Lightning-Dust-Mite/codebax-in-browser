import { describe, expect, it } from "vitest";
import { candidates, cpCol, tokenColumns, u16Col } from "./pos.ts";

describe("code point and UTF-16 columns", () => {
  it("counts astral characters as two UTF-16 units", () => {
    const line = 'const s = "😀" + renamed(3);';
    const u16 = line.indexOf("renamed");
    const cp = [...line.slice(0, u16)].length;
    expect(cpCol(line, u16)).toBe(cp);
    expect(cp).toBe(u16 - 1);
    expect(u16Col(line, cp)).toBe(u16);
  });

  it("leaves BMP text unchanged", () => {
    expect(cpCol("名前 = größe", 5)).toBe(5);
    expect(u16Col("名前 = größe", 5)).toBe(5);
  });
});

describe("tokenColumns", () => {
  it("is Unicode aware and returns code-point columns", () => {
    expect(tokenColumns("größe = größer + größe", "größe")).toEqual([0, 17]);
    expect(tokenColumns('f("😀", f)', "f")).toEqual([0, 7]); // code points, not UTF-16 units
    expect(tokenColumns("a$b a", "a")).toEqual([4]);
  });

  it("escapes regex metacharacters in the token", () => {
    expect(tokenColumns("a.b a+b", "a.b")).toEqual([0]);
  });
});

describe("candidates", () => {
  it("dedupes but keeps distinct locations", () => {
    expect(candidates([])).toBeNull();
    expect(candidates(["a:1:0", "a:1:0"])).toBe("a:1:0");
    expect(candidates(["a:1:0", "b:2:0", "a:1:0"])).toEqual(["a:1:0", "b:2:0"]);
  });
});
