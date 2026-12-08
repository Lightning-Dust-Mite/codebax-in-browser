# CIB-143: per-phase cold-click timing and the click-before-boot check (harness-side)

Jira: CIB-143. Base: `origin/mvp-1.0` @8d91229. PR #306 (`cold_lookup_v2`) is now merged on `mvp-1.0`, but it was NOT in the base measured here (8d91229): a SHA route cost 4 sequential API calls
(repository id, heads, tags, commit). The before/after numbers below therefore predate the parallel heads/tags resolver and are NOT re-measured on the merged base; absolute figures will differ, the direction holds (one sequential round trip removed).

## Pre-registered decision rules (this section was committed BEFORE the measured runs and is not edited afterwards)

**Task 2 (SHA-route repository-id memo) trigger.** Measured on warm-worker rows (worker running before the sample, a new tab and a new file per
sample, so neither the per-tab route memo nor the call budget interferes), only samples that were served (`partial` shard returned and the click handled):

- TRIGGERED if, at BOTH injected API delays 40 ms and 100 ms, the median share `repoIdWithGapMs / intentToReplyMs` is at least 0.20, and at 40 ms the
  median `repoIdWithGapMs` is at least 30 ms. `repoIdWithGapMs` is the repository-id call's own duration plus the gap before it (message send to
  request arrival for the first call).
- NOT TRIGGERED otherwise. The 0 ms row is loopback and informational only; it never triggers by itself.
- Why 20%: it is the smallest single saving that exceeds the memo's own ceiling for the store share of the warm path ("tens of ms at most").
  With four sequential, equally priced calls the repository id can be at most about a quarter of API time, so "dominates" cannot mean a majority.

**Task 3 (click before the chunk has booted).** A trial is DROPPED if the product neither prevented the click's default nor mounted any UI within 2.5 s of
the press. Verdict: FAIL if any zero-dwell (back-to-back) trial is dropped while the settled positive control is handled; PASS if none is dropped
over all dwell levels and the control is handled; NOT_VERIFIED if the control itself fails or fewer than 3 trials ran at dwell 0.

## Provenance

