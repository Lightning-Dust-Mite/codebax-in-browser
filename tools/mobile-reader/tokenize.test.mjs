import assert from "node:assert/strict";
import test from "node:test";
import { lineSpans, tokenize } from "./tokenize.mjs";

// "@{" stands for a template expression opener: the literal would trip the template-string lint rule.
const S = (text) => text.replaceAll("@{", "$" + "{");
const rebuild = (text, tokens) => tokens.map((t) => text.slice(t.start, t.end)).join("");
const pairs = (language, text) =>
  tokenize(language, text)
    .filter((t) => t.type !== "plain")
    .map((t) => [t.type, text.slice(t.start, t.end)]);

/** Contiguous from 0 to the end, no empty token, and joining the slices gives the source back. */
function assertExact(language, text) {
  const tokens = tokenize(language, text);
  let at = 0;
  for (const t of tokens) {
    assert.equal(t.start, at, `gap or overlap at ${at} in ${JSON.stringify(text)}`);
    assert.ok(t.end > t.start, "empty token");
    at = t.end;
  }
  assert.equal(at, text.length);
  assert.equal(rebuild(text, tokens), text);
}

const TS_EDGES = [
  "",
  "\n",
  "const a = 1;\n",
  'const s = "unterminated\nnext();',
  "const t = 'it\\'s';\r\nlet x;\r\n",
  "/* never closed\nstill comment",
  "// comment only",
  "\tif (a)\t{\n\t\treturn 1;\n\t}",
  "const 名前 = '日本語 😀'; // ☃ \ud83d",
  "const t = `a@{b + `c@{d}`}e` + `open @{x",
  "const u = `line1\nline2 @{ {a: 1}.a } end`;",
  "x = a / b / c; y = (1) / 2;",
  "const r = /ab[/]c\\/d/gi.test(s);",
  "return /'/.test(x) ? 'a' : \"b\";",
  "a = b\n/ c / d",
  "const bad = /unterminated\nnext",
  "0x1F 0b101 0o7 1_000 1.5e-3 .5 10n 1..toString()",
  "'\\\r\nstill string'",
  "`@{`",
];
const PY_EDGES = [
  "",
  "\n",
  "x = 1\n",
  "s = 'unterminated\nnext = 2",
  's = """never closed\nstill string',
  "s = '''a\nb''' + r'\\d' + b\"x\" + Rb'y' + f\"{x!r}\" + u'z'",
  "r'raw \\' still raw' + 'a'",
  "# comment only",
  "# c\r\nx = 1\r\n",
  "\tif a:\n\t\treturn 1",
  "名前 = '日本語 😀'  # ☃",
  "@decorator.name(arg)\ndef f(): pass\n    @other\nclass A: pass",
  "a @ b\nx = a @b",
  "0x1F 0o7 0b1 1_000 1.5e-3j .5 10",
  "'a\\\nb'",
  "def f(self): return None",
];

test("tokens are contiguous and reproduce the source exactly", () => {
  for (const text of TS_EDGES) assertExact("typescript", S(text));
  for (const text of PY_EDGES) assertExact("python", text);
});

test("random source never breaks exactness or throws", () => {
  const alphabet = [
    "'",
    '"',
    "`",
    "@{",
    "}",
    "{",
    "/",
    "*",
    "\\",
    "\n",
    "\r\n",
    "#",
    "@",
    "\t",
    " ",
    "a",
    "B",
    "1",
    ".",
    "(",
    "rb",
    "f",
    "'''",
  ];
  let seed = 7;
  const next = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed;
  };
  for (let run = 0; run < 400; run++) {
    let text = "";
    for (let k = next() % 40; k > 0; k--) text += S(alphabet[next() % alphabet.length]);
    assertExact("typescript", text);
    assertExact("python", text);
  }
});

test("TypeScript classes", () => {
  assert.deepEqual(pairs("typescript", "export type Handler<T = any> = (e: T) => void; // done"), [
    ["kw", "export"],
    ["kw", "type"],
    ["typ", "Handler"],
    ["typ", "T"],
    ["typ", "any"],
    ["typ", "T"],
    ["kw", "void"],
    ["com", "// done"],
  ]);
  assert.deepEqual(pairs("typescript", "const n = 0x1F + 2.5e3; call(true, null)"), [
    ["kw", "const"],
    ["num", "0x1F"],
    ["num", "2.5e3"],
    ["fn", "call"],
    ["lit", "true"],
    ["lit", "null"],
  ]);
  // a parameter called `type` is not a keyword; `from` is one only before a module string
  assert.deepEqual(pairs("typescript", "on(type, h) { const from = 1; } import {a} from 'm'"), [
    ["fn", "on"],
    ["kw", "const"],
    ["num", "1"],
    ["kw", "import"],
    ["kw", "from"],
    ["str", "'m'"],
  ]);
});

