import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isStdlibDataModule, scanDir } from "../src/inspect.ts";
import { renderTypeshedModule, TYPESHED_MODULE } from "../src/typeshed.ts";

const STUBS = new Map([
  ["builtins.pyi", "def eval(source: str) -> object: ...\ndef fetch(url: str) -> bytes: ...\nclass Function: ...\n"],
  ["ast.pyi", "def literal_eval(s: str) -> object: ...  # <b>é</b>\n"],
  ["VERSIONS", "builtins: 3.0-\nast: 3.0-\n"],
]);
const valid = renderTypeshedModule(STUBS);
const PREFIX = "self.codebaxTypeshedStdlib = ";
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

describe("isStdlibDataModule", () => {
  it("accepts exactly the generated module", () => {
    expect(isStdlibDataModule(valid)).toBe(true);
  });

  it.each([
    ["appended call", `${valid};fetch('x')\n`],
    ["extra statement before", `var a=1;\n${valid}`],
    ["altered prefix", valid.replace("self.", "globalThis.")],
    ["other global name", valid.replace("codebaxTypeshedStdlib", "evil")],
    ["second assignment", `${valid}${valid}`],
    ["html comment", `<!--\n${valid}`],
    ["js comment", valid.replace(" = ", " = /* x */ ")],
    ["trailing comment", `${valid}// done\n`],
    ["missing final newline", valid.slice(0, -1)],
    ["eval call as value", 'self.codebaxTypeshedStdlib = eval("1");\n'],
    [
      "JSON.parse wrapper",
      `self.codebaxTypeshedStdlib = JSON.parse(${JSON.stringify(valid.slice(PREFIX.length, -2))});\n`,
    ],
    ["computed property", 'self.codebaxTypeshedStdlib = {["a"+"b"]: "x"};\n'],
    ["unescaped </script>", valid.replace("{", '{"x.pyi":"</script>",')],
    ["unescaped <", valid.replace("\\u003cb>", "<b>")],
    ["non-string value", 'self.codebaxTypeshedStdlib = {"a.pyi": 1};\n'],
    ["array", 'self.codebaxTypeshedStdlib = ["a"];\n'],
    ["duplicate key", 'self.codebaxTypeshedStdlib = {"a.pyi":"x","a.pyi":"y"};\n'],
    ["unsorted keys", 'self.codebaxTypeshedStdlib = {"b.pyi":"x","a.pyi":"y"};\n'],
    ["extra whitespace", valid.replace("{", "{ ")],
    ["empty", ""],
  ])("rejects %s", (_name, text) => {
    expect(isStdlibDataModule(text)).toBe(false);
  });
});

