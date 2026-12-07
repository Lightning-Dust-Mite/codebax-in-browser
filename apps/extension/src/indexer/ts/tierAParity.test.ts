// CIB-94 (S2b1): complete builds must stay byte-identical. The digests below were captured from the base commit (49e0e73, S1)
// BEFORE the eligibility pass existed, so they pass there and must keep passing after it: the pass and the fold never touch a
// build whose configs are all complete.
import { describe, expect, it } from "vitest";
import { digestOf, indexFiles } from "../../../tests/support/tierA";

const barrel: Record<string, string> = {
  "tsconfig.json":
    '{"compilerOptions":{"strict":true,"module":"esnext","moduleResolution":"bundler"},"include":["src"]}',
  "src/errors.ts": "export class KyError extends Error {\n  code = 1;\n}\nexport type Opt = { a: number };\n",
  "src/core.ts": [
    'import { KyError, type Opt } from "./errors.js";',
    "export class Ky {",
    "  opt: Opt = { a: 1 };",
    "  fail(): KyError {",
    "    return new KyError();",
    "  }",
    "}",
    "export default function make(): Ky {",
    "  return new Ky();",
    "}",
  ].join("\n"),
  "src/index.ts":
    'export * from "./core.js";\nexport { KyError } from "./errors.js";\nexport { default } from "./core.js";\n',
  "src/main.ts": [
    'import make, { Ky, KyError } from "./index.js";',
    'import * as all from "./index.js";',
    "const k: Ky = make();",
    "k.fail();",
    "const e = new KyError();",
    "console.log(all.Ky, e, Array.from([1]));",
  ].join("\n"),
};

const withBase: Record<string, string> = {
  "tsconfig.json": '{"extends":"./tsconfig.base.json","include":["src"]}',
  "tsconfig.base.json": '{"compilerOptions":{"module":"commonjs","moduleResolution":"node10","allowJs":true}}',
  "src/a.ts": 'import { b } from "./b";\nexport const a = b + 1;\n',
  "src/b.ts": "export const b = 2;\n",
  "src/b.js": "exports.b = 3;\n",
  "src/c.js": 'const { a } = require("./a");\nmodule.exports = a;\n',
};

const noConfig: Record<string, string> = {
  "x.ts": "export function f(n: number): number {\n  return n * 2;\n}\n",
  "y.ts": 'import { f } from "./x";\nexport const v = f(2);\n',
  "z.js": 'import { v } from "./y";\nexport default v;\n',
};

const GOLDEN: Record<string, string> = {
  barrel: "7fbc78685b5872cca22eedbd3fff80eced2e1db7b8447ae48a9dd24e3988a43b",
  barrelHover: "880eedfc198e6f1b1225920ca1851b79ab176243a5159c17fd5be4769c1a99af",
  withBase: "3661737c50edbd6c3aeaed9c220d420018af387d13b032c298ce4bb24a815dc4",
  noConfig: "ad25391dde39b894b6287dd10a5312d29c360b321af36fd71d6b41dfb3203657",
};

describe("complete builds are byte-identical to the base commit", () => {
  const cases: [string, Record<string, string>, boolean][] = [
    ["barrel", barrel, false],
    ["barrelHover", barrel, true],
    ["withBase", withBase, false],
    ["noConfig", noConfig, false],
  ];
  for (const [name, files, hover] of cases) {
    it(`${name}: CBXS${hover ? " and CBXH" : ""} digest is the pre-S2b1 one`, () => {
      const out = indexFiles(files, { hover, inputComplete: true });
      expect(out.status).toBe("complete");
      expect(digestOf(out)).toBe(GOLDEN[name]);
    });
  }
});
