# Python usages accuracy measurement (CIB-45)

EXPERIMENTAL / LOCAL. Measures how accurate RefWing's Python definitions and usages are against a ground truth that does not come from
Pyright or from RefWing. It produces measurements, not a pass/fail gate and not a support claim.

## Run

```bash
python3.12 -m venv <venv> && <venv>/bin/pip install jedi==0.19.2        # isolated; parso 0.8.8 comes with it
node tools/py-usages-accuracy/measure.mjs --python <venv>/bin/python --work <scratch dir> --out <report dir>
```

Needs the pinned Pyright engine files the mobile reader needs (`~/.cache/codebax-eval/pyengine-1.1.415`, checked against
`apps/extension/py-engine.lock.json`) and one unauthenticated tarball GET per subject (codeload.github.com, cached under
`~/.cache/codebax-accuracy`). `--reuse-data` skips the indexing step. Run the indexing as a heavy step (`scripts/heavy-run`).

Unit tests (offline, no Jedi): `node --test tools/py-usages-accuracy/*.test.mjs` (wired per PR in `ci.yml`). The ground-truth helper's own
tests need the venv: `cd tools/py-usages-accuracy && PYTHONPATH=. <venv>/bin/python -B -m unittest test_ground_truth`.

## Files

| File              | Role                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `subjects.mjs`    | the three pinned subjects (repo, full commit, tag, measured file)                                                               |
| `measure.mjs`     | runner: real indexer via `tools/mobile-reader/build.mjs` (env hooks, data files only), ground truth, real shard readers, report |
| `extEntry.mjs`    | bundles the extension's own `decodeShard`, `lookup`, `decodeRefShard`, `usagesOf`, `usagesState`                                |
| `ground_truth.py` | the independent oracle (Jedi + an `ast` resolver); run with `python -I` in the isolated venv                                    |
| `compare.mjs`     | pure comparison library (TP/FP/FN, precision, recall, exclusion accounting, states, stable JSON)                                |

## How the numbers are defined

**Extension side.** The whole repository snapshot (every `.py` file under 300 kB, tests and docs included) is indexed by the real indexer.
Definitions are what the panel asks (`lookup` on the occurrence). Usages are what the panel lists for a symbol (`usagesOf` on its
declaration, same-file and cross-file rows) and their state is the panel's own `usagesState` over the snapshot's coverage record. The panel
states `usages` and `none` are reported as **complete**, `partial` as partial, `unknown` as unknown.

**Ground truth.** Every identifier occurrence of every file gets two independent answers:
Jedi (`Script.goto(follow_imports=True)`) and an AST resolver (LEGB scoping, imports inside the snapshot, `self.x`, `Class.x`,
`module.x`, inheritance through simple base names; it abstains whenever a value's type is needed). Labels:
`agreed` (same symbol), `single` (only Jedi resolves), `ambiguous` (they disagree, or only the AST resolves: counted and excluded from
precision and recall denominators), `external` (outside the snapshot), `unresolved` (neither).
Two policies are reported: **agreed** (strict: only `agreed` is ground truth) and **agreed+single** (Jedi-only answers count too).
A _symbol_ is a declaration group: all binding sites of one name in one scope, the `self.x = ...` assignments of a class, and the strings
of a class `__slots__` (Pyright reports the slot literal as the first declaration). Positions are the extension's: 1-based line, UTF-16 column.

**Units.**

- Definitions, per tappable occurrence of kind function, class, method, module-level variable or constant, attribute, or imported name
  (an import-statement token) in the measured file. Correct = the extension's target position belongs to the ground-truth symbol's group.
  precision = correct / answered, recall = correct / population.
- Usages, per distinct ground-truth symbol that at least one population occurrence of the measured file resolves to (declared in the file
  or elsewhere). Extension rows = `usagesOf` at the symbol's first binding site; ground-truth references = every occurrence anywhere in the
  snapshot labelled to that symbol, minus the declaration token itself. precision = TP/(TP+FP), recall = TP/(TP+FN), summed over symbols
  (micro). A `partial` result counts as what it returns.
- Excluded from the population, always counted by reason: external targets, unresolved, ambiguous, module references, parameters and keyword
  arguments, local variables (plus, in strict, single-oracle). Extension answers on tokens outside the population are counted, not scored.

## Limits of the ground truth (read before quoting a number)

- Jedi is not perfect. Seen here: it cannot resolve a comprehension variable inside a dict comprehension, resolves `from ._warnings import x`
  in pluggy to the builtin C module `_warnings`, and answers "external" for some names of a `src`-layout package. Such cases surface as
  `ambiguous` (excluded, counted) or as false positives "ground truth: unresolved" (a row the extension returns that neither oracle can
  confirm; these lower precision even where the extension may be right).
- The AST resolver is deliberately small: no type inference, no `super()`, no star imports, no `__getattr__`, no dynamic access. Anything
  beyond it is `single` (Jedi only) at best.
- Occurrences are enumerated from `ast`: names inside string annotations and `# type:` comments are not, so the extension lists a few
  tokens the ground truth does not (reported as `extensionOnly`).
- A reference is judged by symbol group, so the extension and the ground truth may disagree on _which declaration_ is canonical without
  counting as an error; a reference the extension treats as a declaration (its target is itself) is not a CBXR row and counts as FN
  ("definition is right, usage row missing").
- Three subject files from three repositories is a small sample chosen for variety, not a random draw: the numbers do not generalize.
- Re-export coverage is thin (pluggy `__init__.py` is too small to be a subject; `from pkg import name` chains appear only through the
  tests' imports).
