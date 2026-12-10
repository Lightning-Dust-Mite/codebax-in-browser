# CIB-26 first complete real-browser cancelLoad results, 2026-12-11

Scope: the first two `complete` reports of the cancelLoad harness (`tools/chrome-e2e/cancelLoad.mjs`, `tierATiming.mjs`, `swHarness.ts`) from the lane jobs `cib26-cancel-after-yield` (finished 2026-12-11 04:52 local) and `cib26-cancel-before-yield` (04:58 local). The harness is the one merged in #550, #557 and #559. Code citations are `origin/mvp-1.1` at `a1522501`. No browser run was made for this note, and no product, harness or lane file was changed. Every number below was recomputed by the author from the raw JSON kept next to this file (`first-complete-cancel-runs-2026-12-11/{after-yield,before-yield}/{cancel-load.json,raw.json}`, home and temp paths redacted); the harness's own summaries were used only as a cross-check.

Acceptance wording (Jira CIB-26): "cancel <=250 ms ack". The harness measures `dueToAckMs` (timer due time until the content script saw the reply to `indexCancel`) against `budgetMs` 250. It is a cancel-to-ack time, not a cancel-to-stopped time (`tierATiming.mjs` header).

## 1. Setup facts

| Item | Value |
|---|---|
| Machine | one Mac: Intel i7-8850H, 12 logical CPUs, 16 GiB, Darwin 24.6.0 x64; Chrome 143.0.7499.4 (Chrome for Testing), one extension profile per run |
| Network | offline mode: all GitHub hosts resolved to a local TLS fixture server; tarball is the fixture below |
| Fixture | extract tarball 8,157,094 bytes, 20,000 files of 1,024 bytes (sha256 404ccc14...); download phase uses a 816,142 byte tarball trickled in (1 KiB per 40 ms), so a download never finishes inside any offset |
| Plan | 30 runs per build = download 100/250/500/1000/2000 ms and extract 150/300/500/750/1000 ms, 3 reps each, 6 s pace |
| CDP | attached for the whole run (setup and fixture evaluation). Throttling: the launch args contain no CPU or network throttle. The report records no headless flag and the launch args have none; headed versus headless is NOT_VERIFIED from the report alone |
| Builds compared | after-yield: `extensionTreeSha256` 43912dbb1ce3afb73c5c103c0212279e08c4f9af19d5d49d1369b2d09785c9d1 (label `as-built`, the merged 25 ms yield in `tar.ts`). before-yield: `8703454b6ec330171477e29feefabb532af74dec7326b508d18650f5eefa4095` (label `before-yield (operator-declared)`). Only the background chunk differs (99a9d791 versus 79cb0745); the lazy chunk hash 13f34dcc is identical. Whether the before-yield tree really equals the pre-fix source is the operator's declaration, NOT_VERIFIED here |
| Wrapped globals | the harness wraps `fetch`, `DecompressionStream` and `crypto.subtle.digest` inside the worker to stamp phase marks (`swHarness.ts:477-504`). Their overhead on the timings is NOT_VERIFIED; both builds carry the same wrappers |
| Reports | both `outcome: complete`, 30 of 30 executed, 30 of 30 in phase (`outOfPhaseRuns` 0), `unmeasurableOffsets` empty; invariants `allEndedCancelled` true, `allSlotsFree` true, `offscreenNeverCreated` false, `ok` false in both |

## 2. Statuses (this build, this fixture, this machine, n=3 per offset)

Rule used: a measured over-budget result is FAIL for that phase and offset on that build, and says nothing beyond n=3 on one machine. A PASS is only "measured n=3 on this fixture". No ticket-level PASS or FAIL is issued; the ticket stays open.

