# CIB-45: accuracy of RefWing's Python definitions and usages (2027-01-02)

**EXPERIMENTAL / LOCAL measurement.** Three pinned files, one run, a ground truth that has its own errors. These are measurements, not a
gate, not a support claim and not a product change. Python stays `partial`. Tool, method and limits: `tools/py-usages-accuracy/README.md`.
Raw numbers: `report.json` (stable key order, paths sanitized).

## Critical check: a `complete` state that is wrong

**NOT APPLICABLE on these subjects: 0 of 183 measured symbols were ever in a complete state, so the check found nothing to test. This is
not a pass.** The panel rule (`usagesState`) only returns `usages`/`none` when the snapshot has `abstained == 0` and `multi == 0`; all three
snapshots have abstentions or multi-declarations (markupsafe 204/78, pluggy 1129/415, idna 18/294), so every symbol is `partial` or
`unknown`. Whether a complete claim would be right on a fully resolved repository is NOT_VERIFIED.

## Subjects (each a full commit, verified with `gh api repos/OWNER/REPO/commits/<tag> --jq .sha`)

| Id | Repo @ tag | Commit | Measured file | Lines | Shape | .py files indexed |
|---|---|---|---|---|---|---|
| markupsafe | pallets/markupsafe 3.0.2 | `28ace20b140d15c083e1cbc163ee6b7778ba098c` | `src/markupsafe/__init__.py` | 396 | classes, methods, attributes | 11 |
| pluggy | pytest-dev/pluggy 1.5.0 | `f8aa4a009716a7994f2f6c1947d9fa69feccbdd5` | `src/pluggy/_manager.py` | 529 | imports from sibling modules, classes | 29 |
| idna | kjd/idna v3.10 | `729225d8b0c58bc66bb38d1d0faf281a757ece59` | `idna/core.py` | 438 | functions and module globals | 15 |

`hukkin/tomli` `_parser.py` (already in the mobile reader) is not used. Re-export coverage is thin (pluggy `__init__.py` is too small to
be a subject). The whole repository snapshot is indexed (tests, docs and setup files included), as the product would.

Versions: indexer = the extension's real Python indexer over Pyright 1.1.415 (`apps/extension/py-engine.lock.json`, hash-checked by
`build.mjs`); ground truth = Jedi 0.19.2, parso 0.8.8, CPython 3.12.10 in an isolated venv (`python -I`); Node v24.22.0.

## Results

Population = tappable occurrences of kind function, class, method, module variable, attribute or imported name. Definition columns:
correct / answered / population, then precision / recall. Usages columns: TP / FP / FN over distinct ground-truth symbols, then
precision / recall (micro). States: complete / partial / unknown over those symbols.

### Policy `agreed` (strict: ground truth = Jedi and the AST resolver name the same symbol)

| File | Population | Definitions c/a/p | Def P / R | Usages TP / FP / FN | Usages P / R | States c / p / u |
|---|---|---|---|---|---|---|
| markupsafe | 104 | 104/104/104 | 1 / 1 | 40 / 1 / 72 | 0.9756 / 0.3571 | 0 / 13 / 52 |
| pluggy | 181 | 181/181/181 | 1 / 1 | 179 / 0 / 116 | 1 / 0.6068 | 0 / 45 / 19 |
| idna | 108 | 108/108/108 | 1 / 1 | 236 / 0 / 0 | 1 / 1 | 0 / 30 / 0 |
| **overall** | 393 | 393/393/393 | 1 / 1 | 455 / 1 / 188 | 0.9978 / 0.7076 | 0 / 88 / 71 |

### Policy `agreed+single` (also counts references only Jedi resolves)

| File | Population | Definitions c/a/p | Def P / R | Usages TP / FP / FN | Usages P / R | States c / p / u |
|---|---|---|---|---|---|---|
| markupsafe | 108 | 108/108/108 | 1 / 1 | 44 / 1 / 93 | 0.9778 / 0.3212 | 0 / 13 / 52 |
| pluggy | 240 | 240/240/240 | 1 / 1 | 292 / 6 / 439 | 0.9799 / 0.3995 | 0 / 69 / 19 |
| idna | 108 | 108/108/108 | 1 / 1 | 236 / 0 / 0 | 1 / 1 | 0 / 30 / 0 |
| **overall** | 456 | 456/456/456 | 1 / 1 | 572 / 7 / 532 | 0.9879 / 0.5181 | 0 / 112 / 71 |

Usages by symbol kind (TP / FP / FN, precision / recall), `agreed` then `agreed+single`:
function 170/1/13 (0.994 / 0.929) then 172/1/14; class 165/0/171 (1 / 0.491) both; method 30/0/1 (1 / 0.968) then 51/0/248 (1 / 0.171);
attribute 46/0/3 (1 / 0.939) then 140/6/99 (0.959 / 0.586); variable 44/0/0 both.
Definitions by kind: every kind 100% on both policies (function 76/78, class 95, method 109/125, attribute 60/105, variable 38, imported name 15).
Usages recall by where the reference is (`agreed`): same file 0.986 (207/0/3), other file 0.573 (248/1/185); in `src` 0.991, in `tests` 0.390.

## Findings

