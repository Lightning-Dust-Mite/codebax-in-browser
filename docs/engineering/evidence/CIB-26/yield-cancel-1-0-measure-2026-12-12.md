# CIB-26 yield and cancel measurements on a 1.0 head, 2026-12-12

Scope: the founder rule is that 1.1 evidence does not count for 1.0. This note repeats the protocol of `yield-interval-tuning-2026-12-11.md` (the 40 ms `postTask` decision, PR #583 and the c40 PR) on `origin/mvp-1.0` head `e4a49fc18e1881a0f9150d705aad92c24171f1bd` (carries the CIB-26 fix chain #597 and the cancel/chromeGuard harness #602; `EXTRACT_YIELD_MS = 40` in `apps/extension/src/tar.ts`). No product, harness or lane code was changed. No ticket verdict is given; no threshold is adopted or altered.

## 1. Setup

| Item | Value |
|---|---|
| New arm (`new`) | worktree `cbx-CIB-26-m10`, detached at `e4a49fc1`, `pnpm install --frozen-lockfile`, `pnpm build` in `apps/extension` (all gates ok; built `background.js` contains `lastYield>=40`) |
| Baseline arm (`base`) | the same prebuilt 25 ms MessageChannel build as the 1.1 notes (`cbx-ext-cancel-after`, tree `43912dbb`), reused unchanged; it is not a 1.0 build |
| Harness | `tools/chrome-e2e/tierATiming.mjs cancelLoad` and `bundle.mjs` from the 1.0 worktree (not the 1.1 harness worktree); `CANCEL_DOWNLOAD_OFFSETS=100 CANCEL_EXTRACT_OFFSETS=3000 CANCEL_REPS=5` for the cost jobs |
| Interleaving | six jobs of 5 reps, one at a time, order base, new repeated 3 times (`m10-{base,new}-{1,2,3}`, ports 9801 to 9812), n = 15 per arm, 30 of 30 extract runs in phase |
| Cancel run | `m10-cancel` on the 1.0 build: `CANCEL_REPS=5`, download +100 ms, extract +150, +300, +500, +750, +1000 ms (30 runs, the same reduced plan as the 1.1 tuning note) |
| Runner | a plain sequential shell script, not the lane scheduler (same commands as the lane job definitions `cib26-tune-*`); `memory-admission.py check --weight heavy` printed ADMIT first and the lane was idle |
| Machine | the same Intel i7-8850H class host as the 1.1 notes, Chrome for Testing 1200 build, offline mode with local TLS fixture |

Each cost job exits 3 (`outcome: incomplete`, extract offset 3000 ms unmeasurable by design, the cancel fires after extraction); invariants `ok` in all six.

## 2. Host load (NOT an idle machine)

Other processes were running. The 1-minute load average sampled every 20 s (`load-samples.log`, 37 samples) ranged 3.09 to 7.3. Idle machine: NOT_VERIFIED.

## 3. Extraction cost (interleaved, n = 15 per arm)

Method M: worker marks. Method P: polled transitions.

| Arm | M median (ms) | M min / Q1 / Q3 / max | P median (ms) | M job medians |
|---|---|---|---|---|
| base 25 ms MessageChannel | 1082.2 | 1058.6 / 1064.7 / 1101.5 / 1136.6 | 1080 | 1102.8, 1082.2, 1066.4 |
| new (1.0 head, 40 ms postTask) | 1204.7 | 1157.1 / 1179.8 / 1231.6 / 1307.0 | 1244 | 1225.7, 1199.8, 1228.6 |

| Ratio to base | Median ratio | Paired-by-slot median (min to max of 15 pairs) |
|---|---|---|
| Method M | 1.113 | 1.108 (1.069 to 1.198) |
| Method P | 1.152 | 1.152 (1.106 to 1.212) |

## 4. Cancel latency (`dueToAckMs`, n = 5 per offset, one machine)

Report: `outcome: complete`, 30 of 30 `acked`, 0 out of phase, `unmeasurableOffsets` empty, `allEndedCancelled`, `allSlotsFree` and `offscreenNeverCreated` true, `scheduler.postTask` present in 30 of 30 runs. One run (extract +150 ms rep 3) has `phaseDisagrees` (worker mark `extracting`, polled `downloading`); `phaseDisagreementRuns` is 1 (the 1.1 notes report 0).

| Phase and offset | min / median / max (ms) |
|---|---|
| download +100 | 3.5 / 18.8 / 19.4 |
| extract +150 | 85.2 / 90.8 / 102.4 |
| extract +300 | 81.5 / 90.2 / 125.0 |
| extract +500 | 41.2 / 85.5 / 127.1 |
| extract +750 | 87.3 / 114.1 / 126.3 |
| extract +1000 | 110.1 / 118.6 / 134.1 |

Worst extract cancel 134.1 ms (25 of 25 acked), none above 150 ms target worst, none above 250 ms.

## 5. Statuses and comparison with the 1.1 numbers

Criteria cited: cancel ack <= 250 ms (Jira CIB-26 acceptance); paired median extraction ratio <= 1.10 (design guard in `yield-interval-tuning-2026-12-11.md` section 5 and the c40 PR). Nothing was adopted or altered.

| Metric | 1.0 head `e4a49fc1` (this note) | 1.1 (`yield-interval-tuning-2026-12-11.md`, c40) | Status on 1.0 |
|---|---|---|---|
| Paired median ratio, Method M | 1.108 | 1.080 | FAIL |
| Paired median ratio, Method P | 1.152 | 1.112 | FAIL |
| Every in-phase extract cancel acked and <= 250 ms | 25 of 25, worst 134.1 ms | 25 of 25, worst 131.0 ms | PASS |
| `offscreenNeverCreated` | true | true | PASS |
| Idle machine | load 3.09 to 7.3 | load 5.9 to 11.6 | NOT_VERIFIED |
| Download cancel offsets other than +100 ms, n above 5 | not run | not run | NOT_RUN |
| Other hardware, headed Chrome, `scan-timeout` rates, other tarballs | n/a | n/a | NOT_VERIFIED |

Notes: the Method M FAIL is 1.108 against the 1.10 guard (above it by 0.008); both PASS rows mean as measured (n = 5 per offset, one machine, non-idle host).

The 1.0 measurement differs from the 1.1 numbers on cost: the Method M paired ratio is 1.108 against 1.080 and Method P is 1.152 against 1.112, so the 1.0 head is above the 1.10 guard on both methods where 1.1 passed on M. Cancel latency agrees (worst 134.1 against 131.0 ms). Possible contributors, none tested: this run is a single batch on a different load level (base median 1082 ms here against 1168 ms in 1.1), the 1.0 head differs from the 1.1 candidate tree by the CIB-26 fix chain and other changes beyond the constant, and the baseline arm is the old 1.1-era build, not a 1.0 build. Any change to the yield constant or the guard is an owner decision and is not made here.

## 6. Provenance

Raw data: `yield-cancel-1-0-measure-2026-12-12/m10-{base,new}-{1,2,3}/cancel-load.json`, `m10-cancel/cancel-load.json`, `load-samples.log`, `analyze.py` (run `python3 -I analyze.py <dir>`, reads `<dir>/m10-<arm>-<k>/cancel-load.json`). Original files: `/tmp/cbx-cib26-cancel10/`.
