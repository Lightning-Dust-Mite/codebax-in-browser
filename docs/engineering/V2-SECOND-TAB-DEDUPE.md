# V2 second-tab same-snapshot dedupe: inventory and scenario reconciliation (CIB-20)

Date: 2026-12-09. Read-only inventory of `origin/mvp-1.1` (48aefa35 and later) and of Jira CIB-27 and CIB-30. Nothing was run. This claims no V2 result.

## Criterion

ADR-0002 decision 4: one heavy job per machine, deduped by snapshot key across tabs. V2 (CIB-20): second tab, same snapshot, no duplicate analyzer; budget 2 MiB per additional same-snapshot tab.

## What the product does today

| Layer | Behaviour | Evidence (code, tests) |
| --- | --- | --- |
| Analyzer client (`apps/extension/src/analyzer/client.ts`) | The client lives in the one service worker, so it is shared by every tab. A second `analyze` for the same snapshot key and the same question (inputComplete, language, file set) returns the first job's promise: one request on the wire. A different question for the same key is refused `conflicting-request`; a different key while a job runs is `busy` (`MAX_IN_FLIGHT`, one analyze in flight per client). | `client.test.ts` "shares one job (one request on the wire) for concurrent identical keys", "never shares a job across a different inputComplete / language / file set", busy tests |
| Index job registry (`sw/indexRegistry.ts`, `sw/indexJobs.ts`) | `MAX_IN_FLIGHT = 1`. A second `index` request while a job runs is `busy` for any tab and any key: it is refused, not attached to the running job and not served from it. Status and cancel from another tab answer unknown / `not-running`; only the owner's cancel reaches the offscreen client. | `indexJobs.test.ts` "a second job while one runs is busy ... any tab is refused", "another tab cannot read or cancel a job", "another tab's cancel never reaches the offscreen client" |
| Offscreen document (`analyzer/offscreenLifecycle.ts`) | The lifecycle checks `hasDocument()` before `createDocument`, tolerates a document created meanwhile, and closes an orphan. There is one document per extension in the product design. Chrome's offscreen API itself allows only one offscreen document per extension (from the API documentation; not re-verified in this repository). | `offscreenLifecycle.test.ts` |
| Shard store (CIB-30 negative test "concurrent tabs writing the same snapshot, no duplicate jobs") | Three handles putting the same snapshot concurrently leave one complete snapshot, one writer, the others reported as `deduped`. This is dedupe of the write, not of the analysis. | `store/shardStore.tabs.test.ts` |

Jira (read-only): CIB-30 (index storage, transport, quota/LRU, user delete) is In Progress, last updated 2026-12-09; its negative tests list concurrent tabs with no duplicate jobs. CIB-27 (dormant content-script bootstrap and DOM-drift tests) is In Progress and is not about dedupe; the analyzer client carries the CIB-27 label in its header comment only. Neither ticket is closed, so the dedupe acceptance is not claimed by them.

## Answer to "is product dedupe by snapshot key across tabs implemented?"

Partly, by refusal rather than by sharing:
- Same snapshot, same question, two tabs, at the analyzer client: shared job, one analyzer run. Implemented and unit-tested in isolation (fake port), PASS at unit level.
- Same snapshot started from two tabs through the index handler: the second tab gets `busy` and no second analysis starts, so "no duplicate analyzer" holds, but tab 2 is not attached to tab 1's job and cannot see its progress. Whether tab 2 should attach, be served after completion, or stay refused is founder decision item 18 (options A refuse-as-busy plus ADR wording fix, B attach, C serve-after-completion), open; this document does not decide it.
- A measurement of the 2 MiB per additional tab budget: NOT_RUN, no host exists for it (see below).

## `concurrentTabsScenario` conflicts with the product and ADR-0002

`tools/bench/src/scenarios.ts` `concurrentTabsScenario(host, tabs = 3)` starts an analysis for the same key `"shared-key"` in each tab and then asserts:
1. the number of distinct `analysisId` values equals the number of tabs ("tabs shared analyses: N distinct for N tabs" is reported as a violation when they differ, so it requires distinct analyses),
2. `offscreenCount()` equals the number of tabs,
3. each tab is within its own idle budget, and all offscreen documents are released after the tabs close.

Items 1 and 2 are the opposite of ADR-0002 decision 4 (one job, deduped by key) and of the single offscreen document, so the scenario can never pass against the product: it would FAIL on a correct implementation and PASS only on a product that does not dedupe. `duplicateAnalysisScenario` (same key twice in one tab: coalesced, one analysis, one offscreen document) is consistent with the product and ADR.

Only fake-host unit tests exist for the scenario, so nothing currently fails; the conflict is latent until a real `ScenarioHost` (T4) is written.

## Proposal: small scenario-fix PR (not written; needs T4 or can precede it)

Replace `concurrentTabsScenario` with `secondTabSameSnapshotScenario` that encodes the ADR:
- Tab 1 starts analysis for key K. Tab 2 (same key K) requests the same. Expect: exactly one offscreen document, exactly one analysis performed (the host reports how many analyzer runs started; coalesced or a refusal such as `busy` both count as "no second analysis", and the scenario records which one happened rather than requiring one).
- Closing tab 2 while tab 1 runs must not cancel tab 1's job (a regression guard: trivially true today, because the registry already scopes cancel to the owning tab and the second tab never owns a job); closing tab 1 (owner) cancels or releases per registry rules; after both are closed the offscreen document is released within `releaseMs`.
- Idle budget: tab 1 within 30 MiB. The 2 MiB per additional same-snapshot tab check is meaningful only if tab 2 is attached to, or served by, the analysis (options B and C below). Under today's refuse-as-busy behaviour (option A) it would only measure an idle tab with a content script, so it must be skipped or reported as NOT_APPLICABLE there, never as a PASS for dedupe. It also needs a real host; the fake host just returns numbers.
- Keep an `offscreenCount() <= 1` invariant in every scenario, not `=== tabs`.
Tests: update `test/scenarios.test.ts` fake-host cases (a host that starts two analyses for one key must FAIL; a host that coalesces must PASS; a host that refuses the second tab with `busy` must PASS and be reported as such) with mutation checks. Size S, one PR, tools/bench only. It is documentation and tests only until T4.

## Blocked on

1. The open product decision, founder decision item 18 (second-tab behaviour): A refuse-as-busy plus an ADR wording fix, B attach, or C serve-after-completion. Not decided here; the scenario is written to accept A, B and C. The scenario above is written to accept the current behaviour without ratifying it.
2. T4: a real `ScenarioHost` over CDP on Chrome for Testing to run any of this against the product.
3. CIB-30 and CIB-27 closure for the acceptance evidence they own.

## Not changed

No code or criterion changed by this document.
