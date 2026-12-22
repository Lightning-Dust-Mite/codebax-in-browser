# MVP 1.1 acceptance ledger (DRAFT, CIB-45)

Status: DRAFT written 2026-12-18 against `origin/mvp-1.1` at `3cab3ffb3131e6a62647b93123922e5f6aebd4e2` (merge of #755). Documentation only. **READY_FOR_RELEASE = false.** This ledger is not ratified, makes no release claim and authorizes no tag, release, publication or deployment. Release approval is a separate founder decision.

## How to read this ledger

- Criteria are derived, not invented. They come from (a) acceptance wording recorded in repository documents for the ticket (cited per row), and (b) the ticket's recorded state in the coordinator's `DISPATCH-QUEUE.json` (read-only, snapshot of 2026-12-11/12-17). The Jira acceptance text of CIB-45 and of most 1.1 tickets is not in the repository. Where a ticket's acceptance text is not available, the ledger says **NOT_VERIFIED against live Jira** and does not guess it. The original draft (2026-12-18) did not read live Jira; on 2026-12-22 the acceptance text of CIB-41, 42, 43, 53, 152, 122, 123 and 124 was read (see the header bullets and section 5). CIB-45's own text and the other rows' Jira text were not read.
- Allowed states, never collapsed: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED, BLOCKED. Where a source document says PARTIAL, this ledger splits the criterion into one row per sub-criterion.
- PASS means an executed run or test result is cited, at the named layer (static check, unit, harness, fixture real browser, live). A PASS is never a product-level, support or release claim. Rows whose only evidence is "tests merged" are NOT_VERIFIED: those tests were not executed for this ledger. One labelled exception: **PASS (document layer / by reading)** means a deliverable document exists, or a source was read, and the cited source README uses the same wording; it is not an executed run and is never a product-level claim.
- "Hosted PR checks" means `gh pr checks N` as reported on 2026-12-18; every cited PR was verified with `gh pr view N --json baseRefName,mergedAt` (base `mvp-1.1`, merged) except where the row says otherwise. Checks are PR-head runs, not required-CI on the `mvp-1.1` head, and the exact head sha of each run was not pinned.
- Every DEFERRED, NOT_RUN and BLOCKED row has an owner and a trigger. Owner letters (A, B, C, F, I, M) are those that `founder-test/FOUNDER-PACKET-2026-12-12b.md` sections 2f and 2h assign to the ticket. Where the packet assigns none, the row says `owner: PROPOSED <role>`; a proposal is not an assignment. Packet letters used: A Python engine (C4), B Gate B v3/v4, C protected-edit authorisation, F ADR-0021 Option A, I ADR-0018 F1-F5, M CIB-41 held-back partition.
- Queue snapshot dates are 2026-12-11 and 2026-12-17; ticket status may have moved since.
- Live Jira read, 2026-12-22 (Intel CIB host, read-only): `project = CIB AND statusCategory != Done` paginated to `isLast` = 139 distinct non-Done keys (100 + 39). The Jira Fix versions field EXISTS on CIB issues but is only partly populated (correction of an earlier "field absent" statement, which came from a default-field read that omitted `fixVersions`): an explicit `fields=[fixVersions]` read of `project = CIB AND statusCategory != Done AND fixVersion is not EMPTY` returned 43 keys (e.g. CIB-53 and CIB-152 = MVP 1.1 id 10361; CIB-122, 123, 124 = MVP 2.0 id 10362; versions 0.0=10359, 1.0=10360, 1.1=10361, 2.0=10362, 2.1=10363, 3.0=10364, 1.2 candidate=10365), and the other 96 non-Done keys (including CIB-14, 30, 38, 41, 42, 43, 45, 57) have an empty `fixVersions` (CIB-18 is the open admin task to populate them; no issue version was changed). For those 96 the version is read from the summary prefix, label and description. The acceptance text of CIB-41, 42, 43, 53, 152, 122, 123 and 124 was read from Jira that day and is summarised in the rows 41-7, 42-8, 43-5, 53-3 and 122-1 to 124-1.
- Executed on mvp-1.1 head `048df344` (2026-12-22, `apps/extension`, `npx wxt prepare` then `npx vitest run`): the whole suite passed, 217 files passed and 1 skipped, 6792 tests passed, 5 skipped, 6 todo; the focused run `vitest run src/store src/analyzer/swAnalysis.recovery.test.ts` passed 18 files, 298 tests; `node --test tools/chrome-e2e/recoveryKill.test.mjs` passed 20 of 20 (includes the #783 signal-cleanup tests). `node --test tools/tooling-checks/*.test.mjs` passed 38 of 41 in this clone and failed the 3 seeded `tsc` tests ("clean control must pass") because `tools/bench`, `tools/pyright-browser` and `tools/scorer` have no installed dependencies in this clone (an offline `pnpm install` is refused by the supply-chain metadata check); that is an environment gap, not a product finding, and those 3 tests stay NOT_VERIFIED here (the hosted lane installs them). Unit layer only.

## Summary

| Area | State |
|---|---|
| CIB-41 compatibility | pinned list PASS (document layer); accuracy, performance, browser part NOT_RUN; Python DEFERRED |
| CIB-42 recovery and quota | unit-level put-phase, SW-boundary and quota/LRU tests PASS (executed 2026-12-22 on `048df344`); real-browser kill, SW/offscreen runs, cancel 250 ms and the 30 s / 100-cycle release check NOT_RUN |
| CIB-43 private repositories | decision BLOCKED on owner F; in-product label NOT_RUN |
| CIB-44 adapter regression and canary | first live canary run PASS (n = 1), browser soft-nav NOT_VERIFIED; workflow wiring BLOCKED on owner C |
| CIB-152 / CIB-53 Firefox | Firefox 161.0.1 headless recovery PASS (n = 3), idle unload NOT_VERIFIED, hold below about 10 s FAIL; full support NOT_VERIFIED; CIB-53 BLOCKED on CIB-152; CIB-110 gates on Firefox NOT_RUN (row 53-4) |
| CIB-119, 120, 121 language foundations | deliverables PASS by reading; experiments DEFERRED; ADR-0018 acceptance DEFERRED (owner I) |
| CIB-122, 123, 124 | MVP2.0 confirmed from live Jira (Fix version MVP 2.0 id 10362 read explicitly, plus summary prefix and label `mvp2-0`); not 1.1 scope; acceptance not started (BLOCKED on CIB-120) |
| CIB-125 | BLOCKED (owner B) |
| CIB-126 | seed matrix delivered; live per-language lanes NOT_RUN |
| 1.0 gates re-run on a 1.1 head (section 3) | NOT_RUN |
| Technical acceptance for MVP 1.1 | NOT_VERIFIED |
| READY_FOR_RELEASE | false |

## 1. Scope note

The request for this ledger names CIB-41, 42, 43, 44, 53, 119 to 126 and 152. The queue records CIB-122, 123 and 124 as version 2.0 (`[MVP2.0]` titles, waiting on CIB-120; CIB-122 also on CIB-48). They are listed in section 2.9 so they are not silently dropped; live Jira (2026-12-22) labels them `mvp2-0` with an `[MVP2.0]` title, so they do not count toward 1.1. `VERSION-DAG.md` names CIB-45 as the 1.1 acceptance task and says it "re-runs every MVP1.0 gate on the 1.1 candidate", so 1.1 acceptance cannot pass before 1.0 acceptance evidence exists.

## 2. Ledger

Columns: id, criterion, state, evidence, what is missing, owner and trigger (required for every DEFERRED, NOT_RUN and BLOCKED row).

### 2.1 CIB-41 real-world compatibility (queue: BLOCKED_BY_DECISION)

Acceptance numbers below are the ones the repository documents cite (`CIB-41-COMPAT-CORPUS.md`, `CIB-41-COMPAT-RULE.md`). The full Jira acceptance (1) to (6) was read from live Jira on 2026-12-22 and is mapped in row 41-7.

| Id | Criterion | State | Evidence | Missing | Owner and trigger |
|---|---|---|---|---|---|
| 41-1 | Pinned list of at least 10 real repositories beyond the MVP1 corpus, selected by a written rule before measurement (acc. 1) | PASS (document layer / by reading) | `docs/engineering/CIB-41-COMPAT-CORPUS.md`, `cib41-compat-corpus.json` (#381); `CIB-41-COMPAT-RULE.md`, `cib41-compat-metadata.json` (#446): 12 pinned SHAs resolve 12 of 12 at 2026-12-09 | Nothing for acc. 1; the list is development-exposed and is no Gate B evidence | none |
| 41-2 | Accuracy gates on the compat corpus: definition precision at least 99%, reference precision at least 99%, reference recall at least 95% (acc. 2) | NOT_RUN | `CIB-41-COMPAT-CORPUS.md` section 5 ("NOT_RUN (needs the engine run and labels)"); `CIB-41-COMPAT-RULE.md` section 2 item 4 (held-back partition draw NOT_RUN) | Held-back partition rule, frozen labels and protocol, a run | owner: M (packet 2h, blocks only acc. 2 work). Trigger: owner decides whether a partition is wanted, then population, size, seed and tie-break. Frozen protocol and labels: queue says founder-level, no letter in the packet, so owner: PROPOSED statistician |
| 41-3 | Performance on the compat corpus (acc. 4) | NOT_RUN | `CIB-41-COMPAT-CORPUS.md` line 4 | A runner and a run | owner: PROPOSED engineering lead. Trigger: 41-2 runner exists |
| 41-4 | Browser part of acc. 6 | NOT_RUN | `CIB-41-COMPAT-CORPUS.md` line 4 | A real-browser run | owner: PROPOSED engineering lead. Trigger: 41-2 runner exists and heavy admission |
| 41-5 | Python src layouts, namespace packages and `.pyi` stubs covered | DEFERRED | `CIB-41-COMPAT-RULE.md` section 3 ("DEFERRED, not done here"); queue: "Python not covered" | Separate frozen sample and the same hash rule | owner: PROPOSED engineering lead. Trigger: Python engine decision (packet 2f A) and a frozen Python research sample |
| 41-6 | tsc differential and import-resolution oracles for relative tsconfig, `configDir`, project references | NOT_VERIFIED | Merged with tests: #348, #352, #366, #351 (support envelope `TS-PROJECT-SHAPE-SUPPORT.md`); hosted PR checks pass. `TS-PROJECT-SHAPE-SUPPORT.md` row G6 reads PARTIAL | Executed run on a 1.1 head; the unsupported shapes and gaps in the envelope | none (engineering follow-up) |
| 41-7 | Acceptance 3, 5, 6 (live Jira read 2026-12-22: (3) per-repo support envelope documented, unsupported shapes surfaced and never silently wrong; (5) maintainability: typed, tested, no new untyped tooling; (6) independent review and real-browser verification) | NOT_VERIFIED | (3) maps to `TS-PROJECT-SHAPE-SUPPORT.md` (document layer, row G6 PARTIAL) and row 41-6; (5) the extension unit suite passed on `048df344` (6792 tests) but no check for "no new untyped tooling" is named, so only the test half is evidenced; (6) the browser half is row 41-4 (NOT_RUN); independent reviews exist per PR but were not audited for this ledger | An executed envelope check, a named untyped-tooling check, the real-browser run | none |

### 2.2 CIB-42 interrupted-work recovery and cache quota/LRU (queue: BLOCKED_BY_DECISION; 2026-12-17 audit: approval label stale, kill-harness worker dispatched)

Acceptance numbers are those cited in `docs/engineering/proposals/CIB-42-real-browser-kill-harness.md`: acc. 1 names SW terminate, offscreen close, browser kill and quota exceeded; acc. 4 cancel acknowledgement within 250 ms; acc. 5 real-browser verification.

| Id | Criterion | State | Evidence | Missing | Owner and trigger |
|---|---|---|---|---|---|
| 42-1 | Kill at every put phase leaves no partial snapshot served as complete (unit, fake IndexedDB) | PASS (unit layer) | #353 (`shardStore.killPhases.test.ts`); executed 2026-12-22 on `048df344`: `vitest run src/store src/analyzer/swAnalysis.recovery.test.ts`, 18 files, 298 tests passed | The real-browser layer (42-5) | none |
| 42-2 | Kill and cancel of the SW analysis path at every boundary (unit) | PASS (unit layer) | #498 (`swAnalysis.recovery.test.ts`); executed 2026-12-22 on `048df344`, same run as 42-1 | The real-browser layer (42-5, 42-7) | none |
| 42-3 | Quota-retry LRU order and in-use protection (unit) | PASS (unit layer) | #521 (`src/store`); executed 2026-12-22 on `048df344`, same run as 42-1 | The real-browser layer (42-6) | none |
| 42-4 | User-configurable cache limit with visible usage (acc. 2, live Jira read 2026-12-22: "quota/LRU limits user-configurable with visible usage") | NOT_VERIFIED | #346; `budgetSetting.test.ts` and `configuredStore.test.ts` passed on `048df344` (they are in the 298-test run), but no test is mapped to "visible usage" in the options UI | A test or real-browser check of the visible usage | none |
| 42-5 | Real-browser service-worker terminate and offscreen close at every boundary (acc. 1, 5) | NOT_RUN | Store-level harness `tools/chrome-e2e/recoveryKillRun.mjs`, `recoveryKillLib.mjs`, `recoveryKill.test.mjs` is on origin/mvp-1.1 (commit `ffb1100c`; the harness header reports SW terminate, offscreen close and analyzer boundaries NOT_RUN); no run of it is cited here; design in `CIB-42-real-browser-kill-harness.md` | SW terminate and offscreen close need a built extension; the store-level browser-kill harness has no recorded run | owner: PROPOSED engineering lead. Trigger: heavy admission (`memory-admission.py check --weight heavy`) plus a built extension for the SW and offscreen kills, and a heavy-lane run of the store-level harness. The queue's stale test-only-hook approval label is covered by the 2026-12-12 routine-engineering authorisation |
| 42-6 | Real-Chromium quota exceeded and eviction | NOT_VERIFIED | Harness merged #487 (ticket CIB-30); its run is recorded against the 1.0 ledger (CIB-30 row), not re-run on a 1.1 head here | A re-run on a 1.1 head (section 3) | none |
| 42-7 | Cancel acknowledgement within 250 ms at each boundary in a real browser (acc. 4) | NOT_RUN | Unit level only (#498); the proposal requires a real-browser check | Run with 42-5 | owner: PROPOSED engineering lead. Trigger: as 42-5 (built extension and heavy admission; the 250 ms check needs the analyzer boundaries) |
| 42-8 | Acceptance text (live Jira read 2026-12-22): (1) kill-at-every-phase, no corrupt or partial index served; (2) configurable limits with visible usage; (3) resource release <= 30 s and no monotonic memory growth over 100 navigation cycles, re-using the CIB-20 harness; (4) cancel ack <= 250 ms; (5) typed, tested, independently reviewed, real-browser verified | PASS (document layer / by reading) | Mapping: (1) rows 42-1, 42-2, 42-3, 42-5, 42-6; (2) row 42-4; (3) NEW row 42-9 (no row existed: a verified gap); (4) row 42-7; (5) row 42-5 and review per PR. The leaked temp bundle on signal recorded against the kill harness is fixed in #783 (unit-tested; no browser run) | Rows 42-4, 42-5, 42-6, 42-7, 42-9 still open | none |
| 42-9 | Resource release <= 30 s after completion or cancel and no monotonic memory growth over 100 navigation cycles (acc. 3, re-uses the CIB-20 harness; overlaps the section 3 row "V2 resource reclamation", which is the same harness at 1.0 gate level) | NOT_RUN (1.1 completion and cancel at the 1.1 acceptance head); LOCAL_EQUIVALENT_PASS for the offline analysis layer | Existing data, kept apart. (a) mvp-1.1 product-path builds, completion path only, n=2 to 3 per arm: 100/100 offscreen documents released within 30 s on the 1.1 builds (`current-build-arms-2026-12-10.md`; one older-build run had one navigation at 149.9 s), growth printed FAIL or PASS under unratified parameters (+0.1 to +18.7 MB), V2 NOT_VERIFIED (CIB-20 comments 32225 to 32384). (b) mvp-1.0 baseline, head f153f942, #672, CIB-20 comment 32553 (`v2-product-path-mvp10-arms-2026-12-12`): the two active arms measured 100/100 offscreen documents released within 30 s each (re-derived from the saved `active-1.json`/`active-2.json`, SHA256SUMS ok) and tree@pre net growth +13.3 and +24.6 MB, both FAIL against the provisional unratified 10 MB bound; longest increasing run 4 and 7 (the ten-in-a-row rule is not triggered). This 1.0 baseline is not 1.1 evidence and is not a PASS; it measures completion-path release only. Cancel: no real-browser 100-cycle run covers cancel; the opt-in `productPathRun.mjs --cancel` arm now exists (CANCEL_PARAMS ack <= 250 ms, `productPathCancel.mjs` verdict, default arms unchanged) with 28 offline tests in `tools/chrome-e2e/productPathCancel.test.mjs` (cancel vs completion, ack 250/251 ms including a late ack with no terminal status, release 30000 ms/late/never/negative, missing observations fail closed, exact coverage of navigations 1..N with duplicates, extras and invalid ids rejected, invalid or non-finite timings rejected, no default planned count, replies must echo the requested jobId for indexCancel and (cancel arm) indexStatus, release judged by BOUNDS because the terminal status is only seen when a 500 ms poll returns (lower bound = destroyed minus the first terminal observation, upper bound = destroyed minus the cancel send time; only the upper bound can prove the 30 s limit, a lower bound above it is a definite FAIL, a straddle or invalid evidence is NOT_VERIFIED; a cancel at 1000 ms, first polled at 1500 and destroyed at 31200 reads 29700 ms poll-relative but may be 30200 ms), 100-navigation aggregation; 72/72 with the existing product-path tests, biome clean) and its real run is NOT_RUN and not admitted (the launcher is not hash-pinned for the isolated-Chrome class, heavy admission refuses at ~86 GiB free; Decision N unchanged); cancel acknowledgement is row 42-7, and the 10-cycle probe cancel mode (`v2-mvp10-head-2026-12-09`, `v2-reclaim-2026-12-09`) was confounded by service-worker idle exit. Offline: `tools/bench/test/session-growth-100.test.ts` (this change) adds 100-navigation synthetic positive/negative cases (bounded PASS with measured tree@pre netMb 0; netMb exactly 10 MB PASS vs 10.1 MB FAIL; longest increasing run exactly 9 points PASS vs exactly 10 FAIL with netMb 0, the run counting its first point; mostly missing readings never PASS), release boundary (30000 ms within, 30001 ms late, 98/100 with one late and one never released, no document is not released) and a replay of the committed 1.0 active arms (valid session, FAIL, release 100/100); 37/37 pass with the existing session-growth tests, tsc exit 0, biome clean. This proves the analyzer, not the product | A 100-cycle run at the 1.1 acceptance head, including a cancel arm, after the CIB-20 parameters are ratified (founder item 17) and statistician review C6 | owner: PROPOSED engineering lead. Trigger: CIB-20 harness extended with a cancel arm, heavy admission and the unratified parameters |

### 2.3 CIB-43 private repository access (queue: BLOCKED_BY_DECISION)

| Id | Criterion | State | Evidence | Missing | Owner and trigger |
|---|---|---|---|---|---|
| 43-1 | Threat model and ADR with options and a recommendation (acc. 1, 2) | PASS (document layer / by reading) | `docs/discovery/adr/0021-private-repository-access.md` (status PROPOSED) | Nothing for acc. 1, 2; the ADR is not accepted | none |
| 43-2 | Independent security review before ACCEPTED (acc. 5) | NOT_VERIFIED | #522, `docs/discovery/security-review-CIB-43-private-repository-access.md`: reviewer is an AI agent (AI-advisory); Option A recorded PASS, Options B, C blocked (P11, offscreen isolation); the review text itself is not in the repository | Human or equivalent review of the record | none |
| 43-3 | Decision accepted: private repositories unsupported (Option A) | BLOCKED | ADR-0021 PROPOSED; queue: owner must accept Option A, add the SW/offscreen exposure row and refresh the base SHA | The decision | owner: F (packet 2f). Trigger: owner accepts ADR-0021 Option A |
| 43-4 | Private repositories explicitly labelled unsupported in the UI and docs (outcome clause) | NOT_RUN | Queue: small code ticket not yet created; review: whether a private-specific message exists today is NOT_VERIFIED | Code ticket and implementation (packet 2m lists "'not found or private' state" as the next package) | owner: F for the decision; implementation owner: PROPOSED engineering lead. Trigger: 43-3 decided |
| 43-5 | Acceptance 3 and 4 (live Jira read 2026-12-22: (3) tests with negative controls for leakage, a network isolation probe showing no request outside the approved read paths; (4) if private access is supported, revocation and cache purge verified in a real browser against a throwaway private repo owned by the founder, with explicit consent for that test) | NOT_VERIFIED | (3) no test is mapped to a private-repository leakage probe in this ledger; the existing network-allowlist gates (CIB-32) are not claimed as that probe; (4) not applicable while Option A (unsupported) is undecided, and it would need the founder's explicit consent and a throwaway repo, neither of which exists | A leakage probe mapped to ADR-0021; owner consent only if a private option is chosen | owner: F (decision), then consent for the real-browser test |

### 2.4 CIB-44 GitHub adapter regression tests and DOM-change canary (queue: BLOCKED_EXTERNAL, C5)

| Id | Criterion | State | Evidence | Missing | Owner and trigger |
|---|---|---|---|---|---|
| 44-1 | Regression matrix against saved fixtures: URL shapes, soft navigation, wrong-commit pages, fail-closed on drift (acc. 1, 2) | NOT_VERIFIED | #333, hosted PR checks pass; not executed for this ledger | An executed run on a 1.1 head | none |
| 44-2 | Visible refusal on unknown GitHub DOM (unit layer) | NOT_VERIFIED | #368, `definitionControllerDrift.test.ts`; hosted PR checks pass. Click goes through a faked preventDefault | Run on a 1.1 head; real content-script wiring | none |
| 44-3a | Live canary first run: the three blob pages MATCH and the PR files page is dormant (acc. 3) | PASS (one run, n = 1, one host) | `docs/engineering/evidence/CIB-44/README.md` ("First live run (PARTIAL, first-run)"): `first-run.json`, 5 requests, exit 0, verdict OK. The run was made on base `08f7bf89` with the change uncommitted, so its provenance commit is the base, not the PR head. One run says nothing about GitHub change frequency | Repeat runs on a 1.1 head | none |
| 44-3b | Soft-navigation stale-payload rejection on live data (browser part) | NOT_VERIFIED | Same README: PARTIAL, server-side only; no browser run | A browser run (see 44-6) | none |
| 44-4 | Canary wired into a workflow | BLOCKED | `docs/engineering/proposals/adapter-canary.workflow.yml` (not active); evidence README "owner action O-W" | A protected-path edit | owner: C (packet 2f). Trigger: owner authorises the `ci.yml` / workflow addition |
| 44-5 | Saved real pages of PR, raw and branch views labelled with capture date and GitHub build (acc. 1) | DEFERRED | Evidence README: two captured fixtures carry a date; build is in canary reports only | New captures | owner: PROPOSED next canary owner (the evidence README names this role). Trigger: first canary MISMATCH or a GitHub markup change |
| 44-6 | Hydrated DOM and real soft navigation in a real browser on github.com | NOT_RUN | Evidence README "NOT_RUN / limits"; soft navigation is owned by CIB-79 | Browser run | owner: PROPOSED engineering lead. Trigger: CIB-79 evidence or a browser lane |
| 44-7 | Logged-in React DOM may differ from the logged-out captures | NOT_VERIFIED | Evidence README | A logged-in capture | none |

### 2.5 CIB-152 Firefox desktop MV3 event-page runtime (queue: BLOCKED_EXTERNAL) and CIB-53 Firefox production integration (queue: WAITING_DEPENDENCY on CIB-152)

| Id | Criterion | State | Evidence | Missing | Owner and trigger |
|---|---|---|---|---|---|
| 152-1a | Recovery after an idle unload: a fresh `index` completes the 300-file index again (scenario A, default 30 s timeout) | PASS (Firefox 161.0.1 headless, n = 3, one version, loopback synthetic fixture) | #454, `docs/engineering/evidence/CIB-152/product-background-real-index-2026-12-10/README.md` ("not an acceptance of CIB-152 and not a Firefox supported claim"). Caveats: this 12-10 build differs from the 12-09 build (#370, `product-background-run-2026-12-09/`) and the two are not pooled; the scenario A and C JSON files were re-judged offline with `judgeProduct` from `792dc02f` (A run 1 had originally failed on an early-close artifact, 11 972 of 11 972 bytes sent) and the re-judged A runs ARE counted in the n = 3; the B v1 `idle15s-readdelay-artifact` runs (a read-timing defect, re-run as B v2) are excluded. Scenario B (hold survives a 15 s timeout, PASS n = 3 in the README) is deliberately not claimed in this row | Re-run on a 1.1 head | none |
| 152-1b | Idle unload itself (event page unloads after the hold is released) | NOT_VERIFIED | Same README: unload is inferred from `indexStatus === "unknown"`; direct observation NOT_VERIFIED | Direct observation of the unload | none |
| 152-1c | The hold covers an idle timeout below about 10 s (scenario C, 5 s timeout) | FAIL (n = 3) | Same README: the download is cut at the timeout, first job lost (`unknown`), recovery by a fresh `index` PASS; no automatic resume. The README calls it a stress control, not a defect claim (whether a user can set such a timeout is not established) | Not applicable to the shipped 30 s default; failure stays recorded as written | none |
| 152-2 | Firefox event-page keep-alive, Worker analyzer host, lint profile (unit) | NOT_VERIFIED | #337, #338, #350, #503, hosted PR checks pass; not executed for this ledger | Executed run on a 1.1 head | none |
| 152-3 | Real index on real Firefox, and ESR 121 | NOT_RUN | Queue next_slice; evidence on 161.0.1 only (`docs/architecture/browser-support.md`) | A Firefox install and run | owner: PROPOSED host owner (queue: "owner action"; no packet letter). Trigger: Firefox install available |
| 152-4 | Real-browser Golden Journey on Firefox (CIB-109) | NOT_RUN | `CIB-152` README: Jira acceptance (feature parity plus Golden Journey CIB-109) NOT_VERIFIED | The run | owner: PROPOSED host owner. Trigger: Firefox lane exists |
| 152-5 | Protected Firefox gate edits | BLOCKED | Queue: needs owner authorisation | The edit | owner: C (packet 2f lists "Firefox gate CIB-152"). Trigger: owner authorises protected gate edits |
| 152-6 | Published minimum Firefox version 147 | NOT_VERIFIED | Manifest gate unit-tested (`gates/target-profile.test.ts`, per `browser-support.md`); behaviour below 147 not run | A run | none |
| 152-7 | Firefox desktop fully supported (full semantic navigation, feature parity) | NOT_VERIFIED | `docs/architecture/browser-support.md` row `firefox-desktop-supported` | 152-3, 152-4, 152-5 | none |
| 53-1 | Production Firefox runtime consumes CIB-152 | BLOCKED | Queue: waits on CIB-152; #350 only | CIB-152 runtime accepted | owner: C and PROPOSED host owner (dependency CIB-152). Trigger: 152-3 to 152-5 resolved |
| 53-2 | Full semantic navigation on Firefox | NOT_VERIFIED | `browser-support.md` | 53-1 | none |
| 53-3 | Acceptance text of CIB-152 and CIB-53 (live Jira read 2026-12-22): CIB-53 was revised on 2026-12-07 to MVP 1.1 (label `mvp-1-1`; its preserved history still says "Fix Version: MVP 3.0"); its AC needs an installed actual Firefox desktop extension to pass Python/TS definitions, usages, hover, immutable commit, partial/stale handling, history, keyboard/accessibility, themes, security/privacy and cache/reclamation, to run the CIB-109 golden journeys and the CIB-110 measured accuracy/performance gates, and not to equate Playwright Firefox page tests with extension runtime; CIB-152 (label `mvp-1-1`) says no browser may be called supported until full-feature parity and real-browser verification pass | PASS (document layer / by reading) | Mapping: parity and journey rows 152-3 to 152-5, 152-7 and 53-1, 53-2; NEW row 53-4 for the CIB-110 gates (no row existed); the CIB-62/63/66 and CIB-106 dependencies are tracked in the queue | Rows 152-4, 152-7, 53-1, 53-2, 53-4 still open | none |
| 53-4 | CIB-110 measured accuracy and performance gates run on the Firefox runtime (CIB-53 AC) | NOT_RUN | CIB-110 is WAITING_DEPENDENCY on CIB-109 and CIB-152 in the queue (To Do in Jira) | The Firefox runtime (CIB-152) and the CIB-110 gate runner | owner: PROPOSED host owner. Trigger: 152-3 to 152-5 resolved |

Note: #326 (CIB-152 spike E1 evidence and ADR-0008 result) has base `mvp-1.0`, not `mvp-1.1`; it is cited here only as the origin of the ADR-0008 Firefox result and reaches 1.1 by sync. It is not 1.1-authored evidence.

### 2.6 CIB-119 language support policy, analyzer survey, roadmap (queue: WAITING_DEPENDENCY; audit 2026-12-11 at `ce031d54`: 6 of 12 clauses PASS)

Clauses follow `docs/engineering/evidence/CIB-119/README.md` ("Results against the CIB-119 acceptance criteria").

| Id | Criterion | State | Evidence | Missing | Owner and trigger |
|---|---|---|---|---|---|
| 119-1 | Inventory of routing, extensions, analyzer APIs | PASS (document layer / by reading) | #335 (`language-support-policy.md`, `analyzer-survey-2026-12.md`) | none | none |
| 119-2 | Inventory of the existing routing and refusal tests | NOT_VERIFIED | Evidence README: test files named, contents not audited, none run | Test audit | none |
| 119-3 | Audit CIB-4, 12, 13, 28, 29 | NOT_VERIFIED | Evidence README reads PARTIAL: statuses recorded from Jira and `RESULTS.md`; CIB-4 summary only | Full audit | none |
| 119-4 | Audit of named upstream candidates, licences, maintenance | PASS (document layer / by reading) | Survey sections 2.1 to 2.3, dated sources | none | none |
| 119-5 | Version compatibility, precision, portability, ownership cost | NOT_VERIFIED | Evidence README | Measurements | none |
| 119-6 | User demand | NOT_VERIFIED | Evidence README reads PARTIAL (Octoverse only) | Product research | none |
| 119-7 | Capability matrix, ranked roadmap, syntax versus semantic, no duplication | PASS (document layer / by reading) | Survey sections 2 and 4; policy section 2 | none | none |
| 119-8 | Pinned experiments | DEFERRED | `docs/engineering/evidence/CIB-119/README.md` ("Pinned sources and experiments") | The experiments | owner: coordinator (named in that README). Trigger per that README: decisions N3 and F4. The later queue note (2026-12-11) gives a different trigger, Gate B v3 frozen and run plus the CIB-29 Python engine decision; packet 2f does not list CIB-119 under B and lists 119 to 121 only as later work under A |
| 119-9 | Independent review | NOT_RUN | Evidence README | A review | owner: PROPOSED independent reviewer. Trigger: reviewer assigned |
| 119-10 | Jira traceability comment | NOT_VERIFIED against live Jira | Queue cites Jira comment 32498 (2026-12-11) | Live Jira read | none |

### 2.7 CIB-120 language-neutral registry and provider contract ADR (queue: WAITING_DEPENDENCY)

| Id | Criterion | State | Evidence | Missing | Owner and trigger |
|---|---|---|---|---|---|
| 120-1 | ADR-0018 accepted | DEFERRED | ADR-0018 PROPOSED (`docs/engineering/evidence/CIB-120/README.md`); queue: F1 to F5 | Decisions | owner: I (packet 2f). Trigger: owner decides F1 to F5 |
| 120-2 | Independent review of the contract design | NOT_RUN | Evidence README | A review | owner: PROPOSED independent reviewer. Trigger: reviewer assigned |
| 120-3 | Executable contract tests and conformance rules (11 rules, 12 negative controls) | NOT_VERIFIED | #374, #453, #497, #582 (`LANGUAGE-PROVIDER-CONTRACT-TESTS.md`), hosted PR checks pass; not executed for this ledger | An executed run on a 1.1 head | none |
| 120-4 | Migration plan | PASS (document layer / by reading) | `LANGUAGE-PROVIDER-MIGRATION-PLAN.md` (#497, #582; #582 blocker table is PROPOSED) | none | none |
| 120-5 | Unknown language: no analyzer initialization | NOT_VERIFIED | Evidence README: SW side holds by reading, offscreen side reaches `getLibFiles()` (G6), no test | A test | none |
| 120-6 | Honest unsupported UX (M3) | DEFERRED | Evidence README: FAIL by reading (generic "unavailable"); queue: M3 DEFERRED, no owner or trigger on the ticket | A byte measurement and the fix | owner: PROPOSED product engineering. Trigger: ADR-0018 accepted (120-1) and a byte measurement |
| 120-7 | Real-Pyright column of the contract suite | NOT_RUN | Queue | A heavy-lane run | owner: A (Python engine, packet 2f) and PROPOSED heavy-lane owner. Trigger: heavy admission and founder-owned gate criteria |
| 120-8 | Deadline semantics | NOT_VERIFIED | Queue | A check | none |

### 2.8 CIB-121 lazy analyzer loading, package isolation, lifecycle (queue: DONE_BUT_OPEN)

| Id | Criterion | State | Evidence | Missing | Owner and trigger |
|---|---|---|---|---|---|
| 121-1 | TypeScript analyzer absent from the page-load graph; Python worker not on a static path (A1 to A5, A7 to A9) | PASS (static build-graph check, engine-less Chromium build) | #705, `docs/engineering/evidence/CIB-121/2026-12-13/README.md`; four scratch negative controls detected. Limit: a computed dynamic `import()` is missed | Re-run on a 1.1 head | none |
| 121-2 | Engine files named only by the worker (A6) | NOT_VERIFIED | Same README: no Python engine in the build | An engine-included build | owner: A (Python engine, packet 2f). Trigger: engine-included build exists |
| 121-3 | Load once, reuse; first-job-only Python worker (unit) | PASS (unit, 17 tests recorded in the evidence README; not re-run here) | `lazyProviderLoading.test.ts`, `offscreenLazyProviders.test.ts` per #705 and #378 | Re-run on a 1.1 head | none |
| 121-4 | Bundle-graph sizes per language, initial versus lazy | PASS (static) | Evidence README table; `ANALYZER-LOAD-COST.md` (#378, #467) | none | none |
| 121-5 | Unload, dispose, idle reclaim, memory, latency | NOT_RUN | Evidence README; queue lists CIB-121 heavy-admission-gated | Measurements | owner: PROPOSED heavy-lane owner. Trigger: heavy admission |
| 121-6 | Real-browser evidence; Firefox flavour; engine-included flavour | NOT_RUN | Evidence README | Runs | owner: PROPOSED heavy-lane owner. Trigger: heavy admission and, for the engine, A |

### 2.9 CIB-122, 123, 124 (queue: version 2.0, WAITING_DEPENDENCY on CIB-120; CIB-122 also on CIB-48)

| Id | Criterion | State | Evidence | Missing | Owner and trigger |
|---|---|---|---|---|---|
| 122-1 | Multi-language SCIP interoperability (live Jira 2026-12-22: `[MVP2.0]`, label `mvp2-0`, parent CIB-118; AC: SCIP import/export roundtrip across TS/Python and two candidate native analyzers, wrong-language/toolchain/config negatives, malformed or oversized index rejection, sharded lookup benchmark, provenance) | NOT_RUN | Version is MVP2.0, so not 1.1 scope. Live Jira shows Fix version MVP 2.0 (id 10362) set on CIB-122, 123 and 124, so the description's "existing actual Fix Version assigned" is verified for these three. No evidence exists; queue: waits on CIB-120 and CIB-48 | The work itself, after the provider contract | none |
| 123-1 | Analyzer supply chain and untrusted toolchain isolation (live Jira 2026-12-22: `[MVP2.0]`, label `mvp2-0`, parent CIB-118; AC: threat model and executable negative tests for exfiltration, traversal, malicious config, resource exhaustion, cross-repo access; no untrusted build scripts in ordinary indexing) | NOT_RUN | Version is MVP2.0, not 1.1 scope; no evidence exists; same Fix-versions caveat as 122-1 | The work itself | none |
| 124-1 | Polyglot repository indexing and routing (live Jira 2026-12-22: `[MVP2.0]`, label `mvp2-0`, parent CIB-118; AC: fixtures with TS/JS/Python plus a candidate native language show correct same-name routing and no cross-language shard contamination) | NOT_RUN | Version is MVP2.0, not 1.1 scope; no evidence exists; same Fix-versions caveat as 122-1 | The work itself | none |
| 122-4 | Start of work on CIB-122 to 124 | BLOCKED | Queue: waits on CIB-120 provider contract | CIB-120 deliverable | owner: I (packet 2f lists CIB-122 to 124 under ADR-0018 F1 to F5). Trigger: ADR-0018 decisions |

### 2.10 CIB-125 per-language semantic ground truth and statistical framework (queue: BLOCKED_BY_DECISION, depends on CIB-58, blocked by C3 and C6)

| Id | Criterion | State | Evidence | Missing | Owner and trigger |
|---|---|---|---|---|---|
| 125-1 | Per-language ground-truth framework | BLOCKED | Queue: tied to the Gate B v3 design and a statistician; N5: no new-language corpus before v3 is frozen. No evidence | Frozen Gate B v3 or v4 | owner: B (packet 2f lists CIB-125); C3 and C6 per queue. Trigger: owner decides Gate B v3/v4 scope and the statistician reviews |
| 125-2 | Acceptance text | NOT_VERIFIED against live Jira | Not in the repository | Live Jira read | none |

### 2.11 CIB-126 per-language Golden Journey and support matrix (queue: WAITING_DEPENDENCY)

| Id | Criterion | State | Evidence | Missing | Owner and trigger |
|---|---|---|---|---|---|
| 126-1 | Seed capability matrix with scenario-id and PASS-row guards | NOT_VERIFIED | #360, #468 (`LANGUAGE-CAPABILITY-MATRIX.md`, `language-capability-matrix.json`), hosted PR checks pass; guard tests not executed for this ledger | An executed run on a 1.1 head | none |
| 126-2 | TypeScript live journey and definition on Chrome, github.com (matrix rows `TS-JOURNEY-CHROME-G2`, `TS-DEFINITION-CHROME-G2`) | PASS (one live run, Chrome for Testing 143, Tier A experimental) | `docs/engineering/evidence/CIB-27/live-g2-2026-12-08/golden-report.json`: gitSha `d1c5bfd1`, an ancestor of the 1.1 head | Re-run on the 1.1 head | none |
| 126-3 | Per-language live journey actions | NOT_RUN | Queue: need live browsers | Runs | owner: PROPOSED host owner. Trigger: live-browser lane available |
| 126-4 | Performance and privacy evidence per matrix cell | NOT_RUN | Queue (NOT_RUN or DEFERRED); matrix seed excludes them | Measurements | owner: PROPOSED engineering lead. Trigger: 126-3 |
| 126-5 | Python live lane | DEFERRED | Queue: heavy lane plus gate criteria; engine choice is CIB-29 | Run | owner: A (Python engine, packet 2f). Trigger: engine decision and heavy admission |
| 126-6 | Firefox, Edge, Safari lanes | NOT_RUN | Queue | Runs | owner: PROPOSED host owner. Trigger: browsers installed |
| 126-7 | Matrix statuses agree with the policy document | NOT_VERIFIED | Queue: not separately guarded | A guard or a check | none |

## 3. Converse of the CIB-158 rule: 1.0 gates to re-run on a 1.1 head

Rule in `MVP1.0-ACCEPTANCE-LEDGER.md` (CIB-158): evidence measured on a 1.1 head counts for 1.0 only after a re-measure on a 1.0 head. Converse proposed here (not ratified): **evidence measured on a 1.0 head counts for 1.1 only after a re-run on a 1.1 head that contains the change under test.** A 1.0 PASS says nothing about 1.1-only product changes (for example the 1.1-only changes to the store and shards, #732 and #733, recorded in the packet).

Which rows must be re-run on a 1.1 head: every 1.0 gate that executes product code, built output or a browser, taken from the 1.0 ledger on `mvp-1.0` (`git show origin/mvp-1.0:docs/engineering/MVP1.0-ACCEPTANCE-LEDGER.md`, refreshed 2026-12-18 at `43199f73`). Rows that only record a document, a simulation independent of repository code (CIB-58 validation, identified by manifest sha256) or a decision need no re-run, but a changed input reopens them. Until a re-run is recorded below, every state in this table is NOT_RUN. Section 2 of this ledger is separate: 1.1-ticket evidence is cited above at the head it was measured on.

| Gate group (1.0 ledger rows) | Tickets | 1.0 state (quoted from the 1.0 ledger) | Re-run on 1.1 head | State on 1.1 | Owner and trigger |
|---|---|---|---|---|---|
| Cold click P95 and max at most 100 ms; founder protocol run | CIB-19, 143 | NOT_VERIFIED; NOT_RUN | required | NOT_RUN | owner: PROPOSED engineering lead (the 1.0 ledger uses C1 cold-click run definition). Trigger: 1.0 run defined and executed |
| V2 resource reclamation: 30 s release, matched control, 10 MB reading, 100-navigation product path, growth, second tab, network isolation, 30 MiB idle | CIB-20 | PARTIAL, FAIL, NOT_RUN rows | required | NOT_RUN | owner: G (packet 2f: the 10 MB bound) and PROPOSED host owner. Trigger: bound ratified and heavy admission |
| Wrong-commit navigation: unit, fixture-level real Chrome, live | CIB-25 | PASS (unit, fixture), NOT_VERIFIED (live) | required | NOT_RUN | owner: PROPOSED engineering lead. Trigger: a 1.1-head run; heavy admission for the live repeat (packet 2m) |
| Tar adversarial fixtures, cancel acknowledgement at most 250 ms, real codeload under CSP | CIB-26 | PASS (unit), PASS as measured on 1.0, NOT_VERIFIED | required | NOT_RUN | owner: G (packet 2f: accept CIB-26 evidence or idle-host repeat). Trigger: 1.0 re-measure decided, then a 1.1-head run |
| Index storage, quota, corruption, migration (unit); real-Chromium quota harness; lookup P95 | CIB-30 | PASS (unit), PASS as measured (n=5), NOT_VERIFIED | required (1.1-only store changes) | NOT_RUN | owner: G (packet 2f: 1 ms requirement versus target). Trigger: heavy admission (CIB-30 A/B runs, packet 2m) |
| Golden journeys G1 and G2 live on github.com | CIB-27, 103, 144 | PARTIAL, PASS (one live run) | required | NOT_RUN | owner: C (packet 2f: golden gate required in `ci.yml`). Trigger: authorisation and a live lane |
| Accessibility: keyboard and ARIA, real-browser axe | CIB-31 | PARTIAL, PASS (scratch axe), in-repo dependency BLOCKED | required | NOT_RUN | owner: C (packet 2f: licence gate for axe-core). Trigger: authorisation, then a 1.1-head run |
| Security: forged runtime messages, permissions, network allow-list, licence scan, vulnerability gate | CIB-32 | PASS (unit), NOT_VERIFIED, PASS, FAIL | required | NOT_RUN | owner: C (packet 2f). Trigger: authorisation of the gate edits, then a 1.1-head run |
| Bundle isolation (no tools or bench code in the extension) | CIB-40 | PASS (built-output check) | required | NOT_RUN | owner: PROPOSED engineering lead. Trigger: build of the 1.1 head |
| Chromium family parity; cross-browser golden lanes | CIB-107, 109 | NOT_RUN | required | NOT_RUN | owner: PROPOSED host owner (external browser installs per packet 2f External). Trigger: browsers installed |
| Gate B corpus, scorer, TS and Python indexers meet Gate B | CIB-23, 28, 29, 58, 153 | FAIL, NOT_VERIFIED | required for scored runs; not for the CIB-58 simulation record | NOT_RUN | owner: B (packet 2f). Trigger: Gate B v3 or v4 frozen |
| Lint, typecheck and test gates for tools and benchmarks; website build; push CI | CIB-38, 84, 158 | PARTIAL, PARTIAL, NOT_RUN | required (CI on the 1.1 head) | NOT_RUN | owner: C (packet 2f: `ci.yml` additions). Trigger: authorisation; the 1.0 ledger records that there is no push CI on a version branch |
| Technical acceptance for MVP 1.0 as a whole | CIB-158 | NOT_VERIFIED | prerequisite, not re-run | NOT_VERIFIED | none (1.1 acceptance cannot pass before it, per `VERSION-DAG.md`) |

The letter G above is the packet 2f line "G. Measured-not-ratified" (CIB-26 evidence, CIB-20 10 MB bound, CIB-30 1 ms requirement).

## 4. Version-level rows

| Id | Criterion | State | Evidence | Missing | Owner and trigger |
|---|---|---|---|---|---|
| V-1 | CIB-45 acceptance text (the 1.1 acceptance task) | NOT_VERIFIED against live Jira | Only `VERSION-DAG.md` lines 54, 144 and 225 are in the repository: "re-runs every MVP1.0 gate on the 1.1 candidate" and "passes every gate with evidence" | Live Jira read | none |
| V-2 | Every section 3 gate re-run on a 1.1 head | NOT_RUN | Section 3 | Runs | per row in section 3 |
| V-3 | Technical acceptance for MVP 1.1 | NOT_VERIFIED | This ledger | V-1, V-2, every NOT_RUN, BLOCKED and DEFERRED row above | none |
| V-4 | Release readiness | NOT_RUN | `VERSIONING-AND-RELEASE.md`; this ledger authorizes nothing. READY_FOR_RELEASE: false | A founder release decision | owner: PROPOSED founder (release approval is a separate decision). Trigger: V-3 resolved |

## 5. NOT_RUN in producing this draft

- Original draft (2026-12-18): live Jira was not read and no test, build, browser or analyzer was run. Update 2026-12-22: live Jira was read read-only for the acceptance text of CIB-41, 42, 43, 53, 152, 122, 123 and 124 and for the 139 non-Done keys; the extension unit suite, the focused store and recovery tests, the chrome-e2e recovery-kill node tests and the tooling-check tests were executed on `048df344` with the results in the header bullets. Still NOT_RUN or NOT_VERIFIED: CIB-45's own Jira text and every other row's Jira text, any browser or real-browser run, the hosted required checks on the 1.1 head, the three seeded `tsc` tooling tests (environment gap), and the re-run of the 1.0 gates (section 3).
- PR-head checks were read with `gh pr checks`; the exact head sha of each run was not pinned and required-CI on the `mvp-1.1` head was not read.
- The founder packet was read for the owner letters only where it names the ticket; no decision was made or inferred.
