import { describe, expect, it } from "vitest";
import { scanImports } from "./import-scan.ts";
import { contentImportProblems, lazyImportCount, lintChunk, urlsIn } from "./manifest-lint.ts";

const LAZY = 'import(Ne.runtime.getURL("/lazy.js"))';
const counts = (src: string) => {
  const r = scanImports(src);
  return { dynamic: r.dynamic.length, static: r.static.length };
};

describe("scanImports: trivia between import and its operand", () => {
  // Every line terminator ends a line comment: \n, \r, U+2028, U+2029. HTML-like comments end at a terminator too.
  const terminators: [string, string][] = [
    ["LF", "\n"],
    ["CR", "\r"],
    ["CRLF", "\r\n"],
    ["U+2028", " "],
    ["U+2029", " "],
  ];
  it.each(terminators)("dynamic: a line comment ended by %s", (_n, lt) => {
    expect(counts(`import//x${lt}(u)`)).toEqual({ dynamic: 1, static: 0 });
  });
  it.each(terminators)("dynamic: an HTML-like comment ended by %s", (_n, lt) => {
    expect(counts(`import<!--x${lt}(u)`)).toEqual({ dynamic: 1, static: 0 });
  });
  it.each(terminators)("static: a line comment ended by %s", (_n, lt) => {
    expect(counts(`a;import//c${lt}{a} from 'b'`)).toEqual({ dynamic: 0, static: 1 });
  });
  it("a line terminator inside the comment text does not end the scan early for a block comment", () => {
    expect(counts("import/*a\nb\rc*/(u)")).toEqual({ dynamic: 1, static: 0 });
  });
  it.each([
    ["block comment", "import/*c*/(u)"],
    ["many block comments", "import/**//**/ /*x*/(u)"],
    ["whitespace and tabs", "import \t\v\f ﻿(u)"],
    ["a comment with the line-comment opener inside", "import/*//*/(u)"],
    ["a line comment ending at a bare newline then more trivia", "import//x\n  /*y*/ //z\n(u)"],
    ["a line-start HTML close comment", "import\n--> x\n(u)"],
  ])("dynamic: %s", (_n, src) => {
    expect(counts(src)).toEqual({ dynamic: 1, static: 0 });
  });
  it.each([
    ["block comment then default binding", "a;import/*c*/x from 'y'"],
    ["line comment then named bindings", "a;\nimport//c\n{a} from 'b'"],
    ["side-effect import", 'x();import"./a.js"'],
    ["namespace import", "x();import*as a from'./x.js'"],
    ["at the start of the text", 'import{a}from"./x.js"'],
    ["after a closing brace", 'function f(){}import{a}from"./x.js"'],
  ])("static: %s", (_n, src) => {
    expect(counts(src)).toEqual({ dynamic: 0, static: 1 });
  });
  it.each([
    ["import.meta", "var u=import.meta.url"],
    ["import.meta with a comment", "var u=import/*c*/.meta.url"],
    ["a method named import", "x.import(y)"],
    ["a longer identifier before", "reimport(y)"],
    ["a longer identifier after", "importScripts(y)"],
    ["the word in prose inside a string", 'var m="please import a file"'],
    ["an unterminated block comment hides nothing that runs", "import/*(u)"],
    ["nothing after", "import"],
  ])("ignores %s", (_n, src) => {
    expect(counts(src)).toEqual({ dynamic: 0, static: 0 });
  });
});

