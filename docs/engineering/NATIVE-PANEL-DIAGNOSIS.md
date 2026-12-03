# Native symbols-panel: smoke diagnosis, probe, and why the at-scale method is not approved (CIB-21)

Status 2026-12-04. Companion to the ADR-0001 addendum. Recorded evidence: `docs/engineering/evidence/native-panel/` (raw panel texts; the CI artifacts expire after 7 days).

## Decision recorded
At-scale collection through github.com pages (thousands of automated page loads and clicks) is NOT APPROVED by the founder. Constraints in force: no login, respect rate limits and anti-abuse, stop at the first 429/403/captcha/denial, never evade a control, and no authorization overrides GitHub's terms (the author has not reviewed those terms; that review is part of the reopen trigger). Why this is also a measurement problem, not only a policy one: results depend on an unstable hosted UI (hydration timing, which tokens GitHub makes clickable, A/B changes), the hosted runner's IP reputation can change the answers or trigger challenges, and a scaled run cannot be repeated or audited against the same server state. Evidence from a method that can be silently throttled is weak evidence for a falsifier.

## What ran (all public pages, no login, pacing >= 4 s, abort-on-denial intact)
| Run | Purpose | Queries | Outcome |
|---|---|---|---|
| 47158233326 | smoke, 2 heldout packets | 6 | 2 panels, 4 no-panel, no abort |
| 47222417126 | token-class probe, blinker at c3364059 (`corpus/probe/labels-token-classes.json`) | 8 | 8 panels, no abort |
| 47222938265 | mitmproxy follow-up (`corpus/probe/labels-mitmproxy-ca.json`) | 3 | 2 panels, 1 no-panel, no abort |
Total live queries by this task: 11 (limit 16). No 429/403/captcha was seen.

## Diagnosis per failure class
| Class | Evidence | Verdict |
|---|---|---|
| `refs` panel with one reference scored `no-references-section` (packet 00448544ad2343af, `NO_INTERPRETER`) | The recorded text has `1 ReferenceSearch` (singular, no space). `_REF_HEADER` only matched `<N> ReferencesSearch`. Reproduced offline, fixed in `tools/scorer/native_panel.py`; tests use the recorded strings (plural, singular, mixed, count mismatch, outline panel). | VERIFIED parser bug, fixed. |
| `def` at use site 336:43 returned a panel with `2 ReferencesSearch` and no Definition | Same shape as the mvp0 import-site panel (no kind, name-only header, no Definition). The probe shows the same shape for local variables and parameters (`receiver_id`, `receiver`, `cert`, `tmp_path`: no kind, no Definition, name-based references including docstring hits). The label calls the token a same-scope variable. | The parser is correct to abstain (`no-definition`). Why GitHub gives no Definition is NOT_VERIFIED, leading hypothesis: for variables resolved only by name GitHub shows a name-based search panel, not a resolved definition. |
| mitmproxy `ca`: 5 of 5 queries `no-panel` (4 in the smoke, 1 repeat in 47222938265) | The same driver and click path produced symbol panels for 12 of 12 other queries in this task, including local variables and parameters of the same function in the same file (`cert`, `tmp_path`) and a variable of the same kind in blinker (`receiver_id`). So "GitHub has no panel for local variables" and "the driver cannot click" are both contradicted. The repeat rules out a one-off timing miss for this token. | NOT_VERIFIED, leading hypothesis: token-specific. Two candidates the data cannot separate: (a) GitHub does not make a 2-character name a navigable symbol; (b) the click, aimed at the centre of the first character only, misses a very narrow token element. |
| Panel timing (3 s hydrate, 5 s after click) | Panels appeared in all 12 other clicks with the same waits. | No evidence of a timing defect; a late panel for `ca` alone is not excluded but not indicated. |
| Driver DOM / token location | `locateToken` accepted every query (no `token-mismatch`, `token-not-in-dom`, `row-not-found`); httpStatus 200 throughout. | No driver defect shown; none fixed. |
| Token classes (probe, blinker) | constant, class, method, function: panel with kind and Definition ("In this file"); local variable and parameter: panel, no kind, no Definition, name-based reference lists (21 and 73 references; includes docstring text). Single repo, one site per class: an observation, not a rate. | Descriptive only. |

Smallest next probe if the question matters (needs a founder-visible reason, about 3 queries): 2-character names that are not `ca` in a pinned repo, plus the same `ca` click aimed at the centre of the whole token. That would separate hypothesis (a) from (b); it is not run.

## Not approved, and alternatives
1. Official documented APIs: use the GitHub REST/GraphQL APIs for repository content and the corpus (already used for fetching pinned sources). They do not expose the navigation panel, so they cannot replace it as the system under test.
2. Offline replay of already-collected evidence: the 17 recorded panel texts (6 smoke, 8 + 3 probe) plus `benchmarks/mvp0/evidence/github-native-main/` are replayable through `native_panel.py` and `panel_evidence.py` with no network. This is what the parser tests do.
3. Controlled repositories and fixtures: probes on repositories we own or small pinned public ones, with a hard query cap (here 16 for a probe file, and the `labels_file` input only accepts `corpus/probe/<name>.json`).
4. Narrow claim: until a lawful source exists, state the native comparison as small-sample and unverified.

## Acceptance status for CIB-21
| Criterion | Status | Owner | Trigger |
|---|---|---|---|
| >= 300 independent occurrences per language scored against GitHub native | NOT_VERIFIED / DEFERRED | founder | A lawful at-scale source exists, or the founder separately approves a reviewed method after GitHub terms review |
| Cross-file coverage of native navigation | NOT_VERIFIED / DEFERRED (cross-file panels abstain by design: no path or column is shown, and following the link needs a login) | founder | Same as above |
| Parser accepts singular and plural reference headers | PASS offline (`python3 -m unittest` in `tools/scorer`, 384 tests in CI run 47226640230) | author | none |
| Cause of `ca` no-panel | NOT_VERIFIED | author | The 3-query probe above, if approved |
| Why use-site variables get no Definition | NOT_VERIFIED | author | none planned |
No accuracy or security gate elsewhere is changed. The native-panel workflow keeps its pacing floor (>= 3 s), abort rules, and 6000 cap; the probe input adds a 16-query cap and a path allow-list.
