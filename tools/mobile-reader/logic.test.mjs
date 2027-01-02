import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acceptResult,
  EXPERIMENTAL_NOTICE,
  EXPERIMENTAL_SHORT,
  layerLine,
  MULTI_DECL_NOTE,
  multiDeclNote,
  NavStack,
  orderUsages,
  pickSet,
  segmentLine,
  setHref,
  symbolAt,
  usagesLabel,
} from "./logic.mjs";
import { SETS } from "./sets.mjs";

const REV = "6b41670516ed8e8b738612f60491995470aa63b3";

test("a result for another revision is refused with a visible message", () => {
  const r = acceptResult(REV, { revision: "f".repeat(40), path: "src/index.ts" });
  assert.equal(r.ok, false);
  assert.match(r.message, /Refused: result is for revision ffffffffffff, this view shows 6b41670516ed/);
});

test("a result without a revision, or a view without a pin, is refused", () => {
  assert.equal(acceptResult(REV, {}).ok, false);
  assert.equal(acceptResult(REV, null).ok, false);
  assert.equal(acceptResult("", { revision: REV }).ok, false);
});

test("a result for the displayed revision is accepted", () => {
  assert.deepEqual(acceptResult(REV, { revision: REV }), { ok: true });
});

test("symbolAt finds the token covering a column and nothing between tokens", () => {
  const segs = segmentLine("export default function mitt() {", [7, 14, 24, 28]);
  assert.deepEqual(
    segs.map((s) => s.text),
    ["export ", "default", " function ", "mitt", "() {"],
  );
  assert.equal(symbolAt(segs, 24)?.text, "mitt");
  assert.equal(symbolAt(segs, 27)?.text, "mitt");
  assert.equal(symbolAt(segs, 28), null);
  assert.equal(symbolAt(segs, 3), null);
});

test("segmentLine skips overlapping or empty ranges and clips to the line", () => {
  const segs = segmentLine("abc", [0, 2, 1, 3, 2, 2, 2, 9]);
  assert.deepEqual(
    segs.map((s) => s.text),
    ["ab", "c"],
  );
});

test("usages are ordered current file first, then path, line, column, without duplicates", () => {
  const paths = ["src/a.ts", "test/b.ts", "test/a.ts"];
  // rows: [pathIndex, line, start, end]
  const rows = Uint32Array.of(2, 9, 0, 3, 1, 5, 2, 6, 0, 1, 2, 3, 2, 3, 4, 7, 2, 3, 4, 7, 2, 3, 0, 2);
  const out = orderUsages(rows, paths, "test/b.ts").map((u) => `${u.path}:${u.line}:${u.start}`);
  assert.deepEqual(out, ["test/b.ts:5:2", "src/a.ts:1:2", "test/a.ts:3:0", "test/a.ts:3:4", "test/a.ts:9:0"]);
});

test("Back restores the original file, scroll offset and tapped token, most recent first", () => {
  const nav = new NavStack();
  nav.push({ file: "test/a.ts", scrollTop: 840, line: 12, start: 4 });
  nav.push({ file: "src/index.ts", scrollTop: 120, line: 30, start: 2 });
  assert.equal(nav.depth, 2);
  assert.deepEqual(nav.pop(), { file: "src/index.ts", scrollTop: 120, line: 30, start: 2 });
  assert.deepEqual(nav.pop(), { file: "test/a.ts", scrollTop: 840, line: 12, start: 4 });
  assert.equal(nav.pop(), null);
});

test("the bare URL keeps the default (TypeScript mitt) set; ?set= picks another; an unknown id falls back to the default", () => {
  assert.equal(pickSet("", SETS).id, "mitt");
  assert.equal(pickSet("?set=tomli", SETS).id, "tomli");
  assert.equal(pickSet("?set=nope", SETS).id, "mitt");
  assert.equal(pickSet("?x=1&set=tomli", SETS).language, "python");
});

test("the selector keeps the bare URL for the default set", () => {
  assert.equal(setHref("/", SETS[0], SETS), "/");
  assert.equal(setHref("/", SETS[1], SETS), "/?set=tomli");
});

test("data sets are pinned to full commits; only the Python one is experimental and it is indexed from src/ only", () => {
  assert.equal(SETS[0].repo, "developit/mitt");
  assert.equal(SETS[0].revision, REV);
  assert.equal(SETS[0].dataFile, "data.json");
  assert.equal(SETS[1].repo, "hukkin/tomli");
  assert.equal(SETS[1].revision, "36ef51d6a5a55e0eca077b58695390d041061bd4");
  assert.equal(new Set(SETS.map((s) => s.id)).size, SETS.length);
  for (const s of SETS) assert.match(s.revision, /^[0-9a-f]{40}$/);
  assert.ok(SETS[1].include.test("src/tomli/_parser.py"));
  assert.ok(!SETS[1].include.test("tests/test_misc.py"));
});

