// The ky-like fixture the hosted harness times (ADR-0016 section 6.2.3): a package `extends`, `./x.js` imports, an `export *` barrel, member
// accesses. A COPY of `ky` in apps/extension/tests/support/tierAFixtures.ts (tools may not import extension code); the extension test
// src/indexer/ts/hostedPartialFixture.test.ts compares the two, so they cannot drift apart.

const PKG = '{"extends":"@sindresorhus/tsconfig","compilerOptions":{"lib":["es2015","dom"]},"include":["src"]}';

export const ky = {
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
