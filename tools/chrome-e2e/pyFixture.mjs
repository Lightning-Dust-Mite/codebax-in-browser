// The Python fixture snapshot of the hosted real-Chrome Python verification (CIB-29 PR I2) and its expected semantic result.
// Literal on purpose, and written by reading the Python semantics and ADR-0004, NOT from engine output: every expectation is
// (file, line, token, nth standalone occurrence on that line), so a reader can check it against the text, and `locate` re-verifies that
// each named token really sits where it is claimed. Lines are 1-based and columns 0-based UTF-16, as in src/defShard.ts.
// The shape mirrors the cases tools/pyright-browser/src/behaviour.ts already measures under Node, so a mismatch seen only in the browser is
// attributable to the browser path and not to a new kind of site.

export const PY_IDENTITY = {
  repoId: 515151,
  owner: "fixture-owner",
  repo: "fixture-py-repo",
  sha: "abcdef0123456789abcdef0123456789abcdef01",
};

/** A second and third identity so the cancel job and the post-cancel job each own a snapshot key the store has never seen. */
export const PY_CANCEL_IDENTITY = { ...PY_IDENTITY, sha: "0123456789abcdef0123456789abcdef01234567" };
export const PY_RESPAWN_IDENTITY = { ...PY_IDENTITY, sha: "fedcba9876543210fedcba9876543210fedcba98" };

export const PY_FILES = {
  "pkg/__init__.py": `__all__ = ["Widget", "helper"]
from .core import Widget, helper
`,
  "pkg/core.py": `class Widget:
    def __init__(self) -> None:
        self.n = 1

    def run(self) -> int:
        return self.n


def helper() -> Widget:
    return Widget()
`,
  "app.py": `import os
from pkg import Widget, helper
from pkg.core import Widget as W2

w = Widget()
x = w.run()
y = helper()
z = W2()
p = os.path
`,
  // Not Python: the driver must not send it to the worker, and no shard may exist for it.
  "notes.txt": "not python\n",
};

export const PY_SOURCE_PATHS = Object.keys(PY_FILES).filter((p) => /\.pyi?$/.test(p));

/** UTF-16 column of the nth standalone occurrence of `token` on 1-based `line` of `file`; throws when it is not there. */
export function locate(file, line, token, nth = 0) {
  const src = PY_FILES[file]?.split("\n")[line - 1];
  if (src === undefined) throw new Error(`py fixture has no ${file}:${line}`);
  const re = new RegExp(`(?<![\\w$])${token.replace(/[.*+?^${}()|[\]\\$]/g, "\\$&")}(?![\\w$])`, "gu");
  const col = [...src.matchAll(re)].map((m) => m.index)[nth];
  if (col === undefined) throw new Error(`py fixture has no occurrence ${nth} of ${token} at ${file}:${line}`);
  return col;
}

const at = (file, line, token, nth = 0) => ({ file, line, token, nth });
const CLASS = at("pkg/core.py", 1, "Widget");
const HELPER = at("pkg/core.py", 9, "helper");

/**
 * Each use site and the definition it must resolve to (ADR-0004: an import alias resolves THROUGH to the original declaration; a
 * constructor call maps to the CLASS, never to `__init__`; a renamed import resolves to the class). `__init__` is core.py line 2 and
 * must never be a target here: that is what pkg/core.py's `__init__` is in the fixture for.
 */
export const PY_EXPECTED_DEFINITIONS = [
  { from: at("app.py", 2, "Widget"), to: CLASS },
  { from: at("app.py", 2, "helper"), to: HELPER },
  { from: at("app.py", 3, "Widget"), to: CLASS },
  { from: at("app.py", 3, "W2"), to: CLASS },
  { from: at("app.py", 5, "Widget"), to: CLASS }, // constructor call: the class, not __init__
  { from: at("app.py", 6, "run"), to: at("pkg/core.py", 5, "run") },
  { from: at("app.py", 7, "helper"), to: HELPER },
  { from: at("app.py", 8, "W2"), to: CLASS }, // renamed import, constructor call
  { from: at("pkg/__init__.py", 2, "Widget"), to: CLASS },
  { from: at("pkg/__init__.py", 2, "helper"), to: HELPER },
  { from: at("pkg/core.py", 9, "Widget"), to: CLASS }, // the return annotation
  { from: at("pkg/core.py", 10, "Widget"), to: CLASS }, // constructor call inside helper()
];

/** A stdlib module import: the product records an external target (no path, never navigable). */
export const PY_EXPECTED_EXTERNAL = [at("app.py", 1, "os")];

/**
 * Every occurrence that resolves to the declaration of `Widget` (pkg/core.py line 1), as an exact set across all shards. The
 * declaration's own identifier is tolerated either way and reported (the TypeScript indexer lists a declaration as an occurrence of
 * itself; whether the Python overlay does is observed, not assumed): `declarationSelf` below.
 */
export const PY_EXPECTED_REFERENCES = {
  target: CLASS,
  sites: [
    at("pkg/__init__.py", 2, "Widget"),
    at("app.py", 2, "Widget"),
    at("app.py", 3, "Widget"),
    at("app.py", 3, "W2"),
    at("app.py", 5, "Widget"),
    at("app.py", 8, "W2"),
    at("pkg/core.py", 9, "Widget"),
    at("pkg/core.py", 10, "Widget"),
  ],
  declarationSelf: CLASS,
};

/**
 * KNOWN ENGINE GAP, measured under Node (tools/pyright-browser/src/behaviour.ts "occ.all-string-entries-are-absent"): only identifier
 * nodes are occurrences, so the string entries of `__all__` have none. This line is `__all__ = ["Widget", "helper"]`: the name
 * `__all__` (column 0) may be an occurrence; nothing may start inside the list. It is a recorded gap, never a claimed feature.
 */
export const PY_ALL_STRING_LINE = { file: "pkg/__init__.py", line: 1, firstStringColumn: 10 };

/**
 * Generated filler for the busy-engine cancel check ONLY (not the semantic fixture): `n` small modules, each importing the previous one,
 * so one job keeps the engine busy for longer than a CDP round trip. Deterministic; the semantic expectations never refer to it.
 */
export function pyBusyFiles(n = 250) {
  const files = {};
  for (let i = 0; i < n; i++) {
    const prev = i > 0 ? `from busy.mod${i - 1} import make${i - 1}\n\n` : "";
    const chain = i > 0 ? `    return make${i - 1}().get() + self_value(${i})\n` : `    return self_value(${i})\n`;
    files[`busy/mod${i}.py`] =
      `${prev}class Thing${i}:\n    def __init__(self) -> None:\n        self.v = ${i}\n\n    def get(self) -> int:\n        return self.v\n\n\n` +
      `def self_value(x: int) -> int:\n    return x * 2\n\n\ndef make${i}() -> Thing${i}:\n    return Thing${i}()\n\n\n` +
      `def chain${i}() -> int:\n${chain}`;
  }
  files["busy/__init__.py"] = "";
  return files;
}
