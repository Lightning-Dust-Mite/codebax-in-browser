# CIB-20 V2 offscreen reclamation: typed-harness run, 2026-12-09

**Label (mvp-1.0 copy):** measured on an mvp-1.1 head (harness `bed16034`, Chrome for Testing 143.0.7499.4). It counts for MVP 1.0 only after a re-measure on a mvp-1.0 head; until then it is traceability evidence, not 1.0 acceptance evidence. The "matched control" reading it refers to is in `../v2-matched-control-2026-12-09/` (#413) and the ADR-0002 amendment (#387, own PR).

Raw results of one run per mode of `tools/bench run-v2` (schema v1), plus the analysis script and its output.
Status of the CIB-20 acceptance criterion on this probe: **PASS (alive-level 31 MB reading); keepalive FAIL (0/10) under the literal 10 MB reading; NOT_VERIFIED as product result** (see Caveats).

Note: the Jira text says evidence goes in `benchmarks/`; this evidence lives under `docs/engineering/evidence/` instead.

## Provenance

- Harness commit recorded in every file: `bed16034817d54ea314a2a196d62bb42bacf5e66` (`provenance.gitCommit`); harness `@codebax/bench run-v2.ts`.
- Browser: **Google Chrome for Testing 143.0.7499.4**, headless, x64. Not branded Chrome 158 (the shipping target): branded Chrome 137 and later ignores `--load-extension` (see merged #384 and #385), so the extension cannot be loaded there. Two earlier branded-Chrome attempts loaded no extension and are not part of this evidence.
- Host: Intel i7-8850H, 6 cores / 12 threads, 16 GB, macOS 15.7.9, Node v24.20.0, pyright build `sha256:f1227e0146c44a87`.
- Metric: macOS `footprint` per process of the browser tree (MB treated as MiB). "ext" = the `renderer+ext` process (extension service worker plus offscreen document); "whole" = sum of all browser processes.
- Files: `v2-reclaim-{control,normal,keepalive,close-during,cancel}.json` (10 cycles each). Every file: `outcome: complete`, `settle.settled: true`, `settle.unreliableSamples: 0`, `cleanupFailures: []`.
- Redaction: the five JSON files were searched for `/Users/`, the host username, `/private/` and `/var/folders`; there were no matches, so they are copied byte-for-byte unredacted.

## Reproduce

```
python3 analyze_v2_reclaim.py .   # run in this directory; output is analysis.txt
```

## Pre-registered criteria used (not tuned)

Sources: Jira CIB-20 acceptance, and the registered definition in `benchmarks/mvp1/V2-RESULTS.md`.

1. CIB-20: "release <= 30 s in >= 9/10 cycles and no monotonic growth".
2. Released (V2-RESULTS): ext-process footprint <= control ext footprint + 10 MB, or the process is gone (counted 0).
3. The 30 s limit equals `BUDGETS.releaseMs` in `tools/bench/src/budgets.ts`.

Ambiguity, reported both ways: the control's extension process exits by +30 s (most plausibly the idle service-worker timeout, a confound that is not offscreen reclamation), so "control at the same time" is 0 at +30 s. The V2-RESULTS typed-rerun reading uses the control's alive level (21 MB), giving 31 MB. The literal reading gives 10 MB. Both are shown side by side; neither is ranked above the other.

## Results (ext-process MB; cycles 1-10; sampled at +0, +10, +20, +30, +45 s after close)

| Mode | pre (ext) | peak (ext) | +0 s | +10 s | +20 s | +30 s | +45 s | Released <=30 s, 31 MB (V2-RESULTS typed-rerun reading) | Released <=30 s, literal 10 MB threshold |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| control | 22 | n/a | 21 | 21 | 21 | 0 (exited, 10/10) | 0 | n/a | n/a |
| normal | 22 | 86-98 | 70-82 | 28-29 | 28-29 | 0 (exited, 10/10) | 0 | 10/10 (cycles 2-10: 9/9) | 10/10 |
| close during analysis | 22 | 85-88 | 70-72 | 27-29 | 27-29 | 0 (exited, 10/10) | 0 | 10/10 (9/9) | 10/10 |
| cancel mid-run | 21-22 | 85-87 | 70-72 | 29 | 29 | 0 (exited, 10/10) | 0 | 10/10 (9/9) | 10/10 |
| keep-alive (measurement-only ping; process kept alive) | 22, then 25-29 | 83-87 | 68-71 | 25-29 | 25-29 | 25-28 | 25-28 | 10/10 (9/9) | 0/10 (stays 25-28 > 10) |

Whole-browser footprint at +45 s per cycle (MB):

- control: 202 in all 10 cycles.
- normal: 208 (cycles 1-7), 201 (cycles 8-10).
- close during analysis: 201-202.
- cancel: 203 in all 10 cycles.
- keep-alive: 229-230 in all 10 cycles.

Release was already complete at the first post-close sample after +0 s (+10 s): ext fell from 70-82 MB to 27-29 MB in 40/40 offscreen-mode cycles of normal, close-during, cancel and keep-alive (25-29 MB). The sampling grid is 10 s, so the release time is known only to be in (0, 10] s. The earlier PR #13 typed run (`V2-RESULTS.md`) saw some cycles hold about 70 MB until +20 to +30 s; this run did not. Release timing therefore varies between runs and one run per mode does not bound it.

## Criteria status

| Criterion | Status | Evidence |
| --- | --- | --- |
| Release <= 30 s in >= 9/10 cycles, per mode (31 MB, V2-RESULTS typed-rerun reading) | PASS (probe) | normal 10/10, close-during 10/10, cancel 10/10, keep-alive 10/10 (`analysis.txt`, line "released (alive-level thr)") |
| Same, literal reading (10 MB) | PASS for normal/close-during/cancel (process exited); FAIL for keep-alive 0/10 | in keep-alive the live process sits at 25-28 MB, 4-7 MB above the control's alive level of 21 MB. This residual is real; it is not offscreen footprint above ~7 MB |
| No monotonic growth across cycles, live process | PASS (probe, 10 cycles) | keep-alive: ext at +45 s 28, 25, 25, 25, 25, 25, 25, 25, 26, 25; whole at +45 s flat 229-230; step sequence from cycle 2 is not monotonic (net -1 MB). One process restart between cycles 1 and 2 (ext pre 22 to 29, then 25) |
| No growth in the respawning modes | NOT_VERIFIED | the extension process exits each cycle, so those modes cannot show cross-cycle leakage; whole at +45 s is 201-208 (normal), 201-202 (close-during), 203 (cancel), no upward trend |
| Cancel mid-run reclaimed | PASS (probe) | cancel 10/10 (31 MB reading) |
| Close during analysis reclaimed | PASS (probe) | close-during 10/10 (31 MB reading); per the raw events, close (or cancel) fired about 1.4 s after the `analysis_mid` event and before `analyzer_done`; which analyzer phase (initialization, indexing, queries) was running is not recorded |
| Measurement validity | PASS | all five files `outcome: complete`, `settled: true`, `unreliableSamples: 0`, `cleanupFailures: 0` |
| 100 navigation cycles on a supported page | NOT_RUN | `NAV_CYCLES` scenario of the product path not run; only 10 offscreen create/close cycles were measured |
| Headed Chrome with other extension frames open | NOT_RUN | this run is headless with no other extension frames |
| Second tab same snapshot, no duplicate analyzer | NOT_RUN | needs product code |
| Analyzer context has no network (capture test) | NOT_RUN | not measured |
| 30 MiB idle budget per tab | NOT_VERIFIED | whole-browser footprint of a throwaway probe, not a per-tab product measure |

## Caveats

- One run per mode, 10 cycles each, one machine (x64 Intel, 16 GB), headless Chrome for Testing 143, not the shipping Chrome. No variance estimate is possible from n=1 runs.
- The "released" outcome for normal, close-during and cancel is largely the extension process exiting by +30 s, which the control also does without any offscreen document. The +10 s drop to 27-29 MB is consistent with reclamation on close, and it is visible in all four offscreen modes. Keepalive mode shows the drop occurs without a service-worker exit (about 69 to about 25 MB by +10 s). No mode leaves the document open, so cleanup after analysis is not separated from close.
- The keep-alive ping is a measurement device only; the product must not keep its service worker alive.
- This probe is a throwaway analyzer, not the product analyzer path. No claim is made about a Python engine or any product behaviour.
- The 100-navigation growth run from CIB-20 was not run; the growth result above covers 10 cycles only.
