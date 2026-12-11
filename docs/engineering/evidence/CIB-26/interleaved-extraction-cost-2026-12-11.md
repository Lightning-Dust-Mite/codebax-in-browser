# CIB-26 interleaved extraction cost of the 5 ms yield, 2026-12-11

Scope: PR #567 recorded the uncancelled extraction cost of the shipped 5 ms yield (PR #565, `EXTRACT_YIELD_MS` 25 to 5 in `apps/extension/src/tar.ts`) as noisy: shipped control median 1777.8 ms (n=5, loaded host) against 25 ms baselines of 1166.4 ms (n=5) and 1285.7 ms (n=15); PR #565 claimed +15.5%. This note records one interleaved run, n=15 per arm, using the same harness and parameters. No product, harness or lane code was changed and neither build was rebuilt. No ticket-level verdict is given; CIB-26 stays open.

## 1. Setup

| Item | Value |
|---|---|
| Shipped arm (5 ms) | `cbx-ext-yield5` `.output/chrome-mv3`, extension tree sha256 `7c35a129...` (harness `treeSha`, identical in all three shipped jobs) |
| Baseline arm (25 ms) | `cbx-ext-cancel-after` `.output/chrome-mv3`, tree `43912dbb...` (identical in all three baseline jobs) |
| Control definition | Same as `cib26-shipped-ctl` and `cib26-ctl-base15`: `CANCEL_DOWNLOAD_OFFSETS=100 CANCEL_EXTRACT_OFFSETS=3000 CANCEL_REPS=5`, `tierATiming.mjs cancelLoad`; the cancel fires at +3000 ms, after extraction finished, so each extract-phase run is one uncancelled extraction of the 8,157,094 byte, 20,000 file tarball. Report outcome `incomplete` by design |
| Interleaving | Six lane jobs of 5 reps, one heavy job at a time, run in the order base-1, ship-1, base-2, ship-2, base-3, ship-3 (start times 08:12:28, 08:14:05, 08:15:42, 08:17:20, 08:18:57, 08:20:35 local, about 97 s apart). Jobs 2 to 6 were registered paused and resumed one at a time to force the alternation, because the lane picks equal jobs by name |
| Lane jobs | `cib26-il-base-1`, `cib26-il-ship-1`, `cib26-il-base-2`, `cib26-il-ship-2`, `cib26-il-base-3`, `cib26-il-ship-3` (ports 9631 to 9642). `cib26-il-ship-3r` was registered as a spare, never ran, and is left paused |
| Machine | Intel i7-8850H, 12 logical CPUs, 16 GiB, Darwin 24.6.0 x64, Chrome 143.0.7499.4, offline mode with local TLS fixture |

## 2. Load during the run (NOT an idle machine)

`memory-admission.py check --weight heavy` returned ADMIT (pressure 1, load per core 0.6). The host was not idle: two foreign node processes (a CIB-32 worktree test process and an older `/tmp/rev550` e2e process, about 100% CPU each, started before this run and not touched) ran throughout, and an earlier 10 minute wait showed no change. The 1-minute load average sampled every 20 s during the six jobs ranged 6.3 to 8.1 (about 0.5 to 0.7 per core, below the 1.0 per core threshold set for this run). This is the same load level as the PR #567 shipped control, so absolute values are not idle-machine values. Interleaving makes both arms share it; the sampled load shows no trend across the six jobs (`load-samples.log`).

## 3. Results

Method M (worker marks): `indexing` mark `perfMs` minus `extracting` mark `perfMs`. Method P (polled transitions): `indexing` minus `extracting` `atMs`. All 30 extract-phase runs were in phase (`phaseAtFire: indexing`), invariants `ok: true` in all six jobs.

