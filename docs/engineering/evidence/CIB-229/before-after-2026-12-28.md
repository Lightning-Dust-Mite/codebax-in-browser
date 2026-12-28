# CIB-229: installed-browser proof that RefWing works without Cloud and stays lightweight (before/after)

Status: REAL, hosted `real-chrome` on push runs of `mvp-1.1`; one comparison, not a new harness. Release GO is not implied.

| | Before (last code commit before the CIB-226 PRs; #977, docs only, sits between) | After (CIB-226 + CIB-227 merged) |
|---|---|---|
| Commit | `a9f79735` (run 52221263132) | `4ac626dd` (run 52238599887) |
| Verdict / failed assertions | PASS / 0 | PASS / 0 |
| Assertion rows | 88, all PASS | 99, all PASS (the same 88 plus 11 options rows) |
| Extension zip (`codebax-extension-chrome-mv3.zip`) | 1,423,522 B | 1,425,732 B (+2,210 B, +0.16%) |
| Idle cost rows (`idle-cost-chunk-was-loaded`, `idle-tab-no-network-and-little-script`) | PASS | PASS |

What the 11 added rows prove in installed Chrome (extension loaded, no Cloud code or endpoint in the build): the Options page lists each stored repository with its latest indexed commit, language and days; opening it makes zero non-local requests, creates no offscreen document and changes nothing in the store; clear-all asks in the page with no browser dialog; clearing one repository keeps the other; the state survives a graceful Chrome restart on the same profile; and the page's read of the worker answers (`State: unknown` on a fresh profile), which shows the worker's sender check accepts the real options page.

How this was read: both artifacts were downloaded with `gh run download` and the `assertions` of `report.json` compared by id; the zip sizes are from the same artifacts. The bundle-size budgets (options chunk 6,868 B gzip of 16 KiB, bootstrap 2,130 B gzip of 5,120 B) come from the build gates of PR #981.

Not covered (NOT_VERIFIED): Firefox; a running index job with a Cancel click in a real browser; the CIB-42 real 100-navigation and cancel-timing evidence (needs its own grant); any Cloud-enabled build (none exists in OSS).
