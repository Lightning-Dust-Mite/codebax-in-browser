// Behavioural cases for the overlay engine API (CIB-75): a small Python snapshot, the calls to make, and the judgement of the answers.
// This module is pure and runs only in the trusted parent (node-smoke.ts). The contained child executes the ops against the real bundle and
// hands back the raw JSON text; nothing here touches the bundle. Positions are 1-based lines and 0-based UTF-16 columns (ADR 0004).
import { type LabelLoc, labelColumn } from "./smoke-lib.ts";

export interface Op {
  name: string;
  method: "analyze" | "definitions" | "references" | "occurrences";
  path?: unknown;
  pos?: unknown;
}
/** What the child reports per op: the JSON text the engine returned, or the message of what it threw. */
export interface Out {
  json?: string;
  threw?: string;
}
export interface Verdict {
  name: string;
  pass: boolean;
  detail: string;
}

const lines = (...l: string[]): string => `${l.join("\n")}\n`;

// The astral character sits BEFORE the identifiers on line 12: UTF-16 columns and code point columns differ there (14 against 13).
export const BEHAVIOUR_REPO: Readonly<Record<string, string>> = {
  "pkg/__init__.py": lines('__all__ = ["Widget", "helper"]', "from .core import Widget, helper"),
  "pkg/core.py": lines(
    "class Widget:",
    "    def __init__(self) -> None:",
    "        self.n = 1",
    "",
    "    def run(self) -> int:",
    "        return self.n",
    "",
    "",
    "def helper() -> Widget:",
    "    return Widget()",
  ),
  "app.py": lines(
    "import os",
    "import missing_mod",
    "from pkg import Widget, helper",
    "from pkg.core import Widget as W2",
    "",
    "w = Widget()",
    "x = w.run()",
    "y = helper()",
    "z = W2()",
    "p = os.path",
    "q = missing_mod.thing",
    's = "\u{1F600}"; t = s',
  ),
  "notes.txt": "not python\n",
};

const col = (file: string, line: number, token: string, nth = 0): number => {
  const loc: LabelLoc = { file, line, token, nth };
  return labelColumn(BEHAVIOUR_REPO, loc);
};
const at = (path: string, line: number, c: number): { path: string; line: number; col: number } => ({
  path,
  line,
  col: c,
});
const CLASS = at("pkg/core.py", 1, 6);

type Check = (v: unknown, out: Out) => string | undefined;
export interface Case {
  op: Op;
  check: Check;
}

const obj = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
/** JSON text with object keys sorted, so a comparison never depends on the engine's property order. */
const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    typeof x === "object" && x !== null && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x,
  );
const same = (got: unknown, want: unknown, what: string): string | undefined =>
  canon(got) === canon(want) ? undefined : `${what}: expected ${canon(want)}, got ${canon(got)}`;

const target =
  (want: unknown): Check =>
  (v) =>
    obj(v).ok === true ? same(obj(v).target, want, "target") : `not ok: ${JSON.stringify(v)}`;
const failure =
  (reason: string): Check =>
  (v) =>
    same(v, { ok: false, reason }, "failure");
const threw =
  (re: RegExp): Check =>
  (_v, out) =>
    out.threw !== undefined && re.test(out.threw)
      ? undefined
      : `expected a throw matching ${re}, got ${JSON.stringify(out)}`;

const def = (name: string, file: string, line: number, token: string, want: unknown, nth = 0): Case => ({
  op: { name, method: "definitions", path: file, pos: { line, col: col(file, line, token, nth) } },
  check: target(want),
});
const bad = (
  name: string,
  method: "definitions" | "references",
  path: unknown,
  line: unknown,
  c: unknown,
  reason: string,
): Case => ({
  op: { name, method, path, pos: { line, col: c } },
  check: failure(reason),
});

const refKey = (r: unknown): string => {
  const o = obj(r);
  return `${String(o.path)}:${String(o.line)}:${String(o.start)}`;
};

