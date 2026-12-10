# CIB-30 real-Chromium quota/eviction run, 2026-12-10

Evidence for the NOT_RUN row "Real Chromium quota pressure and eviction" of `docs/engineering/evidence/CIB-25-26-30-gap-table-2026-12-09.md`, produced by `tools/chrome-e2e/storeQuotaRun.mjs`.

- Command: `CHROME_BIN=<Chrome for Testing binary> node tools/chrome-e2e/storeQuotaRun.mjs --out docs/engineering/evidence/CIB-30/real-chromium-quota-2026-12-10/results.json`
- Revision: harness at `81a77d9f0a7df13a6b8c21f286c28540a044f824`, the commit the evidence run executed (`results.json` records it). The PR head is a later commit (documentation and a merge of mvp-1.1 only; the harness files are unchanged since 81a77d9f), so it is not the revision that was run.
- Browser: Chrome for Testing 143.0.7499.4, macOS, headless, own temp profile, ephemeral debug port, loopback fixture server only. This is NOT the build pinned in `tools/chrome-e2e/chrome-for-testing.json` (158.0.8127.107, linux64): the run is local evidence on the available build.
- Store: `apps/extension/src/store/shardStore.ts` bundled unmodified from source into a loopback page (an extension page is not needed: the store uses only IndexedDB). Quota is enforced by Chrome itself via `Storage.overrideQuotaForOrigin`. Shards are synthetic deterministic bytes.
- Result: outcome `complete`, 26 assertions PASS, 0 FAIL (`results.json`).

What is covered (PASS): quota override applied; Chrome's quota (16 MiB) forces eviction in the store's quota path; evictions follow LRU order and never remove the in-use snapshot; no corruption (every published snapshot has all its shards, no writing residue); survivors read back byte-identical; a put larger than the quota fails with `quota`, is not visible, leaves no corruption, and the store remains usable; byte-budget LRU eviction on real IndexedDB; two tabs putting the same snapshot concurrently (5 rounds) store one copy; `deleteSnapshot`, `deleteRepository` and `deleteAll` remove manifests and shards, and `estimate().usage` falls.

Lookup latency (MEASURED, goal NOT_VERIFIED): P50/P95/P99 over 2000 `getShard` calls per class at about 80 percent of a 32 MiB quota are in `results.json` under `scenarios.lookup-latency`. The call measured is the production read, which includes the awaited LRU touch write. Timer resolution in this headless build is 0.1 ms. The <= 1 ms P95 goal of the ticket is NOT_VERIFIED: one machine, one headless run, values vary between runs (an earlier run of the same code gave small-shard P95 1.4 ms, this run 1.0 ms).

Not covered: other quota behaviours of a headed profile, Firefox, eviction by the browser itself (best-effort storage), and a real extension origin.
