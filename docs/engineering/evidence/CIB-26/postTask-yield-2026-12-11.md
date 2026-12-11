# CIB-26 background postTask yield: interleaved extraction cost and cancel latency, 2026-12-11

Scope: candidate PR #575 (`scheduler.postTask` background-priority yield with MessageChannel fallback, `EXTRACT_YIELD_MS = 25`, head `b19cafdf5cdc3c1a0d9e62f608b1267208d72dd1`) and a 50 ms fallback arm (same code, `EXTRACT_YIELD_MS = 50`, not committed anywhere), measured against the 25 ms MessageChannel baseline tree `43912dbb`. Harness and parameters as in `interleaved-extraction-cost-2026-12-11.md`. No product, harness or lane code was changed. No ticket-level verdict is given; CIB-26 stays open.

## 1. Setup

| Item | Value |
|---|---|
| Baseline arm (`base`) | `cbx-ext-cancel-after` `.output/chrome-mv3`, `EXTRACT_YIELD_MS = 25`, MessageChannel yield, harness `treeSha` `43912dbb...` |
| Candidate arm (`c25`) | worktree `cbx-ext-postTask25` at `b19cafdf` (PR #575 head), built with `pnpm install --frozen-lockfile` then `pnpm build` in `apps/extension` (all gates ok); harness `treeSha` `f6025da4...`; the built `background.js` contains the `postTask(..., {priority: "background"})` branch |
| Fallback arm (`c50`) | worktree `cbx-ext-postTask50`, same commit with only `EXTRACT_YIELD_MS = 50` (uncommitted), same build; harness `treeSha` `4c181cc3...` |
| Cost control | `CANCEL_DOWNLOAD_OFFSETS=100 CANCEL_EXTRACT_OFFSETS=3000 CANCEL_REPS=5`, `tierATiming.mjs cancelLoad`: the cancel fires after extraction, so each extract-phase run is one uncancelled extraction of the 8,157,094 byte, 20,000 file tarball. Report outcome `incomplete` by design |
| Interleaving | nine lane jobs of 5 reps, one heavy job at a time, order base-1, c25-1, c50-1, base-2, c25-2, c50-2, base-3, c25-3, c50-3 (`cib26-pt-{base,c25,c50}-{1,2,3}`, ports 9651 to 9668). n = 15 per arm |
| Cancel runs | `cib26-pt-cancel-c50` and `cib26-pt-cancel-c25` (ports 9669 to 9672): the 30-run plan (download +100/250/500/1000/2000 ms, extract +150/300/500/750/1000 ms, 3 reps, 6 s pace), the same plan as `cib26-shipped-cancel`. Run on both candidate arms |
| Machine | Intel i7-8850H, 12 logical CPUs, 16 GiB, Darwin 24.6.0 x64, Chrome 143.0.7499.4, offline mode with local TLS fixture |

## 2. Host load (NOT an idle machine)

`memory-admission.py check --weight heavy` returned ADMIT before the interleaved batch (load per core 0.8) and before the cancel runs (0.6). Two foreign node processes at about 100% CPU each ran throughout (not touched). The 1-minute load average sampled every 20 s during all jobs ranged 5.8 to 10.2 (about 0.5 to 0.85 per core); see `load-samples.log`. Absolute values are not idle-machine values; interleaving makes the arms share the load.

## 3. Extraction cost (interleaved, n = 15 per arm)

Method M: worker marks, `indexing` `perfMs` minus `extracting` `perfMs`. Method P: polled transitions. All 45 runs in phase (`phaseAtFire: indexing`), invariants `ok: true` in all nine jobs.

| Arm | Method M median (ms) | M min / Q1 / Q3 / max | Method P median (ms) | M job medians (1, 2, 3) |
|---|---|---|---|---|
| base 25 ms MessageChannel | 1138.3 | 1057.9 / 1119.8 / 1189.7 / 1241.5 | 1131 | 1133.5, 1187.1, 1138.3 |
| candidate c25 (postTask, 25 ms) | 1364.5 | 1272.5 / 1317.0 / 1472.5 / 1631.9 | 1416 | 1303.1, 1501.6, 1347.8 |
| fallback c50 (postTask, 50 ms) | 1196.3 | 1131.5 / 1164.2 / 1277.3 / 1383.7 | 1259 | 1165.2, 1340.2, 1193.8 |

| Ratio to base | Median ratio M | Paired-by-slot median M (min to max of 15 pairs) | Median ratio P | Paired-by-slot median P |
|---|---|---|---|---|
| c25 | 1.199 | 1.221 (1.042 to 1.369) | 1.252 | 1.253 |
| c50 | 1.051 | 1.070 (0.915 to 1.242) | 1.113 | 1.091 |

## 4. Cancel latency (`dueToAckMs`, n = 3 per offset, one machine)

| Phase and offset | c25 n / min / median / max (ms) | c50 n / min / median / max (ms) |
|---|---|---|
| download +100 | 3 / 16.3 / 20.2 / 24.3 | 3 / 15.4 / 16.8 / 28.4 |
| download +250 | 3 / 3.8 / 6.3 / 6.6 | 3 / 5.6 / 6.7 / 8.9 |
| download +500 | 3 / 5.6 / 13.7 / 24.4 | 3 / 3.9 / 16.8 / 22.6 |
| download +1000 | 3 / 6.2 / 19.6 / 22.1 | 3 / 5.4 / 18.1 / 22.4 |
| download +2000 | 3 / 4.3 / 4.6 / 17.8 | 3 / 4.8 / 6.9 / 11.9 |
| extract +150 | 3 / 8.7 / 55.6 / 81.7 | 3 / 115 / 125.9 / 157.6 |
| extract +300 | 3 / 55 / 63.4 / 64.3 | 3 / 104.8 / 115.8 / 120.2 |
| extract +500 | 3 / 46.9 / 72.3 / 101.9 | 3 / 46 / 65.3 / 119.8 |
| extract +750 | 3 / 56 / 72.6 / 101.1 | 3 / 104.3 / 111 / 160.4 |
| extract +1000 | 3 / 19.1 / 61.4 / 82 | 3 / 66.2 / 122.8 / 415.4 (`ack-timeout`) |

Both reports: `outcome: complete`, 30 of 30 in phase, `outOfPhaseRuns` 0, `phaseDisagreementRuns` 0, `unmeasurableOffsets` empty, `allEndedCancelled` true, `allSlotsFree` true.

- c25: 30 of 30 `acked`, maximum 101.9 ms (extract +500), 0 over 250 ms, `offscreenNeverCreated` true, `ok` true.
- c50: 29 of 30 `acked`; extract +1000 rep 1 was `ack-timeout` (415.4 ms) and that run had `offscreenCreateCalls` 1, `offscreenContexts` 1, so `offscreenNeverCreated` is false and `ok` is false for the report. Maximum acked value 160.4 ms. The cause of that one run was not investigated.

## 5. Statuses

| Criterion (as set for the candidate) | Status |
|---|---|
| Interleaved n = 15 per arm, same fixture and harness, three trees as built | PASS as measured (9 of 9 jobs complete, 45 of 45 extract runs in phase) |
| c25: paired median extraction ratio to the 25 ms baseline <= 1.10 | FAIL as measured: 1.221 paired (median ratio 1.199), Method M; Method P 1.253 |
| c25: every in-phase extract cancel acked and <= 250 ms (target worst <= 150 ms) | PASS as measured: 15 of 15 extract cancels acked, worst 101.9 ms; n = 3 per offset |
| c25: `offscreenNeverCreated` true | PASS as measured |
| c50: paired median extraction ratio <= 1.10 | PASS on Method M (1.070 paired, 1.051 median ratio); Method P median ratio 1.113 exceeds 1.10 while its paired median is 1.091 |
| c50: every in-phase extract cancel acked and <= 250 ms | FAIL as measured: extract +1000 rep 1 `ack-timeout` 415.4 ms |
| c50: `offscreenNeverCreated` true | FAIL as measured (one offscreen create call in that run) |
| Idle machine | NOT_VERIFIED (load average 5.8 to 10.2 on 12 CPUs) |
| Effect of background-priority scan-slice yields on `scan-timeout` rates | NOT_VERIFIED (not measured; the 8 MB / 1 KiB-file fixture has no file over one slice) |
| Other hardware, headed Chrome, low-end devices, other tarballs, browsers without `scheduler.postTask` | NOT_VERIFIED |
| Cancel latency repeated at n above 3 per offset | NOT_RUN |

## 6. Tree identity and recorded decision

- The measured c25 arm is the product source of PR #575 head `b19cafdf5cdc3c1a0d9e62f608b1267208d72dd1` (harness `treeSha` `f6025da4...`). PR #575 later gained one docs-only commit (the `SNAPSHOT-CAPS.md` row update); `git diff b19cafdf <new head> -- apps` is empty, so `apps/extension/src` is unchanged and the measured tree is the tree of the PR head.
- Recorded coordinator decision (not a measurement result): c25 supersedes the shipped 5 ms tree as the interim yield (cancel worst 101.9 vs 107.9 ms; paired extraction cost 1.221 vs about 1.5 in `interleaved-extraction-cost-2026-12-11.md`). The 10% extraction guard remains FAIL as measured (1.221). The c50 arm is not adopted (one `ack-timeout` at 415.4 ms and an offscreen create call).
- Further tuning of the interval between 25 and 50 ms with more reps: NOT_RUN.

## 7. Provenance

Raw data: `postTask-yield-2026-12-11/cib26-pt-{base,c25,c50}-{1,2,3}/cancel-load.json`, `cib26-pt-cancel-{c25,c50}/cancel-load.json`, `summary.json` (produced by `analyze.py`, which reads `/tmp/cbx-cib26-cancel/<job>/cancel-load.json` by default or the directory given as its first argument; run with `python3 -I analyze.py [dir]`), `load-samples.log` (uptime every 20 s; home directory replaced by `~`). Original files: `/private/tmp/cbx-cib26-cancel/cib26-pt-*/`. Earlier-session baselines in the CIB-26 evidence notes are not mixed into any ratio here.