1. **Definitions are right whenever the extension answers.** 393 of 393 in the strict population (456 of 456 under the loose one) are answered and correct (wrong: 0, abstained: 0,
   not listed: 0). The first run scored 34 attribute definitions wrong; reading the examples showed the oracle was missing Pyright's
   `__slots__` declaration sites (`pluggy/_hooks.py` `HookImpl`), a ground-truth bug fixed in `ground_truth.py` with a test, not an extension error.
2. **Usages precision is high, recall is not.** Precision 0.998 (strict) and 0.988; recall 0.708 and 0.518.
3. **All 185 (strict) and 528 of 532 FNs are one cause: the extension abstains on the occurrence** (`extension answer is abstain`), i.e. the
   reference is not attributed to any symbol. They sit in `tests/` and `testing/` files that `import markupsafe` / `import pluggy` from a
   `src/` layout. idna has a flat layout and has 0 FN. The per-occurrence abstain reason is not in the shard (only a flag), so the import
   cause is an inference from that contrast and from the snapshot totals (markupsafe: 123 `import-unresolved`), NOT_VERIFIED per occurrence.
   Consequence: a class or method used mostly from tests looks almost unused (class recall 0.49, method recall 0.17 under `agreed+single`).
4. **Remaining FNs (3 strict, 4 loose): "definition is right, usage row missing"**, e.g. `EscapeFormatter.escape` at
   `src/markupsafe/__init__.py:336:14` (`self.escape: _TPEscape = escape`): the extension treats a second binding site of an attribute as a
   declaration, which is never a row (inferred from 3 to 4 examples, NOT_VERIFIED as the general cause).
5. **False positives: 1 strict, 7 loose.** `src/markupsafe/_native.py#_escape_inner` gets a row at `src/markupsafe/__init__.py:8:28`, the name
   in `from ._speedups import _escape_inner` where `_speedups` (a C extension) is not in the snapshot; ground truth says outside the
   snapshot (`try`/`except ImportError` fallback bound to one name). 6 more (loose) are rows on untyped-value attributes such as
   `src/pluggy/_hooks.py:444:23` (`plugin`), `:456:23` (`hookwrapper`), `:456:45` (`wrapper`), `:567:31`, `:622:21`, that neither oracle can
   resolve. They are counted as FP but may be right: precision is a lower bound where the oracle is blind.
6. **State distribution** (159 / 183 symbols): complete 0, partial 88 / 112, unknown 71 both. Unknown is every symbol with zero rows: with
   abstentions in the snapshot "no usages" cannot be proved, so the panel says unknown (by design).
7. The panel never claims completeness on these repositories, so recall < 1 did not contradict a claim. The mobile reader's own label
   (`usagesLabel`: `Usages (N, may be incomplete)`) is a different rule from the panel's `usagesState`; the states here are the panel's.

## Exclusions and accounting (nothing dropped silently)

The measured files hold 2324 identifier occurrences (ground truth enumerates the same tokens the extension lists; `extensionOnly` = 0 for the measured files).
Population 393 (strict) / 456 (loose); excluded: external (builtin, stdlib, third party) 727; parameters and keyword arguments 674 / 676;
local variables 384; unresolved by both oracles 50; module references 25; ambiguous (oracles disagree) 6; single oracle only 65 (strict only).
Ambiguous references excluded from usages precision/recall: 10 rows; 4 rows are unverified under strict (single oracle).
One extension answer outside the population (an in-repository target for a token ground truth calls external) is reported, not scored.
Jedi raised no exception on any occurrence.

## Commands and results (LOCAL, revision = `mvp1.1/CIB-45/feat/py_usages_accuracy` head at run time)

| Command | Exit | Result |
|---|---|---|
| `scripts/heavy-run --label cib45-final --class python-gate -- measure.mjs --python <venv>/bin/python ... --out <this dir>` | 0 | report.json written (real indexer, 3 subjects) |
| `node --test tools/quality-gates/*.test.mjs tools/mobile-reader/*.test.mjs tools/tooling-checks/gates.test.mjs tools/py-usages-accuracy/*.test.mjs` | 0 | 274 tests, 274 pass |
| `node_modules/.bin/biome check --error-on-warnings --diagnostic-level=warn .` | 0 | clean (after formatting the new files) |
| `ruff check .` (ruff 0.14.10, scratch venv) | 0 | clean |
| `PYTHONPATH=. <venv>/bin/python -B -m unittest test_ground_truth` | 0 | 9 tests OK (venv only) |
| extension `tsc --noEmit` and `vitest run` (`apps/extension`, through `heavy-run`) | 0 / 0 | 256 files pass, 7604 tests pass, 5 skipped, 6 todo |

Hosted CI was not consulted (organization directive: hosted CI unavailable); these are local results, not required-CI results.

## NOT_VERIFIED

- Any complete-state claim (none occurs here). Any generalization beyond three files in three repositories.
- The per-occurrence cause of the abstentions (inferred, see finding 3). The FP rows marked "ground truth: unresolved".
- Python on other browsers, performance, and the live panel (this measures the index and the panel's state rule, not a browser run).
- Ground-truth exactness: Jedi and a small AST resolver were compared to each other, not to a human-labelled corpus.
- Oracle errors were hunted only where they counted against the extension: the `__slots__` fix came from reading the extension's wrong-answer examples, and no equivalent search looked for oracle errors that flatter the extension. The measured numbers may therefore be optimistic for the extension.