| Item | after-yield build | before-yield build |
|---|---|---|
| download +100 ms | PASS as measured, n=3, 3 of 3 acked, max 25.6 ms | PASS as measured, n=3, 3 of 3 acked, max 27.7 ms |
| download +250 ms | PASS as measured, n=3, 3 of 3 acked, max 23.9 ms | PASS as measured, n=3, 3 of 3 acked, max 27.9 ms |
| download +500 ms | PASS as measured, n=3, 3 of 3 acked, max 18.4 ms | PASS as measured, n=3, 3 of 3 acked, max 22.3 ms |
| download +1000 ms | PASS as measured, n=3, 3 of 3 acked, max 20.1 ms | PASS as measured, n=3, 3 of 3 acked, max 16.3 ms |
| download +2000 ms | PASS as measured, n=3, 3 of 3 acked, max 11.7 ms | PASS as measured, n=3, 3 of 3 acked, max 14.1 ms |
| extract +150 ms | FAIL (p50 414.8, max 420.7 ms, acked) | FAIL (p50 1063.6, max 1120.6 ms, ack-timeout) |
| extract +300 ms | FAIL (p50 383.6, max 411.8 ms, acked) | FAIL (p50 862.8, max 904.1 ms, ack-timeout) |
| extract +500 ms | FAIL (p50 387.8, max 389.6 ms, acked) | FAIL (p50 628.8, max 633.9 ms, ack-timeout) |
| extract +750 ms | FAIL (p50 544.6, max 580.2 ms, ack-timeout) | FAIL (p50 432.8, max 492.1 ms, ack-timeout) |
| extract +1000 ms | FAIL (p50 291.3, max 311.5 ms, ack-timeout) | FAIL (reply is `ack-timeout` 3 of 3, although the metric is 198.1-229.4 ms; see section 5) |
| invariant allEndedCancelled | PASS 30 of 30 `cancelled` | PASS 30 of 30 `cancelled` |
| invariant allSlotsFree | PASS 30 of 30 (last run via the probe start) | PASS 30 of 30 |
| invariant offscreenNeverCreated | FAIL, 6 of 15 extract runs created a document | FAIL, 15 of 15 extract runs created a document |
| cancel latency in other conditions (other machine, headless, throttled CPU, other fixture, real GitHub, larger repos, n greater than 3) | NOT_VERIFIED | NOT_VERIFIED |
| the cause of the extract latency (section 6) | NOT_VERIFIED | NOT_VERIFIED |

The harness's `phaseDisagreementRuns` is 0 for after-yield and 15 for before-yield; this is a harness diagnostic, not an acceptance item (section 4).

## 3. Recomputed per-offset data (all ms)

