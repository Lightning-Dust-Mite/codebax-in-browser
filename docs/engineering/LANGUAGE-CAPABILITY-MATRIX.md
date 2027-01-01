# Language capability matrix (CIB-126, seed)

Status: seed, 2026-12-09, base `origin/mvp-1.1` `fb2347b0`. Machine-readable source: `docs/engineering/language-capability-matrix.json` (this page is its reading copy; a test checks that both name the same rows).

**This matrix makes no support claim and no accuracy claim.** Gate B is NOT_VERIFIED for every language. A PASS row means only that the named scenarios passed in the named run, on the named browser, at the named layer. Per `docs/discovery/language-support-policy.md` section 1, support is a statement about a claim key, never about a language, and a parser, simulation or fixture result is never support. Anything without repository evidence is NOT_VERIFIED, or NOT_RUN when a run was planned and not executed.

Dimensions per row: feature, language and analyzer (`id@version`), provider (the analyzer host and index source: ADR-0008, ADR-0018), browser, test layer, status and test artifact. Layers follow `docs/engineering/GOLDEN-JOURNEYS.md`: G1 deterministic fixture, G2 live github.com, G3 real device. Scenario ids are the stable ids of that registry.

Not covered by this seed: ambiguity, stale and unresolved scenarios, performance and privacy records tied to each cell, and any language beyond TypeScript, JavaScript and Python (UNSUPPORTED, no descriptor or route). Later per-language tasks extend this table in place; do not fork it.

## Languages

| Language | Analyzer | State (policy 8.2, 2026-12-08, by reading) |
|---|---|---|
| TypeScript | `codebax-ts@5.9.3` | ROUTED (accuracy NOT_VERIFIED) |
| JavaScript | `codebax-ts@5.9.3`, allowJs, checkJs false | ROUTED (no corpus, no journey) |
| Python | `pyright-codebax` (Pyright 1.1.415 browser build, hash-pinned) | EXPERIMENTAL (development and E2E builds only) |
| Any other | none | UNSUPPORTED |

## Rows

