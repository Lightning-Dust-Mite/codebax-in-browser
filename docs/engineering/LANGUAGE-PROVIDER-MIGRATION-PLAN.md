# Language provider conformance and minimal migration plan (CIB-120)

Status: PROPOSED engineering note. It records no decision. ADR-0018 (PROPOSED) owns the design; its open founder decisions (F1 to F5) are not assumed here. The conformance suite and the production change described below depend on none of them; the steps in the table under "Which open decision blocks which step" may depend on some, as stated there. The N1 to N6 rows of its Appendix A are audit findings, not decisions. C4 (Python analyzer continuation, `docs/discovery/FOUNDER-DECISIONS-2026-12-03c.md`) is already decided as continue and is not an open decision.

## What the conformance suite checks

`apps/extension/src/analyzer/providerConformance.test.ts` applies the language-neutral rules in `apps/extension/tests/support/providerConformance.ts` to a `Subject`: anything that takes an analyze request for a language id and answers on the analyzer wire, plus spies for "which providers were invoked" and "how many provider assets were requested". The rules name no language:

| Rule | Meaning |
|---|---|
| zero-initialization | a fresh subject has loaded no provider and requested no asset |
| lookup | each registered language id reaches its provider and only that provider |
| unsupported | any other id (case and whitespace variants, `constructor`, `__proto__`) is an explicit `unavailable: unsupported-language`, never another language's provider |
| zero-initialization for unknown | an unknown id loads no provider and requests no asset |
| lazy | selecting one language does not load another language's provider |
| isolation | other languages' work, other subjects and mutation of a returned answer never change a later answer |
| cancel | cancel before start ends in one `cancel-ack` and no provider call; a cancel for an unknown or finished job adds no terminal message |
| error shape | a provider that throws or rejects yields one fixed `error: internal` message with no detail; unsupported and success answers are byte-stable |

Subjects: the real offscreen dispatcher with the real TypeScript analyzer and the real Python driver around the FAKE test engine (real Pyright is NOT_RUN), and a small correct fake registry. Twelve deliberately broken fake registries are negative controls: each must fail its named rule, and a test asserts every rule has at least one. Adding a language means adding it to the real subject's registered list and fixtures; the rules do not change.

One production change: the offscreen handler now refuses an id outside the TypeScript language set (and not served by the injected Python analyzer) before calling `getLibFiles()` (ADR-0018 M4). The typed result already existed (`unsupported-language`); no UI is touched.

## Minimal migration (each step its own PR, suite stays green unchanged)

1. M1: pure `languages.ts` descriptor table plus invariant tests (unique ids, disjoint suffixes). No caller changes. Build the suite's `registered` list from the table so suite and registry cannot drift.
2. M2: point routing guards and analyzer ternaries at the table; `providerContract.test.ts` routing and key tests are the equivalence gate.
3. New language: one descriptor, one adapter, one `registered` entry that passes every rule, plus whatever the open decisions require.

## Which open decision blocks which step (PROPOSED)

"None" means the step needs no open ADR-0018 decision (F1 to F5), and only the gates named. The N1 to N6 rows of ADR-0018 Appendix A are audit findings, not decisions, and block nothing. Anything not listed as "None" is blocked until that decision is recorded by its owner; this plan does not assume any outcome.

| Step | Blocked by open decisions | Other gates |
|---|---|---|
| M1 descriptor table and invariant tests | None | Built service worker passes `check-built` on hosted CI (quote-sensitive residue lint, ADR-0018 gap G8) |
| M2 routing guards use the table | None | Existing contract tests unchanged and green; snapshot allowlist output identical (golden test) |
| M3 honest unsupported-language UX | None for the decision set; owner and trigger are NOT recorded here | Measured lazy-chunk bytes and the size gate; a change to `src/gates/**` needs an owner ASK |
| M4 offscreen fail-closed before `getLibFiles()` | None; already merged | None |
| M5 per-language Gate B claim record (a doc table) | None; the scorer stays frozen | A claim for a new language is blocked by F1 (statistical stringency); a JavaScript claim by F2 (claim scope) |
| Real Pyright conformance column | None found in ADR-0018 (C4 is already decided: continue) | Heavy-lane run after memory admission, the CIB-103 engine lane, and founder-owned gate criteria (FOUNDER-DECISIONS-2026-12-03c C4) |
| Uniform deadline rule at the dispatcher | None for the decision set, but it changes existing Python and TypeScript timeout behaviour, so it is a versioned change with its own ticket | Backward compatibility of current wire answers |
| New language descriptor and adapter | F4 (runtime surface per engine); F3 if any syntax-only tier is proposed; F5 only if per-language storage is proposed | CIB-119 GO, CIB-121 lifecycle |
| Any WebAssembly engine, per-language alpha, shared store change | F4, F1, F5 respectively | Not started; out of scope here |

ADR-0018 acceptance itself is DEFERRED to the founder decisions and to independent review; this table does not accept it.

## Risks

- The Python column uses a fake engine; it proves the adapter and dispatcher contract, not Pyright behaviour.
- The suite exercises the dispatcher seam, not a registry module (none exists); M1 must not fork a second registry.
- A provider whose `analyze` never settles has no deadline at the dispatcher (the Python driver has `timeoutMs`; the TypeScript analyzer is bounded by its build budget, which yields `partial`). A uniform deadline rule is NOT covered.

## Deferred (not done here)

- Honest unsupported-language UX (ADR-0018 M3, a UI change); owner and trigger are not recorded by this note.
- Real Pyright conformance column; ADR-0018 acceptance; F1 to F5; UTF-8 offsets (no provider produces them); uniform deadline rule.