n counts in-phase runs (judged at the due time from the worker's own phase marks, `judgeRun` in `cancelLoad.mjs`); every offset has n=3 of 3 scheduled. p50 is the median; with n=3 the nearest-rank p95 equals the max. `dueToAckMs` is the harness metric; `cancelCall` is the content script's `indexCancel` call until its reply; `fireLate` is the timer lateness inside the worker.

After-yield build:

| phase | offset | dueToAckMs (3 runs) | p50 | max | ack outcomes | phaseAtDue / phaseAtFire | markCounts at fire | cancelCall (3 runs) | fireLate (3 runs) |
|---|---|---|---|---|---|---|---|---|---|
| download | 100 | 25.6, 15.7, 19.3 | 19.3 | 25.6 | acked x3 | downloading / downloading | downloading 1 | 1.9, 1.2, 1.0 | 21.9, 13.1, 17.1 |
| download | 250 | 3.4, 23.9, 14.3 | 14.3 | 23.9 | acked x3 | downloading / downloading | downloading 1 | 1.1, 0.9, 1.2 | 0.9, 21.8, 11.9 |
| download | 500 | 18.4, 16.6, 4.1 | 16.6 | 18.4 | acked x3 | downloading / downloading | downloading 1 | 1.1, 1.1, 1.8 | 16.2, 14.2, 0.7 |
| download | 1000 | 15.0, 20.1, 18.5 | 18.5 | 20.1 | acked x3 | downloading / downloading | downloading 1 | 1.3, 1.3, 1.3 | 12.5, 17.5, 16.0 |
| download | 2000 | 2.8, 11.7, 10.9 | 10.9 | 11.7 | acked x3 | downloading / downloading | downloading 1 | 1.3, 1.1, 1.0 | 0.3, 9.3, 8.4 |
| extract | 150 | 414.8, 420.7, 409.8 | 414.8 | 420.7 | acked x3 | extracting / extracting | downloading 1, extracting 1 | 266.8, 276.1, 270.6 | 32.8, 30.7, 26.9 |
| extract | 300 | 383.6, 383.2, 411.8 | 383.6 | 411.8 | acked x3 | extracting / extracting | downloading 1, extracting 1 | 243.8, 246.3, 275.1 | 53.8, 50.4, 26.2 |
| extract | 500 | 387.8, 389.6, 387.2 | 387.8 | 389.6 | acked x3 | extracting / extracting | downloading 1, extracting 1 | 269.6, 276.7, 272.8 | 31.0, 29.9, 31.2 |
| extract | 750 | 580.2, 544.6, 532.9 | 544.6 | 580.2 | ack-timeout x3 | extracting / extracting | downloading 1, extracting 1 | 393.8, 354.0, 337.4 | 44.9, 50.3, 27.7 |
| extract | 1000 | 291.3, 311.5, 260.3 | 291.3 | 311.5 | ack-timeout x3 | extracting / extracting | downloading 1, extracting 1 | 113.8, 110.5, 116.8 | 35.3, 50.7, 34.9 |

Before-yield build:

| phase | offset | dueToAckMs (3 runs) | p50 | max | ack outcomes | phaseAtDue / phaseAtFire | markCounts at fire | cancelCall (3 runs) | fireLate (3 runs) |
|---|---|---|---|---|---|---|---|---|---|
| download | 100 | 27.7, 16.3, 15.5 | 16.3 | 27.7 | acked x3 | downloading / downloading | downloading 1 | 1.7, 1.0, 1.0 | 24.2, 13.9, 13.1 |
| download | 250 | 6.8, 23.5, 27.9 | 23.5 | 27.9 | acked x3 | downloading / downloading | downloading 1 | 1.2, 1.3, 1.2 | 3.8, 21.0, 25.4 |
| download | 500 | 5.3, 4.5, 22.3 | 5.3 | 22.3 | acked x3 | downloading / downloading | downloading 1 | 1.5, 1.2, 1.2 | 0.5, 1.3, 19.6 |
| download | 1000 | 15.8, 16.3, 15.4 | 15.8 | 16.3 | acked x3 | downloading / downloading | downloading 1 | 1.4, 1.1, 1.2 | 13.2, 13.6, 12.9 |
| download | 2000 | 9.9, 14.1, 6.9 | 9.9 | 14.1 | acked x3 | downloading / downloading | downloading 1 | 1.5, 0.9, 1.1 | 6.9, 11.5, 4.4 |
| extract | 150 | 1120.6, 1063.6, 1042.9 | 1063.6 | 1120.6 | ack-timeout x3 | extracting / indexing | downloading 1, extracting 1, indexing 1 | 130.1, 6.8, 6.3 | 985.5, 947.6, 920.2 |
| extract | 300 | 904.1, 862.8, 853.3 | 862.8 | 904.1 | ack-timeout x3 | extracting / indexing | same | 6.2, 9.7, 5.8 | 783.9, 739.6, 739.9 |
| extract | 500 | 633.9, 618.5, 628.8 | 628.8 | 633.9 | ack-timeout x3 | extracting / indexing | same | 5.6, 6.6, 7.0 | 521.4, 501.5, 513.0 |
| extract | 750 | 492.1, 412.0, 432.8 | 432.8 | 492.1 | ack-timeout x3 | extracting / indexing | same | 6.2, 6.5, 6.2 | 365.8, 296.7, 316.6 |
| extract | 1000 | 198.1, 229.4, 209.8 | 209.8 | 229.4 | ack-timeout x3 | extracting / indexing | same | 6.7, 6.7, 6.7 | 74.3, 115.9, 83.3 |

Over 250 ms by the harness metric: download 0 of 15 in both builds. Extract, after-yield: 15 of 15 (+150 to +500 ms acked, +750 and +1000 ms ack-timeout). Extract, before-yield: 12 of 15 (+150 to +750 ms); +1000 ms is 0 of 3 over 250 by the number but 3 of 3 `ack-timeout`.

## 4. Phase fields and why before-yield has 15 disagreements

What the fields are (`cancelLoad.mjs` `phaseFields`): `phaseAtDue` and `phaseAtFire` are read inside the service worker from phase marks (`phaseSource` is `worker-at-fire` in all 60 runs, 30 per build); `phaseAtFirePolled` is the last phase the page's 25 ms status poll had seen at or before the fire; `phaseRoundtrip` is what the status handler answered after the fire. `phaseDisagrees` is true when worker-at-fire and polled differ. The run is judged in phase at due, not at fire.

- After-yield: all 30 runs have `phaseAtDue` equal to `phaseAtFire` equal to polled (downloading x15 for the download phase, extracting x15 for the extract phase); disagreement 0. The extract +750 and +1000 ms runs have `phaseRoundtrip` `indexing` (the job moved on after the fire, before the cancel was answered). Marks at fire: downloading 1 (download runs) and downloading 1, extracting 1 (extract runs); no indexing mark at fire.
- Before-yield: in all 15 extract runs the timer fired at 1.0 to 1.1 s after being armed (fireLate 74 to 986 ms), when the worker already had an `indexing` mark (markCounts downloading 1, extracting 1, indexing 1), so `phaseAtFire` is `indexing` but `phaseAtDue` is `extracting` (the cancel was due while extracting). The page's 25 ms poll last saw `downloading` in all 15 (the transition list of every extract run contains only downloading, then indexing at 1005 to 1137 ms, then cancelled; no `extracting` was ever observed by the page). So worker says indexing, poll says downloading: 15 of 15 disagree. Download runs agree (15 of 15 downloading), so the count is 15.
- Reading from the data: in the before-yield build the worker could not answer the page's status poll while it extracted, so the page's view was stale (the last answer before the block was `downloading`) and the timer itself ran late. In the after-yield build the worker answered polls during extraction (transitions show `extracting` at 96 to 152 ms), consistent with the 25 ms yield giving the loop turns. That the yield is the cause is an inference from comparing two builds, NOT_VERIFIED as causal (only two builds, one machine).

## 5. What `ack-timeout` means, and did those runs still end cancelled

Code (`apps/extension/src/sw/indexRegistry.ts`): `ACK_MS = 250` (line 21). `registry.cancel` aborts the job's controller, then races two promises: `stopped` (the job's `done` settled and every offscreen cancel it triggered answered something other than `ack-timeout`) against a timer `schedule(ackMs, resolve("ack-timeout"))` armed when the handler runs (`cancel` starts at line 135; the race is lines 143-151). The answer is `acked` only if the job stopped and every offscreen cancel was acknowledged within 250 ms; otherwise `ack-timeout`. An offscreen cancel promise that rejects is also turned into `ack-timeout` (line 143). The job keeps its slot until it really ends.

