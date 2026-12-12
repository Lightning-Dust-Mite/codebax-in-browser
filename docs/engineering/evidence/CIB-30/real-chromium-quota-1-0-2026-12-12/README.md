# CIB-30 real-Chromium quota/LRU run on the 1.0 head, 2026-12-12

Measurement of the backported harness (PR #618) on `origin/mvp-1.0` at `e4a49fc18e1881a0f9150d705aad92c24171f1bd` (clean fresh worktree, `pnpm install --frozen-lockfile` and `pnpm build` in `apps/extension` done first). Raw results: `results.json` (records revision e4a49fc1). Compare with the 1.1 run in `../real-chromium-quota-2026-12-10/`.

- Command: `CHROME_BIN="<Chrome for Testing 143.0.7499.4 macOS binary from the local toolchain cache>" node tools/chrome-e2e/storeQuotaRun.mjs --out <results.json>`
- Exit status: 0. Status: PASS (outcome `complete`, 26 assertions PASS, 0 FAIL, no scenario errors).
- Heavy admission: `memory-admission.py check --weight heavy` printed ADMIT immediately before launch.
- Host not idle: other sessions were running; load average about 4.1 to 4.5 at launch. Timings are indicative only.
- Chrome 143 local build, not the 158 linux64 build pinned in `tools/chrome-e2e/chrome-for-testing.json`; the hosted lane was not run (NOT_RUN). Debug port is ephemeral (`--remote-debugging-port=0`), checked by the harness against its forbidden-port list; loopback only, no github.com.

## Comparison with the 1.1 run (same harness, 26 assertions each)

| Item | 1.1 run (81a77d9f, 2026-12-10) | 1.0 run (e4a49fc1, 2026-12-12) |
|---|---|---|
| Assertions PASS / FAIL | 26 / 0 | 26 / 0 |
| Storage at lookup measure (of 32 MiB quota) | 27,671,737 B | 27,671,183 B |
| small 4 KiB shard, n=2000: P50 / P95 / P99 / max ms | 0.7 / 1.0 / 1.3 / 2.5 | 0.6 / 0.9 / 1.1 / 2.3 |
| large 256 KiB shard, n=2000: P50 / P95 / P99 / max ms | 1.3 / 2.0 / 2.3 / 9.6 | 1.2 / 1.7 / 2.1 / 15.1 |

Behavioural results (quota eviction order, active snapshot protected, quota rejection fail-closed, two-tab dedupe, delete verification) are identical in verdict on both heads.

Lookup latency is MEASURED only. The ticket goal of P95 <= 1 ms stays NOT_VERIFIED (one machine, one headless run on a non-idle host). Observed here: small shard P95 0.9 ms (within), large 256 KiB shard P95 1.7 ms (above 1 ms), as in the 1.1 run (2.0 ms). Max for the large class was higher on this run (15.1 vs 9.6 ms), consistent with host noise but not shown to be.

Not covered: headed profile, Firefox, browser-initiated best-effort eviction, a real extension origin.
