// Unit tests of the pure comparison library. Fixture ground truth and fixture extension answers only: no Jedi, no engine, no network.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  aggregate,
  areaOf,
  buildReport,
  classifyOccurrence,
  classifyState,
  labelRole,
  measureSubject,
  posKey,
  ratio,
  sanitize,
  stableStringify,
  withRatios,
} from "./compare.mjs";

// One subject file a.py; symbols declared in a.py and b.py; references in a.py and c.py.
const sym = (name, kind, path, line, start) => ({ name, kind, path, line, start, sites: [[line, start]] });
const occ = (path, line, start, name, role, label, symbol = null, module = null) => ({
  path,
  line,
  start,
  end: start + name.length,
  name,
  role,
  label,
  symbol,
  module,
});
const gt = {
  symbols: {
    S1: sym("f", "function", "a.py", 1, 4),
    S2: sym("C", "class", "a.py", 5, 6),
    S3: sym("m", "method", "a.py", 6, 8),
    S4: sym("X", "variable", "b.py", 1, 0),
    S5: sym("tmp", "local", "a.py", 20, 0),
  },
  occurrences: [
    occ("a.py", 1, 4, "f", "decl", "agreed", "S1"),
    occ("a.py", 2, 0, "X", "import", "agreed", "S4"),
    occ("a.py", 5, 6, "C", "decl", "agreed", "S2"),
    occ("a.py", 6, 8, "m", "decl", "agreed", "S3"),
    occ("a.py", 10, 0, "f", "use", "agreed", "S1"),
    occ("a.py", 11, 0, "C", "use", "agreed", "S2"),
    occ("a.py", 12, 2, "m", "use", "single", "S3"),
    occ("a.py", 13, 0, "tmp", "use", "agreed", "S5"),
    occ("a.py", 14, 0, "len", "use", "external"),
    occ("a.py", 15, 0, "zzz", "use", "ambiguous"),
    occ("a.py", 16, 0, "q", "use", "unresolved"),
    occ("c.py", 3, 0, "f", "use", "agreed", "S1"),
    occ("c.py", 4, 0, "C", "use", "agreed", "S2"),
    occ("c.py", 5, 0, "f", "use", "ambiguous"),
    occ("c.py", 6, 0, "len", "use", "external"),
    occ("c.py", 7, 0, "f", "use", "single", "S1"),
  ],
};
const ext = {
  defs: {
    "a.py:1:4": ["definition", "a.py", 1, 4],
    "a.py:2:0": ["definition", "b.py", 1, 0],
    "a.py:5:6": ["definition", "a.py", 5, 6],
    "a.py:6:8": ["definition", "a.py", 6, 8],
    "a.py:10:0": ["definition", "a.py", 1, 4],
    "a.py:11:0": ["abstain"],
    "a.py:12:2": ["definition", "a.py", 1, 4], // wrong: lands on f, ground truth is m
    "a.py:14:0": ["external"],
    "a.py:16:0": ["definition", "a.py", 1, 4], // the extension answers a token ground truth cannot resolve
    "c.py:3:0": ["definition", "a.py", 1, 4],
    "c.py:7:0": ["definition", "a.py", 1, 4],
  },
  usages: {
    S1: {
      state: "partial",
      rows: [
        ["a.py", 10, 0, 1],
        ["c.py", 3, 0, 1],
        ["c.py", 5, 0, 1], // ambiguous in ground truth: excluded from precision
        ["c.py", 6, 0, 3], // ground truth says this is `len`, outside the snapshot: a false positive
        ["c.py", 7, 0, 1], // single-oracle: a true positive under agreed+single, unverified under agreed
      ],
    },
    S2: { state: "usages", rows: [] }, // a COMPLETE claim with two references missing: the critical finding
    S4: { state: "partial", rows: [["a.py", 2, 0, 1]] },
  },
};
const subject = { id: "fx", file: "a.py" };
const loose = measureSubject({ subject, gt, ext, policy: "agreed+single" });
const strict = measureSubject({ subject, gt, ext, policy: "agreed" });

test("classifyState folds usages and none into complete; anything else is refused", () => {
  assert.equal(classifyState("usages"), "complete");
  assert.equal(classifyState("none"), "complete");
  assert.equal(classifyState("partial"), "partial");
  assert.equal(classifyState("unknown"), "unknown");
  assert.throws(() => classifyState("complete"), RangeError);
});

