# CIB-30 quota/LRU real-Chromium harness, repeated n=5 on mvp-1.0, 2026-12-14

The single-run evidence (the notes `real-chromium-quota-1-0-2026-12-12` and `real-chromium-quota-2026-12-10` under `docs/engineering/evidence/CIB-30/`, which exist on the mvp-1.1 branch, not on mvp-1.0) left the lookup goal P95 <= 1 ms NOT_VERIFIED because it was one run. This note repeats the same harness five times on the `origin/mvp-1.0` head `24c809852cf1a50d6dcb50cf1a7ab3f9ee24935b` and reports every run plus the spread. No product code was changed. Raw per-run output: `quota-lru-repeat-1.0-2026-12-14-data/run1.json` to `run5.json`; aggregates: `summary.json`; host state: `env.txt`.

## Procedure

- Harness: `tools/chrome-e2e/storeQuotaRun.mjs` (+ `storeQuotaLib.mjs`, `storeQuotaEntry.ts.txt`), identical on mvp-1.0 and mvp-1.1 at the time of the run. Clean fresh worktree of the head, `pnpm install --frozen-lockfile` and `pnpm build` in `apps/extension` once, then five sequential runs: `CHROME_BIN=<Chrome for Testing 143.0.7499.4 macOS x64 binary from the local toolchain cache> node tools/chrome-e2e/storeQuotaRun.mjs --out <runN.json>`.
- Each run is a fresh Chrome launch with its own temp profile (created and removed by the harness), `--remote-debugging-port=0` (ephemeral, checked against the forbidden-port list by the harness), loopback fixture server only. The store is bundled unmodified from source. No other browser profile was touched.
- Chrome 143 local build, not the 158 linux64 build pinned in `tools/chrome-e2e/chrome-for-testing.json`; the hosted lane was not run (NOT_RUN).
- Heavy admission: `memory-admission.py check --weight heavy` returned two consecutive ADMITs (about 40 s apart) before each of the five Chrome launches (log: `admission.log`; run 1 waited through three REFUSEs first, hysteresis, the first logged at 13:55:51, after the `env.txt` start line at 13:55:20). Nothing was run on a REFUSE and admission was never overridden. The build-time admission gate is not recorded in this log. One heavy job at a time.
- Host not idle (other sessions active); load averages at the start of each run are in `env.txt`. Timings are indicative only; an idle-machine claim is NOT_VERIFIED. Load (1-minute average, from `env.txt`): 3.66 to 15.25 across the per-run pre/post samples; at the start of the session the 1/5/15-minute averages were 5.99 / 20.69 / 18.00.

## Result: assertions

Every run: outcome `complete`, verdict PASS, 26 assertions PASS, 0 FAIL, no scenario errors. The same 26 assertion ids passed in all 5 runs (5/5 PASS for each id: quota override, quota-forced eviction, LRU eviction order, active snapshot protected, no corruption, survivors verified, oversize put rejected fail-closed, store usable after quota error, budget LRU, two-tab same-snapshot dedupe, delete verification, lookup fill and read-back). Status for the behavioural criteria: PASS-as-measured, n=5 (26/26 in 5/5 runs), small sample.

## Result: lookup latency (P95 goal <= 1 ms)

How the harness defines it: for each shard class, 2000 timed `getShard` calls (the production read, including the awaited LRU touch write) on a store filled to about 82 percent of a 32 MiB quota (usage at measure 27,670,678 to 27,671,726 B across runs). Percentiles are nearest-rank over those 2000 per-call samples (`percentile()` in `storeQuotaLib.mjs`: sorted, rank = ceil(p/100 * n)). The harness reports `observedWithinGoal = (P95 <= 1 ms)` as data and fixes `goalVerdict` to NOT_VERIFIED. Timer resolution in this headless build is 0.1 ms. The "P95 over runs" row below is the nearest-rank P95 of the five per-run values, which with n=5 equals the maximum; it is shown only to match the requested min/median/P95/max form.

Small 4 KiB shard (milliseconds):

| Run | P50 | P95 | P99 | max | P95 <= 1 ms |
|---|---|---|---|---|---|
| 1 | 0.6 | 1.2 | 1.4 | 3.2 | no |
| 2 | 1.1 | 1.6 | 2.2 | 62.7 | no |
| 3 | 0.8 | 1.4 | 1.9 | 3.1 | no |
| 4 | 0.7 | 1.4 | 1.9 | 2.8 | no |
| 5 | 1.6 | 3.5 | 7.9 | 30.2 | no |
| **min over runs** | 0.6 | 1.2 | 1.4 | 2.8 | |
| **median over runs** | 0.8 | 1.4 | 1.9 | 3.2 | |
| **P95 (nearest rank) over runs** | 1.6 | 3.5 | 7.9 | 62.7 | |
| **max over runs** | 1.6 | 3.5 | 7.9 | 62.7 | |

Runs with per-run P95 <= 1 ms: 0 of 5.

Large 256 KiB shard (milliseconds):

| Run | P50 | P95 | P99 | max | P95 <= 1 ms |
|---|---|---|---|---|---|
| 1 | 1.2 | 2.1 | 2.7 | 15.4 | no |
| 2 | 1.5 | 2.3 | 3.3 | 45.2 | no |
| 3 | 1.6 | 2.3 | 3.0 | 18.2 | no |
| 4 | 1.2 | 1.7 | 2.2 | 25.2 | no |
| 5 | 2.6 | 4.6 | 10.8 | 47.5 | no |
| **min over runs** | 1.2 | 1.7 | 2.2 | 15.4 | |
| **median over runs** | 1.5 | 2.3 | 3.0 | 25.2 | |
| **P95 (nearest rank) over runs** | 2.6 | 4.6 | 10.8 | 47.5 | |
| **max over runs** | 2.6 | 4.6 | 10.8 | 47.5 | |

Runs with per-run P95 <= 1 ms: 0 of 5.

## Verdict on the goal

The goal P95 <= 1 ms is NOT_VERIFIED and is not ratified here. As measured on this host, the large 256 KiB class exceeded 1 ms P95 in every run, and the small 4 KiB class met it in 0 of 5 runs. Run-to-run variation is large (the worst small-shard run is a multiple of the best), which is consistent with host noise on a non-idle machine but is not shown to be. The earlier single 1.0 run's small-shard P95 of 0.9 ms is NOT reproduced here (new minimum 1.2 ms); its large-shard 1.7 ms equals the new minimum. n=5, one machine, one headless build, one host state: too small to estimate a tail or to claim a stable distribution.

Not covered: headed profile, Firefox, browser-initiated best-effort eviction, a real extension origin, the pinned Chrome 158 linux64 build.