describe("the lints see imports hidden by comments and line terminators", () => {
  it.each([
    ["CR", "import//x\r(u)"],
    ["U+2028", "import//x (u)"],
    ["U+2029", "import//x (u)"],
    ["an HTML-like comment", "import<!--\n(u)"],
    ["a block comment", "import/*x*/(u)"],
  ])("content script: a foreign dynamic import behind %s is rejected", (_n, src) => {
    expect(contentImportProblems(`run();${src}`).join()).toContain("other than the lazy chunk getURL import");
  });
  it.each([
    ["CR", "import//x\r(u)"],
    ["U+2028", "import//x (u)"],
    ["an HTML-like comment", "import<!--\n(u)"],
    ["a block comment", "import/*x*/(u)"],
  ])("lazy chunk: an import() behind %s is rejected", (_n, src) => {
    expect(lintChunk(`run();${src}`).join()).toContain("must not contain import()");
  });
  it.each([
    ["a block comment and a default binding", "run();import/*c*/x from 'y'"],
    ["a line comment and named bindings", "run();\nimport//c\n{a} from 'b'"],
    ["a CR line comment", "run();import//c\r{a} from 'b'"],
  ])("static import behind %s is rejected in the content script and the chunk", (_n, src) => {
    expect(contentImportProblems(src).join()).toContain("static import");
    expect(lintChunk(src).join()).toContain("static import");
  });
  it("the legit load behind comments and line terminators still counts once", () => {
    const load = (gap: string) => `x=import${gap}(Ne.runtime.getURL("/lazy.js"))`;
    for (const gap of ["/*c*/", "//c\r", "//c ", "<!--c\n", " "]) {
      expect(lazyImportCount(load(gap)), JSON.stringify(gap)).toBe(1);
      expect(contentImportProblems(load(gap)), JSON.stringify(gap)).toEqual([]);
    }
  });
  it("the legit load after regex literals counts exactly once and a foreign import after them is rejected", () => {
    const pre = "var r=/\\//g;var q=/[/*]/;";
    expect(lazyImportCount(`${pre}x=${LAZY};var z=/[*/]/;`)).toBe(1);
    expect(contentImportProblems(`${pre}x=${LAZY};var z=/[*/]/;`)).toEqual([]);
    expect(contentImportProblems("var r=/a\\//;import(u);").join()).toContain("other than");
    expect(contentImportProblems("var r=/[/*]/;import(u);eval('1');var q=/[*/]/;").join()).toContain("other than");
    expect(lintChunk("var r=/[/*]/;import(u);eval('1');var q=/[*/]/;").join()).toContain("must not contain import()");
  });
  it("a method named import and a prose import are not reported", () => {
    expect(lintChunk("x.import(y);var m='please import a file';")).toEqual([]);
  });
});