| Arm | Method | n | min | Q1 | median | Q3 | max | IQR |
|---|---|---|---|---|---|---|---|---|
| 25 ms baseline | M | 15 | 1086.2 | 1104.0 | 1123.1 | 1140.6 | 1201.9 | 36.7 |
| 5 ms shipped | M | 15 | 1628.7 | 1666.9 | 1697.8 | 1713.9 | 1736.7 | 47.0 |
| 25 ms baseline | P | 15 | 1097 | 1111.0 | 1125 | 1147.0 | 1193 | 36.0 |
| 5 ms shipped | P | 15 | 1665 | 1698.0 | 1734 | 1763.5 | 1794 | 65.5 |

Median ratio (shipped over baseline), Method M: 1697.8 / 1123.1 = 1.512 (+51.2%). Method P: 1734 / 1125 = 1.541 (+54.1%).

Paired by slot (job k, rep i of shipped over the same slot of baseline, 15 pairs), Method M: min 1.404, Q1 1.474, median 1.499, Q3 1.531, max 1.564. Method P: median 1.530, range 1.464 to 1.605. Per-job-pair median ratio, Method M: 1.483, 1.508, 1.515. The arms do not overlap: the slowest baseline run (1201.9 ms) is faster than the fastest shipped run (1628.7 ms).

Within-arm drift: Method M job medians were baseline 1108.4, 1127.5, 1120.9 and shipped 1643.5, 1700.1, 1698.4 ms. The spread inside an arm (about 40 to 50 ms IQR) is small against the 575 ms gap between arms.

Comparison with earlier non-interleaved controls (Method M medians): shipped 1531.4 (`cib26-ctl-A`, n=5), 1777.8 (`cib26-shipped-ctl`, n=5), 1697.8 (this run, n=15); baseline 1166.4 (n=5), 1285.7 (n=15), 1123.1 (this run, n=15). The shipped tree spans about 1530 to 1780 ms and the baseline about 1120 to 1290 ms across sessions, so session-to-session drift is of the order of 10 to 15%, which is why a same-session interleaved comparison matters. PR #565's +15.5% (and the reviewer's recomputed +19%) is not reproduced here by any measure.

## 4. Statuses

| Item | Status |
|---|---|
| Interleaved n=15 per arm, same fixture and harness, both trees as built | PASS as measured (`cib26-il-*`, 6 of 6 jobs complete, 30 of 30 extract runs in phase) |
| Idle machine | NOT_VERIFIED. Load average 6.3 to 8.1 on 12 CPUs with two foreign node processes at about 100% CPU; admission ADMIT; load per core below 1.0 |
| Measured extraction-cost increase of 5 ms over 25 ms (median M) | +51.2% (paired-by-slot median +49.9%; P median ratio +54.1%) |
| Architect's proposed 10% design guard | The measured increase is 51.2%, which is 41.2 percentage points above the 10% value; as a number, 5 ms exceeds the guard on this machine, fixture and load. The guard is a design guard, not a ticket criterion; no ticket verdict is given |
| Other hardware, headed Chrome, low-end devices, other tarballs, Firefox, Safari | NOT_VERIFIED |
| Owner decision on the trade-off (KEEP, SIMPLIFY or REVERT) | NOT_RUN here |

## 5. Raw data and provenance

The user home directory is replaced by `~` and `/private/tmp` by `/tmp`. The `/tmp/cbx-cib26-cancel/<job>/` paths inside the files are retained as recorded and are not repository paths.

- `docs/engineering/evidence/CIB-26/interleaved-extraction-cost-2026-12-11/cib26-il-{base,ship}-{1,2,3}/cancel-load.json`
- `.../summary.json` (per-arm values, quartiles, ratios), `.../analyze.py` (the script that produced it, reads `/tmp/cbx-cib26-cancel/<job>/cancel-load.json`), `.../load-samples.log` (uptime samples, 20 s apart)

Original files: `/private/tmp/cbx-cib26-cancel/cib26-il-{base,ship}-{1,2,3}/cancel-load.json`. The load log marks the end of `ship-3` as soon as the report file first appeared (the harness writes it incrementally), so its samples for that job stop early; `ship-3` completed at 08:21:56 local, with load average 8.1 at 08:21. The `base-1` start line is also late because the lane started that job before the sampler.
