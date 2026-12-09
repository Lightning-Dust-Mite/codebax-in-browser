# CIB-78 (D4 stale chip and Refresh) and CIB-79 (D5 soft-navigation commit change): live github.com evidence

Label: **DESKTOP_REAL**, Chrome for Testing 143.0.7499.4 (mac x64, headed), **live github.com**, signed-out and **anonymous (no token)**, the built extension unpatched (shipped tree, no Tier A switch), a throw-away profile deleted after each run, one subject repository (`sindresorhus/ky`, file `source/errors/HTTPError.ts`, permalinks at `3541888878c4d303a8bc2ad61815f4e048f55a5d` = A and `c426f19597777ba0c060250ba55f166422e8832b` = B). No accuracy claim is made. n = 1 run per scenario (run-1-final), plus one earlier run (run-2-race-attempt); this says nothing about flakiness.

Runner: `tools/chrome-e2e/liveSoftNav.mjs` (CDP client and card reader reused from `tools/chrome-e2e`; same Chrome for Testing as the CIB-27 live G2 run). Command: `node tools/chrome-e2e/liveSoftNav.mjs --chrome <chrome-for-testing> --ext apps/extension/.output/chrome-mv3 --out <dir> --port <9500-9599> --max-calls 1` (run-2 used the same script before the `--race` flag gated its Part 2, and `--max-calls 5`). Base `origin/mvp-1.1` @ `0edcb1dbeac253144a991462313ef88b3f2c84a8`; the script was reformatted by the linter and two unused variables removed after the runs (no logic change).

## API budget (anonymous 60 per hour; cap 20 for the whole task)

Observed from `api.github.com/rate_limit` (free): 60 before any work, 42 after the last run, so **18 core calls in total** (2 for choosing a second SHA with a plain anonymous `curl`, 4 + 4 in two exploratory runs during script development whose reports are not committed, 4 in run-2 Part 2, 1 at the end of run-1 attributable to the Refresh reload page or to rate-limit reads; run-1 itself made 0 extension API calls before Refresh). No 403 or 429 was seen on any channel (page documents and the extension's own service-worker requests were watched). Nothing was run after the cap was reached.

## Results (run-1-final, `run-1-final/report.json`, screenshots under `run-1-final/screens`)

| Check | Status | Observed |
|---|---|---|
| D5: soft navigation A to B (history API plus popstate, driven in the page like GitHub's router) | observed | 0 Document requests; page content, URL and the embedded commit hint all moved to B; marker intact (no reload) |
| D5: Cmd-click on the token after that soft navigation | PASS (fail closed, no wrong-commit navigation) | card "Go to definition is unavailable.", 0 service-worker API requests, 0 Document requests, URL unchanged |
| D5: lookups re-bind to the new commit B after a soft navigation | **NOT_VERIFIED / not observed** | the lookup did not re-bind in this run; it was refused (above). Whether a trusted GitHub-UI-driven soft navigation (branch or tag switcher) behaves differently was NOT_RUN: no budget left |
| D5: same-URL commit change detected | NOT_RUN | needs GitHub to change the displayed commit under one URL; not reproducible without a moving branch tip |
| D4: stale chip with Refresh when the page content is not the commit the URL names | PASS, **synthetic trigger** | URL replaced by `history.replaceState` to B while the content and embedded hint stay A; Alt-click showed "This page may be out of date" with a Refresh button; 0 API calls |
| D4: no automatic reload, position kept while the chip is shown | PASS | marker intact for 6 s after the chip; scrollY 300 before and after; no Document request |
| D4: Refresh works and never navigates to a wrong commit | PASS | trusted click on Refresh; exactly one Document request, to the B permalink; URL and the embedded hint then both equal B. Scroll position after the explicit reload was 0 (an explicit reload, not covered by the "no loss of position" criterion) |
| D4: stale chip from a real late reply (a lookup for A answering after the page moved to B) | **NOT_VERIFIED** | run-2-race-attempt: the lookup for A was in flight (4 API calls, all 200) when the page soft-navigated to B; no chip and no card appeared, i.e. the pending lookup was dropped silently on the route change (`boot.ts` destroys the controller on a route change). Nothing was shown for A on B, and no navigation happened. The chip path for a late reply was therefore not reached live |
| D4: a branch that moved on GitHub | NOT_RUN | the tip cannot be moved on a third-party repository |
| D4: forged hint | NOT_RUN | covered at unit and fixture level only; no live forging was done |
| Wrong-commit navigation observed anywhere | **none** | in every step the only Document requests were the ones listed above; the URL was never changed by the extension |

## Limitations and findings

- The mismatch trigger of the stale chip is synthetic (the page was made inconsistent by the harness). The soft navigation is driven through the page's history API, not by clicking GitHub's own switcher.
- Finding for the owner: after a soft navigation to a different commit the extension refuses ("unavailable", 0 requests) and does not answer for the new commit; ADR-0013 A6 describes refusal at request time, so this may be by design, but it is not the "re-bind" the verification brief asked about and is left NOT_VERIFIED rather than reported as PASS.
- Chrome for Testing 143 was used (the CI pin is linux-only and not installed here); branded Chrome 158 was not used because it does not load unpacked extensions from the command line.
- Two earlier exploratory runs (script development) are not committed; their findings are the same as run-1 and run-2.