export const BEHAVIOUR_CASES: readonly Case[] = [
  // ---- definitions: constructor semantics, alias resolution, external and unresolved targets ----
  def("defs.constructor-call-maps-to-class", "app.py", 6, "Widget", { kind: "constructor", cls: CLASS }),
  def("defs.import-alias-resolves-through-reexport", "app.py", 3, "Widget", { kind: "definition", at: CLASS }),
  def("defs.renamed-import-call-is-constructor", "app.py", 9, "W2", { kind: "constructor", cls: CLASS }),
  def("defs.renamed-import-token-resolves", "app.py", 4, "W2", { kind: "definition", at: CLASS }),
  def("defs.function-call-is-not-constructor", "app.py", 8, "helper", {
    kind: "definition",
    at: at("pkg/core.py", 9, 4),
  }),
  def("defs.method-call", "app.py", 7, "run", { kind: "definition", at: at("pkg/core.py", 5, 8) }),
  {
    // A typeshed target is a marker only: no path of any kind may leave the engine for it.
    op: {
      name: "defs.external-stdlib-carries-marker-only",
      method: "definitions",
      path: "app.py",
      pos: { line: 1, col: 7 },
    },
    check: (v, out) =>
      /typeshed|\.pyi|"at"|"path"/.test(out.json ?? "")
        ? `a path leaked: ${out.json}`
        : same(obj(v).target, { kind: "external", marker: "stdlib" }, "target"),
  },
  def("defs.unresolved-import-use-abstains", "app.py", 11, "missing_mod", {
    kind: "abstain",
    reason: "import-unresolved",
  }),
  // MEASURED: the module name inside `import missing_mod` has no declaration of its own, so the reason is no-declaration (still an abstain);
  // only a USE of the unresolved binding reports import-unresolved.
  def("defs.unresolved-import-statement-abstains", "app.py", 2, "missing_mod", {
    kind: "abstain",
    reason: "no-declaration",
  }),
  {
    op: { name: "defs.keyword-has-no-symbol", method: "definitions", path: "app.py", pos: { line: 1, col: 0 } },
    check: (v) => same(v, { ok: true, locations: [], target: { kind: "abstain", reason: "no-symbol" } }, "keyword"),
  },
  // KNOWN GAP (measured): Pyright's definition provider does not resolve a string entry of __all__; the labels expect it to.
  def("defs.all-string-entry-gap", "pkg/__init__.py", 1, "Widget", { kind: "abstain", reason: "no-declaration" }),
  def("defs.astral-line-utf16-column", "app.py", 12, "s", { kind: "definition", at: at("app.py", 12, 0) }, 1),
  // ---- bounds and paths ----
  bad("bounds.line-zero", "definitions", "app.py", 0, 0, "bad-position"),
  bad("bounds.line-past-end", "definitions", "app.py", 99, 0, "bad-position"),
  bad("bounds.column-past-end", "definitions", "app.py", 1, 11, "bad-position"),
  bad("bounds.column-negative", "definitions", "app.py", 1, -1, "bad-position"),
  bad("bounds.column-null", "definitions", "app.py", 1, null, "bad-position"),
  bad("bounds.line-fraction", "definitions", "app.py", 1.5, 0, "bad-position"),
  bad("bounds.refs-line-zero", "references", "app.py", 0, 0, "bad-position"),
  bad("bounds.refs-column-past-end", "references", "app.py", 1, 11, "bad-position"),
  bad("path.dot-dot", "definitions", "../app.py", 1, 0, "invalid-path"),
  bad("path.backslash", "definitions", "pkg\\core.py", 1, 0, "invalid-path"),
  bad("path.not-a-string", "definitions", 5, 1, 0, "invalid-path"),
  bad("path.missing-file", "definitions", "missing.py", 1, 0, "not-in-snapshot"),
  bad("path.non-python-file", "definitions", "notes.txt", 1, 0, "not-in-snapshot"),
  bad("path.refs-missing-file", "references", "missing.py", 1, 0, "not-in-snapshot"),
  {
    // "import os" is 9 long: a column equal to the line length is the end of the line and is valid.
    op: { name: "bounds.column-at-line-end-is-valid", method: "definitions", path: "app.py", pos: { line: 1, col: 9 } },
    check: (v) => (obj(v).ok === true ? undefined : `expected ok, got ${JSON.stringify(v)}`),
  },
  {
    // MEASURED leniency: Pyright's line range includes the line terminator, so the column of the "\n" itself (10) is accepted and only
    // columns beyond it are bad-position. Harmless (the adapter sends columns it indexed); recorded so a change is noticed.
    op: {
      name: "bounds.column-on-line-terminator-is-accepted",
      method: "definitions",
      path: "app.py",
      pos: { line: 1, col: 10 },
    },
    check: (v) => (obj(v).ok === true ? undefined : `expected ok, got ${JSON.stringify(v)}`),
  },
  // ---- references ----
  {
    op: { name: "refs.class-usages", method: "references", path: "pkg/core.py", pos: { line: 1, col: 6 } },
    check: (v) => {
      const o = obj(v);
      const refs = Array.isArray(o.references) ? o.references : [];
      const keys = refs.map(refKey);
      if (o.ok !== true || o.found !== true) return `expected a found search, got ${JSON.stringify(v)}`;
      if (o.dropped !== 0) return `dropped ${String(o.dropped)}`;
      if (keys.includes("pkg/core.py:1:6")) return "the declaration site is listed (includeDeclaration must be false)";
      for (const want of ["app.py:6:4", "pkg/core.py:9:16", "pkg/core.py:10:11"])
        if (!keys.includes(want)) return `missing ${want} in ${JSON.stringify(keys)}`;
      const sorted = [...keys].sort((a, b) => (a < b ? -1 : 1));
      return new Set(keys).size === keys.length && keys.length > 0
        ? undefined
        : `duplicates or empty: ${sorted.join(",")}`;
    },
  },
  {
    op: { name: "refs.astral-utf16-columns", method: "references", path: "app.py", pos: { line: 12, col: 0 } },
    check: (v) =>
      same(
        v,
        { ok: true, references: [{ path: "app.py", line: 12, start: 14, end: 15 }], dropped: 0, found: true },
        "refs",
      ),
  },
  {
    op: { name: "refs.keyword-is-not-found", method: "references", path: "pkg/core.py", pos: { line: 1, col: 0 } },
    check: (v) => same(v, { ok: true, references: [], dropped: 0, found: false }, "keyword refs"),
  },
  // ---- occurrences ----
  {
    op: { name: "occ.astral-line-utf16-ranges", method: "occurrences", path: "app.py" },
    check: (v) => {
      const occ = Array.isArray(v) ? v.map(obj) : [];
      const line12 = occ.filter((o) => o.line === 12).map((o) => [o.start, o.end]);
      const w = occ.find((o) => o.line === 6 && o.start === 4);
      for (let i = 1; i < occ.length; i++) {
        const [p, c] = [occ[i - 1], occ[i]] as [Record<string, unknown>, Record<string, unknown>];
        const ordered =
          (p.line as number) < (c.line as number) || (p.line === c.line && (p.end as number) <= (c.start as number));
        if (!ordered) return `out of order or overlapping at ${JSON.stringify(c)}`;
      }
      return (
        same(
          line12,
          [
            [0, 1],
            [10, 11],
            [14, 15],
          ],
          "line 12 ranges",
        ) ?? same(obj(w).target, { kind: "constructor", cls: CLASS }, "Widget() occurrence")
      );
    },
  },
  {
    // KNOWN GAP (measured): only identifier nodes are occurrences, so the string entries of __all__ (line 1) are absent.
    op: { name: "occ.all-string-entries-are-absent", method: "occurrences", path: "pkg/__init__.py" },
    check: (v) => {
      if (!Array.isArray(v)) return `expected a list, got ${canon(v)}`;
      const occ = v.map(obj);
      // Line 1 is `__all__ = ["Widget", "helper"]`: the name `__all__` (column 0) is an occurrence, the strings (column 11 on) are not.
      return occ.some((o) => o.line === 1 && (o.start as number) > 0)
        ? "an __all__ string entry is now an occurrence: update the gap record"
        : undefined;
    },
  },
  { op: { name: "occ.invalid-path-throws", method: "occurrences", path: "../x.py" }, check: threw(/invalid-path/) },
  {
    op: { name: "occ.missing-file-throws", method: "occurrences", path: "missing.py" },
    check: threw(/not-in-snapshot/),
  },
  // ---- analyze() lists snapshot files only ----
  {
    op: { name: "analyze.lists-snapshot-files-only", method: "analyze" },
    check: (v) => {
      const list = Array.isArray(v) ? v.map(obj) : [];
      const paths = list.map((r) => String(r.path));
      const py = Object.keys(BEHAVIOUR_REPO).filter((k) => /\.pyi?$/.test(k));
      const extra = paths.filter((p) => !py.includes(p));
      const missing = py.filter((p) => !paths.includes(p));
      if (extra.length > 0) return `entries that are not snapshot python files: ${JSON.stringify(extra)}`;
      if (missing.length > 0) return `snapshot files not analyzed: ${JSON.stringify(missing)}`;
      if (new Set(paths).size !== paths.length) return "duplicate entries";
      const app = list.find((r) => r.path === "app.py");
      return typeof app?.diagnosticCount === "number" && app.diagnosticCount >= 1
        ? undefined
        : `app.py must report the unresolved import, got ${JSON.stringify(app)}`;
    },
  },
];

/** The calls the child must make, in order. Building them also proves every labelled position exists in the snapshot. */
export const behaviourOps = (): Op[] => BEHAVIOUR_CASES.map((c) => c.op);

/** Judges the child's raw answers. A missing answer is a failure, so a child that skipped the cases cannot pass. */
export function judgeBehaviour(
  outputs: Readonly<Record<string, Out>>,
  cases: readonly Case[] = BEHAVIOUR_CASES,
): Verdict[] {
  return cases.map(({ op, check }) => {
    const out = outputs[op.name];
    if (out === undefined) return { name: op.name, pass: false, detail: "no answer from the child" };
    let parsed: unknown;
    try {
      parsed = out.json === undefined ? undefined : JSON.parse(out.json);
    } catch (e) {
      return { name: op.name, pass: false, detail: `unparseable answer: ${(e as Error).message}` };
    }
    const problem = check(parsed, out);
    return { name: op.name, pass: problem === undefined, detail: problem ?? "ok" };
  });
}
