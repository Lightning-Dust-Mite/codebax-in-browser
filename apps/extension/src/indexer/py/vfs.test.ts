import { describe, expect, it } from "vitest";
import { DEFAULT_PY_LIMITS } from "./port";
import { createPyVfs, normalizePath } from "./vfs";

const b = (s: string): Uint8Array => new TextEncoder().encode(s);

describe("normalizePath", () => {
  it("accepts only canonical relative paths", () => {
    expect(normalizePath("a/b/c.py")).toBe("a/b/c.py");
    for (const bad of [
      "./a.py",
      "a//b.py",
      "/abs.py",
      "a\\b.py",
      "C:/x.py",
      "../x.py",
      "a/../b.py",
      "a/\n.py",
      "a/\0.py",
      "e\u0301.py",
      "",
    ])
      expect(normalizePath(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe("createPyVfs", () => {
  it("serves only Python sources, sorted, and logs every read", () => {
    const v = createPyVfs(
      new Map([
        ["b.py", b("B")],
        ["a.pyi", b("A")],
        ["c.txt", b("C")],
      ]),
      DEFAULT_PY_LIMITS,
    );
    expect(v.paths).toEqual(["a.pyi", "b.py"]);
    expect(v.ignored).toBe(1);
    expect(v.readText("c.txt")).toBeUndefined();
    expect(v.readText("b.py")).toBe("B");
    expect(v.readLog()).toEqual(["b.py"]);
  });
  it("strips a BOM and refuses invalid UTF-8", () => {
    const v = createPyVfs(
      new Map([
        ["a.py", b("﻿x")],
        ["z.py", new Uint8Array([0xc3, 0x28])],
      ]),
      DEFAULT_PY_LIMITS,
    );
    expect(v.readText("a.py")).toBe("x");
    expect(v.readText("z.py")).toBeUndefined();
  });
  it("applies the size cap exactly at the boundary", () => {
    const v = createPyVfs(
      new Map([
        ["a.py", new Uint8Array(4)],
        ["b.py", new Uint8Array(5)],
      ]),
      { ...DEFAULT_PY_LIMITS, maxFileBytes: 4 },
    );
    expect(v.paths).toEqual(["a.py"]);
    expect(v.skipped["too-large"]).toBe(1);
  });
  it("refuses non-canonical names instead of rewriting them", () => {
    const v = createPyVfs(
      new Map([
        ["a/b.py", b("1")],
        ["a//b.py", b("2")],
        ["/c.py", b("3")],
      ]),
      DEFAULT_PY_LIMITS,
    );
    expect(v.paths).toEqual(["a/b.py"]);
    expect(v.skipped["invalid-path"]).toBe(2);
  });
  it("refuses the reserved engine prefix", () => {
    const v = createPyVfs(
      new Map([
        ["__codebax_stubs/os.pyi", b("x")],
        ["ok.py", b("x")],
      ]),
      DEFAULT_PY_LIMITS,
    );
    expect(v.paths).toEqual(["ok.py"]);
    expect(v.skipped["reserved-path"]).toBe(1);
  });
  it("applies the total-bytes cap and does not spend a file slot on an oversize file", () => {
    const lim = { ...DEFAULT_PY_LIMITS, maxFileBytes: 4, maxTotalBytes: 6, maxFiles: 2 };
    const v = createPyVfs(
      new Map([
        ["a.py", new Uint8Array(4)],
        ["b.py", new Uint8Array(4)],
        ["big.py", new Uint8Array(9)],
      ]),
      lim,
    );
    expect(v.paths).toEqual(["a.py"]);
    expect(v.skipped).toEqual({ "too-large": 1, "total-bytes-limit": 1 });
    expect(v.filesDropped).toBe(0);
  });
});

describe("createPyVfs lone CR", () => {
  it("does not serve a file with a lone CR, but serves LF and CRLF files", () => {
    const v = createPyVfs(
      new Map([
        ["mac.py", b("a = 1\rb = 2\n")],
        ["tail.py", b("a = 1\r")],
        ["crcr.py", b("a = 1\r\r\n")],
        ["win.py", b("a = 1\r\nb = 2\r\n")],
        ["unix.py", b("a = 1\n")],
      ]),
      DEFAULT_PY_LIMITS,
    );
    expect(v.paths).toEqual(["unix.py", "win.py"]);
    expect(v.has("mac.py")).toBe(false);
    expect(v.readText("mac.py")).toBeUndefined();
    expect(v.skipped).toEqual({ "lone-cr": 3 });
  });

  it("counts a file that is both invalid UTF-8 and has a lone CR once, as lone-cr", () => {
    const v = createPyVfs(new Map([["bad.py", new Uint8Array([0xff, 0x0d, 0x41])]]), DEFAULT_PY_LIMITS);
    expect(v.skipped).toEqual({ "lone-cr": 1 });
    expect(v.paths).toEqual([]);
  });
});
