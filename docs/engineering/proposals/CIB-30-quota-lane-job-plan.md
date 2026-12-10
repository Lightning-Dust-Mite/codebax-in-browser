# CIB-30 real-browser quota/eviction run and CIB-21 falsifier: lane job plan (proposal)

Status: proposal, 2026-12-10. Basis: origin/mvp-1.1 at 95b1bf55. Nothing here was run.

## Finding

Neither workload has a runnable harness, so no job was registered with the lane scheduler (`tools/campaign/lane.py`).

### CIB-30 quota/eviction in a real Chromium

The gap table (`docs/engineering/evidence/CIB-25-26-30-gap-table-2026-12-09.md`) lists "Real Chromium quota pressure and eviction" as NOT_RUN and the lookup P95 <= 1 ms criterion as NOT_VERIFIED. Quota and eviction logic exists and is unit tested against fake IndexedDB (`apps/extension/src/store/shardStore.ts`, `shardStore.test.ts` "quota handling", `policy.ts`, `budgetSetting.ts`). No script under `tools/chrome-e2e` or `tools/bench` opens the real store inside Chrome for Testing, applies a storage quota override, or measures lookup latency.

Proposed harness `tools/chrome-e2e/storeQuotaRun.mjs` (new file, uses `cdp.mjs`, `lib.mjs`, `guard.mjs`; loopback only, no github.com):

1. Launch Chrome for Testing (CHROME_BIN) with a fresh scratch profile and a free allowed port, load the built extension (`apps/extension/.output/chrome-mv3`), open an extension page that can import the store.
2. `Storage.overrideQuotaForOrigin` (CDP) on the extension origin to a small quota (for example 32 MiB).
3. Put synthetic complete snapshots of known size until the store reports eviction; assert LRU order of evicted snapshots, that the newest snapshot survives, that a put larger than the remaining quota fails with `quota` (no partial write), and that reads still verify identity after eviction.
4. Lookup latency: after filling to about 80 percent of quota, time N=2000 `get` calls per shard class with `performance.now()`; report P50/P95/P99 and assert P95 <= 1 ms (the ticket figure).
5. Two-tab concurrent put of the same snapshot key: assert one stored copy and no duplicate job.
6. `deleteRepository` and `deleteAll`: assert `navigator.storage.estimate()` usage falls and keys are gone.

Output: JSON `outcome` (`complete` / `incomplete`), per-step PASS/FAIL, size report (usage by step), latency percentiles.

Lane registration once the harness is merged (estimate 10 to 15 minutes, window 30, grace 10; synthetic data only):

    python3 tools/campaign/lane.py add cib30-quota-run --cwd <checkout> --weight heavy --priority batch --window-min 30 --grace-min 10 --max-failures 2 --done-check "node -e \"process.exit(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).outcome==='complete'?0:1)\" <checkout>/tools/bench/dist/cib30-quota-run.json" -- env CHROME_BIN=<CfT> node tools/chrome-e2e/storeQuotaRun.mjs --port <allowed free port> --out <checkout>/tools/bench/dist/cib30-quota-run.json

(Adjust to the lane's shell-quoting convention; see existing `v2-product-path-session` jobs.) The out file lives under `tools/bench/dist/`, which is not tracked.

### CIB-21 native GitHub navigation falsifier at scale

The ticket requires 300 or more labeled occurrences per language, extracted by Playwright from the live native GitHub code-navigation panel (public pages, no login). That needs live github.com, which the campaign rules forbid hammering, and no scale harness exists: only the n=4 evidence in `benchmarks/mvp0/evidence/github-native*` and `.github/workflows/native-panel.yml`. No job is registered. Prerequisite decision for the founder: either approve a rate-limited, recorded crawl protocol (pinned SHAs, delay, single session, cached dumps so the scorer can rerun offline), or accept a smaller sample with the confidence interval stated. Corpus labeling (tools/scorer) is also a prerequisite.

## Acceptance for this proposal

None of the criteria above is verified by this document. Quota/eviction in a real browser stays NOT_RUN; lookup P95 stays NOT_VERIFIED; CIB-21 stays NOT_RUN.
