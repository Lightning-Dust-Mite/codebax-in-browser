# CIB-25 acceptance audit (2026-12-11)

Basis: Jira CIB-25 description and all 8 comments (read-only). Citations were read with `git show <rev>:<path>` at `338441e4` and re-verified at the merged tip `997b8794` (`git diff 338441e4 997b8794 -- apps tools/chrome-e2e` is empty, so every line number below is the same at both); the audit commands were run on the PR head named in each command line below. Evidence PRs, all MERGED (checked with `gh pr view`): #167 9b4f49d0, #169 05eb87c6, #172 c4d470b9, #173 0f1117de, #174 8303cbdb, #175 adda1635, #182 a1af8bfc, #183 11a380f3, #185 8af9426d, #186 462a39e7, #187 4061ad62, #196 0aaceaef, #206 a50d7906, #217 90900c6c, #223 ace91739. Also merged on mvp-1.1: #372 and #375 (redirect to another repository id). Status words are used as written, never merged: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. PASS here means "the named command was run by this audit and exited 0"; it is unit or fixture level unless it says real Chrome.

Commands run by this audit, on branch `mvp1.1/CIB-25/test/wrong_commit_audit` (C1 and C2 on `29fb28fc`, whose `apps/` tree equals the PR head's; C3 at the PR head):

- C1 `cd apps/extension && npx vitest run src/snapshot.test.ts src/sw/shardQuery.test.ts src/wrongCommitRedirect.test.ts src/sw/tipReads.test.ts src/lazy/pageHint.test.ts src/lazy/staleChip.test.ts`: 6 files, 146 tests, 0 failed.
- C2 `cd apps/extension && npx vitest run src/sw/identityMatrix.test.ts src/sw/callBudget.test.ts src/sw/requestBudgets.test.ts src/lazy/usagesClient.test.ts src/lazy/hintEpoch.test.ts`: 5 files, 151 tests, 0 failed.
- C3 `node --test tools/chrome-e2e/*.test.mjs tools/chrome-e2e/extras-late/*.test.mjs`: 499 tests, 0 failed at the PR head `b593b908` (an earlier 495 was before the judge hardening and is superseded). `pnpm lint`: exit 0.

## Acceptance criteria

Ticket text: "contract tests: spoofed DOM SHA, branch advanced after indexing, same offsets different commit, analyzer upgrade; all refuse or rebind", plus the founder-recorded additions of 2026-12-04 (D7).

| # | Criterion | Status | Evidence level | Evidence (file:line at 338441e4 and 997b8794) |
|---|---|---|---|---|
| 1 | Spoofed DOM SHA refuses | PASS | unit, C1/C2 | `snapshot.test.ts:115` (only route and resolution are inputs; last touch c60f94bc), `sw/shardQuery.test.ts:600` (forged hint matching a stale cache), `sw/identityMatrix.test.ts` (dd552ac6, #167). Policy: a hint can only refuse (ADR-0013). Real Chrome: see 14. |
| 2 | Branch advanced after indexing refuses or rebinds | PASS | unit, C1 | `snapshot.test.ts:80`, `sw/shardQuery.test.ts:571` (inside the former 10 s memo), `:583` (force push), `:593` (page loaded earlier shows A, tip is B) |
| 3 | Same offsets, different commit refused | PASS | unit, C1 | `snapshot.test.ts:76`; `sw/shardQuery.test.ts:172` (does not answer from another commit) |
| 4 | Analyzer upgrade, schema or config change asks reindex, never answers | PASS | unit, C1 | `snapshot.test.ts:95`, `:133` (analyzer id only); `sw/shardQuery.test.ts:182` (other analyzer key or schema version) |
| 5 | SHA never read from DOM text (scope) | PASS | unit, C1 | `snapshot.ts:49` `identifyCommit(route, resolution)` takes no DOM input (823023d6); `snapshot.test.ts:115` |
| 6 | URL SHA verified; SHA-named branch refused | PASS | unit, C1 | `snapshot.ts:54` (`ambiguous-ref`); `snapshot.test.ts:27`, `:32` |
| 7 | Redirect to another repository id or commit refused | PASS | unit, C1 | `wrongCommitRedirect.test.ts:41`, `:46`, `:96`, `:103` (3b809595; #372, #375) |
| 8 | Branch URL: hint must equal a fresh tip read started after the request arrived, else `stale`; SHA URL: hint equals route SHA; missing hint is `identity-unverifiable` | PASS | unit, C1 | `sw/shardQuery.test.ts:540` (missing hint), `:560` (SHA URL), `:694`, `:716` (reads issued after arrival); `sw/tipReads.test.ts` |
| 9 | Reply echoes sha and path; content side verifies exactly | PASS | unit, mock port, C2 | `lazy/usagesClient.test.ts:44`, `:104` (reply sha not the displayed commit refused); `lazy/pageHint.test.ts`, `lazy/hintEpoch.test.ts` |
| 10 | Regression list: update within TTL, force push, stale page, forged hint, SPA navigation, concurrent tabs, out-of-order, rate limiting, missing hint | PASS | unit, C1/C2 | `sw/shardQuery.test.ts:571`, `:583`, `:593`, `:600`, `:614`, `:628`, `:640`, `:733`, `:540` |
| 10b | Mutation outcomes for the list in 10 | NOT_RUN | none | the original PRs derived mutation outcomes by reading in review; this audit did not re-run those mutations |
| 11 | Per-tab and aggregate request budgets and deduplication at the SW level | PASS | unit, C2 | `sw/callBudget.test.ts`, `sw/requestBudgets.test.ts`, `sw/shardQuery.test.ts:461`, `:476` |
| 11b | Every D7 budget item covered by those files, and no polling | NOT_VERIFIED | none | not audited line by line |
| 12 | Schema/analyzer version mismatch rejects (scope) | PASS | unit, C1 | see 4 |
| 13 | Evidence: standalone test report | NOT_VERIFIED | none | this document is a reading plus commands C1 to C3, not a CI artifact, and cannot evidence itself; the hosted CI run of this PR is the only report of record |
| 14a | Real-Chrome wrong-commit negatives on the fixture github.com page and harness-answered fixture API: control plus `moved-tip`, `forged-hint`, `redirected-tip-read`, `redirected-to-other-repo-id` | PASS | hosted CI, fixture only; not run by this audit | the hosted real-chrome job of PR #547 at head 3240e7f6 (run 48605507873) logged PASS for each case. Code: `tools/chrome-e2e/extras-late/wrongCommitFailClosed.mjs` (merged via #435; fourth case added by this PR); done-check `tools/chrome-e2e/wrongCommitReport.mjs` (re-derives each verdict, pins the four ids). A failing control would make the steps NOT_VERIFIED. |
| 14b | The same cases against the real github.com site and real GitHub API (release-blocking) | NOT_RUN | none | not run anywhere; this is what the Jira status NOT_RUN of 2026-12-09 refers to. 14a does not satisfy 14b. |
| 14c | The same cases through the local lane job `cib25-wrong-commit` | NOT_RUN | none | registered paused; resuming it is the coordinator's decision |
| 15 | Same-tree wrong-commit navigation guard (definition click) at unit level | NOT_VERIFIED | none | `lazy/navTarget.ts` and gesture (#196, #206); their tests were not among C1 to C3 and not run by this audit; Jira and hosted CI are the cited record |
| 15b | Same, in a real browser: `ghPhase.mjs` negative controls N1 (embedded SHA rewritten, stale chip, no navigation) and N2 (same file at another commit) | NOT_RUN | none | run in hosted real-chrome per the earlier gap table |
| 16 | DoD: tests in CI | NOT_VERIFIED | none | hosted checks of this PR are reported in the PR, not here |
| 17 | Longest-branch GitHub resolution assumption (`snapshot.ts:43-47`, `refResolver.ts`) | NOT_VERIFIED | none | unit tests only; needs a real repository with `feature` and `feature/x` |
| 18 | embeddedData freshness after soft navigation; very large pages | NOT_VERIFIED | none | open founder item (soft-navigation spike); `extras-late/softNavigation.mjs` is a fixture, not github.com |

Existing wrong-commit negative tests by level: unit `snapshot.test.ts`, `sw/identityMatrix.test.ts`, `sw/shardQuery.test.ts`, `wrongCommitRedirect.test.ts`, `sw/tipReads.test.ts`, `lazy/pageHint.test.ts`, `lazy/staleChip.test.ts`, `lazy/usagesClient.test.ts`; fixture real-Chrome harness (code, not run here) `ghPhase.mjs` N1 and N2 and `extras-late/wrongCommitFailClosed.mjs`.

## The exact gap

One release-blocking item is open: a real-Chrome run of `wrongCommitFailClosed` whose four cases and control all PASS. The code path to run it exists (fixture github.com page, harness-answered API, built extension). Prerequisites: a Chrome for Testing binary (`CHROME_BIN`), a built extension in `EXT_DIR` that includes the wired lazy chunk (the earlier comments say production messaging is contained by #181 until the operator-gated lintChunk decision, so the control may fail on such a build and the cases then report NOT_VERIFIED, not PASS), memory admission, and the lane. It is registered PAUSED as lane job `cib25-wrong-commit`; resuming it is the coordinator's decision. A real github.com page is not covered by any fixture (items 17 and 18).
