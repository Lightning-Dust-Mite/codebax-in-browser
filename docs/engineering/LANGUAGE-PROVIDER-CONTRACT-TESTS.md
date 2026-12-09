# Language provider contract tests and minimal migration path (CIB-120)

Status: engineering note, not a decision record. It adds no policy. ADR-0018 (PROPOSED/merged as a proposal) owns the design, and its decisions F1 to F5 are founder-pending working positions. (Its audit rows N1 to N3 in Appendix A only describe what is already language-neutral. Any separate product-policy list lives outside this repository and is not cited or assumed here.) Nothing here changes product behaviour.

## What exists

`apps/extension/src/analyzer/providerContract.test.ts` is one parameterised suite that every language provider must pass. It runs today against:

| Provider | What is exercised | What is not |
|---|---|---|
| TypeScript (`typescript`, shared with `javascript`) | the real `analyze` host with the real compiler libs | nothing mocked |
| Python (`python`) | the real `indexPySnapshot` driver and the real wire mapping with the FAKE test engine (`tests/support/pyFakeEngine.ts`) | the real Pyright engine and its worker are NOT_RUN here (covered by the golden-journey and engine tests, not by this suite) |

There is no registry module yet, so the suite talks to the seams that exist: `analysisKey.ts` (`languageOfPath`, `snapshotKeyFor`, `configFingerprint`), the two indexers, `toWireVerdict` / `toWirePyVerdict`, `startOffscreenHandler`, and the protocol parsers. Adding a language later means adding one entry to its `PROVIDERS` table.

## Contract to test map (ADR-0018 section 7)

| ADR-0018 section 7 item | Covered now by | Left for M1 and later |
|---|---|---|
| 1 Golden equivalence of routing and keys | routing table for every suffix, headers, generated and derived artefacts (`.h`, `.generated.ts`, `_pb2.py`, `.min.js`, `.js.map`) and a mixed TS/JS project on one analyzer; analyzer id and version in the key; TS and JS share one analyzer and fingerprint; Python fingerprint ignores config files | `routeLanguage` / `analyzerOf` against `languageOfPath` / constants, once `languages.ts` exists; Python on/off flag |
| 2 Unknown language: no initialization | unknown or case-variant language is an explicit `unavailable: unsupported-language` (host and offscreen handler); unknown suffixes route nowhere | zero `deps.load`, `openStore`, client and offscreen counts (needs the M2 guards); offscreen refusal before `getLibFiles()` (M4) |
| 3 Descriptor invariants | distinct analyzer ids and fingerprints across providers; families disjoint | id uniqueness, suffix disjointness, tier vocabulary and allowlist-union checks over the descriptor table (M1) |
| 4 Key isolation | a shard stored under another provider's key is refused (`analyzer` mismatch); another commit is refused, not re-indexed | extension to the fake-engine routing tests for a third analyzer |
| 5 Position units | per-provider astral-column test (a call after a non-BMP character resolves at its UTF-16 column, not the code-point column; the Python case uses the fake engine only, whose indexOf columns are already UTF-16, so it proves adapter pass-through, not real-Pyright behaviour); adapter-level tests also exist in `indexer/ts/indexSnapshot.test.ts` and `indexer/py/navAdapter.test.ts` | non-BMP identifier case for each future adapter |
| 6 Negative controls | mutation checks recorded in the PR (not committed code) | descriptor negative controls and the Gate B wrapper (M1, M5) |

Also covered, as the ticket asks: abstain on an unresolved import even when another file declares the same name (no lexical guess); every emitted shard decodes under its own path and targets only snapshot files; no cross-language leakage (a mixed `.ts` and `.py` snapshot yields shards and targets of one language only, identical to the single-language snapshot); byte-identical output across runs and snapshot insertion order; wire parser strictness for the verdict each provider produces and for the language field.

## Observed gap (not changed here)

For a language no provider handles, the offscreen handler still asks for the TypeScript lib files before the analyzer answers `unsupported-language` (`offscreenHandler.ts`, `getLibFiles()` precedes `analyze`). With libs unavailable the answer is `libs-unavailable`. This is ADR-0018 M4. The suite deliberately asserts only the case with libs available, so M4 can land without editing it.

## Minimal migration to a language-neutral registry

This restates ADR-0018 section 6 in terms of this suite. Each step is its own PR, keeps MVP 1.0 behaviour, and needs this suite to stay green unchanged.

1. M1: add the pure `languages.ts` table and its descriptor-invariant tests. No caller changes. Rebuild `PROVIDERS` in the suite from the table so the suite and the registry cannot drift.
2. M2: point the four routing guards, the analyzer ternaries and the duplicated Python patterns at the registry. The routing and key tests here are the equivalence gate. Add the zero-initialization spies for unknown suffixes.
3. M4: fail closed in the offscreen handler on an unregistered language before `getLibFiles()`.
4. A new language: one descriptor, one adapter, one `PROVIDERS` entry that must pass the whole suite, plus whatever F4 and the Gate B protocol require. Those remain founder decisions and are not assumed here.

M3 (honest unsupported UX) and M5 (per-language Gate B claim records) are independent of this suite.

## Acceptance audit against CIB-120 (2026-12-10)

Base `origin/mvp-1.1` at `59d67eaf`. Statuses never collapse. Test command: `pnpm vitest run src/analyzer/providerContract.test.ts` in `apps/extension`.

| Criterion (Jira CIB-120) | Status | Evidence |
|---|---|---|
| Executable contract tests, TypeScript provider | PASS | `providerContract.test.ts` `PROVIDERS[0]`, real compiler host, no mocks |
| Executable contract tests, Python adapter | PASS with a stated limit | the same suite, real driver and wire mapping around the fake engine (`tests/support/pyFakeEngine.ts`) |
| Python column against the real Pyright engine | NOT_RUN | the engine is an injected overlay bundle (`indexer/py/workerSide.ts`, `PyOverlayFactory`), built only by the extension build and exercised by the browser golden journeys; it is not loadable in the node vitest project |
| Route by explicit file language, including mixed TS/JS, headers and generated files | PASS | routing tests in the "unknown language" and "registry-wide invariants" groups |
| Capabilities by provider and feature, namespace IDs, language and config fingerprints | PASS for what exists (analyzer id/version, per-language fingerprint) | key tests; capability matrix is CIB-126 (`LANGUAGE-CAPABILITY-MATRIX.md`) |
| UTF-8/UTF-16 mapping | PASS for UTF-16 columns (the Python astral test uses the fake engine only; its indexOf columns are already UTF-16, so it proves adapter pass-through, not real-Pyright behaviour) | astral-column test per provider. UTF-8 byte offsets are not produced by either provider today, so no conversion exists to test |
| Typed errors | PASS | `unavailable: unsupported-language` host and wire tests; parser strictness tests |
| Unknown language: no analyzer initialization | PASS for the verdict, NOT_VERIFIED for zero initialization | the suite proves the explicit verdict. Zero `load` / client counts need the M2 guards, and the offscreen handler still calls `getLibFiles()` first (M4), so asserting zero initialization today would be false |
| Honest unsupported UX | DEFERRED | ADR-0018 M3, a UI change outside a test-only ticket |
| Existing Python/TS interfaces backward-compatible or versioned | PASS | no source file changed; the suite pins current keys and wire shapes |
| No speculative refactor or duplicated registry | PASS | no registry module is added |
| Minimal migration plan | PASS | the section above (M1, M2, M4, new language); M3 and M5 independent |

Items needing a founder decision (ADR-0018 F1 to F5) are not assumed and not tested.
