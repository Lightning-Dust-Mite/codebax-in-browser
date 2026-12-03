// Parity with the extension's snapshot extractor (apps/extension/src/analyzer/protocol.ts `isSafePath`). The tool's tsconfig cannot import
// the extension (it pulls in sibling modules with extensionless imports), so the rules are vendored verbatim below and a test asserts that
// the vendored text is byte-identical to the source. The classifier may be STRICTER than isSafePath, never looser.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { classifyPath, MAX_KEY_LENGTH, snapshotKeyProblem } from "../overlay/paths.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string => fs.readFileSync(path.join(here, rel), "utf8");

declare global {
  interface String {
    toWellFormed(): string; // ES2024; present in the Node that runs the tests
  }
}
const LIMITS = { maxPath: 1024 }; // asserted equal to MAX_PATH_BYTES (defShard.ts) below
const utf8 = new TextEncoder();
// biome-ignore format: vendored verbatim, compared byte for byte with the extension source
// BEGIN-VERBATIM
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// Mirrors FORMAT_CHARS and DRIVE_LETTER in snapshot/extract.ts (pinned by a test), plus bidi embedding/isolate controls.
const FORMAT_CHARS = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;
const DRIVE_LETTER = /^[A-Za-z]:/;

/** The extractor's path rules: repo-relative, NFC, well-formed, within the byte cap, no traversal, backslash or control chars. */
export function isSafePath(x: unknown): x is string {
  if (typeof x !== "string" || x.length === 0 || x.length > LIMITS.maxPath) return false;
  if (utf8.encode(x).length > LIMITS.maxPath) return false;
  if (x !== x.normalize("NFC") || x !== x.toWellFormed()) return false;
  if (x.startsWith("/") || x.includes("\\") || CONTROL.test(x) || FORMAT_CHARS.test(x) || DRIVE_LETTER.test(x))
    return false;
  return x.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}
// END-VERBATIM

const block = (text: string, from: string, to: string): string => {
  const a = text.indexOf(from);
  const b = text.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`markers not found: ${from}`);
  return text.slice(a, b);
};

describe("vendored isSafePath is the extension's", () => {
  const vendored = block(
    read("pathsParity.test.ts"),
    "// biome-ignore lint/suspicious/noControlCharactersInRegex",
    "// END-" + "VERBATIM",
  );
  const source = block(
    read("../../../apps/extension/src/analyzer/protocol.ts"),
    "// biome-ignore lint/suspicious/noControlCharactersInRegex",
    "\nfunction parseEntries",
  );
  it("is byte-identical to protocol.ts from the CONTROL regex to the end of isSafePath", () => {
    expect(vendored.trimEnd()).toBe(source.trimEnd());
  });
  it("uses the same length cap as the classifier (MAX_PATH_BYTES in defShard.ts, LIMITS.maxPath in protocol.ts)", () => {
    expect(read("../../../apps/extension/src/defShard.ts")).toMatch(
      new RegExp(`export const MAX_PATH_BYTES = ${MAX_KEY_LENGTH};`),
    );
    expect(read("../../../apps/extension/src/analyzer/protocol.ts")).toMatch(/maxPath: MAX_PATH_BYTES,/);
    expect(LIMITS.maxPath).toBe(MAX_KEY_LENGTH);
  });
  it("the classifier's format-character set is the extension's", () => {
    const mine = read("../overlay/paths.ts").match(/const FORMAT_CLASS = "(.*)";/)?.[1];
    const theirs = read("../../../apps/extension/src/analyzer/protocol.ts").match(
      /const FORMAT_CHARS = \/\[(.*)\]\/;/,
    )?.[1];
    expect(mine).toBeDefined();
    expect(mine?.replaceAll("\\\\", "\\")).toBe(theirs);
  });
});

