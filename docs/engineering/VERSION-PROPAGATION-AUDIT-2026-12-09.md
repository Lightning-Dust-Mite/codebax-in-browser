# Version propagation audit 2026-12-09 (read-only)

Ticket: CIB-156 (version DAG and propagation ledger). Author: coding agent, for the coordinator. Documentation only: it moves no code, edits no policy file, tags nothing and authorizes nothing. READY_FOR_RELEASE is false for every version.

Trigger: founder ruling 2026-12-09. Audit MVP 1.0 acceptance evidence and fixes that exist only on `mvp-1.1`, propagate the applicable reviewed changes to the correct version branch through the supported workflow, and never bring unrelated future-version work into an earlier version.

## 1. Facts verified with git (2026-12-09)

| Fact | Value |
|---|---|
| `origin/mvp-1.1` head | `7112e0b2c7013fc9c732a519742cf8d99e6fb8a1` (fourth refresh; first snapshot `ec190fda8823e9ec9499542d294aa897313f6fb5`) |
| `origin/mvp-1.0` head | `1011047c37ef79be389f839d3036adcaf4b77e96` (first snapshot `297684b08811cc3bf8b0793c84dceb3ddefc2a79`; the move is #392 to #426, see section 10; later `bc749843` after #427) |
| Merge base | `9ffd8b0139ac4459cde9bdc013822c9a6e95dac0` (the PL-0002 upstream SHA, the last mvp-1.0 commit synced into mvp-1.1; unchanged by #392) |
| In mvp-1.1, not in mvp-1.0 | 426 commits against mvp-1.0 `1011047c` (314 at the first snapshot; counts include merge commits and the 1.0-side cherry-picks, which have different SHAs, so they are not a fixed fact); 65 first-parent merged PRs (#332 to #420, no #369), one of which (#341) is the PL-0002 sync merge and one (#389) is this document |
| In mvp-1.0, not in mvp-1.1 | 199 commits at `1011047c` (26 at the first snapshot): #342, #343, #345 and the 24 propagation PRs #392 to #426 with their cherry-picks and ledger commits |

Commands: `git fetch origin`; `git log --first-parent origin/mvp-1.0..origin/mvp-1.1`; `git log --first-parent origin/mvp-1.1..origin/mvp-1.0`; `gh pr list --base mvp-1.1 --state merged --limit 100` (65 rows at the fourth refresh).

## 2. What the docs require

- `mvp-1.1` was cut from `mvp-1.0@8a0f01559c547eee370d25b13690f40d916777d7` (PL-0001). The normal direction is downward only: mvp-1.0 into mvp-1.1 by reviewed merge commit on a working branch, one ledger row per sync (`VERSION-DAG.md` 7.1 and 7.2; `PROPAGATION-LEDGER.md` "Sync rule for mvp-1.1").
- `VERSION-DAG.md` 7.4: a fix is made once, on the lowest version that needs it, reviewed and merged there, then flows down by sync. "Never cherry-pick or merge downstream-only or unfinished work into an upstream branch." A cherry-pick uses `git cherry-pick -x`, is recorded in the ledger, and never substitutes for the later sync.
- `VERSIONING-AND-RELEASE.md`: a version branch holds only its own version's work. Working branches for 1.0 are `mvp1/<ticket>/<type>/<summary>` and PRs target `mvp-1.0`.
- 7.5 revalidation after a sync: regression, golden journeys, wrong-commit and wrong-snapshot negatives, exact-head review and CI refresh, ledger update.
- `mvp-1.2` is CANDIDATE and cannot enter development.

Ambiguity (founder question Q1): the docs describe fixes flowing 1.0 to 1.1. They do not say what to do when a 1.0-owned fix or test was authored and merged on mvp-1.1 first (the 16 + 3 items below). The "downstream-only work" ban concerns unfinished or 1.1-owned work; these items are finished, reviewed and 1.0-owned, so a ledger `cherry-pick` row (a version "receives a fix that originated elsewhere") is analogous to the 7.4 exception, followed by the normal 1.0 to 1.1 sync, which should then reconcile cleanly. Recommendation: handle it by analogy with the 7.4 exception (not the same case), re-author on `mvp-1.0` as new reviewed PRs, record `cherry-pick` rows, then sync.

## 3. Classification summary

| Class | Count | PRs |
|---|---|---|
| MVP 1.0 fix or evidence, propagate (all done or open, see section 10) | 26 | 372, 375, 373, 363, 364, 384, 385, 386, 387, 388, 391, 383, 355, 361, 382, 396, 397, 399, 401, 403, 408, 409, 412, 415, 419, 420 |
| MVP 1.0 owned, propagate after a port (does not apply as is) | 3 | 359, 362, 367 |
| Ask the founder | 7 | 371, 344, 357, 380, 376, 390, 393 |
| MVP 1.1 feature or evidence, skip | 22 | 332, 333, 334, 335, 336, 337, 338, 346, 348, 350, 351, 352, 353, 358, 360, 366, 368, 370, 374, 377, 378, 381 |
| MVP 1.2 candidate, never propagate | 4 | 347, 349, 356, 365 (all CIB-69) |
| Sync merge, skip | 1 | 341 |
| This document, skip | 1 | 389 |
| Not 1.0-owned, skip (revisit if the founder assigns it to 1.0) | 1 | 379 (CIB-78) |
| Total | 65 | |

Version of a ticket comes from live Jira `fixVersions` where set (CIB-153 and CIB-109: 1.0; CIB-152, 126, 121, 120, 119: 1.1; CIB-69: "MVP 1.2 (candidate)"; CIB-105, 59, 63: MVP 0.0) and otherwise from the summary tag (`[MVP1]` = 1.0, `[MVP1.1]` = 1.1). CIB-20, 25, 26, 30, 31, 32, 38, 40, 57 and 58 carry `[MVP1]` with empty fixVersions; CIB-78 and CIB-156 carry no tag.

## 4. Per-PR table

Method for "depends on 1.1-only code": each PR's diff (`git cherry-pick -m1`) was applied to a throwaway worktree of `origin/mvp-1.0`; the 13 propagate PRs of the first snapshot (all but 387) were applied together in order, then `pnpm install --frozen-lockfile`, `tsc --noEmit` in `apps/extension` and focused tests were run. Applying 362 and 367 produced tsc errors (`onPutPhase`, `onAction`, `renderMenu` do not exist on mvp-1.0); 359 conflicts; 371 and 380 fail their own tests on mvp-1.0. PRs classed skip for version reasons were not all compiled.

| PR / merge commit | Ticket | Version | Depends on 1.1-only code | Action | Reason |
|---|---|---|---|---|---|
| #332 `08f7bf89` | CIB-120 | 1.1 | no (new docs) | skip | MVP1.1 language workstream (Jira summary [MVP1.1][language]). |
| #333 `d1846e86` | CIB-44 | 1.1 | no | skip | [MVP1.1] adapter regression/canary. |
| #334 `a3d8b1f6` | CIB-152 | 1.1 | yes (target profile, gates) | skip | [MVP1.1] Firefox desktop work; 338, 350 conflict on mvp-1.0 (verified). |
| #335 `789b11ea` | CIB-119 | 1.1 | no (new docs) | skip | MVP1.1 language workstream (Jira summary [MVP1.1][language]). |
| #336 `6f70488e` | CIB-153 | 1.1 docs | yes: edits ADR-0018, analyzer survey, language policy (1.1-only files) | skip | Review follow-ups for 1.1 documents (conflicts verified). |
| #337 `c9488d26` | CIB-152 | 1.1 | yes (Firefox target profile / Worker host) | skip | [MVP1.1] Firefox desktop work; 338, 350 conflict on mvp-1.0 (verified). |
| #338 `fe52559b` | CIB-152 | 1.1 | yes (Firefox target profile / Worker host) | skip | [MVP1.1] Firefox desktop work; 338, 350 conflict on mvp-1.0 (verified). |
| #341 `2bbbf91b` | CIB-153 | sync | n/a | skip | PL-0002 sync merge of mvp-1.0 into mvp-1.1; it flows the wrong way for propagation. |
| #344 `cd44e091` | CIB-59 | MVP 0.0 evidence | no (docs) | ask | Mobile feasibility matrix: research input to the 1.2 candidate entry, not a 1.0 acceptance item. Docs-only; harmless but not 1.0 scope. |
| #346 `a64dbae5` | CIB-42 | 1.1 | yes (346 conflicts in background.ts) | skip | [MVP1.1] cache quota/LRU and recovery. |
| #347 `60e23fee` | CIB-69 | 1.2 candidate | no (docs) | skip | MVP 1.2 is CANDIDATE and cannot enter development; never propagate. |
| #348 `94566d07` | CIB-41 | 1.1 | no | skip | [MVP1.1] real-world compatibility. |
| #349 `6f76484b` | CIB-69 | 1.2 candidate | no (docs) | skip | MVP 1.2 is CANDIDATE and cannot enter development; never propagate. |
| #350 `8e09e7ff` | CIB-152 | 1.1 | yes (Firefox target profile / Worker host) | skip | [MVP1.1] Firefox desktop work; 338, 350 conflict on mvp-1.0 (verified). |
| #351 `dc47d249` | CIB-41 | 1.1 | no | skip | [MVP1.1] real-world compatibility. |
| #352 `0d6c4bab` | CIB-41 | 1.1 | yes (352, 366 conflict; 348/351/381 clean docs/tests) | skip | [MVP1.1] real-world compatibility. |
| #353 `b6cc962f` | CIB-42 | 1.1 | yes (353 conflicts with ADR-0007 edits) | skip | [MVP1.1] cache quota/LRU and recovery. |
| #355 `fb2347b0` | CIB-57 | shared tooling ([MVP1][quality]) | no | propagate | Campaign dispatch (tools/campaign). Trial: 196 python unittest OK. Includes a proposals/ doc for a protected CI change (not applied). |
| #356 `a5508c78` | CIB-69 | 1.2 candidate | yes (356/365 change UI code; 347/349 docs) | skip | MVP 1.2 is CANDIDATE and cannot enter development; never propagate. |
| #357 `59f2ab1e` | CIB-63 | MVP 0.0 evidence | no (docs) | ask | Desktop engine capability probe report; MVP0 evidence. Same question as 344. |
| #358 `0c2d039b` | CIB-157 | 1.1+ research | no | skip | [MVP1.1+] research note. |
| #359 `ee927875` | CIB-40 | 1.0 | soft: conflicts in apps/extension/scripts/check-built.ts (1.1 target-profile/analyzerHostLint lines around it) | propagate (port) | Bundle-isolation gate is 1.0 scope. Whole PR does not apply; the new files (bundleIsolation.ts, test, ADR-0020) are independent, only the 10-line hook in check-built.ts must be re-authored on mvp-1.0. |
| #360 `5338d637` | CIB-126 | 1.1 | no (new docs) | skip | MVP1.1 language workstream (Jira summary [MVP1.1][language]). |
| #361 `7b0a582e` | CIB-57 | shared tooling | no (needs 355) | propagate | Follow-up fix to 355 (Python G1 unavailable, done_check). |
| #362 `1ad5b712` | CIB-30 | 1.0 | yes: shardStore.tabs.test.ts uses ShardStoreOptions.onPutPhase from 353 (CIB-42, 1.1) | propagate (port) | The 9-line shardStore.ts fix (superseded concurrent put reported as stored) is 1.0; the test must be re-authored without onPutPhase. tsc on mvp-1.0 fails if applied as is (verified). |
| #363 `2facf945` | CIB-32 | 1.0 | no | propagate | Forged-message, XSS and render-sink security tests. Trial: clean, passes. |
| #364 `cc74fe5f` | CIB-38 | 1.0 | no | propagate | Raises yielding byte-identity test budget to 60 s (flake fix). Trial: clean, passes. |
| #365 `f09f2e71` | CIB-69 | 1.2 candidate | yes (356/365 change UI code; 347/349 docs) | skip | MVP 1.2 is CANDIDATE and cannot enter development; never propagate. |
| #366 `756b6088` | CIB-41 | 1.1 | yes (352, 366 conflict; 348/351/381 clean docs/tests) | skip | [MVP1.1] real-world compatibility. |
| #367 `00ef4627` | CIB-31 | 1.0 | yes: uses PanelOptions.onAction and Panel.renderMenu from 356 (CIB-69, MVP 1.2 candidate) | propagate (port) | Keyboard/ARIA tests are 1.0 acceptance (CIB-31) but include touch-menu cases. Port only the panel/chip/keyboard cases; do not bring 356/365. tsc on mvp-1.0 fails if applied as is (verified). |
| #368 `38e262c8` | CIB-44 | 1.1 | yes (adapter canary tests on 1.1 files) | skip | [MVP1.1] adapter regression/canary. |
| #370 `2d708737` | CIB-152 | 1.1 | yes (Firefox target profile / Worker host) | skip | [MVP1.1] Firefox desktop work; 338, 350 conflict on mvp-1.0 (verified). |
| #371 `73f6a9cd` | CIB-109 | 1.0 per Jira fixVersion | yes: firefoxLane spawns tools/firefox-e2e/productRun.mjs (CIB-152, 1.1); node --test of browsers.test.mjs fails on mvp-1.0 (scenario ids differ) | ask | Jira says 1.0, content is a Firefox lane that needs the 1.1 Firefox build. Founder to decide whether CIB-109 splits. |
| #372 `b881acfc` | CIB-25 | 1.0 | no | propagate | Release-blocking wrong-commit negative; githubApi.ts guard plus test. Trial on mvp-1.0: applies clean, tsc clean, tests pass. |
| #373 `b647f776` | CIB-26 | 1.0 | no | propagate | Tar/gzip negative fixtures (release-blocking gate input). Trial: clean, passes. |
| #374 `95bb0c8d` | CIB-120 | 1.1 | yes (language registry/1.1 code) | skip | MVP1.1 language workstream (Jira summary [MVP1.1][language]). |
| #375 `5371831b` | CIB-25 | 1.0 | no (needs 372 first) | propagate | Redirect follow-up rows in the same test file; applies after 372. |
| #376 `e7f5fcf2` | CIB-156 | docs | audit is a snapshot of mvp-1.1 at 73f6a9cd | ask | Close-out audit of CIB-75/156/74/76 judged against mvp-1.1 code; not valid evidence for mvp-1.0 head. |
| #377 `0edcb1db` | CIB-43 | 1.1 | no (docs) | skip | [MVP1.1] private repo access ADR. |
| #378 `b99cc3a6` | CIB-121 | 1.1 | yes (language registry/1.1 code) | skip | MVP1.1 language workstream (Jira summary [MVP1.1][language]). |
| #379 `7ccb1ff7` | CIB-78 | no `[MVP1]` tag, empty fixVersion | yes: `tools/chrome-e2e/liveSoftNav.mjs` and its `live-soft-nav` lane are 1.1-only | skip | Coordinator decision 2026-12-09: not 1.0-owned; revisit if the founder assigns CIB-78 to 1.0. |
| #380 `d1646032` | CIB-105 | MVP 0.0 | yes: browserSupportMatrix.test.ts fails on mvp-1.0 (verified); matrix rows describe Firefox/Safari lanes | ask | Machine-readable browser support matrix; describes 1.1 lanes. Keep on 1.1. |
| #381 `39e01d5d` | CIB-41 | 1.1 | no | skip | [MVP1.1] real-world compatibility. |
| #382 `bed16034` | CIB-57 | shared tooling | no (needs 355, 361) | propagate | Registers verification lanes in dispatch. |
| #383 `492a707d` | CIB-58 | 1.0 | no | propagate | Gate B v3 validation results (V1, V3b FAIL per title); docs/evidence only. Measured on a mvp-1.1 head; re-run on mvp-1.0 NOT_RUN. |
| #384 `c97347b4` | CIB-20 | 1.0 | no | propagate | Bench watchdog: abort run-v2 when probe never installs. Trial: clean, passes. |
| #385 `2531c028` | CIB-20 | 1.0 | no (needs 355 first) | propagate | Require Chrome for Testing for v2-reclaim in workloads.json. |
| #386 `ec190fda` | CIB-20 | 1.0 | no | propagate | V2 offscreen reclamation measurement evidence (ADR-0002 gate). Evidence was measured on a mvp-1.1 head: re-run on mvp-1.0 head is NOT_RUN. |
| #387 `5a5bf683` | CIB-20 | 1.0 (`[MVP1]`, empty fixVersions) | no (docs: V2-RESULTS.md, ADR-0002; `git apply --check` on mvp-1.0 passes) | propagate | Protocol clarification of the V2 control (founder ruling 2026-12-09). Apply after 386. |
| #390 `8b108b2f` | CIB-58 | 1.0 (`[MVP1]`, empty fixVersions) | no (new docs and a scorer script; not trial-run) | ask | Gate B v4 statistical amendment design marked DRAFT. Unfinished design: do not propagate until accepted; 1.0 owns the gate, so the decision is the founder's. |
| #393 `9ca606f5` | CIB-58 | 1.0 (`[MVP1]`, empty fixVersions) | no (evidence, proposals workload, scorer script; not trial-run) | ask | Timing pilot and evidence for the same v4 draft; follows #390. |
| #388 `b219c271` | CIB-20 | 1.0 (`[MVP1]`, empty fixVersions) | no (new doc V2-REMAINING-PLAN.md; `git apply --check` on mvp-1.0 passes) | propagate | V2 remaining-work plan for the 1.0 gate. Docs only. |
| #391 `2d22c6bf` | CIB-20 | 1.0 (`[MVP1]`, empty fixVersions) | yes, on propagate PRs: edits tools/campaign/workloads.json and CAMPAIGN-DISPATCH.md (from 355) and tools/bench (from 384); `git apply --check` on mvp-1.0 fails until the 355 chain is in | propagate (after 355, 361, 382, 385, 384) | control_keepalive mode and matched-control analysis for the V2 gate. Not trial-run on a mvp-1.0 head. |
| #396 `c47abbab` | CIB-20 | 1.0 (`[MVP1][validate]`) | no (needs #391 comparison module, present) | propagate | Matched-control comparison CLI and evidence. Ported as #413; evidence labelled "measured on an mvp-1.1 head". |
| #397 `8b5268cc` | CIB-20 | 1.0 | no | propagate | Resumable chunked V2 runner. Ported as #411. |
| #399 `e2124bb9` | CIB-20 | 1.0 | no (docs) | propagate | Headed-run design note. Ported as #421. |
| #401 `48aefa35` | CIB-20 | 1.0 | no (phases exist in run.mjs/pyPhase.mjs on 1.0) | propagate | Analyzer network isolation verdict. Ported with #408 as #418. |
| #403 `9a13e9b2` | CIB-20 | 1.0 | no (SW messages `index`, `indexStatus` and the extension build exist on 1.0; applies on #402, #410) | propagate | Single-session product-path 100-navigation runner. Ported as #426; the runner itself NOT run. |
| #408 `40dceabc` | CIB-20 | 1.0 | no | propagate | Analyzer isolation nits (browser UI rows). Ported with #401 as #418. |
| #409 `a1d53145` | CIB-20 | 1.0 | no (docs) | propagate | Second-tab dedupe inventory. Ported as #423. |
| #412 `9defd396` | CIB-20 | 1.0 | no (test wiring only) | propagate | `--no-proxy-server` for resolver-mapped harnesses. Ported with #420 as #424. |
| #415 `7d102612` | CIB-20 | 1.0 | no | propagate | Second-tab same-snapshot scenario. Ported as #425. |
| #419 `7112e0b2` | CIB-20 | 1.0 | yes: needs `session-growth.ts` from #403 | propagate | Growth disclosure pin test. Ported as #427 (merged, `bc749843`). |
| #420 `657339ca` | CIB-20 | 1.0 | yes: needs #412 | propagate | Array-aware no-proxy pin. Ported with #412 as #424. |
| #389 `f6ec1297` | CIB-156 | docs | n/a | skip | This audit document (mvp-1.1 only). |

## 5. Trial result (throwaway worktree, not pushed)

Base `origin/mvp-1.0` `297684b0`; PRs 372, 375, 373, 363, 364, 384, 355, 361, 382, 385, 383, 386, 379 applied in that order.

| Check | Result |
|---|---|
| `tsc --noEmit` (apps/extension) | PASS, exit 0, no output |
| vitest: wrongCommitRedirect, extractNegatives, panelHostXss, renderSinks, securityForgedSw, projects, tierA, yielding | PASS, 8 files, 290 tests |
| `tools/bench` startup-watchdog test | PASS, 5 tests |
| `python3 -m unittest discover -s tools/campaign` | PASS, 196 tests |
| biome lint, full vitest suite, build, pre-commit, hosted CI on a propagated head | NOT_RUN |
| Same set plus 362 and 367 as is | FAIL: tsc errors (`onPutPhase`, `onAction`, `renderMenu`) |

## 6. What MVP 1.0 acceptance still lacks

- No MVP 1.0 version-acceptance ticket exists: the version-acceptance tickets are CIB-45 (1.1), CIB-49, CIB-51 and CIB-54 (Jira read 2026-12-09). The DAG already records 1.0 acceptance as NOT_VERIFIED (founder question Q2).
- The release-blocking wrong-commit and wrong-snapshot negatives (CIB-25 #372 and #375, CIB-26 #373) and the forged-message security tests (CIB-32 #363) exist only on mvp-1.1. They are the main propagation value.
- Golden User Journey (CIB-101, To Do): mvp-1.0 `GOLDEN-JOURNEYS.md` has G1 TypeScript and Python lanes (CIB-102 Done; CIB-103 To Do; the Jira CIB-103 is the broader CI wiring, Python and G3 task, while its Python-journey slice #343 is already on mvp-1.0). Declared gaps remain: G2 idle-view scenarios, `GJ-PY-USAGES-001`, `GJ-PY-JOURNEY-001` and G3 `GJ-DEV-JOURNEY-001` are NOT_RUN placeholders. Wiring the runner into CI needs a protected workflow change by the owner. Regression protection is therefore partial (G1 only) and not a CI gate.
- CI evidence: `ci.yml` runs only on pull_request and push to main, so there is no push CI on `mvp-1.0` (PL-0001 caveat). Each propagated PR carries its own PR-head CI; the final `mvp-1.0` head has none unless a PR-head run covers it.
- Open measured failures recorded elsewhere: CIB-19 cold-click 146 ms against 100 ms (DAG section 3) and Gate B v3 V1 and V3b FAIL (title of #383). Propagating the evidence does not fix them.
- The evidence copied by #386 (#414), #396 (#413), #383 (#422) was measured on mvp-1.1 heads or is head-independent simulation output, and is labelled as such in each README. It counts for MVP 1.0 only after a re-measure on a mvp-1.0 head (founder Q5, adopted); the Gate B v3 results are a recorded FAIL, not acceptance evidence.

## 7. Ordered propagation plan

Status (fifth refresh): steps 1 to 5 are DONE and the downward sync is DONE: PL-0027 (#430) merged as the true merge commit `778d354d3977b71affe26e7a833a149cdf6a757f` (parents `fce6998b`, `42017cae`). mvp-1.1 now contains all mvp-1.0 content; mvp-1.0 differs from mvp-1.1 only by mvp-1.1-only work, so there is nothing to sync from mvp-1.0 until the next mvp-1.0 change. #379 is skipped by decision. Details in section 10.

Each step is a separate reviewed PR into `mvp-1.0` from `mvp1/<ticket>/<type>/<summary>`, built with `git cherry-pick -x` of the source PR's own commits (not the merge commit), one `cherry-pick` ledger row each, exact-head review and CI per PR.

1. 372 then 375 (CIB-25) and 373 (CIB-26): release-blocking negatives.
2. 363 (CIB-32) and 364 (CIB-38).
3. Ports: 362 (shardStore fix and a test without `onPutPhase`), 359 (new files plus a hand-applied check-built hook), 367 (panel, chip and keyboard cases only, no `renderMenu`).
4. 384 (CIB-20), then 355, 361, 382, 385 (CIB-57 tooling, in this order), then 391 (CIB-20, needs them).
5. Evidence last, as docs-only PRs labelled "measured on mvp-1.1 head": 383, 386, then 387, 388 (CIB-20 protocol clarification, docs-only, applies cleanly on mvp-1.0 by `git apply --check`), 379; then re-run the affected measurements on the mvp-1.0 head.
6. After steps 1 to 5 merge: PL-0003 sync of the then-current `origin/mvp-1.0` (which also brings #342, #343, #345) into mvp-1.1 via a `mvp1.1/CIB-153/sync/...` working branch. The cherry-picked content is patch-identical and should merge without conflict (to be confirmed by the 7.3 trial merge).
7. Revalidate on the final mvp-1.0 head (7.5): full regression, golden journeys G1, negatives, exact-head review and CI refresh.

## 8. Founder questions (with recommendation)

Status 2026-12-09: founder direction answers Q1 yes; Q2 to Q5 are adopted as the working plan (Jira handled by the coordinator); Q6 stays an owner action (protected CI).

- Q1 (founder direction 2026-12-09: yes, adopted). May 1.0-owned fixes and tests merged first on mvp-1.1 be back-ported to mvp-1.0 by `cherry-pick -x` (ledger kind `cherry-pick`) and reconciled by the next 1.0 to 1.1 sync? Recommendation: yes, restricted to the items above.
- Q2. Is there an MVP 1.0 version-acceptance ticket and checklist (an equivalent of CIB-45)? Without it "mandatory acceptance" cannot be compared with evidence. Recommendation: create one listing the CIB-25, 26, 32, 30, 31, 40, 20 and 58 gates and the golden journeys.
- Q3. CIB-109 (Jira fixVersion 1.0) delivered a Firefox lane (#371) that needs 1.1 Firefox code. Recommendation: split it; keep only a browser-neutral seam for 1.0 if wanted and move the Firefox lane to CIB-152 (1.1).
- Q4. Should MVP0 research docs (#344 CIB-59, #357 CIB-63) and the browser matrix (#380 CIB-105) live on 1.0? Recommendation: no; they are not 1.0 acceptance evidence. Keep them on 1.1.
- Q5. Should the 1.0 evidence (#383, #386, #379) be re-measured on a mvp-1.0 head before it counts as 1.0 acceptance evidence? Recommendation: yes; copy for traceability, count only re-measured runs.
- Q6. The golden-journey runner CI wiring (CIB-103) and a push or `mvp-*` CI trigger are owner-run protected workflow edits. Recommendation: approve them; otherwise 1.0 has no CI on its exact head.

## 9. Not done

This audit PR opens nothing against `mvp-1.0`; the propagation PRs (starting with #392) are separate. No Jira write. The trial worktree was removed. Hosted CI of this document PR is reported in the PR.

## 10. Outcome at the fourth refresh (mvp-1.0 `bc749843`, mvp-1.1 `7112e0b2`)

### 10.1 Propagated, one PR each into mvp-1.0 (ledger rows in `PROPAGATION-LEDGER.md` on mvp-1.0)

| Ledger | PR (mvp-1.0) | Destination commit | Sources (mvp-1.1 PRs) | Ticket |
|---|---|---|---|---|
| PL-0003 | #392 | `fef4d082` | #372, #375, #373 | CIB-25, CIB-26 |
| PL-0004 | #394 | `d9ef5931` | #363, #364 | CIB-32, CIB-38 |
| PL-0005 | #395 | `de420e63` | #362 plus the `onPutPhase` seam commit of #353 | CIB-30 |
| PL-0006 | #398 | `1fba9c76` | #359 (adapted) | CIB-40 |
| PL-0007 | #400 | `2ee690b4` | #367 (a11y cases without the CIB-69 touch menu) | CIB-31 |
| PL-0008 | #402 | `27012abf` | #384 | CIB-20 |
| PL-0009 | #404 | `72d96ace` | #355 (1.1-only registry entries dropped) | CIB-57 |
| PL-0010 | #405 | `6a892484` | #361 (Python G1 kept runnable) | CIB-57 |
| PL-0011 | #406 | `926741c3` | #382 (only the `v2-reclaim-*` lanes) | CIB-57 |
| PL-0012 | #407 | `95146e8e` | #385 | CIB-20 |
| PL-0013 | #410 | `74c84241` | #391 | CIB-20 |
| PL-0014 | #411 | `96721de1` | #397 | CIB-20 |
| PL-0015 | #413 | `ae9eddc9` | #396 | CIB-20 |
| PL-0016 | #414 | `32afec2f` | #386 | CIB-20 |
| PL-0017 | #416 | `fda1e2a5` | #388 | CIB-20 |
| PL-0018 | #417 | `58a56526` | #387 | CIB-20, CIB-16 |
| PL-0019 | #418 | `bba7c8b4` | #401, #408 | CIB-20 |
| PL-0020 | #421 | `e596e134` | #399 | CIB-20 |
| PL-0021 | #422 | `55aad5c3` | #383 | CIB-58 |
| PL-0022 | #423 | `2877fcc7` | #409 | CIB-20 |
| PL-0023 | #424 | `02f68a2b` | #412, #420 | CIB-20 |
| PL-0024 | #425 | `653e22f0` | #415 | CIB-20 |
| PL-0025 | #426 | `1011047c` | #403 | CIB-20 |
| PL-0026 | #427 | `bc749843` | #419 | CIB-20 |

Each row records the adaptation, if any, in its provenance field.

### 10.2 Not propagated, with reasons

- #379 (CIB-78): not 1.0-owned (no `[MVP1]` tag, empty fixVersion, `liveSoftNav.mjs` and its lane are 1.1-only). Revisit if the founder assigns CIB-78 to 1.0.
- #390, #393 (CIB-58 Gate B v4 design draft and timing pilot): unfinished, unaccepted design; hold (ask).
- #371, #380 (CIB-109, CIB-105): Firefox lane and browser matrix depend on 1.1 Firefox code (ask).
- #344, #357, #376 (MVP0 research and a 1.1 snapshot audit): not 1.0 acceptance evidence (ask).
- CIB-69 (#347, #349, #356, #365): MVP 1.2 candidate, never propagated. The #367 port carries only the cases that do not use `renderMenu` or `onAction`.
- All CIB-41/42/43/44/119/120/121/126/152/153/157 PRs: MVP 1.1 scope.

### 10.3 What mvp-1.0 now has for a V2 re-measure

mvp-1.0 now holds every piece the coordinator needs to re-measure V2 on a 1.0 build: the six modes of `run-v2` (including `control_keepalive` and the 60 s startup watchdog), the matched-control comparison and its CLI, the resumable chunked 100-cycle runner, the single-session product-path 100-navigation runner (the product SW messages `index` and `indexStatus` exist on 1.0), the analyzer network isolation verdict in the hosted run, the second-tab same-snapshot scenario, and the protocol clarification (ADR-0002 amendment). The re-measure lanes `v2-mvp10-*` run on a mvp-1.0 build at `bba7c8b4` and the 100-navigation product-path run is queued (coordinator report). **No V2 criterion is PASS on mvp-1.0 yet**: every V2 result copied from mvp-1.1 is labelled as measured on a mvp-1.1 head, none of the runners has been executed on 1.0 by this work (NOT_RUN), and the keepalive reading under the literal 10 MB rule remains FAIL 0/10.

### 10.4 Open MVP 1.0 acceptance gaps (unchanged by propagation)

- No MVP 1.0 version-acceptance Jira ticket exists (Q2 adopted; the coordinator creates it). Until it exists, "mandatory acceptance" cannot be compared with evidence.
- Golden journeys: G1 TypeScript and Python only, no CI gate; wiring the runner into CI is an owner-run protected workflow change (CIB-103, Q6).
- No push CI on `mvp-1.0`; each propagated PR has PR-head CI only. The new `analyzer-network-isolation` assertion (#418) and the no-proxy launch hardening (#424) are exercised by the hosted real-chrome job on their own PR heads.
- Measured failures still open: CIB-19 cold-click 146 ms against 100 ms; Gate B v3 V1 and V3(b) FAIL; V2 keepalive FAIL under the literal reading.

### 10.5 The downward sync (mvp-1.0 into mvp-1.1): done as PL-0027 (#430, `778d354d`)

Executed on the founder's standing order as PL-0027 (#430). The plan below is kept as the record of the rule; the result is in the ledger row and in 10.6.

1. Take the exact upstream SHA `U` = the mvp-1.0 head at that moment (record `mvp-1.0@<sha>`; at this refresh `bc749843`, after #427).
2. Working branch `mvp1.1/CIB-153/sync/mvp10_into_mvp11_<date>` from the then mvp-1.1 head; `git merge --no-ff U`; PR into mvp-1.1; the divergence report of section 7.3 in the PR body.
3. A throwaway trial merge of `origin/mvp-1.0` (`bc749843`) into mvp-1.1 (`7112e0b2`) reports **11** conflicting files (`session-growth.test.ts` no longer conflicts after #427). The conflicts are the recorded adaptations of the propagation PRs. Most resolve to the mvp-1.1 side because 1.1 is the superset; **one does not** (below). The ledger is a union.

| File | Why it conflicts | Resolution |
|---|---|---|
| `tools/campaign/workloads.json` | 1.0 dropped the 1.1-only entries; 1.0 keeps `golden-python-g1` runnable | mvp-1.1 side **except** the `golden-python-g1` entry (see exception) |
| `tools/campaign/test_dispatch.py` | same | mvp-1.1 side **except** the `golden-python-g1` spots (see exception) |
| `docs/engineering/CAMPAIGN-DISPATCH.md` | same | mvp-1.1 side **except** the `golden-python-g1` row (see exception) |
| `tools/chrome-e2e/harness.test.mjs` | 1.0 lacks the CIB-44 `adapterCanary` import | mvp-1.1 side |
| `apps/extension/scripts/check-built.ts` | 1.0 lacks the analyzer-host and target-profile lines | mvp-1.1 side |
| `apps/extension/scripts/bundleIsolation.ts` | `firefox-e2e` dropped from `TOOLING_NAMES` on 1.0 | mvp-1.1 side |
| `apps/extension/src/lazy/a11yKeyboard.test.ts` | 1.0 lacks the touch menu cases | mvp-1.1 side |
| three evidence READMEs (`CIB-20/v2-reclaim-2026-12-09`, `CIB-20/v2-matched-control-2026-12-09`, `CIB-58/gateb-v3-validation-2026-12-09`) | the "mvp-1.0 copy" label paragraph | mvp-1.1 side (drop the label) |
| `docs/engineering/PROPAGATION-LEDGER.md` | PL-0002 only on mvp-1.1, PL-0003 onwards only on mvp-1.0 | union of rows, then the PL-0027 sync row |

**Exception (`golden-python-g1`).** On mvp-1.1 the registry marks `golden-python-g1` with `unavailable_reason` ("Python journey not ready ... NOT_RUN placeholder"), has a placeholder test and a doc row saying UNAVAILABLE, because mvp-1.1 lacks the Python G1 journey (#343, commit `1f183c69`). This sync brings #343 into mvp-1.1, so after the sync the journey exists and the 1.1 side would leave it marked unavailable although runnable. For the three campaign files take the **1.0 adaptation** at those spots: the `golden-python-g1` entry without `unavailable_reason` (the 1.0 block), the doc row kept as on 1.0, `golden-python-g1` in the expected registered list of `test_eligible_workloads_are_registered_and_a_second_sync_is_a_no_op`, and the placeholder test narrowed to the lanes that are still placeholders on 1.1 (`mobile-g3`, `--layer g3`). The ledger row PL-0010 on mvp-1.0 says "take the mvp-1.1 side" for these spots; that sentence needs this exception at sync time. The `CHROME_BIN is unset` assertion that 1.0 added to `test_dispatch.py` (PL-0009) is not needed on the 1.1 side, which keeps its own Firefox and G3 assertions.

**Verified by a trial (throwaway worktree, not pushed).** `origin/mvp-1.0` (`bc749843`) merged into `origin/mvp-1.1` (`7112e0b2`), the 11 conflicts resolved by the rule above and the ledger by union:

| Check on the merged result | Result |
|---|---|
| `python3 -m unittest discover -s tools/campaign` | PASS, 196 tests, rc 0 (with the exception applied; **without** it 2 tests failed: the registered-list test and the placeholder test) |
| registry `validate_registry(workloads.json)` | no errors, no warnings |
| `pnpm lint` | PASS |
| `apps/extension` `tsc --noEmit` | PASS |
| a11y, bundle isolation and store vitest files | PASS (15 files, 265 tests, 1 skipped) |
| `tools/bench` typecheck and vitest | PASS (19 files, 192 tests) |
| `node --test tools/chrome-e2e/harness.test.mjs` | PASS (192 tests) |
| full `apps/extension` vitest, golden journeys, hosted CI | NOT_RUN on the trial |

4. After the real merge: revalidation list 7.5 on the merged head (full suite, golden journeys, wrong-commit negatives, exact-head review and CI), then the ledger row with the exact upstream SHA and merge commit.

### 10.6 Result of the sync

- #430 merged as a true merge commit `778d354d3977b71affe26e7a833a149cdf6a757f` (parents `fce6998b` mvp-1.1 and `42017cae`, the sync branch head containing the merge of mvp-1.0 `5b8670f8`). 11 textual conflicts were resolved by the rule above.
- One semantic fix was needed that the textual merge did not show: the hosted golden unit test `browsers.test.mjs` failed on the bare merge commit because the Python G1 scenarios arriving with #343 had no Firefox declaration. Twelve `GJ-PY-*` ids exist; `GJ-PY-JOURNEY-001` already had a declaration, so eleven new Firefox gap declarations were added in `tools/chrome-e2e/golden/browsers.mjs`. (An earlier wording said "eleven GJ-PY scenarios"; the count of ids is twelve.)
- Lesson for the next sync: run `node --test tools/chrome-e2e/golden/*.test.mjs` on the merged tree before pushing, not only `harness.test.mjs`.