test("a Python usages count is never presented as complete", () => {
  assert.equal(usagesLabel(4, { known: true, partial: false, experimental: false }), "Usages (4)");
  assert.equal(usagesLabel(5, { known: true, partial: false, experimental: true }), "Usages (5, may be incomplete)");
  assert.equal(usagesLabel(5, { known: true, partial: true, experimental: true }), "Usages (5+)");
  assert.equal(usagesLabel(0, { known: false, partial: false, experimental: true }), "Usages (unknown)");
  assert.match(EXPERIMENTAL_NOTICE, /Experimental/);
  assert.match(EXPERIMENTAL_NOTICE, /incomplete/);
});

test("a result for the other data set's revision is refused", () => {
  const r = acceptResult(SETS[1].revision, { revision: SETS[0].revision });
  assert.equal(r.ok, false);
  assert.match(r.message, /result is for revision 6b41670516ed, this view shows 36ef51d6a5a5/);
});

test("layerLine keeps the symbol layer and the syntax layer independent and the text exact", () => {
  const text = "const Handler = new Map<string, Handler>(); // Handler";
  // symbols: Handler at 6..13, Handler in the type arguments at 32..39, Handler inside the comment at 47..54
  const occs = [6, 13, 32, 39, 47, 54];
  const spans = [
    { start: 0, end: 5, cls: "kw" },
    { start: 6, end: 13, cls: "typ" },
    { start: 16, end: 19, cls: "kw" },
    { start: 20, end: 23, cls: "typ" },
    { start: 24, end: 30, cls: "typ" },
    { start: 32, end: 38, cls: "typ" },
    { start: 44, end: 54, cls: "com" },
  ];
  const nodes = layerLine(text, occs, spans);
  assert.equal(nodes.map((n) => n.pieces.map((p) => p.text).join("")).join(""), text);
  const syms = nodes.filter((n) => n.symStart !== undefined);
  assert.deepEqual(
    syms.map((n) => n.symStart),
    [6, 32, 47],
  );
  assert.deepEqual(syms[0].pieces, [{ text: "Handler", cls: "typ" }]);
  // the second symbol straddles a class boundary (the typ span ends one column early): it stays ONE symbol with two pieces
  assert.deepEqual(syms[1].pieces, [
    { text: "Handle", cls: "typ" },
    { text: "r", cls: "plain" },
  ]);
  assert.deepEqual(syms[2].pieces, [{ text: "Handler", cls: "com" }]);
});

test("layerLine records each symbol's end column next to its start", () => {
  const text = "const Handler = 1;";
  const [, sym] = layerLine(text, [6, 13], []);
  assert.deepEqual([sym.symStart, sym.symEnd], [6, 13]);
  assert.equal(text.slice(sym.symStart, sym.symEnd), sym.pieces.map((p) => p.text).join(""));
});

test("layerLine without symbols or classes is one plain piece", () => {
  assert.deepEqual(layerLine("abc", [], []), [{ pieces: [{ text: "abc", cls: "plain" }] }]);
  assert.deepEqual(layerLine("", [], []), []);
});

test("the experimental caveat has a one-line form", () => {
  assert.ok(
    EXPERIMENTAL_SHORT.length < 50 && /Experimental/.test(EXPERIMENTAL_SHORT) && /incomplete/.test(EXPERIMENTAL_SHORT),
  );
  assert.ok(EXPERIMENTAL_NOTICE.startsWith("Experimental"));
});

test("multi-declaration note shows only when the index counted occurrences bound to one of several declarations", () => {
  const cov = (n) => ({ coverage: { index: { occurrences: { multiDeclaration: n } } } });
  assert.equal(multiDeclNote(cov(329)), MULTI_DECL_NOTE);
  assert.equal(multiDeclNote(cov(0)), null);
  // TypeScript data carries no such count (CBXS has no flag): no claim either way.
  assert.equal(multiDeclNote({ coverage: { index: { status: "complete" } } }), null);
  assert.equal(multiDeclNote({}), null);
  assert.equal(multiDeclNote(cov("12")), null);
  assert.ok(MULTI_DECL_NOTE.length <= 40 && /several/.test(MULTI_DECL_NOTE));
});