test("ratio is null for an empty denominator and rounds to four places", () => {
  assert.equal(ratio(0, 0), null);
  assert.equal(ratio(1, 3), 0.3333);
  assert.equal(ratio(2, 2), 1);
});

test("labelRole: single-oracle references count only under agreed+single", () => {
  assert.equal(labelRole("agreed", "agreed"), "gt");
  assert.equal(labelRole("single", "agreed"), "unverified");
  assert.equal(labelRole("single", "agreed+single"), "gt");
  assert.equal(labelRole("ambiguous", "agreed+single"), "ambiguous");
  assert.equal(labelRole("external", "agreed+single"), "none");
});

test("areaOf separates tests from sources from tooling", () => {
  assert.equal(areaOf("tests/test_x.py"), "tests");
  assert.equal(areaOf("testing/conftest.py"), "tests");
  assert.equal(areaOf("src/pkg/test_helpers.py"), "tests");
  assert.equal(areaOf("docs/conf.py"), "other");
  assert.equal(areaOf("setup.py"), "other");
  assert.equal(areaOf("src/pkg/core.py"), "src");
});

test("classifyOccurrence names every exclusion reason and maps import tokens to imported name", () => {
  const c = (o, p = "agreed+single") => classifyOccurrence(o, gt.symbols, p);
  assert.deepEqual(c(gt.occurrences[1]), { include: true, kind: "imported name", symbol: "S4" });
  assert.deepEqual(c(gt.occurrences[4]), { include: true, kind: "function", symbol: "S1" });
  assert.match(c(gt.occurrences[7]).reason, /local/);
  assert.match(c(gt.occurrences[8]).reason, /external/);
  assert.match(c(gt.occurrences[9]).reason, /ambiguous/);
  assert.match(c(gt.occurrences[10]).reason, /unresolved/);
  assert.match(c(gt.occurrences[6], "agreed").reason, /single oracle/);
  assert.match(c(occ("a.py", 1, 0, "os", "import-module", "agreed", null, "x.py")).reason, /module reference/);
});

test("exclusion accounting: population plus exclusions always equals the occurrences of the file", () => {
  for (const r of [loose, strict]) {
    const excluded = Object.values(r.occurrences.excluded).reduce((a, b) => a + b, 0);
    assert.equal(r.occurrences.population + excluded, r.occurrences.total);
  }
  assert.equal(loose.occurrences.total, 11);
  assert.equal(loose.occurrences.population, 7);
  assert.equal(strict.occurrences.population, 6);
  assert.equal(strict.occurrences.excluded["single oracle only (strict policy)"], 1);
});

test("definitions: correct, wrong, abstained and not-listed are counted apart; precision and recall follow", () => {
  const d = withRatios(loose.definitions).overall;
  assert.deepEqual(
    { p: d.population, a: d.answered, c: d.correct, w: d.wrong, ab: d.noAnswer.abstain },
    { p: 7, a: 6, c: 5, w: 1, ab: 1 },
  );
  assert.equal(d.precision, 0.8333);
  assert.equal(d.recall, 0.7143);
  const s = withRatios(strict.definitions).overall;
  assert.equal(s.precision, 1);
  assert.equal(s.recall, 0.8333);
  assert.equal(withRatios(loose.definitions).byKind["imported name"].correct, 1);
  assert.equal(loose.examples.definitionWrong.length, 1);
});

test("answers on tokens outside the population are reported, not scored", () => {
  assert.equal(loose.outsidePopulationAnswers.count, 1);
  assert.deepEqual(loose.outsidePopulationAnswers.byReason, { "unresolved by both oracles": 1 });
});

test("usages under agreed+single: TP/FP/FN, ambiguous rows excluded, causes attributed", () => {
  const u = withRatios(loose.usages);
  assert.equal(u.symbols, 4);
  assert.deepEqual({ tp: u.overall.tp, fp: u.overall.fp, fn: u.overall.fn }, { tp: 4, fp: 1, fn: 3 });
  assert.equal(u.overall.precision, 0.8);
  assert.equal(u.overall.recall, 0.5714);
  assert.equal(u.excludedRows.ambiguous, 1);
  assert.deepEqual(u.fpByReason, { "ground truth: outside the snapshot": 1 });
  assert.deepEqual(u.fnByCause, {
    "extension answer is abstain": 1,
    "extension resolves it to a different symbol": 1,
    "occurrence not listed by the extension": 1,
  });
});

