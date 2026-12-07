# Shard request round trip in a real browser: record for CIB-77

Status: round trip on a fixture page in a hosted real Chrome: **PASS**. Live github.com: **NOT_RUN**. Real device or Mac: **NOT_RUN**. Written 2026-12-08; this record ran no browser itself. It re-reads a hosted CI artifact and a CI log, both named below.

## 1. Evidence used

| Field | Value |
|---|---|
| Workflow and run | `chrome-e2e`, run `47851149092`, attempt 1, event `pull_request`, conclusion `success` (job `real-chrome`) |
| Head of that run | `a7884ab4a250e13fec705486638b89a57696e00a` (branch `mvp1/CIB-154/test/yielding_deflake2`), base `07443ff1813ce34aa7b1cae4a1965ee2dbc96f24` |
| Extension tree built | `apps/extension` git tree `aecf700abed0e8ca11589b5c8eae5fa2dfb88898` |
| Extension tree at the `mvp-1.0` tip `3e1a859c680f75726514b127e56948f71f78a0b3` | `git rev-parse 3e1a859:apps/extension` = `aecf700abed0e8ca11589b5c8eae5fa2dfb88898`, **identical**: the extension that ran is byte for byte the tip's `apps/extension` tree. The harness under `tools/chrome-e2e` may differ between the run and the tip; that was not compared. |
| Browser | Chrome for Testing 158.0.8127.107, headed under Xvfb, on `ubuntu24-20261129.29.1` (`Linux 7.0.0-1020-azure x86_64`) |
| Extension zip sha256 | `fe93aa20b61cb92acb6ef243c10bdccd41fe827877dcc5c543d45349379776b0` |
| Excerpt kept in the repository | `docs/engineering/evidence/CIB-77/round-trip-run-47851149092.excerpt.json` (the artifact expires after 7 days) |

## 2. What each result proves

The page is a fixture served at a github.com URL by the harness; the service worker's GitHub API call is answered by the fixture or blocked at the resolver (nothing leaves the machine). Harness design and limits: `docs/engineering/HOSTED-CHROME-E2E.md`.

| Leg of the round trip | Assertion or step (id in the excerpt) | Result | Notes |
|---|---|---|---|
| Chunk delivered only after a trusted intent, once, in the bootstrap's isolated world | `dormancy-no-lazy-js-before-trusted-intent`, `lazy-js-delivered-exactly-once-after-trusted-intent`, `lazy-js-runs-in-the-bootstrap-isolated-world` | PASS | precondition for any chunk send |
| Page, then chunk, then service worker (the send leaves the chunk and arrives) | `shard-request-reaches-service-worker` | PASS | detail: the worker looked up `https://api.github.com/repos/fixture-owner/fixture-repo` (blocked by the resolver rule, as designed). This proves the request arrived and the worker acted; it does not show the reply content |
| Reply back through the chunk to the user (an `incomplete` answer for a partial index) | `partial-index-click-says-incomplete` | PASS | a trusted definition click on the partial fixture commit shows "Not found in this version's partial index."; no navigation, no unexpected request, no download. This is the chunk's own send and reply handling |
| Reply shape at the worker | `partial-index-worker-reply-is-incomplete` | PASS | raw reply `{"ok":true,"status":"incomplete","sha":"fedcba09...","path":"src/main.ts"}` echoing the commit and file. **The send here is issued by the harness from the isolated world, not by `lazy.js`**: it proves the worker's reply, not the chunk's send |
| Reply that leads to a hit, then the exact-commit navigation | `click-navigates-to-exact-commit-url` | PASS | one document request to `https://github.com/fixture-owner/fixture-repo/blob/1234567890abcdef1234567890abcdef12345678/src/util.ts`. Reported here as the step the run names; whether it came from an `indexed` or a `partial` reply is not in the excerpt |
| Golden scenario with the Tier A switch on | `GJ-TS-RESULT-001` (layer g1) | PASS | label "Partial index: definition at src/util.ts, line 1." with buttons exactly Open and Dismiss; golden report exit code 0. Experimental (Tier A is a developer-preview switch) |

Round trip of a shard request through the chunk on a fixture page: **PASS** at the extension tree above. Not covered: the same on live github.com (G2 is a manual, on-demand layer per `docs/engineering/GOLDEN-JOURNEYS.md`; **NOT_RUN** for this ticket), Firefox, Safari, a phone or Mac, and timing or memory claims (hosted Linux is not evidence for those).

## 3. Size and the built gate

| Field | Value |
|---|---|
| Source | CI run `47859668866` (`ci.yml`, job `checks`, conclusion success), head `6f1f6f664356e542a8bc99da3df5cd50ea348ff3` |
| Log lines | `built file: lazy.js = 53040 B raw, 18530 B gzip`; `built gate: ok (bootstrap 2130 B gzip, lazy chunk 18530 B gzip)` |
| Budget | `LAZY_CHUNK_BUDGET_GZ_BYTES = 20480` (`apps/extension/src/gates/size-gate.ts`), founder decision 2026-12-07, ADR-0009 notes |
| Review trigger | 19968 B gzip (ADR-0009): 18530 B is below it |
| Tree check | `git rev-parse 6f1f6f66:apps/extension` equals the tip's `aecf700abed0e8ca11589b5c8eae5fa2dfb88898`, so the same extension source produced the 18530 B figure |

PASS for "lazy chunk stays within budget" as of that CI run. The built gate passing means the minified `lazy.js` of that build satisfied the allowed call shapes (`ADR-0009` listed the minified forms as NOT_VERIFIED on a hosted build; the passing built gate settles that for this build). Any later change to `apps/extension` needs its own run.

## 4. NOT_VERIFIED and NOT_RUN, listed

- NOT_RUN: a round trip on live github.com (G2) for this ticket; Firefox, Safari, Mac, real device.
- NOT_VERIFIED: a `chrome-e2e` run at the exact commit `3e1a859` (the workflow runs on pull requests that touch `apps/extension`; the tree equality in section 1 is the link, not a run at that commit).
- NOT_VERIFIED: that `click-navigates-to-exact-commit-url` ran on a chunk-sent `indexed` reply rather than a partial one (not stated in the excerpt).
- NOT_RUN: forged-message tests against the real service-worker handler (see `docs/discovery/security-review-CIB-77-runtime-messaging.md`, section 6).
