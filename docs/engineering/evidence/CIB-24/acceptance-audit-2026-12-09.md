# CIB-24 acceptance audit (2026-12-09)

Ticket: CIB-24 "Navigation conventions spec and ADR (constructor, multi-declaration, overrides, externals)".
Audited revision: `origin/mvp-1.0` at `126e6df8` plus the one test commit on this branch. Docs-only audit apart from that test.
Status vocabulary: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. ADR-0004 stays `PROPOSED`; accepting it is a founder/owner decision and this PR does not change it.

Prior evidence PRs on mvp-1.0 (merge commits): #7 (spec), #67 (alias_refs), #220, #221, #222 (latency/cache work labelled CIB-24, unrelated to the conventions), #241 (external stub rule).

## Ticket acceptance and negative tests

| # | Criterion | Status | Evidence |
| --- | --- | --- | --- |
| A1 | ADR approved | NOT_VERIFIED | `docs/discovery/adr/0004-navigation-conventions.md:1` header reads `status: PROPOSED`. Approval is a founder/owner decision, not changed here. DoD "ADR merged": the file is merged (PASS for merge), the approval is open. |
| A2 | Scorer v3 encodes the conventions | PASS for rules 1-3, external stub, alias_refs, overload alternatives, constructor neutrality; DEFERRED for hover | Scorer rules: `tools/scorer/score.py:8-27` (abstain lowers coverage only, candidate lists, def_alternatives, optional_refs, alias_refs); tests `tools/scorer/test_score.py:68` (abstention), `:79` (candidate list), `:92` (alternatives), `:105` (optional refs), `:116,:133,:142` (alias_refs), `:300` (external stub wrong, abstain unresolved). v3 report: `tools/scorer/report.py:1,24`. Hover has no scorer (ADR line 43). Constructor sites are neutral via `optional_refs` (`tools/scorer/corpus_scorer_labels.py:8`). |
| A3 | Examples for each rule | PASS (see per-rule table) | Fixtures under `tests/fixtures/semantic/{py,ts}` plus unit tests below. Gaps are listed per rule. |
| N1 | Negative: docstring mentions | PASS for TypeScript comments, doc comments, strings, templates; NOT_VERIFIED for Python docstrings | New `apps/extension/src/indexer/ts/navConventions.test.ts` ("text mentions are never references"). No Python test asserts that a docstring mention yields no occurrence; the only evidence is native-GitHub behaviour in `docs/discovery/RESULTS.md:146`, which is not the product analyzer. |
| N2 | Negative: string literals | PASS for TypeScript (same test); NOT_VERIFIED for Python | As N1. |
| N3 | Negative: shadowed names | PASS for TypeScript (new test "same name in different scopes"); fixtures py/shadowing and ts/shadowing exist with labels (`tests/fixtures/semantic/labels.json`, `py.shadowing.*`, `ts.shadowing.*`); label validity is checked by `tools/scorer/test_score.py:216`. A Python analyzer test of shadowing is NOT_VERIFIED (no analyzer-level assertion found). |

## Per-rule conventions (ADR table, `docs/discovery/adr/0004-navigation-conventions.md:19-33`)

| Rule | Status | Evidence / gap |
| --- | --- | --- |
| Import / re-export, alias tokens | PASS (TS) | `apps/extension/src/indexer/ts/indexSnapshot.test.ts:141,149` (alias resolves through chain). Scoring: `test_score.py:116-142`. |
| Constructor call -> class | PASS (TS, Py adapter) | TS: `indexSnapshot.test.ts:117`. Python adapter: `apps/extension/src/indexer/py/navAdapter.test.ts:34` (class target, no `__init__` position). Real Python engine behaviour for a constructor: NOT_VERIFIED here (the ADR itself says no fixture exists yet, line 26). |
| Overloads / multi-declaration | PASS (TS) | `indexSnapshot.test.ts` "overloads and merged declarations" (first declaration, multiDeclaration counted); `usages.test.ts:100`; scorer `test_score.py:79,92`. Python overload binding at analyzer level NOT_VERIFIED. |
| Method override / interface member | PASS (TS, new) | `navConventions.test.ts`: call via base type -> base member, via derived -> override, via interface -> interface member. "Usages of that exact member only (not overrides)" not separately tested: NOT_VERIFIED. Python: NOT_VERIFIED at analyzer level (fixture py/inherit only). |
| Decorated function | NOT_VERIFIED | Fixture py/decor only; no analyzer-level assertion cited. |
| Same name in different scopes | PASS (TS, new) | See N3. |
| Missing / unresolvable dependency | PASS (TS, Py adapter) | `indexSnapshot.test.ts:187` (abstain with unresolved counts); Python adapter `navAdapter.test.ts:46` (unresolved reasons mapped). |
| Dynamic access | PASS (TS partial) | `indexSnapshot.test.ts` "never guesses by lexical name" (member of `any` abstains). `getattr`/`eval` in Python: NOT_VERIFIED. |
| External / stdlib "external, not indexed" | PASS | TS lib symbols marked external: `indexSnapshot.test.ts` "marks lib symbols external"; Python adapter drops the external marker, no path: `navAdapter.test.ts:40`; scoring of a stub location as wrong, abstention as unresolved: `test_score.py:294,300`. Hover for externals: DEFERRED (no hover scorer). |
| Non-BMP, tabs | PASS (astral), NOT_VERIFIED (tabs) | `indexSnapshot.test.ts:152,163`; `test_score.py:189-207`. ADR itself records no tab fixture. |
| Display rule: click target identifier only | PASS at index level | Covered by N1/N2 (no occurrence in comments/strings). The `__all__` string exception: NOT_VERIFIED. UI-level click behaviour: NOT_RUN here. |

## Open follow-ups still open (ADR lines 43-46, 59)
Hover scorer and fixture (DEFERRED); case-variant, `__all__` string, unresolved-import UI and the Python constructor fixture (open); scorer docstring correction for overload implementation signature (open); decorated function and Python shadowing/docstring analyzer tests (cheaply closable only with the Python engine harness, not done here).

## Pre-registered proposal: heldout alias scoring (NOT_RUN, no scoring performed)
Purpose: measure definition-through-alias (`alias_refs`) accuracy on the heldout split once, as a gate measurement, never for tuning.
- Metric: definition precision and coverage restricted to `alias_refs` sites, per language, reported next to the unchanged Gate B headline numbers (definition and reference precision >= 99%, reference recall >= 95%).
- Rule: alias sites are neutral for references (unchanged); a definition answer that stops at the alias token is wrong (`test_score.py:133`).
- Independence: labels for heldout alias sites are drawn and adjudicated under the existing corpus protocol (`docs/corpus/PROTOCOL.md`); no analyzer, scorer or ADR change may be made in response to heldout results; one run is logged in `corpus/heldout-reuse-log.md`. Dev-split results only may inform changes.
- Authorisation: the run needs the same explicit authorisation the reuse log requires. This audit did not read, list, label or score any heldout repository.

## Verification of this PR
Commands and results are in the PR description (focused vitest, mutation checks of the new test by editing its inputs, lint, typecheck).
