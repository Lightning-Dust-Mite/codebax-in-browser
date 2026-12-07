# CIB-143 evidence: browser timing of the Tier A eligibility pass and of partial serving (ADR-0016 condition 6.2.3)

Jira: CIB-143. Stacked on PR #288 (`e0f7238`, `mvp1/CIB-97/feat/serve_tier_a`). Status of the whole set: **measurements of a developer-preview build on one
machine, informational. Tier A accuracy stays NOT_VERIFIED (condition 6.2.1 is a different, unmeasured condition). Two gates FAIL on the measured path
(cold lookup, cancel ack); nothing here is fixed or claimed fixed.**

## Provenance

| Item | Value |
|---|---|
| Tested commit | `a1e184ea52c081272976e8674bf394332024673e` (harness and driver only; `git diff e0f7238 a1e184e -- apps` is empty, so the product source is that of `e0f7238`) |
| Build | `CODEBAX_SERVE_PARTIAL_TIER_A=1 pnpm --filter @codebax/extension build` (serving switch ON, as the CIB-99 developer preview), copied before measuring |
| Build checksum | sorted per-file sha256 list hashed: `ed0e316c7c841a8c3b4f6956dd8d1801b5b08c667dc805f8baa6618460abd5fd` (10 files); `background.js` `df82d188f59897fb5cae2630baf7e471f7663f80e91cae49cf0f71861b8ebda9`, `lazy.js` `c3dcfb7e5534fbaed60cb363b6e881bd30b2f88a54f8424e862e01c8c3cbfc5a` |
| Harness bundle | `tools/chrome-e2e/bundle.mjs` output, sha256 `ef6373d668e22c8571e2efff175aaa11931d7b7c49b65b74d21a3a77d6d31d19` |
| Browser | Chrome for Testing 143.0.7499.4 (the local cached build; the hosted harness pins 158.0.8127.107, so the browser differs from CI), headful, throwaway profile, never the founder profile |
| OS and machine | macOS 15.7.9 (Darwin 24.6.0), x86_64, Intel Core i7-8850H, 12 logical CPUs, 16 GiB; a shared development machine, measurements run serially, memory admission ADMIT before each heavy run |
| Debug ports | 9370 (offline run), 9372 (live run); 9333, 9339, 9340 and `founder-test/chrome-profile*` untouched |
| Repository and pin | `sindresorhus/ky` at `3541888878c4d303a8bc2ad61815f4e048f55a5d` (MIT, Copyright Sindre Sorhus); tarball `codeload.github.com/sindresorhus/ky/tar.gz/3541888...` sha256 `d1459746065d3c45dc1470ebf058b9cf5795351e1f5ad8032393a62cf3d568ea`, 416,433 bytes. The tarball is not committed; only aggregate numbers are. |
| Dates | 7 Dec 2026 |

Raw data: `offline-raw.json` (fixture and ky timings, cancel runs, lookup runs, memory, coverage) and `live-raw.json` (the single live run). Both are small,
contain no personal data or absolute paths.

## Summary against the gates

| # | Gate (source) | Expected | Observed | Status |
|---|---|---|---|---|
| 1 | 6.2.3: eligibility pass within the index-time budgets (`phaseBudgets.indexBuildMillis` = 300,000 ms) | whole build well under 300 s | ky-like fixture 158 ms median; real ky 1.86 s median, 2.25 s max (N=15); live ky job 3.63 s end to end | **PASS** |
| 2 | ADR-0016 6.4 planned pass overhead under 5% | paired delta under 5% | fixture +2.9 ms median (+1.9%); ky +43.9 ms median (+2.3%), mean +27 ms with standard error 35 ms (N=15). The noise (sd 136 ms) is larger than the effect, so +5% to +10% (the ADR node figure) can neither be excluded nor confirmed | **NOT_VERIFIED** (inconclusive, not a pass) |
| 3 | Tier A coverage on ky@3541888 (informational) | n/a | 3,362 of 54,921 occurrences in the stored shards carry an answer (6.1%); 51,559 abstain; 0 external; 98 of 98 TS files; identical offline and live | informational |
| 4 | Warm definition lookup from the partial shard, P95 at most 100 ms | P95 <= 100 ms | P95 42.2 ms, median 37.6 ms, max 43.0 ms (n=60, 60 of 60 answered `partial` with the shard). Measured as the worker round trip from the content-script world, not click to paint | **PASS** on this path; click to paint **NOT_VERIFIED** |
| 5 | Cold click at most 100 ms (founder decision 8) | <= 100 ms | worker stopped, then one lookup: min 138.6, median 146.2, P95 152.2, max 155.4 ms (n=20, 20 of 20 had a stopped worker, 20 of 20 answered `partial`). Every run exceeds 100 ms | **FAIL** on the measured path; the founder protocol (real github.com, 4x CPU throttle, at least 200 headed runs, P95 and max) was NOT run: **NOT_VERIFIED** as a protocol result |
| 6 | Cancel ack at most 250 ms (ADR-0002 `cancelAckMs`) | ack <= 250 ms | 0 of 20 cancels acknowledged. The offscreen document never sent a `cancel-ack`; the client resolved `ack-timeout` at 250 to 261 ms every time; the job ran to completion and its `result` arrived 180 to 1,845 ms after the cancel | **FAIL** |
| 7 | Tab idle memory delta, live ky | informational | github.com tab JS heap 15,495,488 to 15,498,920 bytes (+3.4 KB) after the index and 6 s idle; service worker +284 KB; the offscreen document was gone after the job. The 30 MiB idle objective is a whole-process figure, JS heap only was measured | informational; 30 MiB **NOT_VERIFIED** |

