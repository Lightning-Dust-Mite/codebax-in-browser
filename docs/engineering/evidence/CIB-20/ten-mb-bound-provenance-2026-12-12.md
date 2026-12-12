# CIB-20 V2: provenance of the 10 MB growth bound (2026-12-12)

Docs only; no source changed. Question: where does the 10 MB number come from, and is it ratified?
Sources are read from `origin/mvp-1.1` and cited by path; live Jira and the founder item 17 text were not re-read (NOT_VERIFIED).

## Two different 10 MB numbers

1. **Per-cycle incremental memory: "incremental memory at or below matched control plus 10 MB".**
   Origin: ADR-0002 (`docs/discovery/adr/0002-runtime-topology.md`, added 2026-12-02 in `3b3da6fb`; the V2 release-criterion wording is carried in `benchmarks/mvp1/V2-RESULTS.md`). It was refined on 2026-12-09 (`b85eef1c`) by a founder ruling to use a lifecycle-matched, alive-process control. V2-RESULTS itself notes the 10 MB tolerance "exceeds the largest observed residual, so this test is weak". This is a registered V2 criterion, preserved unchanged by the amendment. It applies to the offscreen create/close probe, not to the 100-navigation session.
2. **100-navigation head/tail growth bound: mean of the last 10 navigations minus mean of the first 10 must not exceed 10 MB** (plus ten consecutive strictly increasing samples as the monotonic rule).
   Origin: `benchmarks/mvp1/V2-RESULTS.md`, section "Growth-run parameters, 2026-12-09": "Proposed operationalisation, founder to ratify. CIB-20 states only 'no monotonic growth over 100 cycles'." The 10 MB figure was chosen by the implementer when operationalising that sentence; it reuses the magnitude of number 1 and has no independent derivation (no variance study, no noise floor) in the repository. Implemented in `tools/bench/src/session-growth.ts` and `chunked.ts` (`parametersRatified: false`).

## Ratified or not

- Not ratified in the sense of a recorded founder ratification: V2-RESULTS says "the founder has NOT ratified"; every `growth.json` carries `parametersRatified: false`; the 1.0 ledger row (`docs/engineering/MIGRATION-LEDGER`-style V2 row in `MVP1.0-ACCEPTANCE-LEDGER.md`) names founder item 17 as pending.
- Conflicting later wording: `docs/engineering/V2-REMAINING-PLAN.md` (update 2026-12-10) and `current-build-arms-rep3-2026-12-10.md` call the bound an "initial operational parameter approved 2026-12-10 subject to independent methodological verification" and not final-ratified. No durable founder decision record for that approval was found by `git grep` on mvp-1.1; the independent methodological review (founder item C6) is NOT_RUN. Treat it as provisional. This note does not ratify it and a result against it is not a ratified V2 verdict.

## What the measurements say (separately from the bound)

Whole-browser-tree `tree@pre` net growth, 100 navigations, Chrome for Testing 143, printed verdicts as produced (evidence: `current-build-arms-rep3-2026-12-10.md`, `v2-product-path-control-replicate-2026-12-10/`, `current-build-arms-idle-storage-2026-12-11.md`, `v2-product-path-mvp10-head-2026-12-12/`):

| Arm | n | tree@pre net (MB) |
|---|---|---|
| Control (no extension) | 3 | +2.5, +8.1, +6.4 |
| Idle (extension loaded, no index) | 3 incl. storage arm | +3.7, +5.3, +3.2 |
| Active, older build | 2 | +18.7, +15.6 |
| Active, current mvp-1.1 build | 3 | +0.1, +10.4, +14.0 |
| Active, mvp-1.0 head `e4a49fc1` | 1 | +10.1 |

Observations (descriptive, no inferential statistic, n is 1 to 3): the no-extension control already grows +2.5 to +8.1 MB, so a 10 MB bound leaves little margin above harness noise; the active-arm range (+0.1 to +18.7) overlaps both the bound and the control range; growth is concentrated in browser and GPU processes, `renderer+ext` growth is +0.0 in every arm, and `ext@post_+0s` is negative in the active arms. Attribution to the extension is NOT_VERIFIED. The single mvp-1.0 run (+10.1) is 0.1 MB over the bound, inside run-to-run spread (+0.1 to +14.0 on the same build).

## Status labels

- 10 MB bound ratified: **NOT_VERIFIED** (no ratification record found; later text says provisional approval).
- Measured results against the bound: FAIL for 5 of 9 active-arm runs, printed PASS for the others; all under unratified parameters.
- Product-level V2: **NOT_VERIFIED**. Independent statistician review (C6): **NOT_RUN**.
- Not asserted: any PASS, any leak finding, any attribution.