| Item | Value |
|---|---|
| Harness commits | `d9a8a86`, `ecb5cc5`, `a541c7c` (tools only: no shipped code in task 1) |
| Product under test, "before" | `origin/mvp-1.0` @8d91229 built with `CODEBAX_SERVE_PARTIAL_TIER_A=1` (needed: the ky index is partial, and a partial entry is only served with the switch); measured tree sha256 `89eca4e8d8895767632686dde9c372e921542f8e6f104d85324a2d1f76588073` (10 files, driver's own hash) |
| Product under test, "after" | the same plus commit `dab9aec` (repository-id memo), same switch; tree sha256 `f6a5c03770901ad36fb4553d74e66bc74c2202bbea2b170c9a82af702110cc04` |
| Browser | Chrome for Testing 143.0.7499.4, headful, throwaway profile (deleted afterwards). CfT 158.0.8127.107 (the CI pin) hung on the loopback host-mapped HTTPS fixture with no request reaching the server; NOT investigated. So the browser differs from CI |
| Machine | macOS 15.7 (Darwin 24.6.0) x86_64, Intel i7-8850H, 12 logical CPUs, 16 GiB, shared development machine; memory admission ADMIT before each heavy run |
| Fixture | pinned `sindresorhus/ky@3541888878c4d303a8bc2ad61815f4e048f55a5d` tarball (sha256 `d1459746...68ea`, MIT, not committed), ingested through the production extractor and indexer; a local HTTPS server mapped to github.com and api.github.com answers pages and the fixture API with an injected per-answer delay (0, 40, 100 ms). 23 files with a cross-file definition hit, cycled, a NEW tab per sample |
| Ports | 9381 (debug), 9382 (fixture); 9333, 9339, 9340 and `founder-test/chrome-profile*` untouched |
| Date | 8 Dec 2026 |
| Raw data | `phases-before-raw.json`, `phases-after-raw.json`, `race-raw.json` (per-sample marks included) |
| Overwritten first run | a first full `phases` run (same build as "before") was accidentally overwritten by a harness mistake; its medians were similar (warm repoId share 0.25 at 40 and 100 ms) but its raw file is gone and it is NOT used. The reported "before" is a complete re-run |

## Declared limits

- Loopback, one machine, no CPU throttle, a fixture page, a partial (Tier A) index. NOT the founder protocol (real github.com, 4x throttle, at least 200 runs). The founder cold-click gate stays **NOT_RUN**.
- The page-side marks come from a harness wrapper around `chrome.runtime.sendMessage` and harness listeners in the isolated world: a small perturbation of the message path (one function call, one promise hop).
- Worker start comes from `ServiceWorker.workerVersionUpdated` arrival at the harness (CDP latency included); no debugger is attached to the worker, so a stopped worker is really cold.
- Store open/list/get, base64, the reply message hop and decode are NOT separately observable from outside: they are the residual `last API end to reply` (about 11 to 25 ms here). NOT measured individually.
- The click endpoint is the product's first visible reaction (a notice host element under `<body>`) plus two animation frames (a floor of about 33 ms at 60 Hz, not a paint timestamp). With a partial index a cross-file hit is only offered ("Open"), so no navigation, no same-file scroll and no navigation-to-paint is measured: **NOT_RUN**.
- Cold rows have n=2 per delay (one cold sample per batch, two batches): too few for any statistic. Do not read their P95. One worker restart per batch keeps the call budget (4 calls per SHA route; 3 routes per tab per minute, 6 per minute, 13 per hour per worker lifetime) respected; samples were paced 11 s apart and the budget was never raised.
- The headful window can sit under the real pointer; real input is ignored during page load and switched off again before the harness's own events.

## Task 1: per-phase timing (before the memo, 4 calls per SHA route)

Medians in ms unless noted (`served` = a `partial` shard came back and the click was handled):

| delay | worker | ran | served | API calls (median) | intent to reply med / P95 | repoId+gap med | repoId share med | API span med | last API end to reply med | intent to boot med | worker start med | press to UI+2 frames med |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 ms | cold | 2 | 2 | 4 | 174.9 / 203.2 | 125.7 | 0.72 | 7 | 12.3 | 27.3 | 116 | 55.3 |
| 0 ms | warm | 18 | 18 | 4 | 66.2 / 757.9 | 12.5 | 0.25 | 7 | 12.2 | 23.9 | - | 44.7 |
| 40 ms | cold | 2 | 2 | 4 | 882.6 / 1244 | 586.5 | 0.67 | 279 | 22.7 | 24.3 | 539 | 51.9 |
| 40 ms | warm | 18 | 18 | 4 | 263.8 / 1754.9 | 66.7 | 0.24 | 191 | 20.4 | 26 | - | 51.6 |
| 100 ms | cold | 2 | 2 | 4 | 674.7 / 745.7 | 283 | 0.42 | 446 | 17.3 | 25.6 | 172 | 45.2 |
| 100 ms | warm | 18 | 18 | 4 | 483.2 / 874.3 | 128 | 0.27 | 412 | 13 | 25.2 | - | 51.1 |

Reading: on a warm worker the 4 sequential calls are the dominant part of intent to reply once the per-call round trip is 40 ms or more (API span 191 of 264 ms at 40 ms; 412 of 483 ms at 100 ms). Chunk import and boot (`intent to boot`, about 24 to 26 ms) and the residual after the last API call (about 12 to 20 ms) are small. Cold start of the worker is about 112 to 116 ms (n=2 per delay; the 540 ms and 172 ms values in the cold 40 ms and 100 ms rows are single noisy samples, see the raw file). Click to first visible UI plus two frames is about 45 to 55 ms, mostly the two-frame floor.

## Task 2 decision (rule committed in `d4160c6` before the runs)

Warm rows, median of per-sample share of the repository-id call (with its gap) in intent to reply: 0.24 at 40 ms (66.7 ms) and 0.27 at 100 ms (128 ms), threshold 0.20 and 30 ms: **TRIGGERED**. Implemented in `dab9aec`: a repository-id-only memo for SHA routes (key owner/repo lowercased, 60 s window, age taken at read start, saved only from a successful fresh read, pinned through `api.pin`). Heads, tags and the commit check are always read fresh; the branch tip is never memoised; branch routes are untouched. Accepted residual, the same class as the branch facts: a rename or transfer inside the window keeps the old id until the window ends (tested). The in-window tag/branch-split gap is not widened: tags and heads are not memoised for SHA routes, and the content-side exact path check is unchanged.

After the change (same driver, same fixture, `phases-after-raw.json`):

| delay | worker | ran | served | API calls (median) | intent to reply med / P95 | repoId+gap med | repoId share med | API span med | last API end to reply med | intent to boot med | worker start med | press to UI+2 frames med |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 ms | cold | 2 | 2 | 4 | 169.6 / 211.2 | 121.6 | 0.58 | 5 | 11.3 | 26.6 | 112 | 55.5 |
| 0 ms | warm | 18 | 18 | 3 | 61.8 / 369.6 | 3.9 | 0.08 | 5 | 11.6 | 25.5 | - | 45.6 |
| 40 ms | cold | 2 | 2 | 4 | 359.2 / 470.6 | 165.8 | 0.46 | 175 | 20 | 31.1 | 119 | 50 |
| 40 ms | warm | 18 | 18 | 3 | 210.7 / 264 | 44.4 | 0.18 | 141 | 19.9 | 25.1 | - | 55.7 |
| 100 ms | cold | 2 | 2 | 4 | 618.8 / 619.6 | 231.9 | 0.38 | 445 | 14 | 24.2 | 124 | 45.9 |
| 100 ms | warm | 18 | 18 | 3 | 364.4 / 486.1 | 109 | 0.22 | 306 | 13.2 | 23.9 | - | 52.5 |

Warm SHA routes now make 3 calls (median) and intent to reply drops from 263.8 to 210.7 ms at 40 ms and from 483.2 to 364.4 ms at 100 ms (nearest-rank lower-middle medians of 18 warm samples each; mean-of-the-two-middle-values medians are 265.5 to 211.1 ms and 485.0 to 368.8 ms; the "before" P95 has outliers from a loaded shared machine, so compare medians only). In the "after" table the `repoId+gap` column of warm rows is the gap before the FIRST call, now the heads call, not a repository-id call. Cold rows still make 4 calls (the first request after a worker restart has no memo).

Tests (`apps/extension/src/sw/shaRepoIdMemo.test.ts`, new): 3 calls and pinned id on the second SHA route; exact window edge (59,999 ms uses the memo, 60,000 ms does not); rename/transfer; a failed id read is never remembered; branch routes unaffected; five refusal scenarios (branch named like the SHA, tag named like the SHA, tag under a SHA-named directory, missing commit, incomplete branch list) give an outcome identical to a request without the memo; a mismatching hint is `stale` with 0 calls. Three existing call-count expectations changed from 4/8/15 to 3/7/14 because a second SHA route of the same repository inside the window now costs 3 (`latencyHarness.test.ts`, `shardQuery.test.ts`, `identityMatrix.test.ts`). Two more tests pin the memo key (mutations without lowercase and with an owner-only key each fail a test, verified locally and reverted) and one pins identical refusal for a rate-limit answer and a zero budget with and without a memo hit. Full extension suite at the merged head: see the PR (5580 passed before these tests), `tsc --noEmit` clean, biome clean.

Size: bootstrap `content.js` 2130 B gzip and lazy chunk `lazy.js` 18530 B gzip, both unchanged (budgets 5120 and 20480); `background.js` 81642 B raw, 26118 B gzip before to 82195 B raw, 26236 B gzip at the merged head (26205 B gzip when measured on the pre-merge head; the 26236 B figure was built and read at the head after merging `mvp-1.0` #313) (the service worker has no listed budget). Default-build tree sha256 after the memo `2c8417d12128182e97fdb430df870f399d174db288e0cb37a1f61f9b6add6ce4`; before the memo `8084816e52336f0a1fce9d46b49ae570b9822109fd43e121ace4b65bf9d93c44` (different hashing method from the driver's, same 10 files). Task 1 itself (harness only) shipped nothing.

## Task 3: click before the chunk boots (memo section 2.4 item 6)

Headed Chrome 143, fresh document per trial, CDP `mouseMoved` with the definition modifier (Cmd) into the code lines, then `mousePressed` and `mouseReleased` after a dwell; handled = the product prevented the click's default or mounted UI within 2.5 s. 6 trials per dwell (dwell as seen by the harness; the back-to-back CDP calls themselves add a few ms), plus a settled positive control (press after the shard reply):

| Dwell between move and press | Trials | Handled | Dropped | Chunk booted before press |
|---|---|---|---|---|
| 0 ms (back to back) | 6 | 0 | 6 | 0 of 6 (click listener registered 17 to 20 ms AFTER the press) |
| 5 ms | 6 | 5 | 1 | 5 of 6 |
| 20 ms | 6 | 6 | 0 | 6 of 6 |
| 50 ms | 6 | 6 | 0 | 6 of 6 |
| 100 ms | 6 | 6 | 0 | 6 of 6 |
| settled control | 3 | 3 | 0 | 3 of 3 |

All 6 zero-dwell trials still had the intent fire and the shard request go out (the prime is not the problem); the press simply found no click listener, because the listener is registered only inside `bootChunk()` after the `import()` that the hover started (about 25 ms here). **Verdict (pre-registered rule): FAIL** at zero dwell (0 of 6 handled, control 3 of 3). Under the zero-dwell CDP harness of the v1h protocol the first cold click is an invalid sample (no answer at all), not just a slow one. A realistic pointer travel of 20 ms or more handled every trial here (n=6 per level: not a bound).

Fix assessment, not implemented: the only synchronous capture point before boot is the bootstrap (`entrypoints/content.ts` / `intent.ts`), which today never reads page content and never sends a message (ADR-0009 T-L3). Handing a pre-boot trusted click to the controller needs a click listener and a buffered event in the bootstrap, and the product's no-default decision (`preventDefault`) would then run after the original dispatch finished, so it cannot prevent GitHub's own default for that click; user-activation expiry also has to be re-checked. That is a change to the bootstrap contract and to the containment/gate files, not a small safe edit. Filed as a finding: options are (a) the bootstrap registers the click listener and a trusted-event buffer (bytes: 2130 of 5120 B gz used), subject to a founder/ADR decision on T-L3, or (b) the Level 2 page-visit prime (memo option 8), which is NOT approved and not implemented here.
