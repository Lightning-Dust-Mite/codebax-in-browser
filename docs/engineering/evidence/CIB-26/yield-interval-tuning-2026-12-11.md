# CIB-26 postTask yield interval tuning (35, 40, 50 ms), 2026-12-11

Scope: `mvp-1.1` ships the `scheduler.postTask` background-priority yield with `EXTRACT_YIELD_MS = 25` (PR #575, merge `b4a83a62`). The 25 ms postTask arm measured extraction at a paired ratio of 1.221 against the 25 ms MessageChannel baseline (design guard 1.10: FAIL), and the 50 ms arm had one extract cancel `ack-timeout` (415.4 ms) with an offscreen document created (`postTask-yield-2026-12-11.md`). This note measures 35 ms, 40 ms and a 50 ms repeat with more repetitions. No product, harness or lane code was changed; the candidate arms are uncommitted one-line edits of `EXTRACT_YIELD_MS` in builds of the merged tree. No ticket-level verdict is given; CIB-26 stays open.

## 1. Setup

| Item | Value |
|---|---|
| Baseline arm (`base`) | `cbx-ext-cancel-after` build, 25 ms MessageChannel yield, harness extension tree `43912dbb1ce3` |
| `c35` | new worktree `cbx-ext-pt35` (detached at `b4a83a62`, only `EXTRACT_YIELD_MS = 35`, uncommitted), `pnpm install --frozen-lockfile` and `pnpm build` in `apps/extension` (built gate ok); extension tree `3e7414424158`; built `background.js` contains `lastYield>=35` and the `postTask` branch |
| `c40` | worktree `cbx-ext-pt40`, same with 40; extension tree `32e8e3308029` |
| `c50` (repeat) | the existing `cbx-ext-postTask50` build from the earlier note (commit `b19cafdf`, whose `apps/` tree is identical to `b4a83a62`, verified with `git diff b19cafdf b4a83a62 -- apps` being empty); extension tree `4c181cc376ea`, the same tree as the earlier c50 arm |
| Cost control | as in the earlier notes: `CANCEL_DOWNLOAD_OFFSETS=100 CANCEL_EXTRACT_OFFSETS=3000 CANCEL_REPS=5`, `tierATiming.mjs cancelLoad`; each extract-phase run is one uncancelled extraction of the 8,157,094 byte, 20,000 file tarball (outcome `incomplete` by design) |
| Interleaving | twelve lane jobs of 5 reps, one heavy job at a time, order base, c35, c40, c50 repeated 3 times (`cib26-tune-{base,c35,c40,c50}-{1,2,3}`, ports 9701 to 9724, driven by resuming one job at a time; started 10:46, finished 11:10 local). n = 15 per arm, 60 of 60 extract runs in phase, invariants `ok` in all twelve |
| Cancel runs | `cib26-tune-cancel-c40` and `cib26-tune-cancel-c50` (ports 9731 to 9734), on the arms that passed the cost bar and on the 50 ms repeat. See the deviation below |
| Machine | Intel i7-8850H, 12 logical CPUs, 16 GiB, Darwin 24.6.0 x64, Chrome 143.0.7499.4, offline mode with local TLS fixture |

Deviation from the requested plan (cancel runs): the harness refuses a plan of 50 runs (`plan of 50 runs exceeds the worker's hourly call budget`, so 10 offsets at 5 reps does not start). The cancel runs therefore use `CANCEL_REPS=5` with extract offsets +150, +300, +500, +750, +1000 ms (25 runs, the criterion's in-phase extract cancels) and a single download offset +100 ms (5 runs): 30 runs per candidate. The other download offsets (+250, +500, +1000, +2000) were NOT_RUN. The first attempt of the 50-run plan failed immediately in both jobs and produced no data.

## 2. Host load (NOT an idle machine)

`memory-admission.py check --weight heavy` returned ADMIT (pressure 1, load per core 0.6) before the batch. Two foreign node processes at about 100% CPU each were running and were not touched. The 1-minute load average, sampled every 20 s (`load-samples.log`, 148 samples, which also include a few minutes between the batches), ranged 5.9 to 11.6 on 12 CPUs (0.49 to 0.97 per core); during the cost jobs 6.3 to 11.6, during the cancel jobs 5.9 to 8.9. Absolute values are not idle-machine values; interleaving makes the arms share the load.

## 3. Extraction cost (interleaved, n = 15 per arm)

Method M: worker marks, `indexing` `perfMs` minus `extracting` `perfMs`. Method P: polled transitions.

| Arm | M median (ms) | M min / Q1 / Q3 / max | P median (ms) | M job medians (1, 2, 3) |
|---|---|---|---|---|
| base 25 ms MessageChannel | 1167.6 | 1085.9 / 1121.4 / 1220.1 / 1365.3 | 1157 | 1289.5, 1126.2, 1167.6 |
| c35 | 1433.2 | 1368.6 / 1379.4 / 1461.3 / 1532.2 | 1481 | 1433.2, 1419.2, 1452.3 |
| c40 | 1267.7 | 1176.0 / 1235.2 / 1286.5 / 1339.4 | 1312 | 1267.7, 1237.5, 1274.1 |
| c50 | 1220.1 | 1156.4 / 1192.7 / 1256.4 / 1374.3 | 1249 | 1222.9, 1202.0, 1242.0 |

| Ratio to base | Median ratio M | Paired-by-slot median M (min to max of 15 pairs) | Median ratio P | Paired-by-slot median P |
|---|---|---|---|---|
| c35 | 1.228 | 1.222 (1.007 to 1.342) | 1.280 | 1.263 |
| c40 | 1.086 | 1.080 (0.929 to 1.179) | 1.134 | 1.112 |
| c50 | 1.045 | 1.045 (0.896 to 1.204) | 1.080 | 1.092 |

The first base job (1289.5 ms median) was slower than the other two (1126.2, 1167.6); the paired-by-slot ratios compare each candidate rep with the base rep of the same job, so a slow base slot lowers that pair's ratio. The medians above are as measured, with no trimming.

## 4. Cancel latency (`dueToAckMs`, n = 5 per offset, one machine)

Both reports: `outcome: complete`, 30 of 30 `acked`, 0 out of phase, `phaseDisagreementRuns` 0, `unmeasurableOffsets` empty, `allEndedCancelled` true, `allSlotsFree` true, `offscreenNeverCreated` true (0 offscreen create calls), `scheduler.postTask` present in 30 of 30 runs.

| Phase and offset | c40 min / median / max (ms) | c50 min / median / max (ms) |
|---|---|---|
| download +100 | 3.1 / 17.5 / 26.5 | 5.4 / 16.3 / 19.0 |
| extract +150 | 38.7 / 86.7 / 126.1 | 73.9 / 113.5 / 154.5 |
| extract +300 | 81.6 / 120.0 / 131.0 | 56.5 / 112.2 / 160.5 |
| extract +500 | 81.2 / 100.2 / 130.1 | 110.9 / 148.2 / 156.5 |
| extract +750 | 82.6 / 118.6 / 120.1 | 55.2 / 66.6 / 153.5 |
| extract +1000 | 80.8 / 127.1 / 130.2 | 63.1 / 99.9 / 149.1 |

Worst extract cancel: c40 131.0 ms, c50 160.5 ms (6 of 25 c50 extract cancels were above the 150 ms target worst, none above 250 ms). The earlier `ack-timeout` at c50 extract +1000 (415.4 ms, offscreen created) did not recur in these 25 c50 extract cancels (with the earlier 15 c50 extract cancels, 1 of 40 was an ack-timeout; the cause was not investigated).

## 5. Statuses

| Criterion | c35 | c40 | c50 (repeat) |
|---|---|---|---|
| Paired median extraction ratio <= 1.10, Method M | FAIL as measured (1.222) | PASS as measured (1.080) | PASS as measured (1.045) |
| Same bar, Method P (polled transitions) | FAIL as measured (1.263) | FAIL as measured (1.112; median ratio 1.134) | PASS as measured (1.092; median ratio 1.080) |
| Every in-phase extract cancel acked and <= 250 ms (n = 5 per offset) | NOT_RUN (failed the cost bar) | PASS as measured (25 of 25 acked, worst 131.0 ms) | PASS as measured (25 of 25 acked, worst 160.5 ms) |
| `offscreenNeverCreated` true | NOT_RUN | PASS as measured | PASS as measured |

Result as measured, on a non-idle host, one machine, one fixture, n = 15 per arm for cost and n = 5 per offset for cancel: 50 ms meets both bars on both cost methods, and 40 ms meets both on Method M only (P paired 1.112 is above 1.10). 35 ms does not meet the cost bar. The step from 40 ms to 50 ms in cost is about 3.5 percentage points (Method M), so the cost bar passes at 50 ms with a margin of about 5.5 points and at 40 ms with about 2 points.

| Other item | Status |
|---|---|
| Idle machine | NOT_VERIFIED (load average 5.9 to 11.6 on 12 CPUs) |
| Cancel at the other download offsets (+250, +500, +1000, +2000) and n above 5 | NOT_RUN |
| Cancel run for 35 ms | NOT_RUN (failed the cost bar) |
| Cause of the earlier c50 `ack-timeout` | NOT_VERIFIED (not reproduced here; not investigated) |
| Effect on `scan-timeout` rates, other hardware, headed Chrome, low-end devices, other tarballs, browsers without `scheduler.postTask` | NOT_VERIFIED |
| Product change (`EXTRACT_YIELD_MS` 25 to another value) | NOT_RUN; no code was changed here |

## 6. Provenance

Raw data: `yield-interval-tuning-2026-12-11/cib26-tune-{base,c35,c40,c50}-{1,2,3}/cancel-load.json`, `cib26-tune-cancel-{c40,c50}/cancel-load.json`, `summary.json` and `analyze.py` (run `python3 -I analyze.py <dir>`; it reads `<dir>/cib26-tune-<arm>-<k>/cancel-load.json`), `load-samples.log` (uptime 1, 5, 15 minute averages every 20 s). Home directory replaced by `~` and `/private/tmp` by `/tmp` in the copied files. Original files: `/private/tmp/cbx-cib26-cancel/cib26-tune-*/`.
