# CIB-42 real-browser kill-at-every-phase harness (proposal)

Status: PROPOSED, 2026-12-10. Basis: origin/mvp-1.1 at 5e4d717b. Nothing here was run.

## What exists and what does not

- Unit level, fake IndexedDB: `shardStore.killPhases.test.ts` (6 put phases x 3 scenarios, PR #353) and `analyzer/swAnalysis.recovery.test.ts` (kill at every boundary from analyzer to published snapshot through the real store, partial verdicts, refs-withheld retry gap, cancel at each boundary).
- Real Chromium: `tools/chrome-e2e/storeQuotaRun.mjs` (PR #487) covers quota and eviction. No script kills the service worker, closes the offscreen document or kills the browser while an index is being built or published.

CIB-42 acceptance 1 names SW terminate, offscreen close, browser kill and quota exceeded; acceptance 5 requires real-browser verification. The first three are NOT_RUN in a real browser.

## Design

New `tools/chrome-e2e/recoveryKillRun.mjs` (not written here: it needs a built extension, Chrome for Testing and the heavy lane). It reuses `cdp.mjs`, `lib.mjs`, `guard.mjs` and the synthetic tarball fixture of `storeQuotaRun.mjs`; loopback only, scratch profile, allowed port, no github.com.

Each case builds a synthetic snapshot through the product path, injects a kill at a named boundary, restarts, then runs the same checks.

| Kill | Mechanism |
|---|---|
| SW terminate | CDP `ServiceWorker.stopWorker` (or `Target.closeTarget` on the worker target) once the job reports a boundary |
| Offscreen close | `chrome.offscreen.closeDocument()` from an extension page, or `Target.closeTarget` on the offscreen target |
| Browser kill | SIGKILL of the exact Chrome PID the harness started, then relaunch on the same profile directory |
| Quota exceeded | `Storage.overrideQuotaForOrigin` to a value below the snapshot size before the put (as in PR #487) |

Boundaries (sync points are a test-only message that the page script awaits, so no sleeps): downloading, extracting, analyzing, before store open, put phases `planned` through `published` (the extension build exposes `onPutPhase` only behind a test flag that is absent from release builds; `check-built` must assert that), after commit before reply.

Checks after each restart, read through the real serving path with default policy:

1. No snapshot is served as complete unless every shard of it is present and byte-identical (compare with the fixture).
2. No partial entry is served by default; with the opt-in it is whole.
3. `navigator.storage.estimate()` usage and manifest/shard counts equal a clean run after the rerun: no duplicated or orphaned records.
4. A fresh index request after restart completes and publishes exactly one snapshot (restart-cleanly, ADR-0007).
5. Cancel: send cancel at each boundary and assert the acknowledgement arrives within 250 ms (acceptance 4) and nothing is published.

Output: JSON with per-case PASS/FAIL, `outcome` of `complete` or `incomplete`, browser version, extension build hash. A case that could not reach its boundary is reported NOT_RUN, never PASS.

## Lane registration

Heavy, one Chrome at a time, estimate 15 to 20 minutes for about 25 cases, window 40, grace 10, same shape as the job in `CIB-30-quota-lane-job-plan.md`. The out file goes under the untracked `tools/bench/dist/`. Adding the job needs `.github/workflows/**` or the lane scheduler, which are outside this change.

## Open question for the owner

Exposing a test-only phase hook in the built extension is the one product-code change this needs. The alternative is to kill by wall-clock offsets from the progress stream, which is non-deterministic and not recommended.

## Criterion status (this proposal changes none of them)

| Criterion | Status |
|---|---|
| (1) kill at every phase, unit level | PASS (PR #498, fake IndexedDB) |
| (1) real-browser SW terminate, offscreen close, browser kill | NOT_RUN (this design) |
| (1) real-browser quota exceeded | see the PR #487 harness (`storeQuotaRun.mjs`) |
| (2) LRU eviction and visible usage | NOT_VERIFIED |
| (3) 30 s resource release, 100-cycle memory growth | NOT_RUN |
| (4) cancel acknowledgement within 250 ms | NOT_RUN (latency in a real browser) |
| (5) real-browser verification | NOT_RUN |
| Resumable checkpoints | DEFERRED by design (restart cleanly, ADR-0007) |
