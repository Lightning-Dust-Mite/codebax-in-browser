# CIB-16 reconciliation, 2026-12-10

Ticket: CIB-16 "[MVP0][bench] Browser runtime benchmark harness and budget calibration". Jira (read live 2026-12-10, description; the ticket has zero comments, read only): status To Do, unassigned, parent CIB-1, 13 merged GitHub PRs in the Development field, no fix-version change. Nothing was transitioned or commented. Tracker slice of this ticket: typed benchmark harness baselines with variance (heavy).

Revision: citations were read at `origin/mvp-1.1` `a3cccef8` and re-verified after merging `origin/mvp-1.1` `49f326c0` into this branch (`git diff a3cccef8 49f326c0` is empty for every cited file; the 11 new commits touch `tools/chrome-e2e/` only). Statements about `workloads.json` are as of `49f326c0`. No earlier per-ticket CIB-16 reconciliation exists in `docs/engineering/evidence/RECON-2026-12-09/`.

Scope: docs only. No build, test, browser or network request was run, and no heavy lane work was started. PASS means committed evidence at this revision covers the criterion as written; the measurements were taken by their authors on the dates cited and were NOT re-run. No hosted-CI result is relied on for any PASS. A partly met criterion is split into a PASS row and a NOT_VERIFIED or NOT_RUN row.

Objective (verbatim): "reproducible harness (Playwright + CDP) measuring CPU, memory (per-process), startup, long tasks, bundle sizes, page-load delta on fixture pages; baseline variance; 10k/100k/1M LOC fixtures; Rust/WASM vs TS microbench including boundary cost." Acceptance (verbatim): "baseline numbers with variance, budgets confirmed or proposed revision with evidence; limitations stated. Constrained-hardware method documented (CPU throttle). **Heavy:** admission check first."

## What exists versus what the ticket asks

Records that exist in the repository (all single-machine: Intel i7-8850H, 16 GiB, macOS 15.7.9, Chrome for Testing 143):

| Record | n | Variance statistic recorded | Location |
|---|---|---|---|
| V1 click-to-paint probe, transports A/B/C, headless, 4x CPU throttle | 10 / 30 / 30 clicks | none beyond raw clicks; status NOT_VERIFIED | `benchmarks/mvp1/V1-RESULTS.md` L3, L10; raw `benchmarks/mvp1/v1-data/{A,B,C}-headless.json` |
| V1 headed harness (nearest-rank P50/P95, max, cold groups) | 0 (harness only) | would record per-group P50/P95/max | `benchmarks/mvp1/v1h/V1-HEADED.md` L3, L18-20 |
| V2 offscreen reclamation, plain-JS harness, per-process `footprint` | control 5, normal 10, close-during 5, cancel 5 (headless); headed normal 5, headed control 3 | per-cycle samples, no inferential statistic | `benchmarks/mvp1/V2-RESULTS.md` L3, L16-24; raw `benchmarks/mvp1/v2-data/` |
| V2 reclamation, typed harness `tools/bench` | one bounded run per mode, 10 cycles | per-cycle samples | `tools/campaign/workloads.json` entries `v2-reclaim-*`; matched-control `docs/engineering/evidence/CIB-20/v2-matched-control-2026-12-09/` |
| V2 100-navigation product-path sessions | control 3, idle 2, active older build 2, active current build 3 | per-arm net growth, longest increasing run, range per kind; "descriptive only, no inferential statistic" | `docs/engineering/evidence/CIB-20/current-build-arms-rep3-2026-12-10.md` L69-88 |
| Cold lookup, worker stopped | 20 per condition (4 conditions) | median, P95, max | `docs/engineering/evidence/CIB-143/cold-lookup/README.md` L9-10 |
| Cold SW click path (MVP0) | 2 | none | `docs/discovery/RESULTS.md` L126-133 |

## Criteria

