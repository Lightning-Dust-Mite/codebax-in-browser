# CIB-154 evidence: cancel acknowledgement during TypeScript indexing, before and after yielding

Jira: CIB-154. Stacked on PR #288 (`e0f7238`, `mvp1/CIB-97/feat/serve_tier_a`), because the Tier A pass in `indexSnapshot.ts` exists only on that stack.
Status: **the cancel-ack gate (at most 250 ms, ADR-0002 `cancelAckMs`) PASSES on the measured path (48 of 48 acknowledged, maximum 92.8 ms); it FAILED 47 of 48 before
(0 of 24 and 1 of 24). Index time is within the noise of this machine, with a possible small cost that the data cannot exclude. The cold-lookup gate (146 ms against 100 ms)
is a different gate and is NOT touched or claimed here. Tier A accuracy stays NOT_VERIFIED.**

Evidence class: a real Chrome for Testing with the built extension loaded unpacked, an offline harness (no network, no github.com), the pinned `sindresorhus/ky` tarball;
developer-preview build (`CODEBAX_SERVE_PARTIAL_TIER_A=1`). Informational numbers of one machine; not a hosted CI result (`CI_UNAVAILABLE_EXTERNAL` does not apply: this is a local run, so it is `LOCAL_EQUIVALENT`, never `CI_PASS`).

## Provenance