describe("scanDir with the stdlib module", () => {
  const withDir = (files: Record<string, string | Buffer>, fn: (d: string) => void) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stdlib-data-"));
    try {
      for (const [n, c] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true });
        fs.writeFileSync(path.join(dir, n), c);
      }
      fn(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const file = `dist/codebax/${TYPESHED_MODULE}`;

  it("classifies a valid module as data and reports no findings for stub text such as def eval(", () => {
    withDir({ [file]: valid }, (d) => {
      const r = scanDir(d);
      expect(r.dataFiles).toEqual([file]);
      expect(r.scannedFiles).toEqual([]);
      expect(r.findings).toEqual([]);
    });
  });

  it.each([
    ["appended call", `${valid};fetch('x')\n`, "fetch"],
    ["extra statement", `${valid}eval(s);\n`, "eval"],
    ["altered prefix", `var x=1;${valid}`, "eval"],
    ["eval call", 'self.codebaxTypeshedStdlib = eval("1");\n', "eval"],
    ["second assignment", `${valid}self.other = new Function("x");\n`, "Function"],
    ["html comment", `<!-- ${valid}`, "eval"],
    ["unescaped </script>", valid.replace("{", '{"x.pyi":"</script>",'), "eval"],
  ])("scans a module with %s and reports findings", (_name, text, rule) => {
    withDir({ [file]: text }, (d) => {
      const r = scanDir(d);
      expect(r.dataFiles).toEqual([]);
      expect(r.scannedFiles).toEqual([file]);
      expect(r.findings.some((f) => f.rule === rule)).toBe(true);
    });
  });

  it("rejects a stray invalid UTF-8 byte inside a string value, which decodes to U+FFFD", () => {
    const bytes = Buffer.concat([Buffer.from(renderTypeshedModule(new Map([["a.pyi", "x\u{fffd}y"]])), "utf8")]);
    const at = bytes.indexOf(Buffer.from("x\u{fffd}y"));
    const bad = Buffer.concat([bytes.subarray(0, at + 1), Buffer.from([0xff]), bytes.subarray(at + 4)]);
    expect(isStdlibDataModule(bytes)).toBe(true);
    expect(isStdlibDataModule(bad)).toBe(false);
    withDir({ [file]: bad }, (d) => {
      const r = scanDir(d);
      expect(r.dataFiles).toEqual([]);
      expect(r.scannedFiles).toEqual([file]);
    });
  });

  it("does not treat a valid-looking module under another name as data", () => {
    withDir({ "other.js": valid }, (d) => {
      const r = scanDir(d);
      expect(r.dataFiles).toEqual([]);
      expect(r.counts.blocking).toBeGreaterThan(0);
    });
  });

  it("binds to the manifest sha256 when one is given", () => {
    withDir({ [file]: valid }, (d) => {
      expect(scanDir(d, { manifest: [{ path: file, sha256: sha(valid) }] }).dataFiles).toEqual([file]);
      const wrong = scanDir(d, { manifest: [{ path: file, sha256: sha("x") }] });
      expect(wrong.dataFiles).toEqual([]);
      expect(wrong.counts.blocking).toBeGreaterThan(0);
      const otherPath = scanDir(d, { manifest: [{ path: "elsewhere/typeshed-stdlib.js", sha256: sha(valid) }] });
      expect(otherPath.dataFiles).toEqual([]);
      expect(otherPath.counts.blocking).toBeGreaterThan(0);
      const missing = scanDir(d, { manifest: [] });
      expect(missing.dataFiles).toEqual([]);
      expect(missing.counts.blocking).toBeGreaterThan(0);
    });
  });

  it("without a manifest any nested file named typeshed-stdlib.js that passes the exact check is data (pinned)", () => {
    withDir({ [`x/y/${TYPESHED_MODULE}`]: valid }, (d) => {
      expect(scanDir(d).dataFiles).toEqual([`x/y/${TYPESHED_MODULE}`]);
    });
  });

  it("still fully scans a normal engine bundle next to the data module", () => {
    withDir({ [file]: valid, "dist/codebax/codebaxEngine.js": "var a=eval(s);fetch(u);" }, (d) => {
      const r = scanDir(d);
      expect(r.dataFiles).toEqual([file]);
      expect(r.scannedFiles).toEqual(["dist/codebax/codebaxEngine.js"]);
      expect(r.findings.map((f) => f.rule)).toEqual(expect.arrayContaining(["eval", "fetch"]));
      expect(r.findings.every((f) => f.file === "dist/codebax/codebaxEngine.js")).toBe(true);
    });
  });

  it("checks a large module and a large hostile non-module in linear time", () => {
    const big = new Map<string, string>();
    for (let i = 0; i < 2000; i++) big.set(`m${String(i).padStart(5, "0")}.pyi`, "def eval(x): ...\n".repeat(200));
    const text = renderTypeshedModule(big);
    const hostile = `${text.slice(0, -2)} ;\nfetch(1);\n`;
    const c0 = process.cpuUsage();
    expect(isStdlibDataModule(text)).toBe(true);
    expect(isStdlibDataModule(hostile)).toBe(false);
    expect(isStdlibDataModule(`self.codebaxTypeshedStdlib = {${'"a":"\\\\'.repeat(200_000)}`)).toBe(false);
    const c = process.cpuUsage(c0);
    expect((c.user + c.system) / 1000).toBeLessThan(3000); // CPU time, so parallel workspace load cannot flake the bound
  });
});

describe("CLI with the stdlib module", () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "inspect-cli.ts");
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 20_000 });

  it("exits 0 on the data module, and 1 when its manifest hash does not match", { timeout: 120_000 }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-stdlib-"));
    try {
      const bundle = path.join(dir, "bundle");
      fs.mkdirSync(bundle);
      fs.writeFileSync(path.join(bundle, TYPESHED_MODULE), valid);
      const good = path.join(dir, "good.json");
      const bad = path.join(dir, "bad.json");
      fs.writeFileSync(good, JSON.stringify({ files: [{ path: TYPESHED_MODULE, sha256: sha(valid) }] }));
      fs.writeFileSync(bad, JSON.stringify({ files: [{ path: TYPESHED_MODULE, sha256: sha("x") }] }));
      const ok = run(bundle, "--manifest", good);
      expect(ok.status).toBe(0);
      expect(ok.stdout).toContain(`DATA ${TYPESHED_MODULE}`);
      expect(run(bundle).status).toBe(0);
      expect(run(bundle, "--manifest", bad).status).toBe(1);
      expect(run(bundle, "--manifest", path.join(dir, "missing.json")).status).toBe(2);
      expect(run(bundle, "--manifest").status).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