## (a) Index time with and without the eligibility pass

Method: through the production path in the real service worker and offscreen document (`swHarness.ts`, evaluated in the extension's service worker):
`createAnalysis` -> offscreen indexer -> store write. The "without" leg is `coverage.complete: false`; `indexSnapshot.ts` `gateOpen()` is then false from the
start, so the per-hop context (`createContext`) is never created and the pass does not run (confirmed by reading the code; the fold itself still runs and
writes all-abstain, so the two legs differ only in the pass, plus the limitations below). Each run uses a distinct commit (no cache hit), interleaved
without/with, after one discarded warm-up. Wall time of the whole analysis in the worker, offscreen round trip and store write included. No production code
was changed or disabled.

| Workload | Leg | N | min | median | P95 (nearest rank) | max | mean |
|---|---|---|---|---|---|---|---|
| ky-like fixture (`kyFixture.mjs`, 4 files) | with pass | 20 | 147.3 | 157.6 | 185.3 | 195.9 | 163.8 |
| | without | 20 | 148.8 | 153.9 | 188.3 | 219.6 | 162.3 |
| real ky@3541888 (98 TS files, 1,085,970 bytes after the production `extractSnapshot`) | with pass | 15 | 1,699.4 | 1,857.1 | 2,254.6 | 2,254.6 | 1,872.4 |
| | without | 15 | 1,535.9 | 1,864.6 | 2,251.9 | 2,251.9 | 1,845.4 |

All times in ms. With N=15 the nearest-rank P95 is the maximum; with N=20 it is the second largest value. `indexBuildMillis` is the budget of the whole
build (300,000 ms): the observed whole-analysis maximum is 2.25 s on ky, 0.75% of it. The fixture is dominated by a fixed ~150 ms of offscreen round trip and
library load, so it says nothing about the pass cost; the ky leg is the meaningful one and it is noisy (paired delta sd 136 ms). All 31 ky analyses ended
`partial`/cached; the with leg reply was `["index-partial"]` (tier A eligible, serving tag 1), the without leg `["input-incomplete","index-partial"]`.

## (b) Real ky@3541888

One live run on real github.com (the pinned blob page `source/errors/HTTPError.ts`), Chrome with network, production `index` message from the content-script
world, status polled as the UI polls it. Four unauthenticated API requests were used (rate limit 60 to 56).

| Phase | Time since the index message |
|---|---|
| downloading (codeload tarball) | 40 ms to 785 ms |
| extracting | 785 ms to 900 ms |
| indexing | 900 ms to 3,635 ms (2.7 s) |
| terminal `partial`, 98 indexed, 0 skipped | 3,635 ms total |

The stored entry is `partial`, serving tag 1, 98 shards, 1,379,075 bytes. Coverage decoded from the stored shards: 3,362 served, 51,559 abstained,
0 external, of 54,921 occurrences (6.1%). This equals the S2b1 oracle numerator in ADR-0016 6.4 (3,362); the denominators differ (the ADR's 39,176 is the set on
which V0 and all 31 variants agree, giving 8.6%; here the denominator is every occurrence in the stored shards), so the two percentages are not comparable.
The offline run, on the same tarball extracted by the production extractor, stored the identical counts. Three lookups on the live page after the index
answered `partial` in 27.7, 4.7 and 3.8 ms (real api.github.com commit resolution; n=3, informational).

Memory (JS heap after `HeapProfiler.collectGarbage`, `Runtime.getHeapUsage`): github.com tab (page world plus the extension's content-script world) before
index 15,495,488, after index and 6 s idle 15,498,920; service worker 1,101,172 to 1,385,124; offscreen document absent after the job (released). The offline
run, where the harness deliberately keeps the offscreen document alive, shows the offscreen heap 14.6 MB before and 18.0 MB after building ky (+3.4 MB).

## (c) Lookup and cancel

**Lookup** (`chrome.runtime.sendMessage({kind:"shard"})` from the extension's isolated world on a github.com blob page; the page and the repository API are
served by a local HTTPS server that Chrome reaches through a host-resolver `MAP` for `github.com` and `api.github.com`, so no debugger is attached to the
worker). Label: worker round trip, not click to paint. Every reply was asserted `ok:true, status:"partial"` with shard data; nothing was refused, so no fast
refusal is inside the numbers.

| Path | n | min | median | P95 | max |
|---|---|---|---|---|---|
| warm (worker alive, 0 API calls during the 60 lookups) | 60 | 21.5 | 37.6 | 42.2 | 43.0 |
| cold (`ServiceWorker.stopWorker`, status `stopped` confirmed, then one lookup) | 20 | 138.6 | 146.2 | 152.2 | 155.4 |

The cold path includes the worker start and four loopback API calls per lookup (80 for 20 lookups); real api.github.com latency would add to it, so this is
a floor, not a typical figure. The warm shard is 63,968 base64 characters (`source/core/Ky.ts`).

**Cancel** (TypeScript job on the real ky files through the production client, cancelled `afterMs` after start; ack time from the offscreen message tap on
the service worker clock): 20 runs, offsets 100, 250, 500, 1,000 and 1,500 ms, 4 each. 0 of 20 `cancel-ack` messages. Client outcome `ack-timeout` 20 of 20,
resolved at 250.3 to 260.7 ms by the client's own 250 ms timer. The job was not stopped: its `result` message arrived 180 to 1,845 ms after the cancel (the
remaining indexing time), and the offscreen document sent `progress` messages (first one 0 to 456 ms after the cancel) but never an ack. No forced release
by the client. This reproduces the known live finding (650 to 830 ms) in a harness: the figure here is "never acknowledged before completion".

### Finding and proposal (not implemented here)

`indexSnapshot` is synchronous ("Synchronous: cancellation is cooperative at file granularity") and runs in one macrotask on the offscreen document's main
thread. The `cancel` message cannot be delivered to `offscreenHandler` until the loop returns, so the cooperative check only ever sees the flag after the whole
index is done, where the job has already finished. Cancel latency is therefore the remaining index time, not a function of the check granularity.
Proposal for a separate ticket: make the per-file loop yield to the event loop at a time budget (for example every 25 to 50 ms through a macrotask or
`scheduler.yield()`), keeping the existing `isCancellationRequested` checks, so a queued `cancel` is handled at the next yield and the ack goes out inside
the 250 ms budget; the total index time grows by the yield overhead and must be re-measured with this driver. Moving TypeScript indexing into a Worker is the
alternative, but the extension has exactly one audited `Worker` construction site (ADR-0010, Python), so it would need its own decision. Either change needs a
test that holds a cancel behind a long synchronous build.

## Expected versus observed, and what this does not show

- Not a click-to-paint measurement, not 4x CPU throttle, not at least 200 headed runs on real github.com: the founder cold-click protocol is NOT_RUN.
- The hosted harness and CI pin Chrome 158.0.8127.107 on Linux; this is 143.0.7499.4 on an Intel Mac.
- The two index-time legs differ also in what they store (the without leg is untagged, `input-incomplete`, replacement rank 0; the with leg is tagged, rank 1).
- Offline legs ingest the tarball through the production `extractSnapshot` but not the production downloader; the single live run uses the production loader.
- The 30 MiB idle objective is not evaluated: only JS heaps were read.
- One earlier attempt of this same run stalled with no progress after about 70 stored entries and was stopped by hand; the cause is unknown and the final run
  (with a 60 s bound per analysis in the harness) did not reproduce it: NOT_VERIFIED, recorded rather than hidden.
- Accuracy of served results (condition 6.2.1) and the other conditions of 6.2 are untouched by this ticket.

## Reproduction

```
CODEBAX_SERVE_PARTIAL_TIER_A=1 pnpm --filter @codebax/extension build        # copy .output/chrome-mv3 elsewhere before measuring
node tools/chrome-e2e/bundle.mjs <scratch>/sw-harness.js
# a throwaway self-signed certificate for api.github.com and github.com (offline lookup phase only): tls.key, tls.crt in TLS_DIR
curl -L -o <new empty dir>/ky.tar.gz https://codeload.github.com/sindresorhus/ky/tar.gz/3541888878c4d303a8bc2ad61815f4e048f55a5d
export CHROME_BIN=<Chrome for Testing binary> EXT_DIR=<copied build> SW_BUNDLE=<scratch>/sw-harness.js KY_TARBALL=<ky.tar.gz> TLS_DIR=<dir> TLS_PORT=9371
OUT_DIR=<out> PORT=9370 RUNS_FIXTURE=20 RUNS_KY=15 CANCEL_OFFSETS=100,250,500,1000,1500 CANCEL_REPS=4 WARM_N=60 COLD_N=20 \
  node tools/chrome-e2e/tierATiming.mjs index cancel lookup       # offline; writes <out>/raw.json
OUT_DIR=<out2> PORT=9372 KY_TARBALL=<ky.tar.gz> node tools/chrome-e2e/tierATiming.mjs live    # ONE live run, uses about 4 API requests
```

The driver refuses ports 9333, 9339 and 9340. Statistics (nearest-rank percentile) are in `tools/chrome-e2e/timingStats.mjs` with tests.
