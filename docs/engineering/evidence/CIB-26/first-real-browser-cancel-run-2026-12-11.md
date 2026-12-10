# CIB-26 first real-browser cancelLoad run, 2026-12-11 (after-yield arm)

Scope: diagnosis of the first real-browser run of the cancelLoad harness (`tools/chrome-e2e/cancelLoad.mjs`, `tierATiming.mjs`, merged in #534). Source revision for all code citations: `origin/mvp-1.1` at `1f9321f3`. No browser run was made for this note and no lane or product file was changed. The raw report is kept next to this file: `first-real-browser-cancel-run-2026-12-11/cancel-load.json` (home paths redacted).

## Statuses

| Item | Status |
|---|---|
| after-yield run completed all 27 planned runs | PASS (executed 27 of 27, build `extensionTreeSha256` 43912dbb, Chrome 143.0.7499.4, offline mode) |
| report outcome | `incomplete` (not complete) |
| cancel-latency budget 250 ms, extract phase | NOT_VERIFIED (data only, see section 2; 6 of 6 in-phase extract runs measured above 250 ms by the harness metric, which includes timer lateness) |
| cancel-latency budget 250 ms, download phase | NOT_VERIFIED (15 of 15 measured at or below 44.5 ms; the harness did not reach `complete`, so no budget verdict is issued) |
| invariant allEndedCancelled | PASS (27 of 27 ended `cancelled`) |
| invariant allSlotsFree | PASS (every run's slot proven by a following start that replied `started`; the last run by one extra unrecorded start, `tierATiming.mjs:803-808`) |
| invariant offscreenNeverCreated | FAIL as measured; the failure is not shown to be a product leak (section 1) |
| before-yield arm | NOT_RUN for this note (job still running; untouched) |
| lane job `cib26-cancel-after-yield` | FAIL (marked failed after 2 consecutive rc 1 slices) |
| `done_check` for this lane job can ever pass with the current offsets | FAIL (section 3) |

## 1. Why `offscreenNeverCreated` is false

Observation. The invariant is `judged.every(j => j.offscreenNeverCreated)` over all 27 runs (`cancelLoad.mjs:165`), where each run contributes `run.offscreenCreated === false` (`cancelLoad.mjs:118`). The harness sets `offscreenCreated` as `createsAfter > createsBefore || contexts > 0` (`tierATiming.mjs:760`), where `createsAfter` counts calls to `chrome.offscreen.createDocument` wrapped by `watchOffscreen` (`swHarness.ts:444-457`) and `contexts` counts live `OFFSCREEN_DOCUMENT` contexts read after the run (`swHarness.ts:120-122`). The two are OR-ed and stored as one boolean, so a stale context from an earlier run cannot be told apart from a new creation in this data.

Runs with `offscreenCreated: true` (9 of 27), all in the extract phase:

| offset (ms) | reps | phaseAtFire | offscreenContexts after run | transitions (ms after timer armed) |
|---|---|---|---|---|
| 1000 | 3 | extracting | 1, 1, 1 | downloading, extracting at ~68-126, indexing at 1138-1180, cancelled at 1262-1287 |
| 2000 | 3 | indexing, indexing, cancelled | 1, 0, 0 | indexing at 1358-1780, cancelled at 1984-2003 |
| 4000 | 3 | indexing x3 | 0, 0, 0 | indexing at 1202-1475, cancelled at 4015-4021 |

All 15 download runs and the 3 extract runs at 500 ms report `offscreenCreated: false`, `offscreenContexts: 0`.

Product behaviour (read at `1f9321f3`). Yes, the product creates an offscreen document for the analyze step by design. `runIndex` loads (download, extract), then if the signal is not aborted sets phase `indexing` and calls `deps.analyze` (`apps/extension/src/sw/indexJobs.ts:60-83`). The SW analyzer port acquires an offscreen lease for each non-cancel message (`apps/extension/src/analyzer/swPort.ts:49-50`), and the lifecycle creates the document on acquire (`apps/extension/src/analyzer/offscreenLifecycle.ts:63`, `acquire` at line 84). So any job that reaches `indexing` legitimately creates an offscreen document. A cancel is only guaranteed to avoid it when it lands before `indexJobs.ts:71` (`if (signal.aborted) return cancelled`) and the transition at line 76.

Diagnosis, by group:

- 2000 ms and 4000 ms extract offsets (6 runs): harness assumption error. On this machine (Intel i7-8850H, 12 logical CPUs, 16 GiB) the 8,157,094-byte, 20,000-file archive finishes extracting at about 1.1 to 1.2 s (indexing at 1138-1475 ms in 8 of the 9 extract runs from 1000 ms on; run 2000/0 is the outlier at 1780). Offsets of 2000 and 4000 ms therefore always fire during `indexing` or after the job is already cancelled, so the offscreen document existing is expected, and these runs are also marked out of phase. The invariant text in the harness header (`tierATiming.mjs:17`) and `judgeRun` (`cancelLoad.mjs:118`) apply "never created" to runs that never intended to cancel before analysis.
- 1000 ms extract offset (3 runs, in phase per the harness): a different class. The timer fired during `extracting` (phaseAtFire), but the job still transitioned to `indexing` at 1138-1180 ms and only then ended `cancelled` at 1262-1287 ms, with a created document (contexts 1 after the run) and `ack-timeout` as the cancel outcome. Per `indexJobs.ts:71` this means the abort flag was not set when the loader returned, so the cancel message was handled by the service worker only after extraction finished. The service worker is busy during extraction (the 500 ms offset runs show `cancelCallMs` of 217.7 to 219.8 ms). Whether the late handling is event-loop blocking in the SW during extract or a delay in the cancel path before `registry.cancel` (`indexRegistry.ts:133-147`) is NOT_VERIFIED: the report does not record when the SW received the cancel or when the abort fired. This is a candidate product finding (a cancel sent during extraction can still start analysis and spawn the offscreen document before it takes effect), not a confirmed leak or bug. The document was torn down afterwards in later runs (contexts 0 in several).
- Leak: no run shows a document surviving past the next run in a way that distinguishes a leak from the OR-ed boolean. NOT_VERIFIED.

Conclusion: the invariant false is a mix of a harness assumption error (offsets beyond extract duration, invariant applied to out-of-phase runs) and one real, unresolved timing observation at 1000 ms. The invariant does not change `outcome` (`cancelLoad.mjs:146-147`, header comment on `buildReport`).

Why the outcome is `incomplete` (separate from the invariant): `complete` needs `measured >= reps` at every planned offset (`cancelLoad.mjs:151-157`). Offsets extract/2000 and extract/4000 have `measured` 0 of 3 (all out of phase), so `complete` can never be reached with the default offsets (`cancelLoad.mjs:55`) on this build and hardware. measured total is 21 of 27.

## 2. Measured cancel latencies (after-yield arm, 27 runs; data only, status incomplete, no PASS claim)

`dueToAckMs` is the harness latency (timer due time until acknowledgement); the budget used by the harness is 250 ms against `dueToAckMs` (`cancelLoad.mjs:13,139`). `fireLateMs` (timer lateness inside the SW) and `cancelCallMs` (content script call until ack) are components. Nearest-rank P95 with n=3 equals the max. All values ms.

| phase | offset | in phase / scheduled | dueToAck p50 | dueToAck p95 | dueToAck max | cancelCall max | fireLate max | over 250 ms |
|---|---|---|---|---|---|---|---|---|
| download | 100 | 3/3 | 27 | 31.4 | 31.4 | 11.8 | 13.4 | 0 |
| download | 250 | 3/3 | 20.6 | 26 | 26 | 14.9 | 5.7 | 0 |
| download | 500 | 3/3 | 44.1 | 44.5 | 44.5 | 17.4 | 26.6 | 0 |
| download | 1000 | 3/3 | 30.8 | 40.1 | 40.1 | 16.2 | 18 | 0 |
| download | 2000 | 3/3 | 24.4 | 25.8 | 25.8 | 12.1 | 8 | 0 |
| extract | 500 | 3/3 | 335.3 | 435.3 | 435.3 | 219.8 | 74.6 | 3 |
| extract | 1000 | 3/3 | 283.2 | 287.5 | 287.5 | 125.3 | 47.8 | 3 |
| extract | 2000 | 0/3 (out of phase: indexing, indexing, cancelled) | n/a | n/a | n/a | n/a | n/a | n/a |
| extract | 4000 | 0/3 (out of phase: indexing x3) | n/a | n/a | n/a | n/a | n/a | n/a |

Individual extract values: 500 ms: 335.3, 319.8, 435.3; 1000 ms: 287.5, 283.2, 263.0 (all above 250 by the harness metric). Their `cancelCallMs` (217.7-219.8 and 107.3-125.3) alone are below 250; the excess comes from timer lateness and delivery time before the call. Whether this is the product's cancel latency or harness/CDP timer scheduling during a busy SW is NOT_VERIFIED. The out-of-phase runs carry `dueToAckMs` of about -16 to -20 ms in the raw data (cancel acknowledged before the timer was due, because the job ended earlier) and are excluded from the statistics. `served.extract` is 13 in raw.json for 12 extract runs because the final slot-free proof makes one extra, unrecorded extract start (`tierATiming.mjs:803-808`).

Note the numbers are one real-browser slice. The lane re-ran this job 10 more times in the same output directory (section 3); only the last complete slice (finishedAt 2026-12-10T17:21:27Z) is preserved, earlier slices were overwritten.

## 3. Why the lane job failed with rc 1

Facts from `~/.cache/codebax-lane/lane.log` and `logs/cib26-cancel-after-yield.log`:

1. 11 slices ran about 3.5 minutes each and ended `ok` (rc 0), the driver prints the report and exits 0 on `incomplete` (`tierATiming.mjs:960-964`). The job's done check (`jobs.json`) is `outcome==='complete'` on `cancel-load.json`, which is false on every slice for the reason in section 1, so the lane re-queued the same 3.5 minute run 10 more times (slices 2 to 11, 00:10 to 01:21 local; the first started 00:02), each overwriting the previous output. The `cib26-cancel-before-yield` job looped the same way: 16 ok slices in lane.log at the time of writing, still running.
2. Slice 12 (01:25:20, 0.1 min, rc 1) and slice 13 (01:33:55, 0.4 min, rc 1) failed in `setup()` before any run: first `TypeError: Cannot read properties of undefined (reading 'getManifest')` at `tierATiming.mjs:199` (evaluation of `chrome.runtime.getManifest().name` in the attached service worker target), then `Error: target not found` at `tierATiming.mjs:173` (no extension service worker target within 80 tries x 250 ms). Both are startup failures of Chrome for Testing and the extension service worker (attached before `chrome.runtime` existed, or the worker did not appear), not the done check, and not the driver exiting 1 on `incomplete`. Their root cause (port 9563 collision with a prior Chrome, profile directory reuse, or memory pressure while the before-yield arm ran in the same lane) is NOT_VERIFIED; the logs do not contain Chrome stderr.
3. After the second consecutive failure the lane marked the job `failed` (`max_failures` 2, `last_rc` 1, `slices` 13: 11 ok plus 2 failed).

## 4. Recommended fix (do not apply in this PR)

Harness, not product, for the `incomplete` outcome and most of the invariant:

1. Registration (lane job env, no code): set `CANCEL_EXTRACT_OFFSETS` to offsets that fall inside extract on this class of machine, for example `150,300,500,750,1000`, so every planned offset can be measured; keep `reps` at 3. This removes the `incomplete` cause.
2. Harness (`tools/chrome-e2e`, not protected): apply `offscreenNeverCreated` only to runs whose `phaseAtFire` equals the intended phase and the cancel landed before analysis started, record `offscreenCreated` as two fields (creates delta and contexts) so a stale context is distinguishable, and record the SW-side time the cancel message was received and the abort fired. Make the lane done-check accept `complete` only, but make the driver exit non-zero on `incomplete` or have the registration use a single slice, so the lane does not loop 10 extra times on a deterministic outcome.
3. Harness setup robustness: retry `attach` plus `getManifest` in `setup()` until `chrome.runtime` is defined, and write Chrome stderr to the job log, so rc 1 slices explain themselves.
4. Product (separate, only after the timing stamps from 2 exist): decide if a cancel delivered during extract that finishes after the loader returns, and starts analysis plus an offscreen document before taking effect, is acceptable. This is the 1000 ms group (3 of 3 runs) and the possible cause of the 250 ms excess. Until then it is NOT_VERIFIED, not a defect.

Owner and next action: the CIB-26 harness author opens a separate reviewed PR for items 2 and 3 and a lane registration change for item 1; the coordinator re-registers the failed job with `resume cib26-cancel-after-yield` only after that, because rerunning now would repeat the same `incomplete` outcome. No product code change is recommended in this note.