test("TypeScript template literals nest and stay bounded", () => {
  const text = S("`a@{b + `c@{d}`}e` + 1");
  assert.deepEqual(pairs("typescript", text), [
    ["str", S("`a@{")],
    ["str", S("`c@{")],
    ["str", "}`}e`"],
    ["num", "1"],
  ]);
  assert.deepEqual(pairs("typescript", S("`open @{x")), [["str", S("`open @{")]]);
});

test("TypeScript slashes: division stays plain, regex after an operator is a literal, a bad regex never runs on", () => {
  assert.deepEqual(pairs("typescript", "x = a / b / c"), []);
  assert.deepEqual(pairs("typescript", "y = (1) / 2 / 3"), [
    ["num", "1"],
    ["num", "2"],
    ["num", "3"],
  ]);
  assert.deepEqual(pairs("typescript", "t = /a[/]b/g.test(s)"), [
    ["str", "/a[/]b/g"],
    ["fn", "test"],
  ]);
  const t = tokenize("typescript", "z = /unterminated\nq = 'x'");
  assert.deepEqual(
    t.filter((k) => k.type === "str").map((k) => k.end - k.start),
    [3],
  );
});

test("TypeScript strings end at the line end when unterminated, comments at the end of the text", () => {
  assert.deepEqual(pairs("typescript", "a = 'oops\nb = 2"), [
    ["str", "'oops"],
    ["num", "2"],
  ]);
  assert.deepEqual(pairs("typescript", "/* x\ny"), [["com", "/* x\ny"]]);
  assert.deepEqual(pairs("typescript", "a = 1 // tail\nb"), [
    ["num", "1"],
    ["com", "// tail"],
  ]);
});

test("Python classes", () => {
  assert.deepEqual(pairs("python", "@functools.cache\ndef make(x: int = 0x10) -> Parser: return None  # hi"), [
    ["deco", "@functools.cache"],
    ["kw", "def"],
    ["fn", "make"],
    ["num", "0x10"],
    ["typ", "Parser"],
    ["kw", "return"],
    ["lit", "None"],
    ["com", "# hi"],
  ]);
  // constants are plain, `@` between operands is an operator, not a decorator
  assert.deepEqual(pairs("python", "ASCII_CTRL = a @ b"), []);
});

test("Python strings: prefixes, raw escapes, triple quotes, unterminated", () => {
  assert.deepEqual(pairs("python", 'a = rb\'x\\\'y\' + f"{v}" + Rb"q"'), [
    ["str", "rb'x\\'y'"],
    ["str", 'f"{v}"'],
    ["str", 'Rb"q"'],
  ]);
  assert.deepEqual(pairs("python", "s = '''a\n# not a comment\nb''' # real"), [
    ["str", "'''a\n# not a comment\nb'''"],
    ["com", "# real"],
  ]);
  assert.deepEqual(pairs("python", "s = '''never\nclosed"), [["str", "'''never\nclosed"]]);
  assert.deepEqual(pairs("python", "s = 'open\nx = 1"), [
    ["str", "'open"],
    ["num", "1"],
  ]);
  // an identifier that merely ends in a prefix letter is not a prefix
  assert.deepEqual(pairs("python", 'bar"x"'), [["str", '"x"']]);
});

test("CRLF, tabs and unicode keep their offsets", () => {
  const text = "a = 'é😀'\r\n\tb = 2\r\n";
  const tokens = tokenize("python", text);
  const str = tokens.find((t) => t.type === "str");
  assert.equal(text.slice(str.start, str.end), "'é😀'");
  assert.equal(rebuild(text, tokens), text);
});

test("lineSpans cuts multi-line tokens at each line and uses line-local columns", () => {
  const text = "a = 1\n'''x\ny''' + 2\n";
  const lines = lineSpans(text, tokenize("python", text));
  assert.equal(lines.length, text.split("\n").length);
  assert.deepEqual(lines[0], [{ start: 4, end: 5, cls: "num" }]);
  assert.deepEqual(lines[1], [{ start: 0, end: 4, cls: "str" }]);
  assert.deepEqual(lines[2], [
    { start: 0, end: 4, cls: "str" },
    { start: 7, end: 8, cls: "num" },
  ]);
  assert.deepEqual(lines[3], []);
  const lineText = text.split("\n");
  for (const [i, spans] of lines.entries()) for (const s of spans) assert.ok(s.end <= lineText[i].length);
});

test("TypeScript: a hostile line of unclosed regex classes stays linear (no quadratic rescans)", () => {
  const src = "(/[[[[".repeat(35000); // ~200 KB on one line
  const t0 = Date.now();
  const tokens = tokenize("typescript", src);
  const ms = Date.now() - t0;
  assert.ok(tokens.map((t) => src.slice(t.start, t.end)).join("") === src, "tokens must reproduce the source");
  assert.ok(ms < 500, `took ${ms} ms`);
});
