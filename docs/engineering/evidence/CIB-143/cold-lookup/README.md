# CIB-143 evidence: cold lookup, sequential versus concurrent branch/tag reads

Jira: CIB-143. Informational measurement on one machine; **not** the founder cold-click protocol. Statuses are not collapsed.

## Status

| Item | Status |
|---|---|
| Cold lookup, worker stopped, loopback API (no added latency): base median 146.1 ms, change median 146.75 ms (n=20 each) | **FAIL** against 100 ms on the measured path; the change does not move it (loopback calls cost about nothing) |
| Cold lookup with 40 ms added to every API answer: base median 345.5 ms (P95 351.1, max 351.3), change median 295.75 ms (P95 298.7, max 300.3), n=20 each | **FAIL** against 100 ms; the change saves one API round trip (about 50 ms) |
| Founder protocol (real github.com, 4x CPU throttle, at least 200 headed runs, P95 and max, click to paint) | **NOT_RUN** |
| Tier A pass overhead (ADR-0016 6.4, 5% target) | **NOT_VERIFIED** (unchanged from `../tier-a-timing/`) |
| Click to paint | **NOT_VERIFIED** |
| Lazy chunk size after the change | PASS: `lazy.js` 18,530 B gzip (budget 20,480 B; review trigger 19,968 B). The change is in the service worker, not the lazy chunk. |

## What the cold path does (code reading, `apps/extension/src/sw/shardQuery.ts`, `refResolver.ts`)

A worker that was stopped has no memo (`refMemo`, `routeBound`), so each first lookup runs: worker start, then `resolveRoute`
(repository id, branch list, tag list, and for a SHA URL a commit check; all sequential before this change), then store open and list, shard read, base64, reply.
Each of those API reads is a network round trip to api.github.com in production; the loopback fixture makes them nearly free. The
background bundle is 79.7 KB raw, so script evaluation is not the large cost; the remainder (about 146 ms cold minus about 37 ms warm, so roughly 110 ms)
is worker start plus the first-use costs a warm worker has already paid. This split is derived from two medians, not measured per phase.
A per-phase breakdown (click, message, worker start, API, store, decode, navigate, paint) was **NOT_RUN**.

## Change

`refResolver.ts`: after the repository id is known (it pins both later calls to the numeric id), the branch list and the tag list are asked together
instead of one after the other. Results are judged in the same order (branches first), the tip is still read fresh, the identity logic
(`identifyCommit`, the `observed` comparison, ambiguity and truncation refusals) is untouched. Tests: `refResolver.test.ts`
(two new; the concurrency test fails on the old code).

Not done, proposed: the SHA-route `isCommit` read could also be overlapped, at the cost of a call that is wasted when a branch is named like the SHA
(call-budget semantics change; needs a decision). The remaining floor is worker start, which no code in this repository removes;
only a design change (for example the prefetch option A in `docs/discovery/RESULTS.md`, CIB-14/16) addresses it, and that is not decided here.

## Provenance

| Item | Value |
|---|---|
| Driver | `tools/chrome-e2e/tierATiming.mjs` phase `lookup` (this branch adds only the `API_DELAY_MS` env, default 0); worker stopped with `ServiceWorker.stopWorker`, status `stopped` confirmed (20 of 20), then one `chrome.runtime.sendMessage({kind:"shard"})` from the content-script world; 20 of 20 answered `partial` with the shard |
| Change build | source of the same change (commit `3c5f88b` on the superseded PR #305, replayed as `4101bb0` here) on base `3e1a859`, `CODEBAX_SERVE_PARTIAL_TIER_A=1 pnpm --filter @codebax/extension build`; `background.js` sha256 `b3bab5f4bafc8c5ddc7fcaf39870e7c790a4ec579180b2abe8c341e52d0501a3`, tree sha256 `f585521b009073a0ffdc2b73c84dadc18340591683be274a251c53899375022b` |
| Base build | a build of the base source with `refResolver.ts` from `3e1a859` (not an identical file tree: the raw JSON records `fileCount` 10 / tree `89eca4e8…` for base against 43 / `f585521b…` for the change; the `lazy.js` hash is equal); `background.js` sha256 prefix `df82d188f598` (equals the `CIB-143/tier-a-timing` build) |
| Repository and pin | `sindresorhus/ky@3541888878c4d303a8bc2ad61815f4e048f55a5d`, tarball sha256 `d1459746065d3c45dc1470ebf058b9cf5795351e1f5ad8032393a62cf3d568ea` (not committed) |
| Browser | Chrome for Testing 143.0.7499.4, headful, throwaway profile; the hosted harness pins 158.0.8127.107, so the browser differs from CI |
| Machine | macOS 15.7.9 (Darwin 24.6.0) x86_64, i7-8850H, 12 logical CPUs, 16 GiB; shared development machine, runs serial (base 0, change 0, base 40, change 40), memory admission ADMIT before the runs |
| Throttle | none (the founder protocol's 4x CPU throttle was not applied) |
| Ports | 9381 to 9384 and 9481 to 9484; 9333, 9339, 9340 and founder profiles untouched |
| Raw data | `base-0.raw.json`, `new-0.raw.json`, `base-40.raw.json`, `new-40.raw.json` (warm n=10 each: medians 36.7, 36.8, 38.6, 37.8 ms) |

## Limits

Added latency is a fixed 40 ms per answer on loopback, not real api.github.com; n=20 per cell on one machine; interleaving was by cell, not per sample.
Warm medians are equal within noise, as expected (a warm worker makes no API call here). The full unit suite once reported 2 failed files in a first run
under load and passed in two later runs (5,565 tests); the two files were not identified, NOT_VERIFIED as a cause.


Correction (2026-12-08, from independent review): medians above are the true medians of n=20 recomputed from the raw JSON (the first draft quoted lower-middle values, up to 0.7 ms lower). Conclusions unchanged. Also noted by review: with the concurrent read, a failed or rate-limited branch read now has the tag read already issued (one extra API call and budget charge in that failure case); a rejected tag read after a not-found branch read now yields `unavailable` (fails closed) instead of `missing`.
