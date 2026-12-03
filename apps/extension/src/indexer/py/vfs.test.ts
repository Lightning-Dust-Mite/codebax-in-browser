import { describe, expect, it } from "vitest";
import { DEFAULT_PY_LIMITS } from "./port";
import { createPyVfs, normalizePath } from "./vfs";

const b = (s: string): Uint8Array => new TextEncoder().encode(s);

describe("normalizePath", () => {
  it("normalises separators and rejects traversal and hostile characters", () => {
    expect(normalizePath("./a\\b//c.py")).toBe("a/b/c.py");
    expect(normalizePath("../x.py")).toBeNull();
    expect(normalizePath("a/\n.py")).toBeNull();
    expect(normalizePath("a/\0.py")).toBeNull();
    expect(normalizePath("é.py")).toBeNull(); // not NFC
    expect(normalizePath("")).toBeNull();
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
  it("refuses two raw names that normalise to the same key", () => {
    const v = createPyVfs(
      new Map([
        ["a/b.py", b("1")],
        ["a//b.py", b("2")],
      ]),
      DEFAULT_PY_LIMITS,
    );
    expect(v.paths).toEqual(["a/b.py"]);
    expect(v.skipped["invalid-path"]).toBe(1);
  });
});