| # | Criterion | Status | Evidence (file, lines, revision `a3cccef8`) | Gap and exact owner action |
|---|---|---|---|---|
| 1a | Reproducible typed harness (Playwright + CDP) for V2 offscreen reclamation | PASS | Typed harness `tools/bench` (`package.json` scripts typecheck, test, build; `src/run-v2.ts`, `sampler.ts`, `collector.ts`, 21 files under `tools/bench/test/`), registered as lane jobs in `tools/campaign/workloads.json` (`v2-reclaim-*`). CDP use: `benchmarks/mvp1/run_v1.mjs:36`, `benchmarks/mvp1/v1h/run_v1_headed.mjs:198`. | none for the criterion as written |
| 1b | A general fixture-page harness (CPU, startup, long tasks, page-load delta) | NOT_RUN | `tools/bench/src/scenarios.ts` and `budgets.ts` cover V2 offscreen reclamation only; no fixture-page scenario located. | Heavy lane; see rows 3 to 7 and the lane table. |
| 2 | Per-process memory | PASS | `benchmarks/mvp1/V2-RESULTS.md` L10-12 (macOS `footprint` per process of the browser tree, whole-tree and renderer/extension kinds); typed successor in `tools/bench/src/sampler.ts`. | Linux and Windows measurement not implemented (macOS `ps`/`footprint` only, per the `workloads.json` description). Accept as a stated limitation or add: owner decision. |
| 3 | CPU | NOT_VERIFIED | No CPU-time sampling series found in `tools/bench/src` or `benchmarks/mvp1`. CPU appears only as a throttle input (row 8). | Owner action: either DEFER (trigger: Gate for CPU budget is needed) or request a CPU sampler in `tools/bench`. |
| 4a | Startup: service-worker cold start | PASS | `docs/discovery/RESULTS.md` L126-133 and CIB-143 `cold-lookup/README.md` L9-10. | none for the criterion as written |
| 4b | Startup: extension or content-script startup on a page | NOT_VERIFIED | Not located in any record. | Heavy lane (browser); see lane table below. |
| 5 | Long tasks | NOT_RUN | Only a capability probe (`benchmarks/mobile-probe/probe.js:377`, `perf.longtask`); no long-task measurement on a fixture page. | Heavy lane; needs a typed scenario in `tools/bench`. Owner decision whether still wanted after CIB-143 phase timing. |
| 6 | Bundle sizes | PASS | Enforced in the build: `apps/extension/src/gates/size-gate.ts:7` (bootstrap 5 KiB gzip), `:47` (50 KiB), `:55` (lazy 20,480 B), `:81` (offscreen 1,600,000 B); measured values `apps/website/site-content/docs/evidence/size-budgets.md` L23 onward; CIB-143 `cold-lookup/README.md` L14 (`lazy.js` 18,530 B gzip). | Doc drift, not a failure: `size-budgets.md` L15 still says the lazy limit is 17,920 B while `size-gate.ts:55` is 20,480 B. A docs-only correction PR is available to any worker. |
| 7 | Page-load delta on fixture pages | NOT_VERIFIED | CIB-143 `cold-lookup/README.md` L12 (Tier A pass overhead NOT_VERIFIED) and L13 (click to paint NOT_VERIFIED); `docs/engineering/evidence/CIB-143/tier-a-timing/README.md` (informational, one machine, developer preview build). No page-load delta with and without the extension. | Heavy lane; unmeasured. |
| 8a | CPU throttle method used and recorded | PASS | 4x `Emulation.setCPUThrottlingRate`: `benchmarks/mvp1/V1-RESULTS.md` L10, `benchmarks/mvp1/run_v1.mjs:36`; rate recorded per run, `benchmarks/mvp1/v1h/run_v1_headed.mjs:133` ("page target only; not the extension"). | none for the criterion as written |
| 8b-i | Standalone CPU-throttle method document | NOT_VERIFIED | The extension-side throttle limitation is stated only in code (`run_v1_headed.mjs:133`); no method note exists. | Owner action: approve a one-page method note (doc-only) or DEFER. |
| 8b-ii | Run on a real low-end device | NOT_RUN | No such run in any record. | Heavy lane (admission first); owner decides schedule or DEFER. |
| 9 | Baseline variance | NOT_VERIFIED | The records in the table above give counts and ranges; no confidence interval, spread statistic or pre-registered minimum n for a baseline exists. The rep3 record itself says n = 3 per arm is too few and the statistician review (founder item C6) is NOT_RUN (`current-build-arms-rep3-2026-12-10.md` L11-13). | Founder item C6 (independent statistician review) and a ratified minimum-n rule. Heavy replicates only after that. |
| 10a | Baseline numbers for V1 click path, V2 reclamation, cold lookup | PASS | The measured numbers in the table above, each with its own n and limits. | none for the criterion as written |
| 10b | Baseline numbers for CPU, long tasks, page-load delta | NOT_VERIFIED | None exist (rows 3, 5, 7). | See rows 3, 5, 7. |
| 11 | 10k / 100k / 1M LOC fixtures | NOT_RUN | The only sized real repository measured is 25,059 LOC (`docs/discovery/RESULTS.md` L121). ADR-0006 L50 lists 25k, 100k and 500k LOC performance as "Still NOT_VERIFIED". No 10k/100k/1M fixture generator found. | Heavy lane. Owner action: choose the fixture ladder (ADR-0006 says 25k/100k/500k; ticket says 10k/100k/1M) and record the decision before any run. |
| 12 | Rust/WASM versus TS microbench incl. boundary cost | NOT_RUN | `docs/discovery/RESULTS.md` L61-68 records ty_wasm artifact size and worker lifecycle (compile, instantiate, per-fixture query ms); no JS-WASM boundary-cost microbench and no same-task TS comparison. | Owner decision: DEFER with trigger "a Rust/WASM analyzer enters scope", or schedule. |
| 13a | Accepted budgets are recorded and not relaxed | PASS | `tools/bench/src/budgets.ts` L2-13 (30 MiB idle per tab, release 30 s, cancel ack 250 ms, 0 idle polls, 0 telemetry); `docs/discovery/adr/0002-runtime-topology.md` L42-44: the CIB-16/CIB-20 amendment relaxes no budget. | none |
| 13b | Budgets confirmed, or a revision proposed, with evidence | NOT_VERIFIED | Cold-click 100 ms: measured path FAIL (146 ms, CIB-143 `cold-lookup/README.md` L9). 30 MiB idle: V2 NOT_VERIFIED (`V2-RESULTS.md` L3). | No budget is confirmed by sufficient evidence and none is revised. Owner/founder: after rows 9 and 11, either confirm each budget or file a revision packet. |
| 14 | Limitations stated | PASS | Each record states its own limits: `V2-RESULTS.md` L3-8 and the last section, `V1-RESULTS.md` L3, `current-build-arms-rep3-2026-12-10.md` L11-13, L59 ("unperturbed" NOT_VERIFIED). | none |
| 15 | Heavy: admission check first | NOT_VERIFIED | Policy and tooling exist (`docs/engineering/HEAVY-LANE-SCHEDULING.md`; `v1h/V1-HEADED.md` L30-33; rep3 record L50-52 says jobs were heavy and the control job was refused by the disk gate before starting). Per-run admission output was not retained in the repo. | none required; no heavy work was started for this record. |

