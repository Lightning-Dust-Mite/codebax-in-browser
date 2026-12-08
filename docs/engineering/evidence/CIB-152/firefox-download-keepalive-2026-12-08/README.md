# CIB-152: Firefox keep-alive during snapshot download (evidence)

Date 2026-12-08. Evidence only, not an acceptance. A run here does not make Firefox "supported" (tiers doc, section 2, note 2). It closes the B2 line "keep-alive during the snapshot download: NOT_VERIFIED" for the download phase only.

## The gap and the fix

The Worker lease (`workerLifecycle.ts`) keeps the event page alive only while a Worker job holds it, i.e. during indexing. In `entrypoints/background.ts` the snapshot download and extraction (`loadSnapshot`) run before that, and a fetch is not an extension event. Spike E1: the event page unloads about 30 s after the last extension API call. A download or extraction longer than that was not protected. Fix: `src/analyzer/keepAliveHold.ts` holds the same bounded `getPlatformInfo()` ping (at once, then every 10 s) around `load` and `analyze`, Firefox build only (`import.meta.env.FIREFOX`; the Chromium `background.js` has no reference to it, checked in the build output).

## Environment (DESKTOP_REAL)

| Item | Value |
|---|---|
| Browser | Firefox 161.0.1, buildID 20261130185826, macOS, headless, fresh throwaway profile (geckodriver `--profile-root` in a scratch directory) |
| Driver | geckodriver 0.37.1 (ephemeral port) |
| Code under test | the real `keepAliveHold.ts` and `workerLifecycle.ts` of this branch, transpiled unchanged to ES modules (TypeScript 5.9.3 `transpileModule`) into a throwaway extension; ping = `browser.runtime.getPlatformInfo()` as in `background.ts` |
| Resource admission | `memory-admission.py check --weight heavy` returned ADMIT before the run |
| Not touched | ports 9333, 9339, 9340, 3333, 9350; `founder-test/chrome-profile*`. Only the Firefox and geckodriver this run started were stopped |

## What ran (n = 1)

Two throwaway extensions in one session. `hold`: the event page downloads from a local fixture inside `createKeepAliveHold(...).wrap(...)`. `control`: the same download, no keep-alive. The fixture sends 1 byte per second for 65 s. The driver sent no message during the window. Outcome is observed on the fixture server. Script: `downloadKeepAlive.mjs.txt`; raw results: `result.json`, `run.log`.

| Check | Result |
|---|---|
| hold: 65 s download served to its end | PASS |
| hold: the page reported completion in the same event page (same boot id, 65 of 65 bytes, 7 pings, 66.1 s) | PASS |
| control (no keep-alive): download cut before the end | PASS (as expected): connection closed at 59 998 ms with 59 of 65 bytes sent, no completion report |

## NOT_RUN / NOT_VERIFIED

- The product's own `background.js` driving a real index from a github.com page (download, extraction, analyzer Worker and store in one run): NOT_RUN. The unit tests (`workerJobLease.test.ts`, `keepAliveHold.test.ts`) cover the composition with fakes; the `background.ts` two-line wiring (`hold.wrap(loadSnapshot)`, `hold.wrap(analyzer.analyze)`) has no unit test (NOT_VERIFIED in a test; Chromium and Firefox builds and `check-built` pass).
- The control was cut at about 60 s, not 30 s. That the cut is an event-page unload is inferred (the page did not report), not observed directly. Why it was cut at 60 s rather than 30 s is not investigated.
- The throwaway extension's CSP is the production one plus the fixture origin in `connect-src` (production allows only GitHub hosts); the download went to `http://127.0.0.1`, not codeload.github.com over HTTPS.
- A real mid-build unload followed by a real recovery in Firefox: NOT_RUN. Recovery (no visible partial snapshot) is covered by a unit test against the real shard store with fake-indexeddb (PASS there, not a browser result).
- n = 1, one interval (10 s), one 65 s window; ESR 153, Firefox 147, non-headless, real profile: NOT_RUN.
