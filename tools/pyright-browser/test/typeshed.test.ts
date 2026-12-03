import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { collectStdlib, MIN_STDLIB_STUBS, renderTypeshedModule, TYPESHED_GLOBAL } from "../src/typeshed.ts";

describe("collectStdlib", () => {
  it("keeps .pyi files and VERSIONS under relative posix keys and ignores everything else", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stdlib-"));
    try {
      fs.mkdirSync(path.join(dir, "os"));
      fs.writeFileSync(path.join(dir, "VERSIONS"), "os: 3.0-\n");
      fs.writeFileSync(path.join(dir, "builtins.pyi"), "class int: ...\n");
      fs.writeFileSync(path.join(dir, "os", "__init__.pyi"), "é: int\n");
      fs.writeFileSync(path.join(dir, "notes.txt"), "ignored");
      expect([...collectStdlib(dir, 2)]).toEqual(
        expect.arrayContaining([
          ["VERSIONS", "os: 3.0-\n"],
          ["builtins.pyi", "class int: ...\n"],
          ["os/__init__.pyi", "é: int\n"],
        ]),
      );
      expect(collectStdlib(dir, 2).size).toBe(3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it("refuses fewer stubs than the lower bound, and the default bound is 700", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stdlib-"));
    try {
      fs.writeFileSync(path.join(dir, "VERSIONS"), "");
      for (const n of [0, 1, 2]) fs.writeFileSync(path.join(dir, `m${n}.pyi`), "");
      expect(collectStdlib(dir, 3).size).toBe(4);
      expect(() => collectStdlib(dir, 4)).toThrow(/3 stubs \(need >= 4\)/);
      expect(() => collectStdlib(dir)).toThrow(/need >= 700/);
      expect(MIN_STDLIB_STUBS).toBe(700);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it("refuses a directory without VERSIONS or without stubs", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stdlib-"));
    try {
      fs.writeFileSync(path.join(dir, "builtins.pyi"), "");
      expect(() => collectStdlib(dir, 1)).toThrow(/no VERSIONS/);
      fs.rmSync(path.join(dir, "builtins.pyi"));
      fs.writeFileSync(path.join(dir, "VERSIONS"), "");
      expect(() => collectStdlib(dir, 1)).toThrow(/0 stubs/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("renderTypeshedModule", () => {
  const files = new Map([
    ["os/__init__.pyi", 'x: "a"\n '],
    ["builtins.pyi", "class int: ...\n"],
    ["VERSIONS", "os: 3.0-\n"],
  ]);
  it("is one assignment that evaluates back to the same map", () => {
    const sandbox: { self: Record<string, unknown> } = { self: {} };
    vm.runInNewContext(renderTypeshedModule(files), sandbox);
    expect(new Map(Object.entries(sandbox.self[TYPESHED_GLOBAL] as Record<string, string>))).toEqual(files);
  });
  it("escapes < so a stub containing </script> cannot close an inline script, and still round-trips", () => {
    const evil = new Map([["x.pyi", "# </script><script>alert(1)</script>\n"]]);
    const js = renderTypeshedModule(evil);
    expect(js).not.toContain("<");
    const sandbox: { self: Record<string, unknown> } = { self: {} };
    vm.runInNewContext(js, sandbox);
    expect(sandbox.self[TYPESHED_GLOBAL]).toEqual({ "x.pyi": "# </script><script>alert(1)</script>\n" });
  });
  it("is deterministic and independent of insertion order", () => {
    const reversed = new Map([...files].reverse());
    expect(renderTypeshedModule(reversed)).toBe(renderTypeshedModule(files));
    expect(
      Object.keys(
        JSON.parse(
          renderTypeshedModule(files)
            .replace(/^[^=]*= /, "")
            .replace(/;\n$/, ""),
        ),
      ),
    ).toEqual(["VERSIONS", "builtins.pyi", "os/__init__.pyi"]);
  });
});