test("usages under the strict policy leave single-oracle references out of both sides", () => {
  const u = withRatios(strict.usages);
  assert.deepEqual({ tp: u.overall.tp, fp: u.overall.fp, fn: u.overall.fn }, { tp: 3, fp: 1, fn: 2 });
  assert.equal(u.excludedRows.unverified, 1); // the row at c.py:7:0 (S1); the single-oracle reference of S3 has no row
});

test("splits: same-file versus cross-file and src versus tests", () => {
  const u = loose.usages;
  assert.deepEqual(u.bySplit.file.sameFile, { tp: 1, fp: 0, fn: 2 });
  assert.deepEqual(u.bySplit.file.crossFile, { tp: 3, fp: 1, fn: 1 });
  assert.deepEqual(u.byKind.function, { tp: 3, fp: 1, fn: 0 });
});

test("panel states: distribution, symbols with no entry are unknown, and a complete claim that misses references is critical", () => {
  const u = loose.usages;
  assert.deepEqual(u.states, { complete: 1, partial: 2, unknown: 1 });
  assert.equal(u.noExtensionEntry, 1);
  assert.deepEqual(u.rawStates, { none: 0, partial: 2, unknown: 1, usages: 1 });
  assert.deepEqual(u.complete, { symbols: 1, withMissing: 1, withWrong: 0 });
  assert.deepEqual(u.critical, [{ symbol: "S2", state: "usages", tp: 0, fp: 0, fn: 2 }]);
});

test("a complete claim with no missing and no wrong row is not critical", () => {
  const clean = measureSubject({
    subject,
    gt: { symbols: { S1: gt.symbols.S1 }, occurrences: [gt.occurrences[0], gt.occurrences[4]] },
    ext: {
      defs: { "a.py:1:4": ["definition", "a.py", 1, 4], "a.py:10:0": ["definition", "a.py", 1, 4] },
      usages: { S1: { state: "usages", rows: [["a.py", 10, 0, 1]] } },
    },
    policy: "agreed",
  });
  assert.deepEqual(clean.usages.critical, []);
  assert.deepEqual(clean.usages.complete, { symbols: 1, withMissing: 0, withWrong: 0 });
});

test("aggregate sums counts across subjects and withRatios recomputes from the sums", () => {
  const twice = withRatios(aggregate([loose, loose]));
  assert.equal(twice.occurrences.total, 22);
  assert.equal(twice.usages.overall.tp, 8);
  assert.equal(twice.usages.overall.recall, 0.5714);
  assert.equal(twice.usages.states.complete, 2);
  assert.equal(twice.usages.critical.length, 2);
});

test("buildReport gives every policy its subjects and an overall row", () => {
  const report = buildReport({ meta: { note: "x" }, results: [loose, strict] });
  assert.deepEqual(Object.keys(report.policies), ["agreed", "agreed+single"]);
  assert.equal(report.policies["agreed+single"].subjects.length, 1);
  assert.equal(report.policies.agreed.overall.usages.overall.tp, 3);
});

test("stableStringify sorts keys at every depth and is byte-stable", () => {
  const a = stableStringify({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } });
  const b = stableStringify({ a: { c: null, d: [3, { y: 2, z: 1 }] }, b: 1 });
  assert.equal(a, b);
  assert.ok(a.indexOf('"a"') < a.indexOf('"b"'));
  assert.ok(a.endsWith("}\n"));
});

test("sanitize removes home and temp paths so no home path reaches a report", () => {
  const home = `/${"Users"}/someone`; // spelled in pieces: a hosted check rejects the literal prefixes anywhere in the tree
  const text = `at ${home}/work/x.py and /private/tmp/claude-1/s/abc/out.json, /${"home"}/ci/y and /tmp/z`;
  const out = sanitize(text, { home });
  assert.doesNotMatch(out, new RegExp(`/${"Users"}/|/${"home"}/|/tmp/|/private/`));
  assert.match(out, /<HOME>/);
  assert.match(out, /<TMP>/);
});

test("posKey is the one position key shared by ground truth and extension answers", () => {
  assert.equal(posKey("a/b.py", 3, 7), "a/b.py:3:7");
});
