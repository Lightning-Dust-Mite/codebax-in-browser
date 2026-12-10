# CIB-24 reconcile: Navigation conventions spec and ADR (Jira: In Progress)

Read-only reconcile audit (batch 4). Base `origin/mvp-1.1` at `0c829472`, with mvp-1.0 evidence read at `b36f03d7` (PR #442 is on mvp-1.0 and not yet on mvp-1.1). Jira read live 2026-12-10 via read-only tools (description and comments); nothing was transitioned or commented. Docs only: no build, test, browser or website build was run for this audit, so PASS means a committed document, test or code path (or a hosted run read with `gh`, read only) covers the criterion as written; earlier measurements were NOT re-run. Labels: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. Reviews were read from PR comments with `gh pr view`.

Description (verbatim): "Objective: product-defined semantics independent of any analyzer. Scope/decisions: constructor call -> class vs __init__; multi-declaration names; override/virtual-method references; external/stdlib targets ("external, not indexed"); text mentions never counted as references; overload sets. Acceptance: approved ADR + scorer v3 encodes the conventions; examples for each rule. Negative tests: docstring mentions, string literals, shadowed names. Evidence: worked examples per rule. DoD: ADR merged." Fix Version MVP 1.0.

Merged work: #7 (spec), #67 (alias_refs scoring), #241 (external stub rule), #126 (constructor measurement), #442 (mvp-1.0, head `12fe70f7`, review PASS 0 on `85a17345` and `12fe70f7`, 2 hosted checks SUCCESS): acceptance audit `docs/engineering/evidence/CIB-24/acceptance-audit-2026-12-09.md` and `apps/extension/src/indexer/ts/navConventions.test.ts` (+93 lines). PRs #220-#222 carry the id but are latency work (Jira comment 32006). I re-read the existing audit and spot-checked that its files exist at `b36f03d7`; I did not re-run tests.

| # | Criterion | Status | Evidence | Gap |
|---|---|---|---|---|
| A1 | ADR approved | NOT_VERIFIED | `docs/discovery/adr/0004-navigation-conventions.md` L1 reads "status: PROPOSED" on mvp-1.1 and mvp-1.0; Jira 2026-12-04 comment: "no recorded approval yet" | approval is a founder or owner act |
| A2 | Scorer v3 encodes the conventions | PASS (rules 1-3, external stub, alias_refs, overload alternatives, constructor neutrality); DEFERRED (hover) | audit table A2: `tools/scorer/score.py:8-27`, `test_score.py:68,79,92,105,116,133,142,300`; ADR L43 (no hover scorer) | hover scorer DEFERRED |
| A3 | Worked examples for each rule | PASS with gaps | audit per-rule table; fixtures `tests/fixtures/semantic/{py,ts}` | NOT_VERIFIED at analyzer level: Python overload, decorated function, `getattr`/`eval`, tabs, `__all__` string exception, "usages of that exact member only (not overrides)" |
| N1 | Negative: docstring mentions | PASS (TS comments, doc comments, strings, templates); NOT_VERIFIED (Python docstrings) | `navConventions.test.ts` "text mentions are never references" | no Python analyzer test |
| N2 | Negative: string literals | PASS (TS); NOT_VERIFIED (Python) | same | same |
| N3 | Negative: shadowed names | PASS (TS); fixtures and label validity (`test_score.py:216`); Python analyzer test NOT_VERIFIED | audit N3 | no Python analyzer assertion |
| D1 | DoD: ADR merged | PASS | file merged; header remains PROPOSED | see A1 |

Observed in Jira comment 31636 (2026-12-04): open product decisions (multi-declaration name with two plain declarations, unresolved-import later uses, `__all__` entries) are measured on a 36-query smoke fixture, not Gate B.

Transition recommendation: **KEEP_OPEN**. Exact missing items: (1) ADR-0004 approval (owner or founder; status PROPOSED); (2) Python-side analyzer-level negative tests (docstring, string literal, shadowing) that need the Python engine harness, or an owner SIMPLIFY accepting TypeScript evidence plus the scorer-level fixtures; (3) the open rule decisions named above recorded on the ADR; (4) #442 reaching mvp-1.1 through the propagation ledger, so the evidence is on the version branch being accepted. Hover is DEFERRED by the ADR itself.
