# CIB-26 end-of-extraction cancel race: re-measure with the #642 fix, 2026-12-12

Scope: PR #642 (head `8d3f74b57a1eed0af5c0fbf5aa8e24ab890073e4`, branch `mvp1.0/CIB-26/fix/cancel_end_of_extraction`) makes a cancel that arrives while the offscreen lease is pending acknowledge locally and never send the payload. The hypothesis (`yield-retune-1-0-2026-12-12.md`) was that this race explains the `ack-timeout` events when a cancel lands near the end of extraction. This note measures it in real Chrome with 10 reps per offset. The 1.10 cost guard is unchanged; no yield value or product code was changed here.

## 1. Setup

| Item | Value |
|---|---|
| Control `ctl40` | tree of `8d3f74b5` with only `apps/extension/src/analyzer/swPort.ts` restored to its pre-fix version (`diff-ctl40.patch`), 40 ms yield |
| `fix40`, `fix45`, `fix50` | tree of `8d3f74b5` (includes the fix), `EXTRACT_YIELD_MS` 40, 45, 50 (`diff-fix45.patch`, `diff-fix50.patch`) |
| Harness | `tools/chrome-e2e/tierATiming.mjs cancelLoad`, `CANCEL_DOWNLOAD_OFFSETS=100 CANCEL_REPS=10`, `CANCEL_EXTRACT_OFFSETS` as below (the harness caps a plan at 49 runs, so each job has three extract offsets plus 10 download +100 ms runs, which are not analysed here) |
| Offsets | `L1`: 40 ms arms 1050, 1100, 1150; 45 and 50 ms arms 900, 950, 1000. `L2`: 40 ms arms 1000, 1200, 500 (500 is a mid-extraction control); 45 and 50 ms arms 1050, 1100, 750 |
| Order | one job at a time: `ctl40-L1, fix40-L1, fix45-L1, fix50-L1, ctl40-L2, fix40-L2, fix45-L2, fix50-L2`; `memory-admission.py check --weight heavy` printed ADMIT immediately before each launched job |
| Machine | Intel i7-8850H, 12 logical CPUs, 16 GiB, Darwin 24.6.0 x64, Chrome for Testing 143.0.7499.4, offline mode with a local TLS fixture. NOT an idle machine: 1 minute load average 3.1 to 4.5 at each launch (`progress.txt`); idle machine NOT_VERIFIED |
| Discarded | a first attempt launched the `ctl40` job on the fixed build by mistake (`origin/mvp-1.0` already carried #642) and was killed after a few runs; its data is not used |

`fix45-L2` and `fix50-L2` were NOT_RUN: admission refused for the full 10 minute retry window (`progress.txt`).

## 2. Results (in-phase cancels: worker phase at fire is `extracting`)

End-of-extraction offsets: 40 ms arms 1000 to 1200 ms; 45 and 50 ms arms 900 to 1000 ms (extraction takes about 1200 ms at 40 ms and about 1000 to 1050 ms at 45 and 50 ms).

| Arm | End offsets run | In-phase cancels | Acked within 250 ms | `ack-timeout` | Acked above 250 ms | Offscreen created |
|---|---|---|---|---|---|---|
| ctl40 (no fix) | 1000 to 1200 | 42 | 25 | 17 | 0 | 17 |
| fix40 | 1000 to 1200 | 28 | 27 | 0 | 1 (283.5 ms) | 9 |
| fix45 | 900 to 1000 (L1 only) | 24 | 20 | 0 | 4 (268.0, 274.8, 289.9, 296.8 ms) | 16 |
| fix50 | 900 to 1000 (L1 only) | 30 | 30 | 0 | 0 (max 250.0 ms) | 8 |

Mid-extraction control, +500 ms, 10 cancels each: ctl40 10 of 10 within 250 ms (max 97.7), fix40 10 of 10 (max 119.8). Per offset rows (including the out-of-phase cancels, where extraction had already ended) are in `summary.txt`; at the latest 40 ms offsets most of the cancels are out of phase (fix40 +1150: 8 of 10, +1200: 10 of 10), so the in-phase counts there are small.

## 2b. Out-of-phase cancels excluded from section 2

Section 2 counts only cancels whose worker phase at fire was `extracting`. The excluded ones (extraction had already ended, the phase at fire was `indexing`, or a mark was missing) are:

| Arm | Excluded (end offsets) | Acked within 250 ms | `ack-timeout` | Acked above 250 ms |
|---|---|---|---|---|
| ctl40 | 8 | 0 | 8 (128.2 to 236.9 ms, outcome `ack-timeout`) | 0 |
| fix40 | 22 | 19 | 0 | 3 (252.3, 274.6, 301.5 ms) |
| fix45 | 6 | 3 | 0 | 3 (250.9, 252.0, 270.9 ms) |
| fix50 | 0 | 0 | 0 | 0 |

Including them, all cancels at the end offsets: ctl40 25 of 50 within 250 ms (25 `ack-timeout`), fix40 46 of 50 (4 above 250 ms, 0 timeouts), fix45 23 of 30 (7 above 250 ms, 0 timeouts), fix50 30 of 30. Of the 28 excluded fix-arm cancels, 6 were acked above 250 ms; all 8 excluded control cancels were `ack-timeout`. The exclusion therefore does not hide a timeout in the fix arms, but it does hide 6 slow acks (they are acks of a job already in analysis, not in-phase extraction cancels).

## 3. Interpretation

- With the fix there are 0 `ack-timeout` events in 82 in-phase end-of-extraction cancels across the three fix arms, against 17 of 42 (40%) without it on the same tree. The earlier measurements are reproduced (control `ack-timeout` outcomes only near the end of extraction, with an offscreen document created) and removed by the fix. Mechanism and hypothesis statuses: the mechanism of the fix is PROVEN by the unit test in #642; that it accounts for the measured timeouts is now supported by this A/B (same tree, same harness, interleaved), still one machine and one fixture.
- The fix does not make every ack fast: 5 in-phase cancels were acked above 250 ms (268.0 to 296.8 ms at 45 ms, 283.5 ms at 40 ms). These are slow acks, not timeouts, after the job moved to analysis (the offscreen document is created in 33 of 82 fix-arm runs).
- 50 ms: 30 of 30 within 250 ms, but the worst is exactly 250.0 ms (no margin), only the first offset set was run, and cost of the 50 ms build was not re-measured here (earlier note: paired median 0.949 M and 0.989 P on 1.0 before the fix, which does not touch extraction).

## 4. Statuses

| Criterion | Status |
|---|---|
| Fix removes `ack-timeout` at the end of extraction (ctl40 17 of 42 to fix40 0 of 28; fix arms 0 of 82) | PASS as measured (this tree `8d3f74b5`, `cancelLoad` with `CANCEL_REPS=10`, one machine, host not idle) |
| Every in-phase end-of-extraction cancel acked within 250 ms, fix40 | FAIL (27 of 28; one ack at 283.5 ms) |
| Same, fix45 | FAIL (20 of 24; four acks 268.0 to 296.8 ms) |
| Same, fix50 | PASS as measured (30 of 30, worst 250.0 ms, L1 offsets only) |
| Mid-extraction cancel at +500 ms, ctl40 and fix40 | PASS (10 of 10 each) |
| Cost guard 1.10 for fix45 and fix50 | NOT_RUN (not re-measured; earlier pre-fix pairs 0.913 and 0.949 M; a base arm on the fix tree, `base`, was built but not run) |
| fix45 and fix50 `L2` offsets (45 and 50 ms: 1050, 1100, 750) | NOT_RUN (admission refused for 10 minutes on 2026-12-12 and again 06:33 to 06:43 on 2026-12-13) |
| Retune to 45 or 50 ms | NOT_RUN (needs the L2 offsets, a cost re-measure and the owner's call) |
| Idle machine, other hardware, headed Chrome | NOT_VERIFIED |

## 5. Provenance

Raw data: `<arm>-L<k>/cancel-load.json`, `progress.txt` (launch time, load and admission line per job), `summary.txt` (`python3 -I analyze.py <dir>`), `build.sh`, `run.sh`, `diff-*.patch` (trailing whitespace stripped, so they do not apply byte-exactly). Home directory replaced by `~`, `/private/tmp` by `/tmp`.
