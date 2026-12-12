# CIB-26 yield retune investigation on a 1.0 head, 2026-12-12

Scope: the 40 ms `postTask` yield fails the 1.10 design guard on a 1.0 head (`yield-cancel-1-0-measure-2026-12-12.md`: 1.108 Method M, 1.152 Method P). This note investigates with controlled repeated runs whether a retune of the yield parameters passes the guard together with the Jira CIB-26 acceptance (every in-phase extract cancel acked within 250 ms) and without the 415 ms anomaly. The guard is unchanged and was not reinterpreted. No product code was changed; no retune PR was opened (see section 6).

## 1. Setup

| Item | Value |
|---|---|
| Source tree | one worktree detached at `origin/mvp-1.0` head `e4a49fc18e1881a0f9150d705aad92c24171f1bd`; arms differ only by the diffs in `diff-*.patch` (the yield constant, the postTask priority, or postTask disabled); every arm was built with the same `pnpm build` (all gates ok) and copied; built `background.js` checked for the constant |
| `base` | 25 ms, MessageChannel yield (postTask disabled): the guard's baseline built from the 1.0 tree itself (the 1.0 note used a prebuilt 1.1-era build) |
| `c40a`, `c40b` | 40 ms postTask (the shipped value); the SAME build directory run as two arms: the A/A noise floor |
| `c45`, `c50` | 45 ms, 50 ms postTask background |
| `c40uv` | 40 ms, postTask priority `user-visible` (exploratory) |
| Cost jobs | `tierATiming.mjs cancelLoad`, `CANCEL_DOWNLOAD_OFFSETS=100 CANCEL_EXTRACT_OFFSETS=3000 CANCEL_REPS=5` (the protocol of the earlier notes); 18 jobs, 3 rounds of 6 arms, arm order rotated each round, one job at a time; n = 15 per arm; `memory-admission.py check --weight heavy` printed ADMIT immediately before each launch; load average at each launch is in `progress.txt` (1 min average 2.4 to 5.3, 12 CPUs; NOT an idle machine) |
| Cancel jobs | `CANCEL_REPS=5`, download +100, extract +150/+300/+500/+750/+1000 (30 runs): `cancel-c45-{1,2}`, `cancel-c50-{1,2}`, `cancel-c40uv-1`; plus a probe `probe-c40-late` (40 ms, extract +1000/+1050/+1100/+1150/+1200) |

## 2. Extraction cost (paired by slot against `base`, n = 15 per arm)

| Arm | M median ms | Paired median ratio M | Per round M | Paired median ratio P | Guard 1.10 |
|---|---|---|---|---|---|
| base | 1080.0 | 1 | | 1 | |
| c40a (40 ms) | 1241.4 | 1.146 | 1.146, 1.153, 1.123 | 1.199 | FAIL |
| c40b (40 ms, same build) | 1198.1 | 1.100 | 0.940, 1.103, 1.185 | 1.147 | FAIL (P); M at the guard |
| c40 pooled (a+b, n = 30) | | 1.125 | | 1.173 | FAIL |
| c45 | 999.5 | 0.913 | 0.835, 0.913, 0.950 | 0.958 | PASS |
| c50 | 1041.7 | 0.949 | 0.879, 0.949, 1.010 | 0.989 | PASS |
| c40uv | 1004.2 | 0.930 | 0.927, 0.906, 0.933 | 0.890 | PASS |

A/A noise floor (c40b against c40a, same build, paired): median ratio 0.956 (M), 0.967 (P), pair range 0.61 to 1.07; per-round A/A ratios of c40b to base differ by up to 0.25 (0.940 to 1.185). The paired median therefore resolves differences of a few percentage points and a single round is not reliable.

The 40 ms cost FAIL reproduces on a 1.0 tree against a 1.0 baseline (pooled 1.125 M, 1.173 P; 1.108 and 1.152 in the earlier note), so it is not an artifact of the old baseline build. The 45 and 50 ms arms pass the guard by about 10 to 20 points, beyond the A/A noise (about 4 points paired median); the unexpectedly large drop from 40 to 45 ms (about 20 points for 5 ms) is not explained and is likely partly noise at this resolution. Per-yield cost and the number of yields were not instrumented separately (NOT_VERIFIED).

## 3. Cancel acknowledgement

