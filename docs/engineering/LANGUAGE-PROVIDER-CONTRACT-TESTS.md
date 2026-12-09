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
| 1 Golden equivalence of routing and keys | routing table for every suffix; analyzer id and version in the key; TS and JS share one analyzer and fingerprint; Python fingerprint ignores config files | `routeLanguage` / `analyzerOf` against `languageOfPath` / constants, once `languages.ts` exists; Python on/off flag |
| 2 Unknown language: no initialization | unknown or case-variant language is an explicit `unavailable: unsupported-language` (host and offscreen handler); unknown suffixes route nowhere | zero `deps.load`, `openStore`, client and offscreen counts (needs the M2 guards); offscreen refusal before `getLibFiles()` (M4) |
| 3 Descriptor invariants | distinct analyzer ids and fingerprints across providers; families disjoint | id uniqueness, suffix disjointness, tier vocabulary and allowlist-union checks over the descriptor table (M1) |
| 4 Key isolation | a shard stored under another provider's key is refused (`analyzer` mismatch); another commit is refused, not re-indexed | extension to the fake-engine routing tests for a third analyzer |
| 5 Position units | not covered | per-adapter non-BMP round trip (belongs with each adapter) |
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