describe("linear time on hostile input (a quadratic or exponential scan would take seconds to minutes)", () => {
  // The bound is generous for a loaded machine; the regressions it catches are 10^2 to 10^6 times slower. Serial runs take under 1 s per input
  // and 12 parallel vitest files measured up to 3.1 s (CPU contention, CIB-99 note), so 10 s keeps a 10x margin against a true regression
  // (a quadratic scan of these inputs takes minutes). The per-test timeout must exceed the bound, or vitest's 5 s default would fire first.
  const LIMIT_MS = 10_000;
  const TEST_TIMEOUT_MS = 60_000;
  const timed = (src: string): number => {
    const t = performance.now();
    scanImports(src);
    contentImportProblems(src);
    lintChunk(src);
    return performance.now() - t;
  };
  it.each([
    ["import then 10000 empty block comments", "import" + "/**/".repeat(10000) + "x"],
    ["50000 import/* with no close", "import/*".repeat(50000)],
    ["500000 import + line comment + newline", "import//x\n".repeat(500000)],
    ["800000 import + space", "import ".repeat(800000)],
    ["import then 5 MB of spaces", `import${" ".repeat(5_000_000)}x`],
    [
      "50000 import words in one comment, then 50000 comments",
      `/*${"import".repeat(50000)}*/${"/**/".repeat(50000)}(u)`,
    ],
    ["50000 import(a.a.a... chains", "import(a.a.a.a.a.a.a.a.a.a.a.a.a.a.a.a.a.a.a.a.a.a.a.a.a.a.".repeat(50000)],
    ["100000 location followed by spaces", `${"location          ".repeat(100000)}x`],
    ["a 300000-letter run (URL regex quadratic)", "a".repeat(300000)],
    ["200000 scheme-like openers", "http:".repeat(200000)],
  ])(
    "%s",
    (_n, src) => {
      expect(timed(src)).toBeLessThan(LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );
});

describe("Unicode whitespace and line terminators are word boundaries around import and export", () => {
  // ECMAScript WhiteSpace (TAB VT FF SP NBSP ZWNBSP + every Zs) and LineTerminator code points.
  const zs = [0x00a0, 0x1680, ...Array.from({ length: 11 }, (_v, i) => 0x2000 + i), 0x202f, 0x205f, 0x3000];
  const spaces = [0x09, 0x0b, 0x0c, 0x20, ...zs, 0xfeff].map((c) => String.fromCodePoint(c));
  const terminators = [0x0a, 0x0d, 0x2028, 0x2029].map((c) => String.fromCodePoint(c));
  const label = (ch: string) => `U+${ch.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}`;
  const all = [...spaces, ...terminators];

  it.each(all.map((c) => [label(c), c] as const))("dynamic import() around %s is flagged everywhere", (_n, ch) => {
    for (const src of [
      `import${ch}(u)`,
      `${ch}import(u)`,
      `x${ch}import(u)`,
      `;${ch}import(u)`,
      `x${ch}import${ch}(u)`,
    ]) {
      expect(counts(src).dynamic, JSON.stringify(src)).toBe(1);
      expect(contentImportProblems(src).join(), JSON.stringify(src)).toContain(
        "other than the lazy chunk getURL import",
      );
      expect(lintChunk(src).join(), JSON.stringify(src)).toContain("must not contain import()");
    }
  });
  it.each(all.map((c) => [label(c), c] as const))("the legit lazy load around %s still counts once", (_n, ch) => {
    const src = `x=${ch}import${ch}(Ne.runtime.getURL("/lazy.js"))${ch}`;
    expect(lazyImportCount(src)).toBe(1);
    expect(contentImportProblems(src)).toEqual([]);
  });
  it.each(all.map((c) => [label(c), c] as const))("static import around %s is flagged", (_n, ch) => {
    for (const src of [
      `import${ch}x from'./a'`,
      `;${ch}import x from'./a'`,
      `import${ch}{a}from'./a'`,
      `import${ch}*as a from'./a'`,
    ]) {
      expect(counts(src).static, JSON.stringify(src)).toBe(1);
      expect(contentImportProblems(src).join(), JSON.stringify(src)).toContain("static import");
      expect(lintChunk(src).join(), JSON.stringify(src)).toContain("static import");
    }
  });
  it.each(terminators.map((c) => [label(c), c] as const))("a line terminator %s starts a statement", (_n, lt) => {
    const src = `x=1${lt}import x from'./a'`;
    expect(counts(src).static).toBe(1);
    expect(lintChunk(src).join()).toContain("static import");
  });
  it("non-ASCII letters still make a longer identifier, so they are not imports", () => {
    for (const src of ["éimport(u)", "importé(u)", "x.import(u)"])
      expect(counts(src), src).toEqual({ dynamic: 0, static: 0 });
  });
  it.each(all.map((c) => [label(c), c] as const))(
    "export and re-export around %s is rejected in the chunk",
    (_n, ch) => {
      for (const src of [
        `export${ch}*from'./a'`,
        `export${ch}{a}from'./a'`,
        `;${ch}export${ch}*as x from'./a'`,
        `export${ch}const a=1`,
      ]) {
        expect(scanImports(src).exports.length, JSON.stringify(src)).toBe(1);
        expect(lintChunk(src).join(), JSON.stringify(src)).toContain("export or re-export");
      }
    },
  );
  it("export is ignored as a property, a longer word or prose", () => {
    for (const src of ["x.export(1)", "module.exports=1", "var m='please export a file'", "exported=1", "export"])
      expect(scanImports(src).exports, src).toEqual([]);
  });
  it("re-exports with comments between the words are rejected", () => {
    for (const src of ["export/*c*/*from'./a'", "a;export//c\n{a}from'./a'", "export<!--c\n*from'./a'"])
      expect(lintChunk(src).join(), src).toContain("export or re-export");
  });
});

describe("urlsIn", () => {
  it("finds URLs, with a bounded scheme walk", () => {
    expect(urlsIn("a=\"https://x.test/p?q=1\";b='wss://y.test'")).toEqual(["https://x.test/p?q=1", "wss://y.test"]);
    expect(urlsIn("chrome-extension://abc/offscreen.html)")).toEqual(["chrome-extension://abc/offscreen.html"]);
    expect(urlsIn("no urls here: a/b // c")).toEqual([]);
    expect(urlsIn("://x")).toEqual([]);
    expect(urlsIn("9://x")).toEqual([]);
  });
});