| Arm (jobs) | In-phase extract cancels | Acked, within 250 ms | Failures |
|---|---|---|---|
| c45 (2 jobs) | 50 | 46 | 1 acked at 499.5 ms (+750), `ack-timeout` 349.4 ms (+300, no offscreen), `ack-timeout` 384.0 and 368.3 ms (+1000, offscreen created) |
| c50 (2 jobs) | 50 | 46 | `ack-timeout` 439.5 ms (+300, no offscreen), `ack-timeout` 413.2, 332.8, 304.8 ms (+1000, offscreen created) |
| c40uv (1 job) | 25 | 8 | 17 `ack-timeout` (270 to 993 ms): `user-visible` priority loses the property the background yield provides, rejected |
| c40 (earlier notes, 1.0 and 1.1) | 25 + 25 | 50 | none, worst 134.1 ms |

The +1000 ms failures at 45 and 50 ms coincide with extraction ending: the 45 and 50 ms arms extract in about 1000 ms, so the cancel lands at the extraction to indexing boundary (inbound message delay 186 to 265 ms, then an offscreen document is created: the "415 ms anomaly" signature). The probe on the shipped 40 ms build confirms this is not specific to the yield interval: with the cancel at +1050 to +1200 ms (extraction takes about 1200 ms at 40 ms) 13 of 20 cancels were `ack-timeout` (208 to 360 ms, offscreen created) while +1000 ms were 5 of 5 acked (79 to 128 ms). So the earlier 415.4 ms event is explained as a pre-existing end-of-extraction cancel weakness (cancel racing the phase transition), not as a 50 ms property. That weakness is a separate defect: no cancel offset in the current plan lands there for 40 ms, which is why 40 ms looked clean. The two mid-extraction slow acks at +300 and +750 ms (one each in c45 and c50, one at 499.5 ms) are not explained and, at n = 50 per arm, neither confirm nor exclude a real tail.

## 4. Statuses

| Criterion | 40 ms (shipped) | 45 ms | 50 ms | 40 ms user-visible |
|---|---|---|---|---|
| Paired median extraction ratio <= 1.10, M (this note) | FAIL (1.125 pooled) | PASS (0.913) | PASS (0.949) | PASS (0.930) |
| Same, P | FAIL (1.173) | PASS (0.958) | PASS (0.989) | PASS (0.890) |
| Every in-phase extract cancel acked within 250 ms (25 per job, harness offsets) | PASS (earlier notes, 50 of 50) | FAIL (46 of 50) | FAIL (46 of 50) | FAIL (8 of 25) |
| `offscreenNeverCreated` | PASS (earlier notes) | FAIL (1 job, boundary) | FAIL (1 job, boundary) | not evaluated |
| Idle machine | NOT_VERIFIED | NOT_VERIFIED | NOT_VERIFIED | NOT_VERIFIED |
| Cancel at extraction end for any arm (boundary defect) | FAIL (probe: 13 of 20 timeouts at +1050 to +1200) | FAIL | FAIL | NOT_RUN |
| Download cancel offsets other than +100, other hardware, scan-timeout rates | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |

## 5. Trade-off curve and minimum failing margin

On this host and 1.0 tree the only parameters tried form this curve: 40 ms passes cancel at the plan offsets but fails cost by 0.025 to 0.073 over the guard (pooled M 1.125 and P 1.173; 1.108 and 1.152 earlier); 45 and 50 ms pass cost with margin but fail the 250 ms cancel criterion in 4 of 50 in-phase cancels each (best case 46 of 50; failing acks are 54.8 ms (304.8) to 249.5 ms (499.5) over the 250 ms bound); `user-visible` is cheap but unacceptable on cancel. 35 and 25 ms (earlier notes) fail cost. No tested parameter passes both bars honestly, so no retune was implemented and the guard was not adjusted.

## 6. Decision and follow-up

- Retune PR (base `mvp-1.0`): NOT_RUN. No candidate passes the guard and the cancel criterion together.
- Open for the owner: (a) the end-of-extraction cancel weakness (cancel racing the extract to index transition; reproduces at 40 ms) is a real defect that explains the 415 ms event and should be a ticket or fixed in code (for example polling the cancel token when extraction completes before indexing starts); with it fixed, 45 or 50 ms may become acceptable, but the mid-extraction slow acks (3 of 100) would still need a larger sample; (b) a retune to 45 ms is a documented engineering trade-off the owner may authorize after (a), re-measured with `CANCEL_REPS` above 5 and an offset set that includes the extraction end.

## 7. Provenance

Raw data: `<arm>-<round>/cancel-load.json` (cost), `cancel-*/` and `probe-c40-late/` (cancel), `progress.txt` (launch times and load at each launch), `summary.json` (`analyze.py <dir>`; the arm names are `base`, `c40a`, `c40b`, `c45`, `c50`, `c40uv`), `cancel-summary.txt` (`analyze_cancel.py`), `build.sh`, `run.sh`, `runcancel.sh`, `probe.sh`, `diff-*.patch`. Home directory replaced by `~` and `/private/tmp` by `/tmp`.