## Heavy-lane work not yet run (all NOT_RUN unless stated)

Harness commands and lane job names present in the registry at this revision (`tools/campaign/workloads.json`, `docs/engineering/CAMPAIGN-DISPATCH.md` heavy-workload table):

- Typed bench, V2 reclamation: `node tools/bench/dist/run-v2.js --mode <mode> --cycles 10`; jobs `v2-reclaim-control`, `v2-reclaim-control-keepalive`, `v2-reclaim-normal`, `v2-reclaim-keepalive`, `v2-reclaim-close-during`, `v2-reclaim-cancel`. Single bounded runs exist; replicates for a variance statement are NOT_RUN.
- 100-navigation product path: `tools/chrome-e2e/productPathRun.mjs`; jobs `v2-product-path-session`, `v2-product-path-session-control`, `v2-product-path-session-idle`, `v2-product-path-session-idle-storage`. n = 2 to 3 per arm exists; the statistician review and any larger n are NOT_RUN.
- Cold click, founder protocol (at least 200 headed runs, 4x throttle, real github.com): job `cold-click` (`coldClickRunner.mjs --resume --runs 200`) and `benchmarks/mvp1/v1h/run_v1_headed_all.sh --launch`: NOT_RUN (`V1-HEADED.md` L3, CIB-143 `cold-lookup/README.md` L11).
- Golden journeys: jobs `golden-typescript-g1`, `golden-python-g1`, `golden-python-live`; `golden-firefox-lane` and `mobile-g3` are UNAVAILABLE by registry. These are correctness lanes, not performance baselines; they supply no CIB-16 number.
- `cib144-g2-live`: NOT in `tools/campaign/workloads.json` at `49f326c0` (NOT_VERIFIED as a lane job). Related committed evidence: `docs/engineering/evidence/CIB-144/live-g2-2026-12-10.md` (live G2 golden run, report PASS 9, NOT_RUN 4; a correctness run, not a baseline).
- `cib26-cancel-*`: the driver is now merged (`tools/chrome-e2e/cancelLoad.mjs`, `cancelLoad.test.mjs`, phase `cancelLoad` of `tierATiming.mjs`; measures cancel-to-ACK against the 250 ms budget, in-phase runs only) but there is still NO `cib26-cancel-*` entry in `tools/campaign/workloads.json`, so it is not a registered lane job (NOT_VERIFIED as a job; any run of it is NOT_RUN). Earlier evidence: `docs/engineering/evidence/CIB-154/cancel-yield/`.
- Not yet existing as any harness: fixture ladder (row 11), long-task and page-load scenarios (rows 5, 7), WASM boundary microbench (row 12), CPU sampler (row 3).

## Recommendation: KEEP_OPEN

CIB-16 has a working, typed, tested harness for V2 reclamation, per-process memory numbers, bundle-size gates and a documented 4x throttle used in the V1 probe. It does not yet have what the ticket's acceptance asks for: baseline numbers with variance across the stated metrics (rows 3, 5, 7, 9, 10b, 11, 12 are NOT_VERIFIED or NOT_RUN) and budgets confirmed or revised with evidence (row 13b). It must not be closed as fully passing. Nothing in this record is a PASS for a budget being confirmed.

Exact owner actions, in order: (1) decide DEFER or schedule for rows 3, 5, 7 and 12 and record owner and trigger on the ticket; (2) choose the fixture ladder for row 11; (3) ratify a minimum n and run the independent statistician review (founder item C6) for row 9; (4) then run the heavy replicates behind `memory-admission.py check --weight heavy`. Small light follow-ups available now: correct `size-budgets.md` L15, and write the one-page CPU-throttle method note for row 8.

Jira is unreconciled with the repo: the ticket is To Do with no comments although 13 merged PRs are linked. No Jira write was made; the coordinator or owner should add the status note.