| Row id | Language | Feature | Browser | Layer | Status | Artifact |
|---|---|---|---|---|---|---|
| `TS-JOURNEY-CHROME-G2` | typescript | index offer, real index job, progress, completion, next lookup without reload (Dismiss, Escape, direct) | Chrome for Testing 143.0.7499.4 (macOS) | G2 live github.com | **PASS** | `docs/engineering/evidence/CIB-27/live-g2-2026-12-08/golden-report.json` |
| `TS-DEFINITION-CHROME-G2` | typescript | definition (Tier A partial result card, experimental) | Chrome for Testing 143.0.7499.4 (macOS) | G2 live github.com | **PASS** | `docs/engineering/evidence/CIB-27/live-g2-2026-12-08/golden-report.json` |
| `TS-OPEN-CHROME-G2` | typescript | open on the same-commit URL | Chrome for Testing 143.0.7499.4 (macOS) | G2 live github.com | **PASS** | `docs/engineering/evidence/CIB-27/live-g2-2026-12-08/golden-report.json` |
| `TS-IDLE-CHROME-G2` | typescript | Dismiss and Escape on the idle index view | Chrome for Testing 143.0.7499.4 (macOS) | G2 live github.com | **NOT_RUN** | `docs/engineering/evidence/CIB-27/live-g2-2026-12-08/golden-report.json` |
| `TS-JOURNEY-CHROME-G1` | typescript | the same journey on the deterministic fixture | Chrome for Testing 143.0.7499.4 (macOS) | G1 fixture | **NOT_VERIFIED** | `docs/engineering/GOLDEN-JOURNEYS.md` |
| `TS-REFERENCES-CHROME-G1` | typescript | references (Alt-click Find Usages) | Chrome for Testing 143.0.7499.4 (macOS) | G1 fixture | **PASS** | `docs/engineering/evidence/CIB-31/alt-click-usages-2026-12-08.md` |
| `TS-REFERENCES-CHROME-G2` | typescript | references (Alt-click Find Usages) on live github.com | Chrome for Testing 143.0.7499.4 (macOS) | G2 live github.com | **NOT_RUN** | `docs/engineering/GOLDEN-JOURNEYS.md` |
| `TS-HOVER-CHROME` | typescript | hover | Chrome for Testing 143.0.7499.4 (macOS) | any | **NOT_VERIFIED** | none |
| `TS-AMBIGUITY-STALE-UNRESOLVED-CANCEL-CHROME` | typescript | ambiguity, stale, unresolved, cancellation at journey level | Chrome for Testing 143.0.7499.4 (macOS) | any | **NOT_VERIFIED** | none |
| `TS-ANALYZER-FIREFOX-HOST` | typescript | analysis in the Firefox event-page Worker under the production CSP, 65 s job with keep-alive | Firefox 161.0.1 (macOS, headless, geckodriver 0.37.1) | engine-host harness (DESKTOP_REAL) | **PASS** | `docs/engineering/evidence/CIB-152/firefox-b2-2026-12-08/run-65s-both-csp.json` |
| `TS-JOURNEY-FIREFOX` | typescript | product journey (index, definition, references, open) | Firefox | G1/G2 | **NOT_RUN** | `docs/engineering/evidence/CIB-152/firefox-b2-2026-12-08/README.md` |
| `PY-ENGINE-CHROME-FIXTURE` | python | engine lane: identity, index, definition, references, external names, CSP probes, cancel and respawn | Chrome for Testing 143.0.7499.4 (macOS) | engine lane, fixture | **PASS** | `docs/engineering/evidence/CIB-103/python-golden-2026-12-08/golden-py-engine-report.json` |
| `PY-JOURNEY-CHROME` | python | user journey (G1, G2, G3) | Chrome for Testing 143.0.7499.4 (macOS) | G1/G2/G3 | **NOT_RUN** | `docs/engineering/evidence/CIB-103/python-golden-2026-12-08/golden-py-engine-report.json` |
| `PY-FIREFOX` | python | Python analysis in the Firefox Worker host | Firefox 161.0.1 | engine-host harness | **NOT_VERIFIED** | `docs/engineering/evidence/CIB-152/firefox-b2-2026-12-08/README.md` |
| `JS-ALL` | javascript | definition, references, hover, journey | any | any | **NOT_VERIFIED** | none |
| `ANY-EDGE` | typescript, python | any feature | Microsoft Edge | any | **NOT_VERIFIED** | none |
| `ANY-SAFARI` | typescript, python | any feature | Safari (macOS, iOS) | any | **NOT_VERIFIED** | none |
| `ANY-PERF-PRIVACY-MATRIX` | typescript, python | performance and privacy evidence per language and browser | any | any | **NOT_VERIFIED** | none |

## Notes per row