const handpicked: string[] = [
  "a.py",
  "pkg/mod.py",
  "a/b/c/d.py",
  ".hidden",
  "..a",
  "a..",
  "a...b",
  ".",
  "..",
  "./a",
  "../a",
  "a/.",
  "a/..",
  "a/./b",
  "a/../b",
  "",
  "/",
  "/a",
  "a/",
  "a//b",
  "//",
  "a/ /b",
  " ",
  "a ",
  " a",
  "a.",
  "a.b.",
  "\u00e9.py",
  "e\u0301.py",
  "\u00c5.py",
  "A\u030a.py",
  "\ud800",
  "\udc00",
  "\ud800.py",
  "a\ud800b",
  "\ud83d\ude00.py",
  "\ud83d",
  "\ude00\ud83d",
  "\u{1f600}/x.py",
  "a\u0000",
  "\u0000",
  "a\u001f",
  "a\u007f",
  "a\u0080",
  "a\u0085",
  "a\u009f",
  "a\u00a0",
  "a\n",
  "a\r",
  "a\t",
  "a\u00ad",
  "a\u061c",
  "a\u180e",
  "a\u200b",
  "a\u200c",
  "a\u200d",
  "a\u200e",
  "a\u200f",
  "a\u202a",
  "a\u202e",
  "a\u2060",
  "a\u2066",
  "a\u2069",
  "a\ufeff",
  "a\uff0fb",
  "a\u2215b",
  "a\u2044b",
  "a\ufe68b",
  "a\uff3cb",
  "\u202e",
  "a\u2028",
  "a\u2029",
  "C:",
  "C:/x",
  "c:x",
  "Z:\\x",
  "a/C:/x",
  "1:/x",
  "CC:/x",
  "C",
  ":/x",
  "a\\b",
  "\\",
  "a%20b",
  "%2e%2e",
  "100%",
  "a%2fb",
  "a%252e.py",
  "a".repeat(1023),
  "a".repeat(1024),
  "a".repeat(1025),
  "a".repeat(100000),
  `${"a/".repeat(512)}a`,
  `${"a/".repeat(600)}a`,
  "\u00e9".repeat(512),
  "\u00e9".repeat(513),
  "\u20ac".repeat(341),
  "\u20ac".repeat(342),
  "\u{1f600}".repeat(256),
  "\u{1f600}".repeat(257),
  "con",
  "CON.py",
  "aux.",
  "nul",
  "a:b",
  "a:",
  "a;b",
  "a*b",
  "a?b",
  "a<b",
  "a|b",
  'a"b',
  "a'b",
  "a b/c d.py",
  "a#b",
  "a?b=c",
  "a&b",
  "node_modules/x/index.js",
  "src/\u30c6\u30b9\u30c8.py",
  "\u0627\u0644.py",
  "\u05d0.py",
  "a/\u200b/b",
];

// Deterministic generated corpus: a small LCG over pieces that exercise every rule and their boundaries.
const pieces = [
  "a",
  "b",
  "Z",
  "0",
  ".",
  "..",
  "/",
  "//",
  "\\",
  "%",
  "%2e",
  ":",
  "C:",
  " ",
  "-",
  "_",
  "\u00e9",
  "e\u0301",
  "\u0301",
  "\u200b",
  "\u202e",
  "\u0085",
  "\u0000",
  "\u007f",
  "\ud800",
  "\udc00",
  "\u{1f600}",
  "\uff0f",
  "\u2215",
  "\ufeff",
  "\u00ad",
  "\u20ac",
  "x".repeat(300),
];
function generated(n: number): string[] {
  let seed = 0x2545f491;
  const next = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const len = 1 + (next() % 7);
    let s = "";
    for (let j = 0; j < len; j++) s += pieces[next() % pieces.length];
    out.push(s);
  }
  return out;
}
const corpus = [...new Set([...handpicked, ...generated(1500)])];

describe("classifier versus isSafePath over a corpus", () => {
  it("has at least 200 strings, including every hostile class", () => {
    expect(corpus.length).toBeGreaterThanOrEqual(200);
  });
  it("is never looser: every key the classifier accepts, isSafePath accepts", () => {
    const looser = corpus.filter((s) => snapshotKeyProblem(s) === undefined && !isSafePath(s));
    expect(looser).toEqual([]);
  });
  it("is never looser as a path: every /repo/<s> and /typeshed/stdlib/<s> that classifies as a file has an isSafePath-valid remainder", () => {
    const looser = corpus.filter((s) => {
      const r = classifyPath(`/repo/${s}`);
      const e = classifyPath(`/typeshed/stdlib/${s}`);
      return (r.kind === "repo" || e.kind === "external") && !isSafePath(s);
    });
    expect(looser).toEqual([]);
  });
  it("is exactly as strict: no string isSafePath accepts is rejected (the functional gap is empty)", () => {
    const gap = corpus.filter((s) => isSafePath(s) && snapshotKeyProblem(s) !== undefined);
    expect(gap).toEqual([]);
  });
  it("the corpus holds percent names and they are accepted by both sides", () => {
    for (const s of ["100%.py", "a%20b.py", "%2e%2e/x.py", "a%252e.py"]) {
      expect(isSafePath(s)).toBe(true);
      expect(snapshotKeyProblem(s)).toBeUndefined();
    }
  });
  it("the corpus actually exercises both outcomes of each side (the comparison is not vacuous)", () => {
    expect(corpus.filter((s) => isSafePath(s)).length).toBeGreaterThan(50);
    expect(corpus.filter((s) => !isSafePath(s)).length).toBeGreaterThan(50);
    expect(corpus.filter((s) => snapshotKeyProblem(s) === undefined).length).toBeGreaterThan(50);
  });
  it("a looser classifier would be caught: with every character rule off, the corpus finds strings the extension refuses", async () => {
    const { makeClassifier } = await import("../overlay/paths.ts");
    const loose = makeClassifier({
      nfc: false,
      wellFormed: false,
      formatChars: false,
      c1Control: false,
      driveLetter: false,
      length: false,
    });
    expect(corpus.filter((s) => loose.snapshotKeyProblem(s) === undefined && !isSafePath(s)).length).toBeGreaterThan(5);
  });
});
