// Test-only fixtures shared by the Tier A unit tests and the oracle (CIB-94). Snapshots are hand-written text; nothing is executed.

/** The leaf config of the ky-like fixtures: a package `extends` plus the leaf's own `lib` (the test lib set has no default `lib.d.ts`). */
export const PKG = '{"extends":"@sindresorhus/tsconfig","compilerOptions":{"lib":["es2015","dom"]},"include":["src"]}';
/** The same project with the base resolvable (no extends): the complete-build twin of `PKG`. */
export const COMPLETE = '{"compilerOptions":{"lib":["es2015","dom"]},"include":["src"]}';

export const ky: Record<string, string> = {
  "tsconfig.json": PKG,
  "src/errors.ts": [
    "export class KyError extends Error {", // 1
    "  readonly code = 1;", // 2
    "}", // 3
    "export type Options = { retry: number };", // 4
    "export const ver = 1;", // 5
  ].join("\n"),
  "src/core.ts": [
    'import { KyError, type Options } from "./errors.js";', // 1
    "export class Ky {", // 2
    "  options: Options = { retry: 1 };", // 3
    "  fail(): KyError {", // 4
    "    return new KyError();", // 5
    "  }", // 6
    "  get value(): number {", // 7
    "    return this.options.retry;", // 8
    "  }", // 9
    "}", // 10
  ].join("\n"),
  "src/index.ts": [
    'export * from "./core.js";', // 1
    'export { KyError } from "./errors.js";', // 2
    'export { ver as version } from "./errors.js";', // 3
  ].join("\n"),
  "src/main.ts": [
    'import { Ky, KyError, version } from "./index.js";', // 1
    "const k = new Ky();", // 2
    "k.fail();", // 3
    "const e = new KyError();", // 4
    "console.log(version, e, Array.from([1]));", // 5
    "const n = k.options.retry;", // 6
    "function local(x: number): number {", // 7
    "  return x + n;", // 8
    "}", // 9
    "local(1);", // 10
  ].join("\n"),
};

export const qc: Record<string, string> = {
  "tsconfig.json": PKG,
  "src/a.ts": "export const a = 1;\nexport function fa(): number {\n  return a;\n}\n",
  "src/b.ts": 'import { a, fa } from "./a";\nexport const b = a + fa();\n',
  "src/dir/index.ts": "export const d = 1;\n",
  "src/c.ts": 'import { d } from "./dir";\nimport { b } from "./b";\nexport const c = d + b;\n',
};

export const traps: Record<string, string> = {
  "tsconfig.json": PKG,
  "src/ok.ts": "export const ok = 1;\n",
  "src/b1.ts": "export const b1 = 1;\n",
  "src/b1.ios.ts": "export const b1 = 2;\n", // moduleSuffixes could retarget ./b1.js here
  "src/b2.ts": "export const b2 = 1;\n",
  "src/b2.js": "exports.b2 = 2;\n", // allowJs prefers .js over .ts
  "src/b3.ts": "export const b3 = 1;\n",
  "src/b3.d.ts": "export declare const b3: number;\n",
  "src/b4.ts": "export const b4 = 1;\n",
  "src/B4.ts": "export const b4 = 2;\n", // differs only by case
  "src/b5.ts": "export const b5 = 1;\n",
  "src/b5.test.ts": "export const t5 = 1;\n", // any path that starts with `b5.`
  "src/jsOnly.js": "export const jsOnly = 1;\n",
  "src/m.ts": [
    'import { ok } from "./ok.js";', // 1
    'import { b1 } from "./b1.js";', // 2
    'import { b2 } from "./b2.js";', // 3
    'import { b3 } from "./b3.js";', // 4
    'import { b4 } from "./b4.js";', // 5
    'import { b5 } from "./b5.js";', // 6
    'import { jsOnly } from "./jsOnly.js";', // 7
    "export const all = [ok, b1, b2, b3, b4, b5, jsOnly];", // 8
  ].join("\n"),
};

export const forms: Record<string, string> = {
  "tsconfig.json": PKG,
  "src/dts.ts": "export const dts = 1;\n",
  "src/up/u.ts": "export const u = 1;\n",
  "src/m.mts": "export const m = 1;\n",
  "src/c.cts": "export const c = 1;\n",
  "src/t.ts": "export const t = 1;\n",
  "src/x.tsx": "export const x = 1;\n",
  "src/up.ts": 'import { u } from "./up/u.js";\nexport const w = u;\n',
  "src/deep/d.ts": 'import { u } from "../up/u.js";\nexport const dd = u;\n',
  "src/main.ts": [
    'import { dts } from "./DTS.JS";', // 1 wrong case ext
    'import { m } from "./m.mjs";', // 2
    'import { c } from "./c.cjs";', // 3
    'import { t } from "./t.ts";', // 4
    'import { x } from "./x.js";', // 5 .tsx target
    'import { m as m2 } from "./m.mjs";', // 6
    'import { u } from "./up/u";', // 7 extensionless
    'import { u as u2 } from "src/up/u.js";', // 8 bare
    "export const all = [dts, m, c, t, x, m2, u, u2];", // 9
  ].join("\n"),
};

export const exportEq: Record<string, string> = {
  "tsconfig.json": PKG,
  "src/lib.ts": "const foo = { a: 1 };\nexport = foo;\n",
  "src/named.ts": "export const n = 1;\n",
  "src/dflt.ts": "export default function dflt(): number {\n  return 1;\n}\n",
  "src/use.ts": [
    'import foo from "./lib.js";', // 1
    'import * as ns from "./lib.js";', // 2
    'import { n } from "./named.js";', // 3
    'import dflt from "./dflt.js";', // 4
    'import * as nm from "./named.js";', // 5
    "export const all = [foo, ns, n, dflt, nm];", // 6
  ].join("\n"),
};

export const tsx: Record<string, string> = {
  "tsconfig.json": '{"extends":"@x/base","compilerOptions":{"jsx":"preserve"},"include":["src"]}',
  "src/comp.tsx": "export const Comp = (p: { foo: number }) => p.foo;\n",
  "src/ns.ts": "export type Inner = number;\nexport const val = 1;\n",
  "src/app.tsx": [
    'import { Comp } from "./comp.js";', // 1
    'import * as ns from "./ns.js";', // 2
    "type T = ns.Inner;", // 3
    "const obj = { a: 1, b: 2 };", // 4
    "const { a: renamed, b } = obj;", // 5
    'export const el = <div className="x"><Comp foo={1} /></div>;', // 6
    "export const all = [renamed, b, null as unknown as T];", // 7
  ].join("\n"),
};