Consequences visible in the data:

- All 60 runs ended `cancelled` (`allEndedCancelled` true), including every `ack-timeout` run. In every extract run the transitions end in `cancelled`, at 560 to 1311 ms after arming. So an `ack-timeout` reply here means "the 250 ms ack was not given", not "the cancel did not take effect". The job still stopped.
- `ack-timeout` does not always mean 250 ms elapsed. The before-yield `cancelCallMs` values are 5.6 to 9.7 ms (one run 130.1 ms) with an `ack-timeout` reply, far below the 250 ms timer, so those replies came from something other than the 250 ms race (for example an offscreen cancel that rejected or timed out first, since these jobs were already in `indexing` with a created document). Which path produced them is NOT_VERIFIED: the report has no SW-side stamp of the cancel receipt or the abort time.
- Hence before-yield extract +1000 ms (198 to 229 ms metric, `ack-timeout` x3, phaseAtFire `indexing`) is recorded FAIL because the reply was not `acked`, while its number is under 250. A reader must not read it as an in-budget result.
- In the after-yield +750 and +1000 ms runs `cancelCallMs` is 337 to 394 and 110 to 117 ms respectively, with `ack-timeout`. The 337 to 394 ms values exceed the 250 ms timer, which is consistent with a worker whose timer ran late; the 110 to 117 ms ones are again not a 250 ms timer expiry. NOT_VERIFIED.

## 6. Offscreen invariant: which runs created a document and why it is false

`offscreenNeverCreated` is judged on in-phase runs as `run.offscreenCreateCalls === 0` (`cancelLoad.mjs` `judgeRun`). All 60 runs are in phase (judged at due), so the invariant covers all of them. `offscreenCreateCalls` is the per-run delta `createsAfter - createsBefore` of the wrapped `chrome.offscreen.createDocument` counter, read via `globalThis.__cbx.offscreenCreates()` before and after each run (`tierATiming.mjs:813-824`).

