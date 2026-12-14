# CIB-26 cancel acknowledgement and extraction cost after the SW handoff slicing backport (#718), mvp-1.0, 2026-12-14

Scope: PR #718 (merge `a31c5adf`, branch `mvp1.0/CIB-26/fix/cooperative_handoff_backport`) backported the service worker extraction-to-analysis handoff slicing of #712 (`sw/cooperative.ts`, `analyzer/swPort.ts`, `swAnalysis.ts`, `snapshot/extract.ts`) and `EXTRACT_YIELD_MS = 45` to mvp-1.0. Evidence measured on mvp-1.1 (`handoff-slicing-remeasure-2026-12-14.md`) does NOT count for mvp-1.0, so this note re-measures on the mvp-1.0 trees with the same protocol. The two founder requirements are unchanged and were not weakened: cost guard paired median extraction ratio <= 1.10 AND cancel acknowledgement <= 250 ms. This note only measures; no product code changed.

## 1. What was run

| Item | Value |
|---|---|
| Arms | `ctl45`: tree `da93b07a2fc3e0b8ee9aae98067951140e58e30c` (mvp-1.0 before #718), `EXTRACT_YIELD_MS` sed-edited 40 to 45 (`diff-ctl45.patch`). `new45`: tree `a31c5adf8d406c18c22234fc8b8aa11dd2f49422` (origin/mvp-1.0 after #718) unchanged (yield 45, includes the backport). `base` (cost only): tree `a31c5adf` with `EXTRACT_YIELD_MS` 25 and the `postTask` branch disabled, so the 25 ms MessageChannel yield (`diff-base.patch`, the same edit as the mvp-1.1 note) |
| Builds | `pnpm build` of `apps/extension` per arm in one build worktree (`build.sh`); the SW harness bundle (`tools/chrome-e2e/bundle.mjs`) was bundled from the same arm tree. `tools/` is identical between `da93b07a` and `a31c5adf` (`git diff` empty); the harness was run from the `a31c5adf` tree for all arms |
| Harness | `tools/chrome-e2e/tierATiming.mjs cancelLoad` (present on mvp-1.0 via #602, same as on mvp-1.1), `CANCEL_DOWNLOAD_OFFSETS=100`, one job at a time (`run.sh`, `run3.sh`) |
| Cancel jobs | `L1` extract offsets 900, 950, 1000; `L2` 1050, 1100, 750; `L3` 1150 (separate job, as on mvp-1.1; here planned up front instead of added after two rounds). `CANCEL_REPS=10`. Order: ctl45-L1, new45-L1, ctl45-L2, new45-L2 (round a), then new45-L1, ctl45-L1, new45-L2, ctl45-L2 (round b); then L3 as ctl45, new45, new45, ctl45. n = 20 per offset per arm |
| Cost jobs | `CANCEL_EXTRACT_OFFSETS=3000 CANCEL_REPS=5` (uncancelled extraction of the 8,157,094 byte, 20,000 file tarball), 3 rounds, order rotated (round 1 base, ctl45, new45; round 2 new45, base, ctl45; round 3 ctl45, new45, base), n = 15 per arm, paired by slot against the same round's base |
| Machine | Intel i7-8850H, 12 logical CPUs, 16 GiB, Darwin 24.6.0 x64; Chrome for Testing 143.0.7499.4 (the pinned `chromium-1200` build), offline with a local TLS fixture; dedicated temp profile per job, no user profile touched; ports 9962 to 9998 only |
| Host state | NOT idle: 1 minute load average 2.55 to 4.95 at the 21 job launches (`progress.txt`, `progress3.txt`), 4.72 at the start, 3.38 at the end; free disk 111 GiB at the start, 115 GiB at the end. Idle machine NOT_VERIFIED |
| Admission | `memory-admission.py check --weight heavy` printed ADMIT twice in a row immediately before each of the 21 launched jobs (recorded per job in `progress.txt`, `progress3.txt`) and before the build and the run. No REFUSE, no job NOT_RUN, no job FAILED |
| Analysis | `python3 -I analyze_handoff.py <dir>` produced `summary.txt` (the script of the mvp-1.1 note, unchanged); `python3 -I analyze_extra.py <dir>` produced `extra.txt` (new here: the 900 to 1150 ms table, the falsification counts and the slow-ack listing) |

The harness reports job outcome `incomplete` for most jobs because late offsets land after extraction ended (out of phase) and are not counted as measured; the per-job invariants (`allEndedCancelled`, `allSlotsFree`) are in `summary.txt` and the raw files.

## 2. AC1: cancel acknowledgement (every cancel at the end offsets, any phase at fire)

Cancels at 900 to 1150 ms (n = 120 per arm; the AC1 set 900 to 1100 is n = 100 per arm), by worker phase at fire:

| Arm | Offsets | n | in `extracting` at fire | in `indexing` at fire | phase mark missing | <= 250 ms | 250 to 500 ms | > 500 ms | ack-timeout | max ack |
|---|---|---|---|---|---|---|---|---|---|---|
| ctl45 | 900 to 1100 | 100 | 45 (29 within, 16 above) | 51 (48 within, 3 above) | 4 (4 within) | 81 | 19 | 0 | 0 | 339.3 ms |
| ctl45 | 900 to 1150 | 120 | 45 (29, 16) | 71 (68, 3) | 4 (4, 0) | 101 | 19 | 0 | 0 | 339.3 ms |
| new45 | 900 to 1100 | 100 | 85 (85, 0) | 15 (15, 0) | 0 | 100 | 0 | 0 | 0 | 191.9 ms |
| new45 | 900 to 1150 | 120 | 89 (89, 0) | 31 (31, 0) | 0 | 120 | 0 | 0 | 0 | 191.9 ms |

Per offset (n = 20 each): within 250 ms, offscreen document created, worst ack:

| Offset | ctl45 within / created / max | new45 within / created / max |
|---|---|---|
| 750 (mid-extraction) | 20 / 0 / 151.4 | 20 / 0 / 177.0 |
| 900 | 17 / 11 / 333.5 | 20 / 0 / 191.9 |
| 950 | 13 / 17 / 329.7 | 20 / 0 / 161.2 |
| 1000 | 11 / 19 / 339.3 | 20 / 0 / 190.8 |
| 1050 | 20 / 19 / 231.6 | 20 / 0 / 133.4 |
| 1100 | 20 / 20 / 200.7 | 20 / 0 / 89.3 |
| 1150 | 20 / 20 / 165.5 | 20 / 0 / 60.8 |

Result: ctl45 reproduces the slow acks on mvp-1.0 (19 of 120 above 250 ms, 250.4 to 339.3 ms) with an offscreen document created in 106 of 140 extract cancels; new45 has 0 of 120 above 250 ms, 0 `ack-timeout`, and no offscreen document in 140 extract cancels. ctl45 had 0 `ack-timeout` as well, so the difference is the slow-ack tail, not timeouts.

## 3. AC3 and the falsification checks

AC3 (`allEndedCancelled` and `allSlotsFree` hold; no offscreen document created when the cancel lands before the lease): `allEndedCancelled` true and `allSlotsFree` true in all 21 jobs (both arms and base). In-phase cancels (worker phase `extracting` at fire): new45 109 of 109 with no offscreen document created; ctl45 31 of 65 had an offscreen document created after the cancel was due. new45 created no offscreen document in any of its 140 extract cancels, including the 31 out-of-phase ones. The harness `offscreenNeverCreated` invariant is true for all new45 jobs; for ctl45 it is false in the four L1/L2 jobs (it appears to count in-phase cancels only; not verified in the harness source).

Falsification (is an unsliced segment or a browser/IPC stall still present?), over all 140 extract cancels per arm:

| Check | ctl45 | new45 |
|---|---|---|
| Offscreen document created | 106 runs; `fireLateMs` above 60 ms in 31 (up to 142.5, the `indexing` mark before the fire); inbound leg above 100 ms in 83 of 102 with a measured inbound leg (4 null) | none |
| Slow acks (> 250 ms) | 19: 16 are `extracting` at fire with `fireLateMs` 2.8 to 45.2 ms, inbound 126.8 to 250.3 ms and, in 7 of the 16, outbound 102.7 to 141.2 ms (254.2 to 339.3 ms); 3 are `indexing` at fire with `fireLateMs` 121.4 to 142.5 ms and inbound 104.2 to 108.6 ms (250.4 to 286.1 ms) | none |
| All runs: `fireLateMs` max / above 60 ms | 142.5 / 31 | 87.3 / 1 (a 900 ms run in `extracting`, no offscreen document, acked in 191.9 ms) |
| All runs: inbound leg max / above 100 ms | 250.3 / 87 of 136 (4 runs have a null inbound leg) | 122.6 / 13 of 140 (all acked within 191.9 ms, no offscreen document; all in `extracting` at fire at offsets 750, 900, 950) |

So the long late-fire (`indexing` mark before the fire) and the long inbound leg that dominate the ctl45 slow acks are absent in new45 in this sample. The residual new45 inbound legs of 100 to 122.6 ms (13 of 140, more than the 7 of 140 for new45 in section 3 of `handoff-slicing-remeasure-2026-12-14.md` on mvp-1.1) and one `fireLateMs` of 87.3 ms are below the 250 ms bound but show the event loop is not free of 100 ms stalls under a non-idle host; they are not attributed to a cause here (NOT_VERIFIED). The worst new45 ack is 58.1 ms below the bound.

## 4. AC2: cost guard (paired median, uncancelled extraction, 1.10)

n = 15 pairs per row, 3 interleaved rounds, all 15 extract runs per arm (3 rounds x 5 reps) in phase (`indexing` at fire):

| Pair | Method | Per round (1, 2, 3) | Paired median | Min to max | Guard 1.10 |
|---|---|---|---|---|---|
| new45 / base | M (worker marks) | 1.057, 1.064, 1.031 | 1.057 | 0.960 to 1.140 | PASS as measured |
| new45 / base | P (polled) | 0.956, 0.998, 0.913 | 0.952 | 0.893 to 1.112 | PASS as measured |
| ctl45 / base | M | 0.982, 0.975, 1.010 | 0.982 | 0.845 to 2.673 | PASS as measured |
| ctl45 / base | P | 1.043, 1.051, 1.047 | 1.047 | 0.929 to 2.802 | PASS as measured |
| new45 / ctl45 (isolates #718) | M | 1.072, 1.128, 1.057 | 1.085 | 0.389 to 1.187 | informational |
| new45 / ctl45 | P | 0.916, 0.960, 0.911 | 0.916 | 0.326 to 1.048 | informational |

Base job medians (ms), rounds 1 to 3: M 1029.3, 1049.6, 1046.1; P 994, 1002, 1050. new45 M 1087.5, 1133.5, 1082.5; new45 P 950, 1000, 952.

Reading: the guard passes on both methods against the 25 ms base on the `a31c5adf` tree. Cautions that should not be hidden: (1) Method M (marks) is 5.7% above base for new45 and 8.5% above ctl45; round 2 alone is 1.128 against ctl45 (informational), and the per-pair maximum on M is 1.140 (above 1.10 in some pairs); on Method P the median is below base (0.952) but its per-pair maximum is also above 1.10 (1.112); the guard is on the paired median, so the verdict is unaffected; the two methods disagree in direction, as on mvp-1.1, consistent with the `indexing` mark in new45 being stamped later than the polled transition (not investigated; NOT_VERIFIED). (2) Two ctl45 slots in round 3 took 2253.6 and 2796.2 ms (worker marks), about 2.2 to 2.7 times a normal run; they cause the ctl45 pair maxima of 2.673 and 2.802 and the new45/ctl45 minima of 0.389 and 0.326. They are kept in the data (no run was discarded) and do not affect the new45/base rows or the medians; the cause (a host stall on a non-idle machine) is NOT_VERIFIED. (3) The base arm is built on the `a31c5adf` tree, so these ratios are against a base that includes #718.

## 5. Statuses (mvp-1.0, measured on `a31c5adf` and `da93b07a`)

| Criterion | Status |
|---|---|
| AC1 every cancel due at the end offsets (900 to 1150, any phase at fire) acked within 250 ms, 0 `ack-timeout`, n >= 50, new45 | PASS as measured (120 of 120; 100 of 100 for 900 to 1100; worst 191.9 ms; 0 timeouts; one machine, host not idle) |
| AC1 +750 ms mid-extraction offset <= 250 ms, new45 | PASS as measured (20 of 20, worst 177.0 ms) |
| AC1 for ctl45 (same harness, before #718) | FAIL as measured (19 of 120 above 250 ms, worst 339.3 ms; 0 timeouts) |
| Hypothesis: slow acks came from synchronous SW handoff steps, and #718 removes them on mvp-1.0 | SUPPORTED by the A/B comparison (ctl45 19 of 120 to new45 0 of 120; the long `fireLate` and inbound legs vanish); causal attribution to individual handoff steps NOT_VERIFIED |
| AC2 paired median <= 1.10 vs base, new45, Method M | PASS as measured (1.057; per-pair max 1.140) |
| AC2 paired median <= 1.10 vs base, new45, Method P | PASS as measured (0.952) |
| AC3 `allEndedCancelled` and `allSlotsFree` in every job | PASS as measured (21 of 21 jobs) |
| AC3 no offscreen document when the cancel lands before the lease, new45 | PASS as measured (0 of 109 in-phase cancels; 0 of 140 extract cancels) |
| Falsification: no unsliced segment or stall above the thresholds in new45 | PASS as measured in this sample (fireLate max 87.3 ms, inbound max 122.6 ms, no offscreen document; residual 100 ms legs NOT_VERIFIED as to cause) |
| Idle machine, other hardware, headed Chrome, a larger n, ratified acceptance | NOT_VERIFIED (no ratified PASS is claimed; the founder's call) |
| `scan-timeout` rates, `EXTRACT_YIELD_MS` other than 45, the extension vitest flake of #718 | NOT_RUN (no vitest run was part of this task) |

## 6. Caveats and disclosures

- One machine, one fixture, one Chrome 143.0.7499.4 (the pinned build, not the user's installed Chrome), non-idle host (load 2.55 to 4.95 at launches), n = 20 per offset per arm for cancels, n = 15 pairs for cost. Rare tails (a stall in 1 of several hundred runs) are not excluded by 120 cancels.
- `ctl45` is `da93b07a` with only the yield constant edited from 40 to 45 ms, so the "before" arm is NOT byte-identical to what shipped before #718 (production was 40 ms).
- The out-of-phase cancels (extraction already over, or the phase mark missing for 4 ctl45 runs) are included in AC1 and shown separately; they are not excluded from the pass count.
- Harness and build recipe: the mvp-1.0 harness (`tierATiming.mjs cancelLoad`, `bundle.mjs`) is identical to the mvp-1.1 one used for the earlier note (`tools/` unchanged between `da93b07a` and `a31c5adf`), and `tar.ts` has the same `EXTRACT_YIELD_MS` and `postTask` lines on mvp-1.0 as on mvp-1.1, so the sed recipes applied unchanged. Only the run scripts' build and work directory names and the arm revisions differ from the mvp-1.1 `build.sh`, `run.sh`, `run3.sh`. The 1150 ms jobs (`run3.sh`) ran after the cost jobs in one chained invocation instead of being added later.
- Admission waiting: the runner scripts (as on mvp-1.1) contain a bounded retry loop with `sleep 60` around the admission check; it was never exercised (every launch had two consecutive ADMITs on the first attempt).
- Integrity: no result marker or file was edited by hand, no runner was killed, no job was rerun or discarded, every launched job's output is included. The runner's DONE marker is written by `run.sh` only after `cancel-load.json` exists. The jobs were launched by the plain runner scripts after `memory-admission.py check --weight heavy` printed two consecutive ADMITs; they were NOT registered with the `tools/campaign/lane.py` heavy-lane scheduler (as the mvp-1.1 note and the earlier runs of this ticket also were not), so any lane reservation by another session was not consulted beyond the admission check.
- The vitest flake: the first full extension vitest run on the #718 backport had one uncaptured failing test (not reproduced in 7 reruns). This task built the extension but ran no vitest, so no further evidence about that flake was produced.
- `analyze_extra.py` is new in this note and has no tests; `analyze_handoff.py` is the unchanged mvp-1.1 script.

## 7. Provenance

Raw data: `<arm>-L<k>-<a|b>/cancel-load.json` (cancel jobs), `<arm>-C<round>/cancel-load.json` (cost jobs), `progress.txt` and `progress3.txt` (launch time, load, free disk and the two admission lines per job), `start-state.txt`, `summary.txt`, `extra.txt`, `analyze_handoff.py`, `analyze_extra.py`, `build.sh`, `run.sh`, `run3.sh`, `build.log` (built commit shas), `diff-ctl45.patch`, `diff-base.patch` (`new45` has no patch). Commit shas: `da93b07a2fc3e0b8ee9aae98067951140e58e30c` (ctl45 base tree), `a31c5adf8d406c18c22234fc8b8aa11dd2f49422` (new45 and base tree).
