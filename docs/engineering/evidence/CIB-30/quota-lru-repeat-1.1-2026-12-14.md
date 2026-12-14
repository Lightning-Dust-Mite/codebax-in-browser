# CIB-30 quota/LRU real-Chromium harness, repeated n=5 on mvp-1.1, 2026-12-14

The single-run evidence (`real-chromium-quota-1-0-2026-12-12/`, `real-chromium-quota-2026-12-10/`) left the lookup goal P95 <= 1 ms NOT_VERIFIED because it was one run. This note repeats the same harness five times on the `origin/mvp-1.1` head `440c1658aa51bfe9dbb94bb5c7cbfd5a195ef220` and reports every run plus the spread. No product code was changed. Raw per-run output: `quota-lru-repeat-1.1-2026-12-14-data/run1.json` to `run5.json`; aggregates: `summary.json`; host state: `env.txt`.

## Procedure

- Harness: `tools/chrome-e2e/storeQuotaRun.mjs` (+ `storeQuotaLib.mjs`, `storeQuotaEntry.ts.txt`), identical on mvp-1.0 and mvp-1.1 at the time of the run. Clean fresh worktree of the head, `pnpm install --frozen-lockfile` and `pnpm build` in `apps/extension` once, then five sequential runs: `CHROME_BIN=<Chrome for Testing 143.0.7499.4 macOS x64 binary from the local toolchain cache> node tools/chrome-e2e/storeQuotaRun.mjs --out <runN.json>`.
- Each run is a fresh Chrome launch with its own temp profile (created and removed by the harness), `--remote-debugging-port=0` (ephemeral, checked against the forbidden-port list by the harness), loopback fixture server only. The store is bundled unmodified from source. No other browser profile was touched.
- Chrome 143 local build, not the 158 linux64 build pinned in `tools/chrome-e2e/chrome-for-testing.json`; the hosted lane was not run (NOT_RUN).
- Heavy admission: `memory-admission.py check --weight heavy` returned two consecutive ADMITs (about 40 s apart) before each of the five Chrome launches (log: `admission.log`, no REFUSEs). Admission was never overridden. The build-time admission gate is not recorded in this log. One heavy job at a time.
- Host not idle (other sessions active); load averages at the start of each run are in `env.txt`. Timings are indicative only; an idle-machine claim is NOT_VERIFIED. Load (1-minute average, from `env.txt`): 3.82 to 8.27 across the per-run pre/post samples; at the start of the session the 1/5/15-minute averages were 6.35 / 8.61 / 11.94.

## Result: assertions

Every run: outcome `complete`, verdict PASS, 26 assertions PASS, 0 FAIL, no scenario errors. The same 26 assertion ids passed in all 5 runs (5/5 PASS for each id: quota override, quota-forced eviction, LRU eviction order, active snapshot protected, no corruption, survivors verified, oversize put rejected fail-closed, store usable after quota error, budget LRU, two-tab same-snapshot dedupe, delete verification, lookup fill and read-back). Status for the behavioural criteria: PASS-as-measured, n=5 (26/26 in 5/5 runs), small sample.

## Result: lookup latency (P95 goal <= 1 ms)

How the harness defines it: for each shard class, 2000 timed `getShard` calls (the production read, including the awaited LRU touch write) on a store filled to about 82 percent of a 32 MiB quota (usage at measure 27,670,678 to 27,671,701 B across runs). Percentiles are nearest-rank over those 2000 per-call samples (`percentile()` in `storeQuotaLib.mjs`: sorted, rank = ceil(p/100 * n)). The harness reports `observedWithinGoal = (P95 <= 1 ms)` as data and fixes `goalVerdict` to NOT_VERIFIED. Timer resolution in this headless build is 0.1 ms. The "P95 over runs" row below is the nearest-rank P95 of the five per-run values, which with n=5 equals the maximum; it is shown only to match the requested min/median/P95/max form.

Small 4 KiB shard (milliseconds):

| Run | P50 | P95 | P99 | max | P95 <= 1 ms |
|---|---|---|---|---|---|
| 1 | 0.7 | 0.9 | 1.4 | 25.7 | yes |
| 2 | 0.9 | 1.2 | 1.3 | 2.7 | no |
| 3 | 2.1 | 2.8 | 4.1 | 27.0 | no |
| 4 | 0.6 | 0.9 | 1.2 | 4.4 | yes |
| 5 | 1.1 | 1.9 | 3.0 | 8.4 | no |
| **min over runs** | 0.6 | 0.9 | 1.2 | 2.7 | |
| **median over runs** | 0.9 | 1.2 | 1.4 | 8.4 | |
| **P95 (nearest rank) over runs** | 2.1 | 2.8 | 4.1 | 27.0 | |
| **max over runs** | 2.1 | 2.8 | 4.1 | 27.0 | |

Runs with per-run P95 <= 1 ms: 2 of 5.

Large 256 KiB shard (milliseconds):

| Run | P50 | P95 | P99 | max | P95 <= 1 ms |
|---|---|---|---|---|---|
| 1 | 1.3 | 1.9 | 2.4 | 15.5 | no |
| 2 | 1.7 | 2.2 | 2.6 | 43.2 | no |
| 3 | 3.0 | 3.7 | 4.8 | 25.8 | no |
| 4 | 1.2 | 1.7 | 2.3 | 13.4 | no |
| 5 | 2.1 | 3.2 | 8.6 | 24.3 | no |
| **min over runs** | 1.2 | 1.7 | 2.3 | 13.4 | |
| **median over runs** | 1.7 | 2.2 | 2.6 | 24.3 | |
| **P95 (nearest rank) over runs** | 3.0 | 3.7 | 8.6 | 43.2 | |
| **max over runs** | 3.0 | 3.7 | 8.6 | 43.2 | |

Runs with per-run P95 <= 1 ms: 0 of 5.

## Verdict on the goal

The goal P95 <= 1 ms is NOT_VERIFIED and is not ratified here. As measured on this host, the large 256 KiB class exceeded 1 ms P95 in every run, and the small 4 KiB class met it in 2 of 5 runs. Run-to-run variation is large (the worst small-shard run is a multiple of the best), which is consistent with host noise on a non-idle machine but is not shown to be. The earlier single 1.0 run's small-shard P95 of 0.9 ms and the earlier 1.1 value of 1.0 ms are both inside the new 0.9 to 2.8 ms range here. n=5, one machine, one headless build, one host state: too small to estimate a tail or to claim a stable distribution.

Not covered: headed profile, Firefox, browser-initiated best-effort eviction, a real extension origin, the pinned Chrome 158 linux64 build.