After-yield: 6 of 30 runs created a document, all extract: +750 ms x3 (`offscreenCreateCalls` 1, contexts 1) and +1000 ms x3 (1, contexts 1). Extract +150, +300, +500 ms and all 15 download runs: 0 calls, 0 contexts.
- +1000 ms: the page observed `extracting` at 113 to 152 ms, `indexing` at 1144 to 1200 ms, `cancelled` at 1259 to 1311 ms. The job reached indexing and created the document before ending cancelled.
- +750 ms: the page saw `extracting` then `cancelled` (1171 to 1225 ms) and no `indexing` transition (the poll may have missed it), but the document was still created in each run and `phaseRoundtrip` is `indexing`, so these also reached the analyze step. This is the same by-design behaviour as in the earlier note: reaching `indexing` acquires an offscreen lease (`analyzer/swPort.ts`, `offscreenLifecycle.ts`; see `first-real-browser-cancel-run-2026-12-11.md` section 1).
- Why the invariant is false: yes, the extract +750 and +1000 ms runs that were due during `extracting` reached `indexing` anyway. Per `indexJobs.ts` a job that has an aborted signal after load should stop before analysis; here the cancel appears to have taken effect only after the loader returned (inference from the transitions, NOT_VERIFIED). When the worker received the cancel is NOT_VERIFIED (no SW-side stamp).

Before-yield: 15 of 30 runs created a document: all 15 extract runs (+150 to +1000 ms), one each (`offscreenCreateCalls` 1, contexts 1). Each of these had `indexing` at 1005 to 1137 ms after arming and `cancelled` at 1140 to 1270 ms; the job ran extraction to the end before the cancel was handled.

`offscreenCreatesAtFire` semantics: it is cumulative, not per run. `swHarness.ts:90` declares a module-level `let offscreenCreates = 0`, incremented on every wrapped `createDocument` call (line 467), never reset between runs (`armFire` resets only `phaseMarks`, line 520), and `armFire` copies the running total at the fire (line 525). The data confirm it: after-yield +750 ms `offscreenCreatesAtFire` is 0, 1, 2 and +1000 ms 3, 4, 5; before-yield 0, 1, 2 at +150 ms rising to 12, 13, 14 at +1000 ms. The per-run figure is `offscreenCreateCalls`. Within a run, creates after the fire show as `offscreenCreateCalls` greater than 0 while `offscreenCreatesAtFire` stays at the prior total; a document created before the fire would show as a jump (none did: the running totals advance by exactly one per run).

## 7. Mapping to the ticket wording

- "cancel <=250 ms ack", download phase (network read): measured n=3 per offset, five offsets, both builds, 0 of 15 over budget (max 27.9 ms). PASS as measured on this fixture and machine; it is not a general PASS.
- "cancel <=250 ms ack", extract phase (gunzip and tar parse) on the fixture of 20,000 files and 8.16 MB: FAIL per offset for both builds as listed in section 2. With the 25 ms yield the extract-phase ack is 383 to 421 ms for offsets up to +500 ms (acked), and 533 to 580 ms (+750 ms) and 260 to 312 ms (+1000 ms) with `ack-timeout`. Without it, 1043 to 1121 ms (+150 ms) down to 198 to 229 ms (+1000 ms), all `ack-timeout`. The yield improved the metric only at +150, +300 and +500 ms (replies there became `acked`); at +750 and +1000 ms the after-yield numbers are worse than before-yield (table below). None is under 250 ms. The comparison is two builds on one machine; NOT_VERIFIED that the yield alone explains any difference.

Extract dueToAckMs, after-yield versus before-yield (ms, n=3 each):

| offset | after p50 | after max | before p50 | before max | after minus before p50 |
|---|---|---|---|---|---|
| +150 | 414.8 | 420.7 | 1063.6 | 1120.6 | -648.8 (better) |
| +300 | 383.6 | 411.8 | 862.8 | 904.1 | -479.2 (better) |
| +500 | 387.8 | 389.6 | 628.8 | 633.9 | -241.0 (better) |
| +750 | 544.6 | 580.2 | 432.8 | 492.1 | +111.8 (worse) |
| +1000 | 291.3 | 311.5 | 209.8 | 229.4 | +81.5 (worse) |

