# V2 single-session product-path runner (CIB-20)

Date: 2026-12-09. Status labels: NOT_RUN for the 100-navigation run (not executed here, by instruction); PASS only where a command is named.

Founder ruling 2026-12-09: the 100-navigation memory-growth verification is run on the actual product path and as one uninterrupted browser session. Browser-restarted chunks are not equivalent. This runner is that session. The growth parameters are PROPOSED, not ratified: every result says `PASS/FAIL under the proposed parameters; parametersRatified: false`.

## What it runs

One launch of Chrome for Testing with the built extension (`apps/extension/.output/chrome-mv3`, `--load-extension`), no restart. A local TLS fixture server answers as `https://github.com`, `https://api.github.com` and `https://codeload.github.com` (`--host-resolver-rules` maps those three names to it and every other name fails; `--ignore-certificate-errors` for the self-signed certificate). The repository content comes from the chrome-e2e fixture pieces (`fixture.mjs`, `ghLib.buildBlobPage`, `fixtureApiAnswer`, `tarball.tarGz`). Nothing leaves the machine and no analysed-repository code runs.

Per navigation `i` (100 by default), each a commit nobody has seen and a file set no other navigation has:

1. `pre` sample of the browser process tree (the per-navigation baseline, taken after the previous navigation's +30 s sample).
2. The page tab loads the blob page of commit `i`; the content script runs in its isolated world.
3. From that world, `chrome.runtime.sendMessage({kind:"index", href, observed})`: the product's own message path into the service worker (sender checks, commit resolution, call budget, job registry, download, extraction, the real analyzer in the offscreen document). The job is followed with `indexStatus` every 500 ms (as the card does) to its terminal status.
4. Samples at +0, +10, +20, +30 s after the terminal status (`post_+Ns`), then the next navigation.

The offscreen document's creation and destruction are observed with browser-level target discovery (`Target.setDiscoverTargets`): no debugger session is attached to the service worker or the offscreen document, so no product hook was needed. Only the page target is attached.

Sampling is `tools/bench` `takeSample` (macOS `ps` + `footprint`, the same code as `run-v2`), called through `node tools/bench/dist/sample-once.js` so that no tool imports another tool's internals (`tools/quality-gates/tool-boundaries.mjs`). Likewise the runner writes the measurement and spawns `dist/analyze-session.js` for the growth analysis.

## Files

- `tools/chrome-e2e/productPathLib.mjs`: pure core (fixture answers, offscreen lifecycle tracker, session loop with injected driver, sampler and clock, runtime estimate).
- `tools/chrome-e2e/productPathRun.mjs`: the real driver (CDP, TLS fixture server, browser launch, provenance, cleanup of its own process tree only).
- `tools/chrome-e2e/productPath.test.mjs`: `node --test`, fake driver, sampler and clock.
- `tools/bench/src/session-growth.ts`, `analyze-session.ts`, `sample-once.ts`, `real-runner.ts`: measurement schema validation, growth analysis, the shared real runner.
- `tools/campaign/workloads.json`: entry `v2-product-path-session`.

Run: `pnpm --filter @codebax/bench build`, `pnpm --filter @codebax/extension build`, then
`CHROME_BIN=<Chrome for Testing> node tools/chrome-e2e/productPathRun.mjs --out <session.json> [--navigations N] [--headed] [--max-minutes M]`.
`--plan` prints the runtime estimate and window advice without a browser. Output: `<session.json>` and `<session.json minus .json>.growth.json`. The file is rewritten after every navigation (outcome `aborted` until the session ends), so an interruption keeps the data.

## Growth analysis (proposed parameters)

`analyzeSessionGrowth` imports `GROWTH` and `GROWTH_LABEL` from `chunked.ts` (PR #397, merged), so the proposed thresholds live in one place (net bound 10 MB between the mean of the last and first 10 navigations; a strictly increasing run of 10 navigations is monotonic growth), and mirrors the field names of its `GrowthReport`. #397's `analyzeGrowth` itself is not reused: it requires mode `keepalive`, reads the probe's `post_+45s` and counts runs per restart chunk, whereas this session has no chunks, a product extension and a per-navigation baseline.

Series: `tree@pre` (whole browser tree at the per-navigation baseline), `ext@pre`, `ext@post_+0s`, `ext@post_+30s`. A missing point (extension process absent, or a live process that could not be measured) is a null, never zero; any null makes that series NOT_VERIFIED. The combined verdict is judged on `tree@pre` and `ext@post_+0s`: FAIL if either fails, PASS only if both pass, otherwise NOT_VERIFIED. A session that did not complete is NOT_VERIFIED. Release is summarised (observed, within 30 s, late, not released), never turned into a verdict here.

## What the 3-navigation smoke showed (one host, headless Chrome for Testing 143, macOS x64; NOT a V2 result)

- Product path works unchanged: each navigation reaches `complete`, 4 API calls and one tarball each, the fixture ledger has no unknown request.
- The offscreen document lives about 0.5 s and is destroyed about 0.4 s before the 500 ms status poll sees the terminal status. `releaseMs` (destroyed minus observed terminal) is therefore negative; it is recorded unclamped together with `lifetimeMs`.
- The extension processes are gone by +30 s (present at +20 s). The `ext@pre` baseline has no points, which is a reclamation observation, hence the choice of `tree@pre` and `ext@post_+0s` as judged series.
- The service worker was already stopped before navigations 2 and 3 (idle stop; no debugger is attached to it). The product's per-worker call budget (24 per minute, 55 per hour, in memory per worker lifetime) therefore does not bind at 4 calls per navigation. If a worker stayed alive, 100 navigations x 4 calls would exceed 55; the runner stops the worker (`ServiceWorker.stopWorker`) once about 36 calls were spent, and records it as a perturbation. That recycle path is unit-tested with a fake driver but has NOT been run against Chrome (NOT_RUN).
- Each navigation takes about 35 s with the 30 s offset (106 s for three).

## Runtime and lane window

Extrapolated, not measured at 100 (NOT_VERIFIED): 5 s + 100 x 35.5 s, about 60 minutes. That does not fit the lane's default 30 minute window and the session must not be chunked, so the registry entry asks for one slice with `window_min` 85 and `grace_min` 15 (slice limit 100 minutes; the runner's own `--max-minutes 85` ends the session cleanly as `aborted` if it overruns). One heavy lane at a time; `memory-admission.py check --weight heavy` before the slice. If a window of that size cannot be granted, the options are a longer window or a smaller N under a different, non-equivalent label; chunking is not offered.

## Limits and open items

- Detection limits (properties of the proposed, unratified parameters): minimum detectable net growth is 10 MB over 100 navigations; slow drift under about 0.1 MB per navigation is invisible; the first 10 points include the startup transient, which biases net growth downward; `ext@pre` is empty, so leaks of the live extension process or confined to processes torn down before the next baseline are NOT visible. The verdict is whole-browser-tree growth plus `ext@post_+0s` only.
- Egress: `--no-proxy-server` is required because `--host-resolver-rules` applies only to direct connections (a system or PAC proxy would otherwise receive CONNECT github.com:443 and, with `--ignore-certificate-errors`, any certificate is accepted). The launch args are pinned by a unit test. Requests that never reach the fixture cannot be observed at the server; the measurement records `egress.unknownRequestsAtFixture`. `tools/chrome-e2e/run.mjs` has the same gap (resolver map, no proxy flag); not changed here, see the PR.

- The lazy UI card (hover, gesture, "Index this version" and "Start indexing" buttons) is not clicked; the message path under it is. The card flow stays covered by the golden and ghPhase e2e.
- Fixture TLS and the host-resolver map are perturbations of the browser, recorded in every measurement. The live github.com site, branded Chrome and other platforms are not covered.
- Headed mode exists (`--headed`) but was not run.
- The product's call budget and the worker's idle stop shape the pacing: a different Chrome that keeps the worker alive makes the budget bind (see above).
- Per-process attribution relies on `+ext` classification of `--extension-process` renderers, as `run-v2` does.
