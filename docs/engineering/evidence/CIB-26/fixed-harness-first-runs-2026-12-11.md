# CIB-26: first runs of the fixed cancelLoad harness (2026-12-11)

Scope: read-only diagnosis of the lane runs of the fixed `cancelLoad` harness (PR #550, merge `87f2ffbd`). No browser was run for this note and no lane edit was made; the diagnosis itself killed nothing. Code citations are at `origin/mvp-1.1` `82c85e67`. Where this note goes beyond what the data shows it says "inference" and the item is NOT_VERIFIED.

Data (home paths redacted; Chrome stderr reduced to the two `bind()` lines), directory `fixed-harness-first-runs-2026-12-11/`:

| File | Content |
|---|---|
| `before-yield.cancel-load.json`, `before-yield.raw.json` | `cib26-cancel-before-yield`, build tree sha `8703454b` (pre-yield-fix extension), **final** lane run 2 (finished `2026-12-10T19:09:34Z`) |
| `before-yield-run1.cancel-load.json`, `before-yield-run1.raw.json` | the same job's earlier run 1 (finished `19:00Z`, the run that prompted this note) |
| `after-yield.cancel-load.json`, `after-yield.raw.json` | `cib26-cancel-after-yield`, as-built extension, tree sha `43912dbb`, **final** (finished `19:05:33Z`) |
| `after-yield-run1-setup-failure.raw.json` | the after-yield first slice that failed in setup |

## Lane log (exact lines, `lane.log`, local time)

```
2026-12-11T02:54:40 slice of cib26-cancel-after-yield started (pid 5982, window 30 min)
2026-12-11T02:55:46 slice of cib26-cancel-after-yield ended after 1.1 min: failed (rc 1); retry 1/2 after 300 s
2026-12-11T02:55:58 slice of cib26-cancel-before-yield started (pid 8679, window 30 min)
2026-12-11T02:59:44 slice of cib26-cancel-before-yield ended after 3.8 min: failed (rc 3); retry 1/2 after 300 s
2026-12-11T03:01:55 slice of cib26-cancel-after-yield started (pid 39526, window 30 min)
2026-12-11T03:05:34 slice of cib26-cancel-after-yield ended after 3.6 min: ok
2026-12-11T03:05:34 cib26-cancel-after-yield: done check passed; job finished
2026-12-11T03:05:45 slice of cib26-cancel-before-yield started (pid 65553, window 30 min)
2026-12-11T03:09:34 slice of cib26-cancel-before-yield ended after 3.8 min: failed (rc 3); 2 consecutive failures: job marked failed, `resume cib26-cancel-before-yield` resets it
```

## Final outcomes

| Item | Status | Evidence |
|---|---|---|
| before-yield job (final) | FAIL | rc 3, `outcome: incomplete`; lane marked the job failed after 2 consecutive failures |
| before-yield: 30 of 30 runs executed | PASS | `executed 30`, `planned 30` |
| before-yield: invariants | PASS | `allEndedCancelled`, `allSlotsFree`, `offscreenNeverCreated` all true, `ok` true (the offscreen invariant is computed over in-phase runs only; see below) |
| before-yield: download offsets measured | PASS | 15 of 15 measured, acks 3.3 to 39.7 ms |
| before-yield: extract offsets measured | NOT_VERIFIED | 0 of 15 measured; all five extract offsets in `unmeasurableOffsets` (15 runs out of phase) |
| after-yield job (final) | FAIL | `outcome: complete`, 30 of 30 measured, but invariants `ok: false` (`offscreenNeverCreated: false`); lane log nonetheless says `done check passed` |
| after-yield: 30 of 30 runs executed and measured | PASS | `executed 30`, 15 download and 15 extract in phase |
| after-yield: `offscreenNeverCreated` | FAIL | one run created an offscreen document: extract +1000 ms rep 0, `phaseAtFire: extracting`, `offscreenCreateCalls: 1`, `ackOutcome: ack-timeout` |
| after-yield: every extract run acks within 250 ms | FAIL | 15 of 15 extract acks above 250 ms (277.5 to 454.1 ms); `overBudget` 3 per offset |
| 250 ms cancel criterion for the extract phase | NOT_VERIFIED | data above are inputs, not a verdict; no PASS is claimed |
| after-yield first slice (setup, `bind()`) | FAIL | rc 1; see Question 2 |
| Cause of the before-yield extract result (worker blocked) | NOT_VERIFIED | inference only, see Question 1 |
| Cause of the port collision (orphaned Chrome) | NOT_VERIFIED | inference only, see Question 2 |

## Question 1: extract runs out of phase in the before-yield build

What the data support (both before-yield runs agree):

- Final run: all 15 extract runs have `phaseAtFire: downloading`, `ackOutcome: ack-timeout`, `endedPhase: cancelled`, `finishedBeforeCancel` false.
- Observed transitions in every extract run are `downloading` (6 to 51 ms after arming), then `indexing`, then `cancelled`. No `extracting` transition was observed in any before-yield extract run (30 runs over the two runs).
- The timers armed for +150 to +1000 ms fired late. Fire time (offset plus `fireLateMs`): final run 1255 to 1539 ms, run 1 about 1148 to 1380 ms. The first `indexing` observation: final run 1259 to 1542 ms, run 1 1152 to 1384 ms. So the fire time and the first `indexing` observation coincide within a few tens of ms in both runs.
- Final run `dueToAckMs` is 590 to 1414 ms; the cancel ended `cancelled` 1411 to 1747 ms after arming.
- `servedTarballRequests.extract` is 1 to 15 over the 15 runs (the 8,157,094 byte tarball was fetched each time, not served from a cache).
- Final run: every extract run has `offscreenCreateCalls: 1` (the job reached `indexing` before the cancel took effect). The invariant `offscreenNeverCreated` only counts in-phase runs, so it reads true and says nothing about these runs.

Code (`origin/mvp-1.1` `82c85e67`): the harness learns the phase by polling `indexStatus` from the page every 25 ms (`tools/chrome-e2e/tierATiming.mjs:675-681`, `cancelRepExpr`). `phaseAtFire` is the last polled phase at or before the worker's `firedAt` stamp (`tierATiming.mjs:798-800`, `toRun`). A run is in phase only if `phaseAtFire === INTENDED_PHASE[phase]` with `extract -> "extracting"` (`tools/chrome-e2e/cancelLoad.mjs:54`, `judgeRun` `:102-110`). The product does define an `extracting` phase (`apps/extension/src/snapshotLoader.ts:178`, `apps/extension/src/sw/indexJobs.ts:64`, `ACTIVE_PHASES` in `apps/extension/src/sw/indexMessages.ts:71`), so the harness vocabulary matches the product's.

Inference (NOT_VERIFIED): a service worker whose event loop is blocked in extraction for about 1.2 to 1.5 s would explain all of the above: a late timer, a cancel that waits (`ack-timeout`), and a polled status that jumps from `downloading` to `indexing`. This build is declared before-yield by the operator, and the yield fix targets this. But no worker-side stamp exists (the harness records no registry phase at fire, and no extraction duration was measured in a before-yield run), so the blocked-worker account, the claim that the worker's own state was `extracting` at fire, and the extraction time are not shown by these data. The fixture-too-fast and slow-download explanations are not supported by the data (`served` counts and the 6 to 51 ms `downloading` transition), but also not independently excluded.

The one out-of-phase download run in run 1 (+100 ms rep 0, `phaseAtFire: null`, reason `phase at fire unknown (wanted downloading)`) does not recur in the final run (15 of 15 measured).

For comparison, the after-yield (as-built) build: all 15 extract runs have `phaseAtFire: extracting` and `extracting` transitions at 49 to 116 ms; fire time (offset plus `fireLateMs`) 177.5 to 1050.8 ms. The acks are 277.5 to 454.1 ms (min per offset: 300.9, 286.2, 277.5, 317.8, 290.7; max per offset: 391.8, 321.5, 323.9, 352.5, 454.1); 14 runs `acked`, 1 `ack-timeout` (+1000 ms rep 0, the run that also created an offscreen document). These are data. Whether the 250 ms criterion holds is NOT_VERIFIED here.

## Question 2: `bind() failed` on port 9563

Facts:

- `jobs.json`: before-yield uses `PORT=9561 TLS_PORT=9562`; after-yield uses `PORT=9563 TLS_PORT=9564`. The two jobs do not share ports. `cib32-net-capture` uses 9571/9572.
- After-yield first slice: lane `02:54:40` to `02:55:46` rc 1. Its `raw.json` (`after-yield-run1-setup-failure.raw.json`) shows setup failing three times with `target not found` and two `bind() failed: Address already in use (48)` lines stamped `1211/025443`.
- Read-only `lsof -iTCP:9563 -sTCP:LISTEN` at diagnosis time: PID 26464 (IPv6 `localhost:9563`, Chrome for Testing, parent PID 1, started `01:33:57`, `--remote-debugging-port=9563`, profile under `cbx-cib26-tmp`) and PID 39815 (IPv4, the second after-yield slice's Chrome, child of `tierATiming.mjs cancelLoad` PID 39572). Port 9564 was held by PID 39572.
- An earlier after-yield slice started `01:33:55` (pid 26433) and ended `01:34:17` rc 1 ("2 consecutive failures"); PID 26464 started two seconds after it began.

Inference (NOT_VERIFIED): PID 26464 is an orphaned Chrome from that `01:33` failed slice that kept port 9563 and caused the `02:54` bind failure. Caveats: it listened on IPv6 only at diagnosis time, and the second slice's Chrome bound IPv4 9563 anyway, so the orphan alone does not fully explain the `02:54` collision; a second holder at `02:54` that has since exited is not excluded. Not another job's port. PID 26464 was observed holding 9563 at diagnosis time only. The diagnosis killed nothing; afterwards the coordinator terminated PID 26464 by exact PID after verifying campaign ownership (user-data-dir under `cbx-cib26-tmp`, port 9563, parent 1, from the 01:33 failed slice). Port 9563 is therefore not asserted to be held now.

## Recommendation (not applied)

1. Stamp the job registry phase at fire inside the worker (`armFire`, `tools/chrome-e2e/swHarness.ts:465`) and use it as `phaseAtFire`. That tests the blocked-worker inference directly and makes in-phase classification independent of worker responsiveness.
2. For `--before-yield`, either accept rc 3 in the lane done-check or report extract rows as measured with `fireLateMs` and `ack-timeout`; as it stands the lane re-runs a result that did not change between run 1 and run 2.
3. Investigate the after-yield offscreen creation at extract +1000 ms rep 0 (the only `ack-timeout` and the only `offscreenCreateCalls: 1` in the as-built run), then re-run; do not call the 250 ms criterion from this run.
4. Lane: fail fast if `PORT`/`TLS_PORT` are bound before launching Chrome, and kill the Chrome the harness spawned by exact PID on exit including setup failure.
