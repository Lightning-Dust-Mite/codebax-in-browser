# CIB-26 cancel acknowledgement and extraction cost after the SW handoff slicing (#712), 2026-12-14

Scope: PR #712 (merge `87e2ba4b`, branch `mvp1.1/CIB-26/fix/cooperative_handoff`) slices the service worker's extraction-to-analysis handoff (`sw/cooperative.ts`, `analyzer/swPort.ts`, `swAnalysis.ts`, `snapshot/extract.ts`) and sets `EXTRACT_YIELD_MS` to 45. The hypothesis (NOT_VERIFIED before this note) was that the slow end-of-extraction acks came from synchronous SW handoff steps, so slicing them removes cancels acking above 250 ms. The two founder requirements are unchanged and were not weakened: cost guard paired median extraction ratio <= 1.10 AND cancel acknowledgement <= 250 ms. This note only measures; no product code changed.

## 1. What was run

| Item | Value |
|---|---|
| Arms | `ctl45`: tree `e95d01a8` (mvp-1.1 before #712), `EXTRACT_YIELD_MS` sed-edited 40 to 45 (`diff-ctl45.patch`). `new45`: tree `87e2ba4b` unchanged (yield 45, includes #712). `base` (cost only): tree `87e2ba4b` with `EXTRACT_YIELD_MS` 25 and the `postTask` branch disabled, so the 25 ms MessageChannel yield (`diff-base.patch`, same edit as the 2026-12-13 cost note) |
| Builds | `pnpm build` of `apps/extension` per arm in one build worktree (`build.sh`); the SW harness bundle (`tools/chrome-e2e/bundle.mjs`) was bundled from the same arm tree, so the bundled production modules match the arm. `tools/` is identical between `e95d01a8` and `87e2ba4b`; the harness script was run from the `87e2ba4b` tree for all arms |
| Harness | `tools/chrome-e2e/tierATiming.mjs cancelLoad`, `CANCEL_DOWNLOAD_OFFSETS=100` (10 or 5 runs per job, not analysed here), one job at a time (`run.sh`, `run3.sh`) |
| Cancel jobs | `L1` extract offsets 900, 950, 1000; `L2` 1050, 1100, 750; `L3` 1150 (added because extraction ends at about 1100 to 1180 ms after arming: new45 `extracting` to `indexing` 977 to 1050 ms, `extracting` starts about 108 ms after arming; run as separate jobs because 4 offsets exceed the 49-run harness cap). `CANCEL_REPS=10`. Order: ctl45-L1, new45-L1, ctl45-L2, new45-L2 (round a), then new45-L1, ctl45-L1, new45-L2, ctl45-L2 (round b); then L3 as ctl45, new45, new45, ctl45. n = 20 per offset per arm |
| Cost jobs | `CANCEL_EXTRACT_OFFSETS=3000 CANCEL_REPS=5` (uncancelled extraction of the 8,157,094 byte, 20,000 file tarball), 3 rounds, order rotated (round 1 base, ctl45, new45; round 2 new45, base, ctl45; round 3 ctl45, new45, base), n = 15 per arm, paired by slot against the same round's base |
| Machine | Intel i7-8850H, 12 logical CPUs, 16 GiB, Darwin 24.6.0 x64; Chrome for Testing 143.0.7499.4 (the pinned `chromium-1200` build, the version of earlier runs), offline with a local TLS fixture; dedicated temp profile per job, no user profile touched |
| Host state | NOT idle: 1 minute load average 2.8 to 6.0 at job launches (`progress.txt`), 4.66 at the start, 3.88 at the end; free disk 116 GiB at the start, 115 GiB at the end. Idle machine NOT_VERIFIED |
| Admission | `memory-admission.py check --weight heavy` printed ADMIT twice in a row immediately before each of the 21 launched jobs (recorded per job in `progress.txt`, `progress3.txt`) and before the build. No REFUSE, no job NOT_RUN, no job FAILED |
| Analysis | `python3 -I analyze_handoff.py <dir>` produced `summary.txt`. It is a new script derived from `analyze.py` and `analyze_cost.py` of the earlier notes (arms, directory names and the 250 ms breakdown by phase at fire changed; the pairing math is the same: per-slot ratio, median of 15) |

The harness reports job outcome `incomplete` for most jobs because late offsets land after extraction ended (out of phase) and are not counted as measured; the per-job invariants (`allEndedCancelled`, `allSlotsFree`) are in `summary.txt` and the raw files.

## 2. AC1: cancel acknowledgement (every cancel at the end offsets, any phase at fire)

Cancels at 900 to 1150 ms (n = 120 per arm; AC1 set 900 to 1100 is n = 100 per arm), acked within 250 ms / 250 to 500 ms / above 500 ms / `ack-timeout`, by worker phase at fire:

| Arm | Offsets | n | in `extracting` at fire | in `indexing` at fire | phase mark missing | <= 250 ms | 250 to 500 ms | > 500 ms | ack-timeout | max ack |
|---|---|---|---|---|---|---|---|---|---|---|
| ctl45 | 900 to 1100 | 100 | 40 (31 within, 9 above) | 57 (52 within, 5 above) | 3 (3 within) | 86 | 14 | 0 | 0 | 301.9 ms |
| ctl45 | 900 to 1150 | 120 | 41 (32, 9) | 76 (71, 5) | 3 (3, 0) | 106 | 14 | 0 | 0 | 301.9 ms |
| new45 | 900 to 1100 | 100 | 90 (90, 0) | 10 (10, 0) | 0 | 100 | 0 | 0 | 0 | 195.8 ms |
| new45 | 900 to 1150 | 120 | 93 (93, 0) | 27 (27, 0) | 0 | 120 | 0 | 0 | 0 | 195.8 ms |

Per offset (n = 20 each): within 250 ms, offscreen document created, worst ack:

| Offset | ctl45 within / created / max | new45 within / created / max |
|---|---|---|
| 750 (mid-extraction) | 20 / 0 / 152.2 | 20 / 0 / 151.1 |
| 900 | 18 / 11 / 301.9 | 20 / 0 / 195.8 |
| 950 | 15 / 15 / 300.9 | 20 / 0 / 191.8 |
| 1000 | 14 / 19 / 288.4 | 20 / 0 / 156.6 |
| 1050 | 19 / 20 / 262.5 | 20 / 0 / 97.1 |
| 1100 | 20 / 20 / 199.4 | 20 / 0 / 88.0 |
| 1150 | 20 / 20 / 211.9 | 20 / 1 / 64.9 |

Result: ctl45 reproduces the slow acks (14 of 120 above 250 ms, 275.7 to 301.9 ms in the `extracting` phase and 250.1 to 280.9 ms after the handoff started) with an offscreen document created in 105 of 140 extract cancels; new45 has 0 of 120 above 250 ms, 0 `ack-timeout`, and an offscreen document in 1 of 140. ctl45 had 0 `ack-timeout` as well (the #642 fix is in both trees), so the difference is the slow-ack tail, not timeouts.

## 3. AC3 and the falsification checks

AC3 (`allEndedCancelled` and `allSlotsFree` hold; no offscreen document created when the cancel lands before the lease): `allEndedCancelled` true and `allSlotsFree` true in all 21 jobs (both arms and base). In-phase cancels (worker phase `extracting` at fire): new45 113 of 113 with no offscreen document created; ctl45 26 of 61 had an offscreen document created after the cancel was due. One out-of-phase new45 cancel (1150, phase `indexing` at fire) created an offscreen document and acked in 20.9 ms; the harness `offscreenNeverCreated` invariant for those jobs is true, so it appears to count in-phase cancels only (not verified in the harness source).

Falsification (is an unsliced segment or a browser/IPC stall still present?), over all 140 extract cancels per arm:

| Check | ctl45 | new45 |
|---|---|---|
| Offscreen document created | 105 runs; `fireLateMs` above 60 ms in 34 (up to 156.1, the `indexing` mark before the fire in those runs); inbound leg above 100 ms in 82 of 102 with a measured inbound leg (3 null; max 252.8 ms) | 1 run: `fireLateMs` 0.0, inbound 18.1 ms, ack 20.9 ms |
| Slow acks (> 250 ms) | 14: 9 are `extracting` at fire with `fireLateMs` 32 to 45 ms, inbound 139 to 253 ms and, in 8 of 9, outbound about 100 ms (275.7 to 301.9 ms); 5 are `indexing` at fire with `fireLateMs` 138 to 156 ms and inbound 103 to 121 ms (250.1 to 280.9 ms) | none |
| All runs: `fireLateMs` max / above 60 ms | 156.1 / 34 | 60.8 / 1 (not an offscreen run, ack within 250 ms) |
| All runs: inbound leg max / above 100 ms | 252.8 / 85 of 137 (3 runs have a null inbound leg) | 118.4 / 7 of 140 (all acked within 195.8 ms, no offscreen document) |

So no unsliced segment or stall above the thresholds remains in new45 in this sample: the long late-fire (`indexing` mark before the fire) and the long inbound leg that dominate the ctl45 slow acks are absent. The residual new45 inbound legs of 100 to 118 ms and one `fireLateMs` of 60.8 ms are below the 250 ms bound but show the event loop is not free of 100 ms stalls under a non-idle host; they are not attributed to a cause here (NOT_VERIFIED).

## 4. AC2: cost guard (paired median, uncancelled extraction, 1.10)

n = 15 pairs per row, 3 interleaved rounds, all 45 extract runs in phase:

| Pair | Method | Per round (1, 2, 3) | Paired median | Min to max | Guard 1.10 |
|---|---|---|---|---|---|
| new45 / base | M (worker marks) | 1.040, 1.049, 1.143 | 1.049 | 0.969 to 1.402 | PASS as measured |
| new45 / base | P (polled) | 0.952, 0.941, 1.008 | 0.952 | 0.858 to 1.249 | PASS as measured |
| ctl45 / base | M | 0.934, 0.953, 0.977 | 0.954 | 0.927 to 1.060 | PASS as measured |
| ctl45 / base | P | 0.994, 1.008, 1.047 | 1.008 | 0.950 to 1.195 | PASS as measured |
| new45 / ctl45 (isolates #712) | M | 1.057, 1.086, 1.150 | 1.089 | 0.985 to 1.469 | informational |
| new45 / ctl45 | P | 0.942, 0.933, 0.962 | 0.944 | 0.868 to 1.273 | informational |

Base job medians (ms), rounds 1 to 3: M 1052.4, 1049.1, 1016.0; P 1050, 1012, 998. new45 M 1100.0, 1093.6, 1156.0; new45 P 995, 952, 1003.

Reading: the guard passes on both methods against the 25 ms base on the `87e2ba4b` tree. Two cautions that should not be hidden: (1) Method M (marks) is 4.9% above base and 8.9% above ctl45 for new45, and round 3 alone is 1.143 (above 1.10 per round), while Method P is below base; the two methods disagree in direction, which is consistent with the `indexing` mark in new45 being stamped later than the polled transition (not investigated; NOT_VERIFIED), and the pair maximum 1.402 on M shows a heavy right tail on a busy host. (2) The base arm is built on the `87e2ba4b` tree, so these ratios are against a base that includes #712; comparison with the 2026-12-13 cost data (tree `8d3f74b5`, mvp-1.0) crosses trees and is not a paired comparison.

## 5. Statuses

| Criterion | Status |
|---|---|
| AC1 every cancel due at the end offsets (900 to 1150, any phase at fire) acked within 250 ms, 0 `ack-timeout`, n >= 50, new45 | PASS as measured (120 of 120; 100 of 100 for 900 to 1100; worst 195.8 ms; 0 timeouts; one machine, host not idle) |
| AC1 +750 ms mid-extraction offset <= 250 ms, new45 | PASS as measured (20 of 20, worst 151.1 ms) |
| AC1 for ctl45 (same harness, before #712) | FAIL as measured (14 of 120 above 250 ms, worst 301.9 ms; 0 timeouts) |
| Hypothesis: slow acks came from synchronous SW handoff steps, and #712 removes them | SUPPORTED by the A/B comparison (ctl45 14 of 120 to new45 0 of 120; the long `fireLate` and inbound legs vanish); causal attribution to individual handoff steps NOT_VERIFIED |
| AC2 paired median <= 1.10 vs base, new45, Method M | PASS as measured (1.049; round 3 is 1.143) |
| AC2 paired median <= 1.10 vs base, new45, Method P | PASS as measured (0.952) |
| AC3 `allEndedCancelled` and `allSlotsFree` in every job | PASS as measured (21 of 21 jobs) |
| AC3 no offscreen document when the cancel lands before the lease, new45 | PASS as measured (0 of 113 in-phase cancels; 1 of 27 out-of-phase cancels created one, acked in 20.9 ms) |
| Idle machine, other hardware, headed Chrome, a larger n, ratified acceptance | NOT_VERIFIED (no ratified PASS is claimed; the founder's call) |
| `scan-timeout` rates, `EXTRACT_YIELD_MS` other than 45 | NOT_RUN |

## 6. Caveats and disclosures

- One machine, one fixture, one Chrome 143.0.7499.4 (the pinned build, not the user's installed Chrome), non-idle host (load 2.8 to 6.0 at launches), n = 20 per offset per arm for cancels, n = 15 pairs for cost. Rare tails (a stall in 1 of several hundred runs) are not excluded by 120 cancels.
- `ctl45` is `e95d01a8` with only the yield constant edited from 40 to 45 ms, so the "before" arm is NOT byte-identical to what shipped before #712 (production was 40 ms).
- The out-of-phase cancels (extraction already over, or phase mark missing for 3 ctl45 runs) are included in AC1 and shown separately; they are not excluded from the pass count.
- The `ctl45` control is `e95d01a8` with only the yield constant edited (40 to 45); it already contains #642. The cost `base` is the `87e2ba4b` tree with the 25 ms MessageChannel yield. Home directory strings were replaced or absent in the committed files.
- The 1150 ms jobs (`L3`) were added after the first two rounds showed extraction ending at about 1100 to 1180 ms after arming (the "add 1150" condition of the protocol); they used the same harness settings and the same two builds.
- Integrity: no result marker or file was edited by hand, no runner was killed, no job was rerun or discarded, every launched job's output is included. The runner's DONE marker is written by `run.sh` only after `cancel-load.json` exists. The jobs were launched by the plain runner scripts (`run.sh`, `run3.sh`) after `memory-admission.py check --weight heavy` printed two consecutive ADMITs; they were NOT registered with the `tools/campaign/lane.py` heavy-lane scheduler (as the earlier runs of this ticket also were not), so any lane reservation by another session was not consulted beyond the admission check.
- `analyze_handoff.py` is new in this note; it was written for the new arm and directory names and has no tests.

## 7. Provenance

Raw data: `<arm>-L<k>-<a|b>/cancel-load.json` (cancel jobs), `<arm>-C<round>/cancel-load.json` (cost jobs), `progress.txt` and `progress3.txt` (launch time, load, free disk and the two admission lines per job), `summary.txt`, `analyze_handoff.py`, `build.sh`, `run.sh`, `run3.sh`, `build.log` (built commit shas), `diff-ctl45.patch`, `diff-base.patch` (`new45` has no patch). Commit shas: `e95d01a8a62118da698190ff302493509cab7621` (ctl45 base tree), `87e2ba4bb46230b4853f0f512ec62c6d271829f4` (new45 and base tree).
