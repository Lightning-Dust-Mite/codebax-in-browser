# CIB-42 row 42-6: real-Chromium quota exceeded and eviction, one run on the mvp-1.1 head (2026-12-22)

Evidence record, data and docs only. One run of the pinned harness on the current mvp-1.1 head, because the store read path changed after the last real-browser quota runs (`440c1658` n=5 on 2026-12-14, `1b804cc7` n=6 on 2026-12-17; all PASS, 26 of 26 assertions).

## Status (read first)

- Real-Chromium quota exceeded and eviction on mvp-1.1 `e29dc4111d86fdd85215cb9d36573d38321c2c47`: **PASS as measured, n=1**: outcome `complete`, verdict PASS, 26 assertions PASS, 0 FAIL, 0 scenario errors, exit code 0. One run is a small sample; the repeat evidence above (n=5, n=6) is on earlier heads.
- Lookup P95 <= 1 ms goal: **NOT_VERIFIED** (the harness only reports it; this record does not read or claim a latency figure; decision G is the owner's).
- Not claimed: eviction behaviour under other quotas or browsers, the options-page visible usage in a real browser (row 42-4), kill-at-every-phase (row 42-5), cancel timing (42-7), the 100-cycle runs (42-9).

## Method and provenance

- Harness `tools/chrome-e2e/storeQuotaRun.mjs`, sha256 `8eedef5faaf8d14fd14587a58c69162197c4d3dbc9e74e49df9a90feee14eb85`, which is the hash pinned for class `chrome-bench-isolated` (Decision N, 40 GiB floor). Command: `CHROME_BIN=<Chrome for Testing 143.0.7499.4 macOS x64 binary from the local toolchain cache> node tools/chrome-e2e/storeQuotaRun.mjs --out run1.json` in a clean worktree of the head (`nice -n 10`), Intel MacBook Pro, verified IOPlatformUUID and x86_64.
- Admission: `memory-admission.py check --weight heavy --class chrome-bench-isolated -- node <abs>/storeQuotaRun.mjs` returned ADMIT twice about 40 s apart before the launch (`admission.log` holds the second line; the plain floor of 100 GiB would have refused at about 79 GiB free; the class floor is 40 GiB). The floor was not lowered and nothing was overridden. One heavy job at a time.
- One Chrome launch with its own temporary profile, an ephemeral debug port, loopback server only, no github.com; no other browser profile or port was touched. The host was not idle (other sessions active, load average spiked to about 13 shortly before launch): timings are indicative and the run says nothing about an idle machine.
- Chrome for Testing 143.0.7499.4 is the same local build as the earlier runs, not the 158 linux64 build pinned in `tools/chrome-e2e/chrome-for-testing.json`; the hosted lane was not run (NOT_RUN).
- Files: `run1.json` (raw result), `run1.log` (console, the scratch path replaced by `<scratch>`), `admission.log`.

## Assertions (26, all PASS)

quota-override-applied, quota-forces-eviction, eviction-order-lru, active-snapshot-protected, pressure-no-corruption, pressure-survivors-verified, oversize-put-rejected, oversize-put-not-visible, quota-error-no-corruption, quota-error-pinned-intact, store-usable-after-quota-error, quota-error-survivors-verified, budget-eviction-order-lru, budget-respected-pinned-kept, budget-no-corruption, two-tab-both-puts-ok, two-tab-one-stored-copy, two-tab-no-corruption, two-tab-bytes-verified, delete-usage-grew-with-puts, delete-snapshot-verified, delete-repository-verified, delete-all-verified, delete-usage-fell, lookup-store-filled-near-80-percent, lookup-reads-correct.
