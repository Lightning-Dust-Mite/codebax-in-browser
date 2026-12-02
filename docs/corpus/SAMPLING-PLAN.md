# Sampling and candidate-site plan (CIB-23, implements PROTOCOL.md sections 5-6 and ADR-0005 section 4)

Status: PLAN (design reviewed by an independent architect pass on 2026-12-02; nothing here is implemented yet). The protocol amendment in section 6 must be merged before any heldout draw.

## 1. Modules (`tools/scorer/`, typed, ruff and pyright clean; repo inputs are untrusted data, never executed)
- `corpus_fetch.py`: `fetch(full_name, sha, cache) -> FetchRecord`; reuses `download_tarball` and `extract` from `corpus_eligibility_run.py`; cache `$CBX_CORPUS_CACHE` (default `~/.cache/codebax-corpus/<owner>__<name>/<sha>/tree`), outside the repository; keeps only target-language files plus `.pyi`, `.d.ts`, `tsconfig*.json`, `pyproject.toml`, `.gitattributes`; never follows symlinks; `tree_hash` = sha256 over sorted (path, file sha256) pairs (tarball bytes are not stable); manifest committed as `corpus/fetch-<Lang>.json`.
- Shared facts schema: `Decl {sym_id, name, kind, file, line, col_cp, scope, flags}`, `Site {file, line, col_cp, nth, token, kind, tags}` with `kind` in `ident | attr | import_spec | export_spec | string_exact | all_entry | alias_local | decl`. `nth` is computed exactly like `score.resolve()` (regex over the raw line); a round-trip test asserts `resolve(site) == col_cp`.
- `corpus_py_facts.py` (`ast` for definitions and flags, byte offsets converted to code points; `tokenize` for sites), `ts_facts_core.ts` (pure logic, never imports the TS API) and `ts_facts.ts` (thin wrapper, `createSourceFile` only; a test forbids `createProgram`, `getTypeChecker`, `LanguageService`).
- `corpus_classify.py`: purely syntactic stratum by precedence (`nonbmp`, `path_alias`, `nspkg`, `overload`, `reexport`, `decorated`, `class`, `hierarchy_member`, `imported`, `shadowed`, `method`, `function`, `local`, `other`). Override/interface membership, Python constructor calls, `nspkg` and unresolved path aliases are approximated and tagged. A noisy stratifier is valid because pi is recorded for the stratum used; misclassification costs efficiency, not unbiasedness. Reporting categories are adjudicated domains, not strata.
- Expected-abstention categories (dynamic access, missing dependency) have no in-repo definition, so they come from a separate occurrence frame (`ex_occ`), seeded simple random sample with recorded pi, scored only by the abstain-correct rate. Missing dependency and installed external cannot be told apart without installing, which we must not do; this is stated in the results.
- `corpus_sample.py`: `frame`, `draw`, `project`. Main sample carries the pooled gate and is proportional (self-weighting, equal pi) because `stats.py` has no weighting design effect; a rare-stratum supplement is descriptive only. Seeded permutation per stratum, interleaved; adjudication follows that order and stops only on budget, so any completed prefix is a sample with known pi. Seed = `int(sha256("CIB-23|<lang>|v1"), 16) % 2**32`, committed before the draw. A stratum with fewer than 20 heldout frame occurrences is descriptive only; counting the frame is entered in the reuse log.
- `corpus_candidates.py`: `candidates(sym, facts)` returns a superset of name-matching sites (locals pruned to their scope, comments/docstrings/non-exact strings excluded with per-symbol counts recorded, exact strings and `__all__` entries included, alias closure for `as` locals and default-import locals resolved by reading files only); `packet(sym, sites)` writes a `corpus-adjudication-packet/1` with no engine output, stratum or pi. Adjudicator labels each site `target | not_target | optional`; constructor sites carry `as_class` and `as_init`; `def_alternatives` covers overloads. At least 20% of symbols are double-labelled (seeded, recorded).

## 2. Decisions taken (engineering level; both recorded before any label exists)
- **D1, TypeScript parser.** The repository pins `typescript` 7.0.2, which has no `createSourceFile`. The enumerator loads 5.9.3 through `TS_MODULE_DIR` exactly as `ts_parse_rate.ts` does and records its version. No new dependency is added: the wrapper's integration test is environment-gated and is reported NOT_RUN in CI, never PASS. Disclosure: the scored tsserver is also 5.9.3, so the enumerator and the scored analyzer share a parser (not a checker); a file 5.9.3 cannot parse is a blind spot for both and is recorded with `parse_ok=false`.
- **D2, high-fanout symbols.** Option (a): symbols with more than 150 candidate sites are outside the sampling frame and reported as a separate descriptive high-fanout stratum. This restricts the claim population and is disclosed like the size cap; subsampling sites (option b) would depart from ADR-0005 section 4.3.

## 3. Budget (rough, to be replaced by the dev-pilot measurement)
Assuming about 5 true references per symbol, 50% of candidates true, 90% answered and 20% double labelling: n_eff 300 needs about 90 symbols and 1.1k decisions per language, 500 about 150 and 1.7k, 800 about 240 and 2.7k. PROTOCOL section 5 takes the maximum of symbol bootstrap, repository bootstrap and Kish, so the repository term can raise the design effect after labelling: **800 cannot be promised**; the claim is whatever n_eff the measured design effect supports.

## 4. Open tensions to resolve before labelling
- PROTOCOL section 5 says the design effect includes the repository bootstrap but also that the repository is a reporting unit only, and `gate_deff` takes a single cluster list.
- Locals and parameters are easy and dominate the frame, inflating precision; they are reported as their own stratum and the population claim may exclude them.
- Most ADR-0004 categories are occurrence-level, so a category result is a weighted domain estimate, not a stratum result.
- Missed references bias recall upward; mitigated by the superset rule, alias closure and a post-hoc audit of predicted references outside the candidate set (tagged non-blind).

## 5. Slices (one PR each, under 500 lines)
1. `corpus_fetch.py` + tests; the `ci.yml` unittest-list edit in its own commit.
2. `corpus_py_facts.py` + schema + tests.
3. `ts_facts_core.ts`, `ts_facts.ts` + tests.
4. `corpus_classify.py`, `ex_occ` + tests.
5. `corpus_candidates.py`, packet + tests.
6. `corpus_sample.py` + tests.
7. PROTOCOL amendment (D2, which bindings count: exclude `self.x` instance attributes, treat Python names assigned more than once as the first assignment with others as `def_alternatives`; scan scope; seed; main/supplement) before any heldout draw.
8. Dev pilot, then the committed heldout draw.
