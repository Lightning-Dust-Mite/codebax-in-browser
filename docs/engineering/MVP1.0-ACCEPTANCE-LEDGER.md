# MVP 1.0 acceptance ledger (CIB-158)

Status: written 2026-12-09 against `origin/mvp-1.0` at `04b7f71faf8720dbe8f18ce93150921d60fb8a1e` (merge of #441). Documentation only. **READY_FOR_RELEASE = false.** Release approval is a separate founder decision and is not made here.

## How to read this ledger

- Caveat: the criteria list is derived from tickets and evidence documents and is not founder-ratified. PASS rows that rest on hosted pull-request-head CI are labelled as such; they are not local runs for this ledger and not required-CI on the branch head.

- One row per MVP 1.0 acceptance criterion. No `[MVP1.0]` version-acceptance ticket exists in Jira (`VERSION-DAG.md`, section 1.0); the criteria are derived from the MVP1 tickets (CIB-19 to CIB-32, CIB-103, CIB-107, CIB-109, CIB-143, CIB-144, CIB-153, CIB-158), their reconciliation status (read-only, 2026-12-09) and the evidence documents on this branch. They are not a founder-ratified criteria list.
- Status values are never collapsed: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED, PARTIAL.
  - PASS is used only where an executed run is cited with its revision. A PASS names its layer (unit, fixture-level real Chrome, probe, live) and is never read as a product-level or release claim.
  - PARTIAL means some sub-criteria have executed evidence and others do not; the "missing" column lists the rest.
- Evidence cited here exists on `origin/mvp-1.0` (paths checked with `git ls-tree`). "Hosted CI" means the pull-request-head run of the named PR; there is no push CI on `mvp-1.0` (`ci.yml` runs on `pull_request` and `push` to `main` only), so CI on a `mvp-1.0` merge commit is NOT_RUN. Hosted PR-head CI is not required-CI on the branch head.
- Evidence that exists only on `mvp-1.1` is listed as "present on mvp-1.1 only, propagation PL-xxxx pending". It is not 1.0 evidence. A measurement taken on an mvp-1.1 head counts for 1.0 only after a re-measure on a 1.0 head (CIB-158 scope).
- Blocker owner vocabulary follows the reconciliation: C1 cold-click run definition, C2 partial 8-repo floor, C3 Gate B v3 design, C4 Python engine, C5 owner or host action (protected CI or gate edits, hardware), C6 statistician, founder items 8, 17, 18 as numbered in the decision registry.

## Summary

| Area | Status |
|---|---|
| Gate B v3 validation (CIB-58) | FAIL (V1, V3(b)); Gate B overall NOT_VERIFIED |
| V2 resource reclamation (CIB-20) | PARTIAL at probe level; product-level NOT_VERIFIED; 100-navigation product path FAIL under proposed unratified parameters, evidence on mvp-1.1 only |
| Cold click latency (CIB-19, CIB-143) | NOT_VERIFIED on 1.0 (146 ms vs 100 ms reported in ticket text only); founder protocol NOT_RUN |
| Wrong-commit navigation (CIB-25) | PARTIAL: fixture-level real Chrome covered by #435; live github.com NOT_VERIFIED |
| Security gates (CIB-32) | Vulnerability gate FAIL (website advisories); security acceptance NOT_VERIFIED |
| Golden journeys (CIB-103) | PARTIAL: G1 only, not a required check |
| Technical acceptance for 1.0 | NOT_VERIFIED |
| READY_FOR_RELEASE | false |

## Ledger

Columns: criterion, ticket, status, evidence (merged PR, file or file:line, revision), what is missing, blocker owner.

### Accuracy and statistical acceptance

| Criterion | Ticket | Status | Evidence | Missing | Blocker owner |
|---|---|---|---|---|---|
| Gate B v3 statistical procedure validated (V1 type-I error) | CIB-58 | FAIL | `docs/engineering/evidence/CIB-58/gateb-v3-validation-2026-12-09/README.md`, `summary.json`: 8 of 16 cells reach critical value 134 of 2,000 (every failed cell has rho_repo = 0.05). Synthetic simulation, AI-assisted, human-unverified. Propagated by #422. Not tied to a repository head (identified by manifest sha256 in the README) | A revised decision rule or protocol and a re-run; the failure stays recorded as written | C3, C6 |
| Gate B v3 validation, V3(b) power, full rule | CIB-58 | FAIL | Same README: 36 of 60 per-test cells have lower99 below threshold | Same | C3, C6 |
| Gate B v3 validation, V2 coverage and V8(a)-(d) negative controls | CIB-58 | PASS (simulation only) | Same README: V2 24 of 24 cells below critical values; V8(a)-(d) 0 violations in 1,000 runs each. Makes no accuracy claim about any analyzer | Does not offset the V1 and V3(b) failures | C6 |
| Gate B v3 validation, V3(a), V4, V5, V6, V7, V8(e), V9 incl. independent cross-family review | CIB-58 | NOT_RUN | Same README, per-check table | Driver jobs, independent review (sandbox-blocked), human statistician sign-off | C5 (Codex run), C6 |
| Gate B v3 protocol frozen and labelling enabled | CIB-58, CIB-153 | NOT_VERIFIED | `docs/engineering/GATE-B-SAMPLING-PROTOCOL-V3.md` is DRAFT, labelling DISABLED; the v4 amendment is DRAFT and not on mvp-1.0 | Founder design-point decisions (1/3 vs 1/4 power design, 8-repository partial floor), validation pass | C3, C2 |
| Ground-truth corpus of at least 300 independent occurrences per language | CIB-23 | NOT_VERIFIED | `docs/engineering/evidence/CIB-23/complete-bucket-partial-check/README.md` (all 9 complete-bucket repositories report partial builds: FAIL for "all 9 stay complete" on cached snapshots; the full-snapshot question NOT_VERIFIED); `complete-bucket-config-data/` | Bucket reassignment decision (ADR-0005, owner), partial bucket at or above the 8-repository floor (currently 7), frozen v3 | C2, C3 |
| Partial-index bucket, frame, split, sampling plan and Tier A scorer | CIB-153 | NOT_VERIFIED | `docs/engineering/evidence/CIB-153/freeze2/`, `docs/engineering/evidence/CIB-153/continuation/` (corpus collection and diagnostic records); `docs/corpus/PARTIAL-BUCKET.md`, `docs/corpus/SAMPLING-PLAN.md`. Tier A accuracy NOT_VERIFIED | Scored result; depends on C2 and C3 | C2, C3 |
| TypeScript indexer meets Gate B | CIB-28 | NOT_VERIFIED | Indexer code and tests exist (`apps/extension/src/indexer/ts/`); no Gate B result exists | Gate B | C3 |
| Python indexer on the chosen analyzer meets Gate B | CIB-29 | NOT_VERIFIED | Python engine lane evidence is an engine check, not accuracy: `docs/engineering/evidence/CIB-103/python-golden-2026-12-08/README.md` | Python engine decision, Gate B | C4, C3 |
| pyright browser build identical to native pyright (ADR-0003 spike) | CIB-22 | FAIL | `benchmarks/mvp1/PYRIGHT-FS-RESULTS.md` ("FAIL (strictly, as specified)"; every difference observed in the sampled positions has a non-repo target); `benchmarks/mvp1/pyright-fs/results/A-same-commit/` | Python engine dependency decision (the reconciliation notes a conflicting DONE in campaign state; this ledger follows the results file) | C4 |
| Navigation conventions spec and ADR | CIB-24 | PARTIAL | `docs/discovery/adr/0004-navigation-conventions.md` (status PROPOSED); external-stub rule landed in #241 | ADR acceptance, held-out alias scoring follow-ups | none (independent of Gate B) |

### Performance and resources

| Criterion | Ticket | Status | Evidence | Missing | Blocker owner |
|---|---|---|---|---|---|
| V1 cold click P95 and max at most 100 ms (indexed lookup) | CIB-19 | NOT_VERIFIED on mvp-1.0 | No raw run of the product path is on mvp-1.0. Secondary only: the CIB-158 ticket text and `VERSION-DAG.md` section 1.0 record a measured path of 146 ms against the 100 ms target (reported FAIL; not verifiable from a file here). Probe-level data: `benchmarks/mvp1/V1-RESULTS.md` (service-worker message variant A over 100 ms in 28 of 30 clicks in one headless run, status NOT_VERIFIED for the product). The 146 ms run is not a file on mvp-1.0 | A founder-defined cold-click run and a result on the product path | C1 |
| Cold click founder protocol run | CIB-143, CIB-19 | NOT_RUN | `docs/engineering/evidence/CIB-143/cold-click-cost-2026-12-08/README.md` ("Status of the founder protocol itself: NOT_RUN"; runner `tools/chrome-e2e/coldClickRunner.mjs` unit-tested only) | The run itself | C1 |
| V2 offscreen release within 30 s in at least 9 of 10 cycles, lifecycle-matched control (ADR-0002 amendment) | CIB-20 | PARTIAL (PASS at probe level, n=1 run of 10 cycles) | `docs/engineering/evidence/CIB-20/v2-mvp10-head-2026-12-09/README.md`, `compare-matched.txt`: keep-alive vs matched control 10/10, measured on the code of mvp-1.0 commit `bba7c8b4`; Chrome for Testing 143, headless, throwaway probe analyzer, not the product. Propagated by #429 | Product-level run; interleaved or repeated runs; variance estimate | C5 (host), founder item 17 |
| V2 literal 10 MB reading, keep-alive mode | CIB-20 | FAIL (history, retained) | Same README: 0/10 under the literal reading (live process 3-6 MB above an exited control counted as 0); retained, not rewritten | Founder ratification of which reading governs | founder item 17 |
| V2 cancel and close-during reclaimed | CIB-20 | PARTIAL | Same README: released 10/10 under every reading, but the extension process exit is partly the idle service-worker timeout, so this is not an offscreen-only reclamation proof | An offscreen-only proof on the product | C5 |
| V2 no monotonic growth over 10 cycles (probe) | CIB-20 | PARTIAL (PASS at probe level, 10 cycles only) | Same README (cycles 2-10 net +1 MB, not monotonic); live process does not return to its cycle-1 baseline (22 MB vs 24-27 MB) | 100 navigations on the product path (next row) | founder item 17 |
| V2 growth, 100 navigations on the product path | CIB-20 | FAIL under PROPOSED unratified parameters (not a ratified V2 verdict); present on mvp-1.1 only, propagation PL-xxxx pending | Not on mvp-1.0. On mvp-1.1 via #436: `docs/engineering/evidence/CIB-20/v2-product-path-session-2026-12-09/` (tree@pre whole-browser series +18.7 MB against a 10 MB bound; `parametersRatified: false`). A no-extension control run was executed 2026-12-09 (lane job v2-product-path-session-control, 100 navs); its comparison is pending an evidence PR on mvp-1.1. Attribution of the growth to the extension: NOT_VERIFIED. All numbers in this row are mvp-1.1 only. Runner on mvp-1.0: `tools/chrome-e2e/productPathRun.mjs`, `docs/engineering/V2-PRODUCT-PATH-RUNNER.md` (code and design only) | Propagation of the evidence; ratified parameters; attribution; a re-measure on a mvp-1.0 head | founder item 17 |
| V2 headed run with other extension frames | CIB-20 | NOT_RUN | `v2-mvp10-head-2026-12-09/README.md` criteria table; design `docs/engineering/V2-HEADED-DESIGN.md` | The run | C5 |
| V2 second-tab same-snapshot behaviour | CIB-20 | NOT_RUN | Same README; inventory `docs/engineering/V2-SECOND-TAB-DEDUPE.md` | Founder decision, then the run | founder item 18 |
| V2 analyzer network isolation | CIB-20 | NOT_RUN (in the mvp-1.0 V2 runs) | Hosted-CI assertion is a probe-level check on Linux Chrome for Testing: `tools/chrome-e2e/analyzerIsolation.test.mjs` (#418). Not a result of the V2 runs | A run on the product path | C5 |
| V2 30 MiB idle budget per tab on the product | CIB-20 | NOT_VERIFIED | Same README (whole-browser footprint of a probe, not a per-tab product measure) | A per-tab product measurement | C5 |
| V2 product level | CIB-20 | NOT_VERIFIED | The rows above | All of the above | founder items 17, 18; C5 |
| Native GitHub navigation falsifier at scale (ADR-0001 falsifier 1) | CIB-21 | NOT_RUN | No result file on mvp-1.0 (`benchmarks/mvp0/evidence/github-native/` is MVP 0 data, not the scale run) | The scale run | C5 (heavy lane) |

### Snapshot identity, fetch, storage

| Criterion | Ticket | Status | Evidence | Missing | Blocker owner |
|---|---|---|---|---|---|
| Spoofed DOM SHA, branch advanced after indexing, same offsets at a different commit, analyzer/schema change: refuse | CIB-25 | PASS (unit and pure/SW level) | `docs/engineering/evidence/CIB-25-26-30-gap-table-2026-12-09.md` (rows cite `snapshot.test.ts`, `sw/shardQuery.test.ts`, #167, #175; the table itself records NOT_RUN locally and hosted CI as the record). Propagation #392 | Real-browser coverage (next row) | none |
| Redirect to another repository id or commit refused | CIB-25 | PASS (unit) | Gap table: `wrongCommitRedirect.test.ts` (#372, #375) | Real Chrome for the other-repository-id redirect: NOT_RUN (it would be classified as unexpected egress by the harness) | C5 |
| Live-Chrome wrong-commit negative (release-blocking), fixture level | CIB-25 | PASS (fixture-level real Chrome, hosted PR-head CI) | #435: `tools/chrome-e2e/extras-late/wrongCommitFailClosed.mjs` (control, moved tip, forged hint, same-API-prefix redirect; no rows, no navigation, stale chip), verdict logic pinned by `wrongCommitFailClosed.test.mjs`; `tools/chrome-e2e/ghPhase.mjs:676` and `:871` (`click-never-navigates-to-wrong-commit`). Head `72db7bc2`; PR-head checks `real-chrome`, `checks`, `build`, `smoke`, `chrome-e2e-python`, `engine-build-gate`, `verify-engine-lock` all pass (read with `gh pr checks 435` on 2026-12-09) | Not run locally for this ledger. Fixture only | none for the fixture layer |
| Live-Chrome wrong-commit negative on live github.com | CIB-25 | NOT_VERIFIED | No live run exists; the cases above use the harness's local TLS fixture | A live run against github.com (rate-limit budget, Chrome for Testing) | C5 |
| Request budgets and single-flight (D7), standalone test-report artifact, longest-branch resolution assumption | CIB-25 | NOT_VERIFIED | Gap table: unit tests exist (`sw/callBudget.test.ts`, `sw/requestBudgets.test.ts`); coverage of every D7 item not audited; no standalone report; `snapshot.ts:44` / `pickLongestBranch` unit-tested only | Audit, report, real feature + feature/x repository | none |
| Adversarial tar fixtures, case collisions, long names, malformed sizes, degenerate gzip, caps documented | CIB-26 | PASS (unit, hosted PR-head CI) | Gap table; `apps/extension/src/snapshot/extractNegatives.test.ts` (#373, extended by #441, head `e071006d`, checks `checks` and `real-chrome` pass); `docs/engineering/SNAPSHOT-CAPS.md`. Cap values on real repositories NOT_VERIFIED | Real repositories | none |
| Cancel acknowledgement at most 250 ms | CIB-26 | PARTIAL | Gap table: logic bound `snapshot/cancelLatency.test.ts`; evidence `docs/engineering/evidence/CIB-154/cancel-yield/README.md` (yield measurement). No real-browser timing, no port-disconnect cancel from a closed page | A real-browser timing | C5 |
| Real codeload 200 tarball under the manifest CSP | CIB-26 | NOT_VERIFIED | Gap table | One live smoke run | C5 |
| Allow-list of four hosts | CIB-26 | DEFERRED | Gap table: code allows two hosts; superseded by ADR-0010 and the CSP constant | Record on the ticket | none |
| Index storage: immutable keyed shards, quota exceeded, corruption, concurrent tabs, schema migration | CIB-30 | PASS (unit, fake IndexedDB) | Gap table: `store/shardStore.test.ts`, `shardStore.tabs.test.ts`, `shardStore.race.test.ts`, `store/refRead.test.ts`; #395 (superseded put fix). Hosted CI is the record | A real browser | none |
| Per-repository and global delete from the options page | CIB-30 | PARTIAL | Gap table: unit tested; the options page flow was not run in a browser | Browser run | C5 |
| Lookup P95 at most 1 ms in the store; real Chromium quota pressure and eviction | CIB-30 | NOT_VERIFIED (latency); NOT_RUN (quota eviction) | Gap table: `sw/latencyHarness.test.ts` is informational | Browser runs with quota override | C5 |

### Product behaviour and journeys

| Criterion | Ticket | Status | Evidence | Missing | Blocker owner |
|---|---|---|---|---|---|
| Dormant content-script bootstrap, lazy chunk, GitHub DOM-drift contract tests | CIB-27 | PARTIAL | Hosted real-Chrome harness (`tools/chrome-e2e/`); `docs/engineering/DEV-BUILD.md`; `tools/chrome-e2e/live-canary/`. A DOM-change canary workflow does not exist (CIB-44 is 1.1) | Lazy-chunk and WAR budget authorisation; owner edit of the chunk lint | C5 |
| Golden journey G2 on live github.com, one run | CIB-27 | PASS (one live run, ky@3541888, Tier A experimental) | `docs/engineering/evidence/CIB-27/live-g2-2026-12-08/README.md`: 9 PASS, 0 FAIL, 2 NOT_RUN declared gaps; base `d1c5bfd1`, Chrome for Testing 143 headed. Evidence of that one run; before later mvp-1.0 changes | Re-run on the 1.0 head; not a regression gate | none |
| Golden journeys G1 regression protection (TypeScript, Python journey) | CIB-103 | PARTIAL | `docs/engineering/GOLDEN-JOURNEYS.md`; `docs/engineering/evidence/CIB-103/python-journey-2026-12-08/`; stale and partial journeys #434 (head `d50afade`, PR-head checks pass). G1 runs inside `chrome-e2e` on PRs touching listed paths and is not a required check | Required-check status (branch protection, protected workflows); no push CI on mvp-1.0; G3 device NOT_RUN; hover and live Python are declared gaps | C5 |
| Find usages panel: keyboard and ARIA | CIB-31 | PARTIAL | #400 (propagated keyboard/ARIA tests); axe-core accessibility run not adopted | axe-core MPL-2.0 licence exception (PR #369) | founder item 8 |
| Find usages Alt-click journey, fixture-mode real Chrome | CIB-31 | PASS (fixture layer only) | `docs/engineering/evidence/CIB-31/alt-click-usages-2026-12-08.md` (base `8d91229f`, Chrome for Testing 143); `tools/chrome-e2e/golden/altClickUsages.mjs` | Live github.com run | none |
| Live github.com UX: overlay placement, partial-index wording, post-index click readiness | CIB-144, CIB-99 | PARTIAL | `docs/engineering/evidence/CIB-99/live-github-ux/EVIDENCE.md` (PASS for three observed modes on ky@3541888); `docs/engineering/evidence/CIB-99/README.md` says the tested commit and build checksum are NOT_VERIFIED and it is a developer preview, not a released build | Re-verification on a recorded build | none |
| Partial-index serving: completeness flag, Tier A eligibility, gated serving | CIB-143 | PARTIAL | Instrumentation and timing records under `docs/engineering/evidence/CIB-143/`; Tier A accuracy NOT_VERIFIED | Cold-click decision | C1 |
| Chromium desktop family parity (Chrome, Edge, Brave, Arc) | CIB-107 | NOT_RUN | Chromium runs use Chrome for Testing only; no Edge, Brave or Arc run on mvp-1.0 | Runs on those browsers (Arc NOT_VERIFIED) | C5 (hardware) |
| Cross-browser golden lanes | CIB-109 | NOT_RUN | Chromium lane only (above); the Firefox lane moved to CIB-152 (mvp-1.1) | Executable lanes per browser | none |

### Security, privacy, quality and release gates

| Criterion | Ticket | Status | Evidence | Missing | Blocker owner |
|---|---|---|---|---|---|
| Forged runtime messages per context, sinks and XSS fixtures, no receiver in content, lazy and options contexts | CIB-32 | PASS (unit and fixture tests, hosted PR-head CI) | #439 (head `f28b1f88`, checks `checks` and `real-chrome` pass): `apps/extension/src/securityForgedSw.test.ts`, `apps/extension/src/securityNoReceivers.test.ts`, `apps/extension/src/lazy/surfaceXss.test.ts`, `apps/extension/src/lazy/panelHostXss.test.ts`; propagation #394. Read with `gh pr checks 439` on 2026-12-09 | Does not amount to security acceptance | none |
| Dependency licence scan | CIB-32 | PASS (executed 2026-12-09) | `docs/engineering/evidence/CIB-32/licence-vulnerability-scan-2026-12-09.md`: `node tools/quality-gates/licences.mjs` exit 0, 1339 packages, revision `571eec6b`; `docs/DEPENDENCY-LICENSES.md` | Not run by CI as a gate for every change | none |
| Dependency vulnerability gate | CIB-32 | FAIL | Same document: `pnpm audit --json` exit 1 (14 advisories: 3 critical, 8 high); `node tools/quality-gates/vulnerabilities.mjs` FAIL, 11 high or critical without waiver. All paths start at `apps/website`; `pnpm audit --prod --json` PASS (0 advisories). Not a proof about the built extension | Owner decision: scope the gate, waive, or upgrade the website dependencies (waiver file `tools/quality-gates/vulnerability-waivers.json` is protected); not run by CI | C5 (protected path), owner |
| Permissions, network allow-list, no telemetry, token storage | CIB-32 | NOT_VERIFIED | Gate and manifest tests exist under `apps/extension/src/gates/`; no consolidated acceptance run or review recorded; `docs/discovery/security-review-CIB-77-runtime-messaging.md`, `docs/engineering/RUNTIME-MESSAGING-ROUNDTRIP-CIB-77.md` cover the messaging path only | Security acceptance review | C5 |
| Security acceptance (CIB-32 as a whole) | CIB-32 | NOT_VERIFIED | The four rows above | The failing vulnerability gate and the unreviewed items | C5, owner |
| Tooling bundle isolation (no tools or bench code in the extension) | CIB-40 | PASS (unit, built-output check, hosted PR-head CI) | `apps/extension/scripts/bundleIsolation.ts`, `apps/extension/tests/bundleIsolation.test.ts`, `docs/discovery/adr/0020-bundle-isolation.md`; propagation #398 | Not re-run for this ledger | none |
| Lint, typecheck and test gates extended to tools and benchmarks | CIB-38 | PARTIAL | `docs/engineering/QUALITY-GATES.md`; licence and built-output gates exist (#177, #195, #205) | tools import boundaries, regression thresholds, reproducible build; protected gate paths need proposal docs | C5 |
| Website build | CIB-84 | PARTIAL | `docs/engineering/evidence/CIB-84/website-build-2026-12-08/README.md` (build, typecheck and output check PASS locally; no CI job) | CI job (protected workflow) | C5 |
| Push CI on mvp-1.0 | CIB-158 | NOT_RUN | `ci.yml` triggers only on `pull_request` and push to `main` | Owner edit of the protected workflow | C5 |
| Technical acceptance for MVP 1.0 as a whole | CIB-158 | NOT_VERIFIED | No `[MVP1.0]` acceptance task exists; failing or unverified rows above | See all rows | founder |

## Propagation status of known mvp-1.1-only evidence

| Item | Where it is | Status |
|---|---|---|
| V2 100-navigation product-path session (#436) | mvp-1.1: `docs/engineering/evidence/CIB-20/v2-product-path-session-2026-12-09/` | present on mvp-1.1 only, propagation PL-xxxx pending |
| Gate B v4 amendment | not on mvp-1.0 | DRAFT; not 1.0 evidence |
| `docs/engineering/evidence/CIB-20/v2-matched-control-2026-12-09/` on this branch | measured on an mvp-1.1 head (harness `2d22c6bf`) | traceability evidence only; the 1.0-head measurement is `v2-mvp10-head-2026-12-09/` |
| `docs/engineering/evidence/CIB-20/v2-reclaim-2026-12-09/` on this branch | measured on an mvp-1.1 head | traceability evidence only |

## Not in scope

Anything for MVP 1.1 or 1.2 (Firefox, touch navigation, mobile, Safari), store submission, and release approval. READY_FOR_RELEASE stays false until the failing rows above are closed and the founder gives a separate approval.
