# CIB-152: the product's own Firefox background indexing a local fixture repo (evidence)

Date 2026-12-09. Evidence only, not an acceptance, and not a "Firefox supported" claim. Labels: DESKTOP_REAL = a real Firefox on a real desktop.

## What ran

`node tools/firefox-e2e/productRun.mjs ... --drip-ms 65000` (run 1 also `--page-control`), three sequential runs, one fresh throwaway profile each.

- The built Firefox product (`pnpm build:firefox` in `apps/extension`, check-built passed) was copied; ONLY `manifest.json` differs (one added content script, `probe.js`, on `https://github.com/*`, so a message carries the product's own runtime id) plus `probe.js`. `background.js` (sha256 `f24b53511677f276e55d035a74557a613bebc8e15afb5a303fce14dc9f44e76e`) and `analyzerWorker.js` (`c18f3fc42012baa1fda35afb069261d4ca727e4a6d8ae0dedfb3aa845c29623a`) are byte-identical to the build (the harness checks every file's sha256). So the real `keepAliveHold`-wrapped `loadSnapshot` and `analyze` ran, with the real analyzer Worker.
- No live github.com: Firefox prefs map github.com, api.github.com, codeload.github.com to 127.0.0.1 and port 443 to one local HTTPS server (throwaway self-signed certificate, geckodriver `acceptInsecureCerts`). The server answers the product's real API calls (repo id, matching refs, commit) and serves a 309-byte codeload-shaped tar.gz of a two-file TypeScript repo, one chunk per second for 65 s. No analysed-repo code is executed (the fixture is data for the analyzer; the harness runs none of it).
- During the 65 s download the driver sent no message to the extension. After the window one `indexStatus` was sent.

## Environment

Firefox 161.0.1 (buildID 20261130185826), macOS (Darwin 24.6.0), headless, geckodriver 0.37.1, Node 24.20.0. `memory-admission.py check --weight heavy` returned ADMIT. Not touched: ports 9333/9339/9340/3333/9350, any founder profile.

## Results (n = 3)

| Check | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| `index` accepted by the product background (`started`) | PASS | PASS | PASS |
| 65 s snapshot served to its end, not closed early | PASS (65 064 ms) | PASS (65 060 ms) | PASS (65 047 ms) |
| `indexStatus` after the window is `job` (an event-page restart would give `unknown`) | PASS | PASS | PASS |
| job phase `complete`, indexed 2, skipped 0 | PASS | PASS | PASS |

Raw: `result-run1.json` .. `result-run3.json`.

Page-control (run 1, a normal web page, no extension, same server, one chunk per second for 65 s): the fetch completed, 309 of 309 bytes in 64 014 ms. The server's `tarball-control-closed-early` line in run 1 is a harness artifact: the client finished reading the last chunk and closed before the server's next timer called `end()`. It is not a cut.

## Not shown, NOT_RUN or NOT_VERIFIED

- That the event page WOULD have unloaded without the hold in this product run: NOT_RUN. The product has no switch to turn the hold off and a patched background would not be the product. Only the earlier 2026-12-08 stand-in control (cut at about 60 s) speaks to it.
- The unexplained ~60 s cut versus 30 s expected (2026-12-08 control): NOT re-measured as that control and NOT explained. The only new datum: a plain web-page fetch of a 65 s body from this server was not cut. That excludes nothing about the extension control.
- That the event page was not unloaded is inferred from the in-memory job record surviving (`job`, not `unknown`) and the job completing; it is not observed directly.
- A real mid-build unload followed by a real recovery in Firefox: NOT_RUN (no way found to force an unload of the product's page without changing it).
- Real codeload.github.com over its real certificate and a real-size repository: NOT_RUN. Fixture is 309 bytes; the extraction and indexing phases were not long.
- Firefox ESR 153 / 147, non-headless, real profile: NOT_RUN. The probe content script is a harness addition: the shipped product has no content-script sender of `index` yet (`indexClient.ts` is unwired), so a user-gesture end-to-end path is NOT_RUN.
