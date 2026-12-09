# CIB-20 V2 re-measure, measured on the code of mvp-1.0 commit bba7c8b4, 2026-12-09

First V2 evidence taken on the mvp-1.0 line. **PASS (keep-alive against the lifecycle-matched control, per the ADR-0002 amendment); keep-alive FAIL (0/10) under the literal 10 MB reading (history, retained); NOT_VERIFIED as a product result.** The probe is the throwaway offscreen reclaim harness, not the product analyzer.

## What was run

One run per mode through the campaign lane (jobs `v2-mvp10-<mode>`, window 30 min, batch, heavy), 10 cycles each, headless:

```
node tools/bench/dist/run-v2.js --chrome <Chrome for Testing binary> --pyright <pyright build dir> \
  --mode <control|control_keepalive|normal|keepalive|close_during|cancel> --cycles 10 --out v2-mvp10-<mode>.json
```

- Harness revision recorded in every file: **`bba7c8b4`** (`provenance.gitCommit`): measured on the code of mvp-1.0 commit `bba7c8b4`, which was the branch head when the detached measurement worktree was created (the #418 merge); the branch advanced during the run sequence (#421 to #426) and later commits touch `tools/bench` (including a refactor that extracts the ps and footprint runner from `run-v2`). The measurement code that produced these files is `bba7c8b4`; the `compare-matched` CLI was built from mvp-1.0 commit `1011047c`, and `compare-matched.txt` is the complete output (header, verdict and all 10 cycle rows) of `node tools/bench/dist/compare-matched.js <keepalive> <control_keepalive>` at `1011047c` (the head I branched from before merging later commits).
- Browser: Google Chrome for Testing 143.0.7499.4, headless, x64 (branded Chrome 137 and later ignores `--load-extension`, so the probe cannot be loaded there). Host: Intel i7-8850H, 6 cores / 12 threads, 16 GB, macOS 15.7.9, Node v24.20.0, pyright build `sha256:f1227e0146c44a87`.
- Metric: macOS `footprint` per process; "ext" = the `renderer+ext` process (extension service worker plus offscreen document).
- All six files: `outcome: complete`, `settle.settled: true`, `unreliableSamples: 0`, no cleanup failures, 10 cycles, headed false. The raw JSON was searched for `/Users/`, `/private/`, `/var/folders` and the host username: no matches.
- Files: `v2-mvp10-{control,control_keepalive,normal,keepalive,close_during,cancel}.json`.

## Reproduce

```
python3 -I analyze_v2_mvp10.py .                      # in this directory; output is analysis.txt
pnpm --filter @codebax/bench build                    # from the repository root
node tools/bench/dist/compare-matched.js \
  docs/engineering/evidence/CIB-20/v2-mvp10-head-2026-12-09/v2-mvp10-keepalive.json \
  docs/engineering/evidence/CIB-20/v2-mvp10-head-2026-12-09/v2-mvp10-control_keepalive.json   # compare-matched.txt
```

`analyze_v2_mvp10.py` passes `ruff check`, `ruff format --check` and pyright (0 errors).

## Thresholds (unchanged, ADR-0002 amendment of 2026-12-09)

Release at +30 s in at least 9 of 10 cycles; incremental memory at most control + 10 MB; extension process exited counts as released (0). Three readings of "control" are reported, none preferred:
- literal: the un-pinged `control` exits at +30 s (10/10 cycles), so the threshold is 10 MB;
- alive-level: the un-pinged control's alive level (median 21 MB at +20 s) plus 10 = 31 MB;
- matched: the lifecycle-matched `control_keepalive` (service worker pinged like keep-alive, no offscreen document, never exited), per cycle and offset.

## Results (ext-process MB, cycles 1-10)

| Mode | pre | peak | +0 s | +10 s | +30 s | +45 s |
| --- | --- | --- | --- | --- | --- | --- |
| control (not pinged) | 21-22 | n/a | 21 | 21 | exited 10/10 | exited |
| control_keepalive (matched) | 21-22 | n/a | 21 | 21 | 21 | 21 |
| normal | 22 | 86-87 | 71-72 | 28-29 | exited 10/10 | exited |
| keepalive | 22-27 | 83-86 | 68-70 | 25-28 | 24-27 | 24-27 |
| close_during | 22 | 86-87 | 70-72 | 27-29 | exited 10/10 | exited |
| cancel | 22 | 84-87 | 69-73 | 28-30 | exited 10/10 | exited |

Released at +30 s (count of 10 cycles), recomputed from the raw JSON by `analyze_v2_mvp10.py`:

| Mode | literal (10 MB) | alive-level (31 MB) | matched control (control + 10 MB) | process exited at +30 s |
| --- | --- | --- | --- | --- |
| normal | 10/10 | 10/10 | 10/10 PASS | 10/10 |
| keepalive | **0/10 FAIL** | 10/10 | **10/10 PASS** | 0/10 |
| close_during | 10/10 | 10/10 | 10/10 PASS | 10/10 |
| cancel | 10/10 | 10/10 | 10/10 PASS | 10/10 |

Keep-alive against the matched control (also via the repository CLI `compare-matched`, verdict PASS, released 10/10, required 9, invalid pairs none): incremental at +30 s per cycle 6, 3, 3, 3, 3, 4, 4, 4, 5, 4 MB (test 24-27 MB against a control at 21 MB). The literal 10 MB reading of keep-alive stays FAIL 0/10 as history (the live process sits 3-6 MB above an exited control counted as 0); it is retained, not rewritten.

Keep-alive growth over the 10 cycles (live process): ext at +45 s 27, 24, 24, 24, 24, 25, 25, 25, 26, 25 MB; cycles 2-10 net +1 MB, not monotonic (steps 0, 0, 0, 1, 0, 0, 1, -1); whole browser at +45 s 226-230 MB. The ext footprint before each cycle is 22 MB in cycle 1 and 24-27 MB in cycles 2-10 (27, 24, 24, 25, 24, 25, 25, 25, 26), so the live process does not return to its cycle-1 baseline; whether that is a small residual or probe warm-up is not separable with n=10.

## Criteria status

| Criterion | Status |
| --- | --- |
| Release <= 30 s in >= 9/10 cycles, matched control, keepalive | PASS (probe, n=10) |
| Same, alive-level reading, all four offscreen modes | PASS (probe) |
| Same, literal reading | PASS for normal, close_during, cancel (process exited); **FAIL 0/10 for keepalive** (history) |
| No monotonic growth, live process, 10 cycles | PASS (probe, 10 cycles only) |
| Cancel and close-during reclaimed | PASS (probe), but the matched incremental for these modes is -21 MB only because the extension process exited; exit is partly the idle service-worker timeout, so this is not an offscreen-only reclamation proof |
| Measurement validity (complete, settled, no unreliable samples) | PASS |
| 100 navigation cycles on the product path | NOT_RUN here (queued in the lane as `v2-product-path-session`) |
| Headed run with other extension frames | NOT_RUN |
| Second-tab same-snapshot behaviour | NOT_RUN (founder decision item 18 open) |
| Analyzer network isolation | NOT_RUN in this run; the hosted-CI assertion `analyzer-network-isolation` is a probe-level check on Linux Chrome for Testing, not a result of these runs |
| 30 MiB idle budget per tab on the product | NOT_VERIFIED (whole-browser footprint of a probe, not a per-tab product measure) |
| Product-level V2 | NOT_VERIFIED |

## Caveats

- One run per mode, 10 cycles, one machine, headless Chrome for Testing 143, not branded Chrome; throwaway probe analyzer, not the product; no variance estimate from n=1.
- Matched test and control were produced by the same harness commit in sequential lane windows, not interleaved.
- The keep-alive ping is a measurement device only; the product must not keep its service worker alive.
- Exit of the extension process in the other modes counts as released but is confounded by the idle service-worker timeout (the un-pinged control also exits at +30 s).
- Earlier comparable evidence (mvp-1.1 line): `docs/engineering/evidence/CIB-20/v2-reclaim-2026-12-09/` and `v2-matched-control-2026-12-09/` where present on that branch. Levels agree (peak 83-87, +10 s 25-29, matched incremental 3-7 MB); this is a different branch and harness commit and is not claimed as identical.