- `TS-JOURNEY-CHROME-G2`: One run on pinned sindresorhus/ky@3541888; Tier A partial behaviour is experimental; no accuracy claim. Scenarios: GJ-TS-INDEX-001, GJ-TS-INDEX-002, GJ-TS-INDEX-003, GJ-TS-INDEX-004, GJ-TS-NEXT-001, GJ-TS-NEXT-002, GJ-TS-NEXT-003.
- `TS-DEFINITION-CHROME-G2`: Checks the literal result label and buttons for one pinned symbol; this is not an accuracy claim (Gate B NOT_VERIFIED). Scenarios: GJ-TS-RESULT-001.
- `TS-OPEN-CHROME-G2`: Expected URL pinned to commit 3541888. Scenarios: GJ-TS-OPEN-001.
- `TS-IDLE-CHROME-G2`: Declared non-mandatory gap in the live journey; covered only by the G1 fixture layer. Scenarios: GJ-TS-IDLE-001, GJ-TS-IDLE-002.
- `TS-JOURNEY-CHROME-G1`: Implemented per GOLDEN-JOURNEYS.md; no committed G1 report on this base and the hosted workflow step is not verified as a required check.
- `TS-REFERENCES-CHROME-G1`: Fixture layer only; reference accuracy NOT_VERIFIED.
- `TS-REFERENCES-CHROME-G2`: Not part of the live journey flows.
- `TS-HOVER-CHROME`: No journey scenario or evidence report for hover on this base.
- `TS-AMBIGUITY-STALE-UNRESOLVED-CANCEL-CHROME`: The journey registry has no scenario for these; unit and harness checks are not journey evidence.
- `TS-ANALYZER-FIREFOX-HOST`: Harness extension runs the real built analyzerWorker.js; the product background driving it was NOT_RUN. Not a product journey and not a support claim.
- `TS-JOURNEY-FIREFOX`: Only the install of the product build was checked.
- `PY-ENGINE-CHROME-FIXTURE`: EXPERIMENTAL; a fixture lane, not a user journey; CSP probes are finite, not a containment claim; accuracy NOT_VERIFIED. Scenarios: GJ-PY-ENGINE-IDENTITY-001, GJ-PY-ENGINE-INDEX-001, GJ-PY-ENGINE-DEF-001, GJ-PY-ENGINE-REF-001, GJ-PY-ENGINE-EXTERNAL-001, GJ-PY-ENGINE-CSP-001, GJ-PY-ENGINE-CANCEL-001.
- `PY-JOURNEY-CHROME`: GJ-PY-JOURNEY-001: no Python fixture flow, no pinned live subject, no device lane. Scenarios: GJ-PY-JOURNEY-001.
- `PY-FIREFOX`: The locked engine was not run on Firefox; one ad hoc probe used a non-locked engine and is not a result.
- `JS-ALL`: Routed through the TypeScript engine but there is no corpus and no journey scenario (ADR-0018 gap G1, decision F2).
- `ANY-EDGE`: Documentation only (browser-support-tiers.md); no extension installation or run.
- `ANY-SAFARI`: No run; the analyzer host for Safari is unprobed (ADR-0008).
- `ANY-PERF-PRIVACY-MATRIX`: Only the finite no-network probes of the Python lane (row PY-ENGINE-CHROME-FIXTURE) and the Firefox CSP-violation count exist; no per-language performance record is tied to this matrix.

## Python accuracy measurement (CIB-45, EXPERIMENTAL / LOCAL, 2027-01-02)

One local run on three files of three pinned public repositories (pallets/markupsafe 3.0.2, pytest-dev/pluggy 1.5.0, kjd/idna v3.10),
against a ground truth built from Jedi 0.19.2 and an AST resolver (not from Pyright). This is a measurement, not a support claim, and it
changes no row above; Python stays EXPERIMENTAL and `partial`. Definitions: 393 of 393 tappable user-defined occurrences answered and correct under the strict policy (456 of 456 under the looser policy)
(precision 1.0, recall 1.0 in both). Usages: precision 0.998 and recall 0.708 (strict ground truth, 455 TP, 1 FP, 188 FN) or 0.988 and 0.518 (Jedi-only
references included, 572 TP, 7 FP, 532 FN); nearly all misses are references in test files the extension abstains on (`src/` layout packages
imported from `tests/`; the cause per occurrence is inferred, not verified). No symbol was ever in a complete state (every snapshot has
abstentions), so whether a `complete` claim is right is NOT_VERIFIED. Small sample, oracle with known blind spots: see
`docs/engineering/evidence/CIB-45/py-usages-accuracy-2027-01-02/README.md`.

## How to extend

Add one object to `rows` in the JSON and one line here. A PASS row must list an artifact that exists in the repository. Never change a NOT_VERIFIED or NOT_RUN row to PASS without a committed report that names the exact revision, build hash and browser version. Evidence labels used by the artifacts (DESKTOP_REAL, fixture, live github.com) are kept in the row's layer and note.