The +750 and +1000 ms rows are not like-for-like: in the before-yield build those cancels were handled after the job had already reached `indexing` and the analyzer/offscreen path (phaseAtFire `indexing`, `cancelCallMs` 6-7 ms, `ack-timeout`), while in the after-yield build the cancel was still being handled while the job was extracting or just entering indexing. The before-yield number there mostly measures how little of the 1 s extraction remained after the offset, not a faster cancel. Inference, NOT_VERIFIED.

Latency components, recomputed from `fireLateMs`, `cancelCallMs` and `dueToAckMs` (relay = dueToAckMs - fireLateMs - cancelCallMs per run; ms, three runs each; extract only):

| build | offset | fireLate | cancelCall | relay |
|---|---|---|---|---|
| after | +150 | 32.8, 30.7, 26.9 | 266.8, 276.1, 270.6 | 115.2, 113.9, 112.3 |
| after | +300 | 53.8, 50.4, 26.2 | 243.8, 246.3, 275.1 | 86.0, 86.5, 110.5 |
| after | +500 | 31.0, 29.9, 31.2 | 269.6, 276.7, 272.8 | 87.2, 83.0, 83.2 |
| after | +750 | 44.9, 50.3, 27.7 | 393.8, 354.0, 337.4 | 141.5, 140.3, 167.8 |
| after | +1000 | 35.3, 50.7, 34.9 | 113.8, 110.5, 116.8 | 142.2, 150.3, 108.6 |

Reading (inference, NOT_VERIFIED, no PASS claim): the relay term is about 83 to 115 ms at +150/+300/+500 ms. It is the harness path after the timer fires (worker `tabs.query` and `tabs.sendMessage` to the content script, then the content script's own status round trip before the cancel is sent), which a real user's cancel click would not pay. `cancelCallMs` is 244 to 277 ms at those offsets and `fireLateMs` 26 to 54 ms. The before-yield relay is about 107 to 120 ms where `cancelCallMs` is small (one outlier each in the +150 ms row). The gate metric stays `dueToAckMs` as written in the acceptance (cancel <=250 ms ack); judging on `cancelCallMs` instead would relax a written criterion and is not done here. Whether a user-initiated cancel would be faster is NOT_VERIFIED.
- Ticket-level cancel acceptance: not issued. Download PASS as measured and extract FAIL as measured are per phase only; other acceptance items of CIB-26 (caps values, real-network round trip, manifest permissions) are not touched by this note.

## 8. Limitations

- Fixture only: one 8,157,094 byte, 20,000-file synthetic tarball (1 KiB files) and one trickled 816,142 byte tarball, served locally; no real GitHub, no repository of realistic structure, no larger archive.
- One machine (i7-8850H, 16 GiB), one Chrome build, one run per build; n=3 per offset, so p50 and max are of three values and no tail statistic exists.
- CDP attached throughout; the worker's globals are wrapped to stamp phases, which adds overhead whose size is NOT_VERIFIED. Headless versus headed and CPU throttling are not recorded in the report.
- The before-yield tree is operator-declared; the extension ids differ between runs (`hnjedjmf...` versus `begneggc...`), as is expected for different load paths.
- The lane log shows earlier slices of both jobs (failed with rc 1 or 3, and an earlier ok slice of after-yield at 03:05 that was overwritten); this note uses the final output of each job as found in the lane output directory (after-yield slice ended 04:52, before-yield slice ended 04:58, both `done_check` passed). Earlier slices are not analysed.
- No SW-side stamp of cancel receipt or abort time exists, so the split between "cancel message waits behind a busy worker" and "cancel handled but the job stops late" is NOT_VERIFIED.

## 9. Recommendation (not a decision, no ticket change made)

Recommendation: KEEP CIB-26 OPEN. Next product step: investigate the roughly 400 ms extract-phase cancel acknowledgement latency that remains after the 25 ms yield (after-yield +150 to +500 ms: 383 to 421 ms, `cancelCall` itself 244 to 277 ms, `fireLate` 27 to 54 ms), and the extract +750 and +1000 ms runs where the cancel still lets the job reach `indexing` and create an offscreen document. A useful first step is a worker-side stamp of when the cancel message is received and when the abort fires (separating a blocked event loop from a slow stop), then examining where a single extraction slice runs longer than the 25 ms yield cadence on this fixture (for example the per-entry work between yield checks, or the decompression stream's read granularity). The harness itself needs no change for this note's results; the `ok: false` invariants are explained in section 6 and are not a harness defect.
