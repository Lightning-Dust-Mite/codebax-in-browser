# CIB-26: first runs of the fixed cancelLoad harness (2026-12-11)

Scope: read-only diagnosis of the first lane runs of the fixed `cancelLoad` harness (PR #550, merge `87f2ffbd`). No browser was run for this note, no lane edit was made, nothing was killed. Code citations are at `origin/mvp-1.1` `82c85e67` (the harness files cited are unchanged since #550).

Data (home paths redacted; Chrome stderr reduced to the two `bind()` lines) in `fixed-harness-first-runs-2026-12-11/`:

- `before-yield.cancel-load.json`, `before-yield.raw.json`: job `cib26-cancel-before-yield`, build tree sha `8703454b` (pre-yield-fix extension), final.
- `after-yield.cancel-load.json`: job `cib26-cancel-after-yield`, as-built extension, an **in-progress snapshot** (22 of 30 executed when copied, `finishedAt` absent). Not a final report.
- `after-yield.raw.json`: the first (failed) after-yield slice, setup failure only.

## Status

| Item | Status |
|---|---|
| Before-yield run: 30 of 30 executed, invariants (`allEndedCancelled`, `allSlotsFree`, `offscreenNeverCreated`) all true, `outcome` incomplete, rc 3 | PASS as a harness-completion fact (the run is reproducible data); the run itself is incomplete by the harness's own rule |
| Before-yield download offsets (14 measured of 15; 1 run out of phase) | PASS as data (acks 3.3 to 37.9 ms) |
| Before-yield extract offsets (0 of 15 measured) | NOT_VERIFIED (all 5 offsets in `unmeasurableOffsets`) |
| After-yield run | NOT_RUN to completion (22 of 30 at snapshot; final report pending) |
| Cancel acknowledged within 250 ms in the extract phase | NOT_VERIFIED (stays NOT_VERIFIED; see below) |
| After-yield first slice | FAIL (setup, port bind) |

No PASS is claimed for the 250 ms criterion. The partial after-yield extract acks (277.5 to 391.8 ms, 7 runs, all in phase) are data only and would exceed 250 ms if they held; the run is not finished.

## Question 1: why every extract run is out of phase

Per-run fields (all 15 extract runs, `before-yield.cancel-load.json`):

- `phaseAtFire` is `downloading` in all 15; `ackOutcome` is `ack-timeout` in all 15; `endedPhase` is `cancelled` in all 15; `finishedBeforeCancel` false.
- Observed transitions in every run are only `downloading` (at 6 to 48 ms) then `indexing` (at 1152 to 1384 ms after arming) then `cancelled` (1303 to 1530 ms). **No `extracting` transition is ever observed.**
- `fireLateMs` is 1084.3 ms at the 150 ms offset, 848 to 871 at 300, 666 to 738 at 500, 522 to 573 at 750, 195 to 380 at 1000. So the timer armed for +150..+1000 ms fired at about 1230 to 1385 ms every time: the service worker event loop was blocked until then, independent of the requested offset. `dueToAckMs` is 363 to 1231 ms.
- `servedTarballRequests.extract` runs 1 to 15, so each run fetched the 8,157,094 byte tarball over the local server; it was not a cached or too-fast fixture. The 20,000-file extraction is what takes about 1.2 s.

Cause. In the pre-yield build the extraction does not yield, so the worker is busy for about 1.2 s. The product does set the `extracting` phase (`apps/extension/src/snapshotLoader.ts:178` `report({ phase: "extracting" })`; `apps/extension/src/sw/indexJobs.ts:64` `control.set({ phase: "extracting", unit: "none" })`; `ACTIVE_PHASES` in `apps/extension/src/sw/indexMessages.ts:71` includes it). But the harness learns the phase only by polling `indexStatus` from the page every 25 ms (`tools/chrome-e2e/tierATiming.mjs:675-681`, `cancelRepExpr`), and a blocked worker cannot answer. The last status the page saw before the block was `downloading`; the next reply arrives after the block and already says `indexing`. The harness defines `phaseAtFire` as the last observed transition at or before the worker's `firedAt` stamp (`tierATiming.mjs:798-800`, `toRun`), and in phase as `phaseAtFire === INTENDED_PHASE[phase]` with `extract -> "extracting"` (`tools/chrome-e2e/cancelLoad.mjs:54` and `judgeRun` at `:102-110`). So the vocabulary matches the product; the problem is observation lag.

Answers to the three hypotheses:

1. Extract phase not entered until later (blocked download): no. Download completes within milliseconds; the tarball is served locally. The state was `extracting` in the worker, just not observable.
2. Event-loop starvation before the yield fix: yes. This is the defect the yield fix targets, and it is why the timer fires late and the cancel is `ack-timeout` (the cancel message waits behind the blocked extraction; the job still ends `cancelled`, via `indexing`).
3. Harness defines in-phase differently from the product: not by name, but its in-phase test relies on page-observed status, which is blind during exactly the interval it wants to measure.
4. Fixture finishing faster than 150 ms: no (about 1.2 s of extraction).

Corroboration: the as-built (after-yield) run reports `phaseAtFire: extracting` for all 7 extract runs executed at snapshot time (`after-yield.cancel-load.json`), so the harness can classify the extract phase when the worker yields.

The one out-of-phase download run (rep 0 at +100 ms, `phaseAtFire: null`) fired before the first status poll returned; the reason string is `phase at fire unknown (wanted downloading)`.

Conclusion: for a build that does not yield during extraction, "unmeasurable at every extract offset" is the expected harness result, and the data that are real are the `ack-timeout` outcome and the 1.0 to 1.2 s cancel delay (the baseline the fix is measured against). It is not evidence of a harness bug in the offsets themselves.

## Question 2: the `bind() failed` on port 9563

Facts:

- `jobs.json`: before-yield uses `PORT=9561 TLS_PORT=9562`; after-yield uses `PORT=9563 TLS_PORT=9564`. The two jobs do not share ports. `cib32-net-capture` uses 9571/9572 and `cib25-wrong-commit` has no PORT set.
- Lane log: the after-yield slice started `2026-12-11T02:54:40` and ended `02:55:46` (rc 1). The Chrome stderr in `raw.json` is stamped `1211/025443` and shows `bind() failed: Address already in use (48)` twice then `Cannot start http server for devtools`. Setup then failed three times with `target not found` (no debug target because Chrome had no devtools server).
- Read-only `lsof -iTCP:9563 -sTCP:LISTEN` now: PID 26464 (IPv6 `localhost:9563`, Chrome for Testing, parent PID 1, started `01:33:57`, profile under `cbx-cib26-tmp/cbx-timing-profile-6LJj8P`, flag `--remote-debugging-port=9563`) and PID 39815 (IPv4, started `03:01:58`, the currently running second after-yield slice's Chrome, child of `node tierATiming.mjs cancelLoad` PID 39572). Port 9564 is held by PID 39572 (the harness TLS server).
- The lane log shows an earlier after-yield slice started `01:33:55` (pid 26433) and ended `01:34:17` rc 1 ("2 consecutive failures"). PID 26464 started two seconds after that slice began.

Diagnosis: PID 26464 is an **orphaned Chrome from the earlier failed after-yield slice (01:33)**, left running after the harness exited (parent 1). It still holds `9563`, so the `02:54` after-yield slice could not bind. It is not another campaign process and not a port shared with the before-yield job. Residual uncertainty: PID 26464 listens on IPv6 only now, while Chrome tries both address families (two bind errors at 02:54); a second holder at 02:54 that has since exited cannot be excluded from the evidence available, and the current slice's Chrome (39815) did bind IPv4 `9563` despite PID 26464, so the leak alone does not fully explain the 02:54 collision. Treat "orphan from 01:33" as the most likely cause, not proven.

Why it self-healed: the second slice started `03:01:55` and its Chrome bound IPv4 `9563` successfully, probably because the leaked PID was only on IPv6 by then; the same race may recur.

## Question 3: after-yield second slice (note only)

At snapshot 22 of 30 had executed (download 15 of 15, extract 7 of 15). `invariants.allSlotsFree` is false only because the last executed run has `slotFree: null`: the harness sets a run's `slotFree` when the next run starts (`tierATiming.mjs:~815`, `prev.slotFree = x.rec.startReply === "started"`), and `judgeRun` treats anything but `true` as false (`cancelLoad.mjs:128`, `:175`). This is a mid-run artifact; the final report is the one to read.

## Recommended next harness and lane changes (recommendation only)

1. Read the phase in the worker, not through the page. Have `armFire` (`tools/chrome-e2e/swHarness.ts:465`) stamp the job registry's status at fire time into the `cbx-fire` message (or into `takeFires()`), and use that as `phaseAtFire`. This makes in-phase classification independent of worker responsiveness, so a pre-yield build yields `extracting` with a large `fireLateMs` instead of unmeasurable. (The harness change belongs in tools, outside the protected paths.)
2. Make the before-yield label an explicit expectation: for `--before-yield`, report extract rows as measured with `fireLateMs` and `ack-timeout` data rather than `incomplete`/rc 3, or accept rc 3 there in the lane `done_check`. Today rc 3 plus a `max_failures` retry re-runs a result that cannot change.
3. Offsets: no offset change helps the pre-yield build (all collapse to about 1.23 s). For the as-built build keep 150/300/500/750/1000 ms, which are in phase.
4. Do not declare `allSlotsFree` for the last run as false: resolve the final run's `slotFree` after the loop with one more `start` probe, or exclude the final run.
5. Port and process cleanup in the lane job: before launching Chrome, fail fast with a clear message if `PORT`/`TLS_PORT` are bound; on harness exit (including setup failure, `tierATiming.mjs` setup path) kill the Chrome it spawned by exact PID; allocate ports per job with a distinct range as already done, and add a pre-slice check that no process with `--user-data-dir` under `cbx-cib26-tmp` is orphaned (report it; do not auto-kill another owner's process). The orphan PID 26464 should be removed by its owner; this note did not touch it.
6. Re-run the after-yield job to completion and diagnose the 250 ms criterion from its final report only.
