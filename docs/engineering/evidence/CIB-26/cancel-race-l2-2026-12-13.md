# CIB-26 second offset set for the 45 and 50 ms arms (race re-measure slice a), 2026-12-13

Scope: completes slice (a) of `cancel-race-remeasure-2026-12-12.md` (#673, #687): the second offset set (+750, +1050, +1100 ms) for the `fix45` and `fix50` builds (tree `8d3f74b57a1eed0af5c0fbf5aa8e24ab890073e4`, the #642 fix with `EXTRACT_YIELD_MS` 45 and 50). Slice (b), the cost guard re-measure, was NOT_RUN. The 1.10 guard is unchanged; no retune is decided or implemented here.

## 1. Setup

| Item | Value |
|---|---|
| Command | `tools/chrome-e2e/tierATiming.mjs cancelLoad` with `CANCEL_DOWNLOAD_OFFSETS=100 CANCEL_EXTRACT_OFFSETS=1050,1100,750 CANCEL_REPS=10`, run by `run2.sh` (this folder) at revision `8d3f74b5` |
| Chrome | Chrome for Testing 143.0.7499.4, offline mode with a local TLS fixture, Intel i7-8850H, 12 logical CPUs, Darwin 24.6.0 x64 |
| n | 10 per offset per arm (the 10 download +100 ms runs of each job are not analysed here) |
| Host | NOT idle: 1 minute load average 3.2 and 3.3 at the two launches (`progress.txt`); idle machine NOT_VERIFIED |
| Admission | `memory-admission.py check --weight heavy` printed ADMIT immediately before each job |
| Stop | after `fix45-L2`, `fix50-L2` and one cost job (`base-C1`, not analysed: no pair) admission refused for the retry window with `disk gate: heavy refused in tier low; tier=low free=100.0 GiB`; the remaining cost jobs were not launched |

Job outcome is `incomplete` with `offscreenNeverCreated` false in both jobs: expected for end-of-extraction offsets, where a cancel after extraction ended creates the offscreen document.

## 2. Results, L2 offsets (in-phase = worker phase at fire `extracting`)

| Arm | Offset | n | In-phase | In-phase within 250 ms | Out of phase | Acked above 250 ms (all n) | `ack-timeout` | Max ack ms |
|---|---|---|---|---|---|---|---|---|
| fix45 | 750 | 10 | 10 | 10 | 0 | 0 | 0 | 142.3 |
| fix45 | 1050 | 10 | 1 | 1 | 9 | 0 | 0 | 249.0 |
| fix45 | 1100 | 10 | 0 | 0 | 10 | 0 | 0 | 193.1 |
| fix50 | 750 | 10 | 10 | 10 | 0 | 0 | 0 | 155.2 |
| fix50 | 1050 | 10 | 10 | 6 | 0 | 4 | 0 | 289.4 |
| fix50 | 1100 | 10 | 4 | 4 | 6 | 0 | 0 | 244.9 |

## 3. Both offset sets combined (L1 from #673 plus L2 here), end offsets 900, 950, 1000, 1050, 1100

| Arm | All cancels | In-phase | In-phase within 250 ms | `ack-timeout` | Acked above 250 ms in-phase | Excluded out of phase |
|---|---|---|---|---|---|---|
| fix45 | 50 | 25 | 21 | 0 | 4 (268.0, 274.8, 289.9, 296.8 ms) | 25 (22 within 250, 3 above: 250.9, 252.0, 270.9 ms) |
| fix50 | 50 | 44 | 40 | 0 | 4 (250.9, 251.9, 254.6, 289.4 ms) | 6 (all within 250 ms) |

Mid-extraction +750 ms: fix45 10 of 10 and fix50 10 of 10 within 250 ms (max 142.3 and 155.2 ms).

## 4. Statuses

| Criterion | fix45 | fix50 |
|---|---|---|
| No `ack-timeout` at the end of extraction (n above) | PASS as measured (0 of 50) | PASS as measured (0 of 50) |
| Every in-phase end-of-extraction cancel acked within 250 ms | FAIL (21 of 25; four 268.0 to 296.8 ms) | FAIL (40 of 44; four 250.9 to 289.4 ms, three within 5 ms of the bound, one at 289.4 ms) |
| Mid-extraction +750 ms within 250 ms | PASS (10 of 10) | PASS (10 of 10) |
| Cost guard 1.10 re-measure (paired against the 25 ms base build of this tree) | NOT_RUN | NOT_RUN |
| Idle machine, other hardware, headed Chrome | NOT_VERIFIED | NOT_VERIFIED |

The earlier statement for 50 ms (30 of 30 within 250 ms, worst exactly 250.0 ms, first offset set only) does not survive the second offset set: +1050 ms produced four in-phase acks above 250 ms (max 289.4 ms). No retune is decided here.

## 5. Provenance

Raw data: `fix45-L2/cancel-load.json`, `fix50-L2/cancel-load.json`, `progress.txt`, `summary.txt` (`python3 -I analyze.py <dir>`), `run2.sh` (resume with `./run2.sh`; it skips finished jobs and checks admission before each job). Home directory replaced by `~`, `/private/tmp` by `/tmp`.