| Item | Value |
|---|---|
| Code under test ("after") | branch `mvp1/CIB-154/fix/cancel_yield`, product source of commits `411369c`, `468be53` and `ebce0d3`; the browser measurements are of the tree of `ebce0d3`; the review follow-up commits afterwards add the handler's one-job-at-a-time queue and a rejection guard (not on the one-job path measured) and tests |
| Baseline ("before") | `e0f7238` (PR #288 head, the commit PR #296 measured) |
| Build | `CODEBAX_SERVE_PARTIAL_TIER_A=1 pnpm --filter @codebax/extension build`, output copied before measuring |
| Build checksum (driver `treeSha256`, sorted per-file sha256 list hashed, 10 files) | before `ed0e316c7c841a8c3b4f6956dd8d1801b5b08c667dc805f8baa6618460abd5fd` (identical to the value PR #296 recorded, so the baseline is the same build); after `358fde51b3dc20ac4092d7b0408287d6dd663ae6916cf061dd0e4ab7dfca11a9` |
| Unchanged files | `background.js` `df82d188f59897fb5cae2630baf7e471f7663f80e91cae49cf0f71861b8ebda9`, `lazy.js` `c3dcfb7e5534fbaed60cb363b6e881bd30b2f88a54f8424e862e01c8c3cbfc5a` in both builds; only the offscreen chunk differs |
| Harness | `tools/chrome-e2e/tierATiming.mjs` and `swHarness.ts` of branch `mvp1/CIB-143/test/tier_a_timing` (PR #296, commit `a1e184e`), run read-only from that worktree; not copied into this branch. Bundle (`bundle.mjs`) sha256 `a13f2d4313119b920bce4d0cf7f7c14ceedf02c977a247d4c7aeaba600b821b8` (it was bundled from another path than #296's `ef6373d6...`; the bundle is service-worker side code and the same source) |
| Browser | Chrome for Testing 143.0.7499.4 (local cached build; the hosted harness pins 158.0.8127.107, so the browser differs from CI), headful, throwaway profile, never the founder profile |
| OS and machine | macOS 15.7.9 (Darwin 24.6.0), x86_64, Intel Core i7-8850H, 12 logical CPUs, 16 GiB; a shared development machine, runs serial, memory admission ADMIT before each heavy step |
| Ports | 9380 (before 1), 9382 (after 1), 9384 (after 2), 9386 (before 2); 9333, 9339, 9340 and `founder-test/chrome-profile*` untouched |
| Repository and pin | `sindresorhus/ky` at `3541888878c4d303a8bc2ad61815f4e048f55a5d` (MIT, Copyright Sindre Sorhus); tarball sha256 `d1459746065d3c45dc1470ebf058b9cf5795351e1f5ad8032393a62cf3d568ea`, 416,433 bytes, not committed |
| Date | 7 Dec 2026, order before, after, after, before (ABBA) so a slow drift would show |

Raw data: `raw.json` (the four runs: build, environment, every cancel run, every index timing). No personal data and no absolute paths.

## What changed (product)

`indexSnapshot` was one synchronous macrotask in the offscreen document (PR #296 finding). It is now one generator, `indexSteps`, with checkpoints before each program, before each
file, every 16 syntax nodes inside a file, and between the lib and root files that are parsed ahead of `ts.createProgram`.

* `indexSnapshot` (synchronous API, used by tests and tools) drains the generator without waiting: same code, same order, same bytes, the same token and clock reads as before.
* `indexSnapshotYielding` waits one macrotask (`MessageChannel`, the pattern already used by `tar.ts`) after every 25 ms of work (`YIELD_SLICE_MS`), and re-reads the cancel token only after a real wait.
  A cancel seen mid-file ends that file before anything of it is recorded; the outcome is the existing `cancelled` one, with no shards, so nothing is cached.
* The offscreen handler runs `analyzeYielding` by default; `cancel-ack` is still sent only after the job actually stopped (no protocol, permission or analyzer-result change).
* Parsing is most of a program build (the DOM lib alone is about 160 ms on this machine), and `createProgram` cannot be split, so `SnapshotVfs.stage` parses libs and roots ahead of it
  (single-use, same parse options, a prediction that misses just costs the normal parse).

No new Worker (ADR-0010 stays at one audited site). Tar extraction is not in the offscreen path (it runs in the service worker loader and already yields per 64 KiB), so it is unchanged.

## Summary against the gates

| # | Gate | Expected | Observed | Status |
|---|---|---|---|---|
| 1 | Cancel ack at most 250 ms (ADR-0002 `cancelAckMs`), real Chrome, ky, offsets 100, 250, 500, 750, 1000, 1500 ms, 4 each | ack <= 250 ms | **after: 48 of 48 acked** (two runs of 24); min 1.8, median 15.3, P95 29.1, max 92.8 ms; 0 forced releases, 0 `ack-timeout`. **before: 1 of 48 acked** (0 of 24 and 1 of 24; the one acknowledgement took 1 ms, a cancel that reached the job before it started), 47 `ack-timeout` | **PASS** on this path |
| 2 | Outputs byte-identical to the synchronous path; CBXS v1 unchanged | identical | unit parity over 12 fixture families plus a demoted partial build (status, every shard byte, hover shards, coverage deep-equal at yield-every-checkpoint); in Chrome the stored entry is `partial`, serving tag 1, 98 shards, 1,379,075 bytes and 3,362 served / 51,559 abstained of 54,921 occurrences, identical before and after in all four runs | **PASS** (unit, strong) and consistent in browser (sizes and counts, not a byte diff of the stored shards) |
| 3 | Index time regression within noise | within noise | see below: ky median +71 ms (+4.3%) and mean +35 ms (+2.0%) pooled, noise (sd 137 to 207 ms) larger than the effect | **NOT_VERIFIED** (no regression shown, a few percent cannot be excluded) |
| 4 | Offscreen budgets gz 1,600,000 B / raw 4,800,000 B (build gate) | within | before 1,335,644 B gz / 4,014,513 B raw; after 1,336,282 B gz / 4,016,381 B raw at the measured tree, 1,336,400 B gz / 4,016,672 B raw at the final head (+756 / +2,159 B); `built gate: ok`, offscreen lint ok | **PASS** |
| 5 | Wire protocol, permissions, analyzers' results unchanged | unchanged | no change to `protocol.ts`, the manifest or `tierA.ts`; full extension suite 5,492 passed | **PASS** |
| 6 | Cold-lookup at most 100 ms | n/a | not measured, not claimed (PR #296: 146 ms median, FAIL) | out of scope |

## (a) Cancel ack, before and after (real Chrome, ms from `client.cancel` to the offscreen `cancel-ack`, service-worker clock)

| Offset after start | before run 1 | before run 2 | after run 1 | after run 2 |
|---|---|---|---|---|
| 100 | timeout x4 | timeout x3, 1 | 93, 11, 5, 32 | 5, 15, 10, 4 |
| 250 | timeout x4 | timeout x4 | 30, 29, 27, 26 | 29, 5, 26, 28 |
| 500 | timeout x4 | timeout x4 | 26, 11, 3, 8 | 22, 26, 16, 15 |
| 750 | timeout x4 | timeout x4 | 3, 10, 14, 16 | 15, 2, 11, 28 |
| 1000 | timeout x4 | timeout x4 | 26, 21, 21, 3 | 4, 22, 3, 8 |
| 1500 | timeout x4 | timeout x4 | 22, 7, 23, 13 | 21, 20, 13, 15 |

After, both runs together (n=48): min 1.8, median 15.3, P95 29.1, max 92.8 ms. The first-offset 93 ms case is a cancel that landed inside the program build of the first config; the
other 47 are at or below 33 ms. "timeout" is the client's own 250 ms timer (outcome `ack-timeout`): the job then ran to completion, as PR #296 found.

Where the remaining uninterruptible work is (node, same ky tarball, Intel Mac, time between two checkpoints): before staging the inferred (DOM lib) program built in about 460 to 630 ms in one step;
with staging the longest stretch between checkpoints is 99 to 145 ms (binding in `getTypeChecker` and one lib parse; neither can be split). On a slower device that step grows with the CPU, so the
margin against 250 ms is about 2x on this machine and not a guarantee elsewhere: mobile and throttled-CPU runs are NOT_RUN.

## (b) Index time (whole analysis in the service worker, offscreen round trip and store write included, ms)

| Workload | Build | N | median | mean | P95 (nearest rank) | max |
|---|---|---|---|---|---|---|
| real ky@3541888 (98 TS files), with the Tier A pass | before (2 runs pooled) | 30 | 1,652.7 | 1,725.8 | | |
| | after (2 runs pooled) | 30 | 1,724.3 | 1,760.7 | | |
| per run (median) | before 1,670.3 / 1,640.2; after 1,667.7 / 1,752.9 | 15 each | | | | |
| ky-like fixture (4 files) | before 152.8; after 159.0 (pooled medians, N=20 each) | | mean 155.7 / 166.9 | | | |

Pooled difference: ky median +71.6 ms (+4.3%), mean +34.9 ms (+2.0%); fixture median +6.2 ms. The standard deviation of one run is 117 to 253 ms, larger than every difference, and the two
`after` runs sit on both sides of the `before` ones (1,667.7 against 1,670.3, then 1,752.9 against 1,640.2). Honest reading: no regression is demonstrated and a cost of a few percent (more yields,
the dry program for staging) is plausible and NOT excluded: **NOT_VERIFIED**, not "no cost".

## Limitations

* One machine, one Chrome (143, not the hosted 158), 24 cancels per leg per run. Not 4x CPU throttle, not a mobile device, not the founder protocol, not click to paint.
* A cancel is acknowledged at the next checkpoint. The longest uninterruptible step on this machine is about 100 to 145 ms (see above); a larger repository with a larger single file or program
  can have a larger step. A cancel inside one checker call or inside `getTypeChecker` waits for it. A Worker would remove that class and needs its own decision (ADR-0010).
* The harness measures a TypeScript job on the ky files only; the Python path is unchanged and not re-measured.
* The browser leg proves identical counts and sizes, not a byte diff of the stored shards between builds (the unit parity tests compare every byte).
* `yielding.test.ts` has one wall-clock test that runs in node, not in Chrome; it logs the cancel-ack time and asserts only that the ack comes before any result. The 250 ms gate is asserted nowhere in the unit tests: it is the real-Chrome measurement above.
* The offscreen handler runs TypeScript jobs one at a time (a second `analyze` waits; a cancel for the waiting job is acknowledged at once and it never runs). The service-worker client already allows one job in flight (`MAX_IN_FLIGHT = 1`), so this only matters after a forced release; it does not change the measured path (one job, no queue), so the cancel numbers were not re-measured.
* `raw.json` keeps the arrays for the fixture and ky index timings, not the stored shard bytes.

## Reproduction

```
CODEBAX_SERVE_PARTIAL_TIER_A=1 pnpm --filter @codebax/extension build      # on e0f7238 ("before") and on ebce0d3 ("after"); copy .output/chrome-mv3 elsewhere
node tools/chrome-e2e/bundle.mjs <scratch>/sw-harness.js                   # from the PR #296 worktree (branch mvp1/CIB-143/test/tier_a_timing)
curl -L -o <new empty dir>/ky.tar.gz https://codeload.github.com/sindresorhus/ky/tar.gz/3541888878c4d303a8bc2ad61815f4e048f55a5d
export CHROME_BIN=<Chrome for Testing binary> EXT_DIR=<copied build> SW_BUNDLE=<scratch>/sw-harness.js KY_TARBALL=<ky.tar.gz>
OUT_DIR=<out> PORT=9380 RUNS_FIXTURE=10 RUNS_KY=15 CANCEL_OFFSETS=100,250,500,750,1000,1500 CANCEL_REPS=4 \
  node tools/chrome-e2e/tierATiming.mjs index cancel                       # from the PR #296 worktree; refuses 9333, 9339, 9340
```

Unit evidence: `pnpm --filter @codebax/extension exec vitest run src/indexer/ts/yielding.test.ts`.
