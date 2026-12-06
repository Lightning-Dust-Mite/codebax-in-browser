---
title: Claims and evidence
sidebar_position: 2
---

Each row is a claim, the evidence for it, how to repeat the check and its status. The status is for that evidence at
that revision only. All browser results are from one pinned Chrome on a hosted Linux runner against a fixture page; none
is from live github.com.

| Claim | Evidence | How to reproduce | Status |
|---|---|---|---|
| The bootstrap stays within 5 KiB gzip | `content.js` 2151 B gzip in every run listed on the size page; gate `size-gate.ts` | `pnpm --filter @codebax/extension build`, read the `built file` lines. Run [47598502976](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47598502976) | PASS (fixture build, hosted) |
| The lazy chunk stays within 17920 B gzip | 17311 to 17394 B across runs 47597287675 to 47601998438; 526 B headroom at the largest | Same build command; see the [size budgets](./size-budgets.md) | PASS |
| The extension loads in real Chrome and the offscreen document is created and closed by the production lifecycle | Assertions `extension-loaded-in-real-chrome`, `offscreen-document-created-via-chrome-offscreen`, `offscreen-document-closed-after-job` in run [47598502976](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47598502976) (43 assertions, 0 failed, Chrome for Testing 158.0.8127.107) | Download the run's artifact and read `report.json`, or read the job log | PASS (hosted Linux, fixture) |
| The real TypeScript compiler analyses a fixture through production messaging and the shards decode to the expected positions | Assertions `analysis-complete-through-real-messaging`, `definition-positions`, `reference-positions-exact-set` | As above | PASS (fixture) |
| No CSP violation and no prohibited network request on any observed target | Assertions `no-csp-violation-outside-controls`, `no-prohibited-network-request-on-any-target`; 50 network events observed | As above | PASS as a finite observation; not a containment proof |
| `lazy.js` is not requested before a trusted user intent, and is delivered exactly once after it | Assertions `dormancy-no-lazy-js-before-trusted-intent`, `lazy-js-delivered-exactly-once-after-trusted-intent`, `lazy-js-runs-in-the-bootstrap-isolated-world` | As above | PASS (fixture) |
| A trusted Cmd or Ctrl click on a token navigates to exactly one same-commit URL | Step `click-navigates-to-exact-commit-url` in `github-fixture-evidence.json`: one document request to `/fixture-owner/fixture-repo/blob/<fixture sha>/src/util.ts`; assertion `click-never-navigates-to-wrong-commit` | Read the artifact's `github-fixture-evidence.json` | PASS (fixture only) |
| A page whose embedded data names another commit never navigates | Assertion `wrong-sha-hint-never-navigates` (0 navigations, 0 new worker API requests); step `wrong-sha-hint-refuses-with-the-stale-chip` | As above | PASS (fixture only) |
| A file at an unindexed commit never navigates and says it is not indexed | Assertion `other-commit-snapshot-never-navigates`; step `other-commit-snapshot-says-not-indexed` | As above | PASS (fixture only) |
| Alt-click opens the usages panel | Step `alt-click-opens-usages`: the panel is present in the page DOM | As above | PASS (fixture only) |
| Alt-click shows usages rows for the displayed commit | Assertion `usages-panel-shows-rows-for-displayed-commit`: the closed panel is in state `usages` or `partial` with at least one row button (3 rows). Before PR #267 no producer stored reference shards and hosted runs showed state `unknown` with no rows | Run [47647126048](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47647126048), head `b5305bc`: 51 assertions, 0 failed | PASS (fixture only, TypeScript only) |
| A row click navigates exactly once, to the permalink at the displayed commit | Assertion `row-click-navigates-exactly-once-to-displayed-commit`; also `row-click-never-navigates-to-wrong-commit`, and a wrong-commit hint gives the stale chip with no navigation | As above | PASS (fixture only) |
| The usages panel is closed to the page's own scripts | Assertion `usages-panel-closed-to-the-page-world`; the panel itself is read through the DevTools DOM domain | As above; PR [#258](https://github.com/Lightning-Dust-Mite/codebax-in-browser/pull/258) | PASS (fixture only) |
| The row-click test cannot pass by accident | PR [#268](https://github.com/Lightning-Dust-Mite/codebax-in-browser/pull/268): the first head made the positive row click a step, so a missing navigation left the run green. The independent review failed it. The fixed head makes it an assertion, records every early exit as FAILED, and passed | Read the review on #268 | PASS (independent review of the exact head, after an earlier FAIL) |
| The closed-panel probe cannot be spoofed by the page | PR [#258](https://github.com/Lightning-Dust-Mite/codebax-in-browser/pull/258): review found a spoofable probe (Medium), fixed, 7 decoy tests, page-world check fails if the panel is open or absent | Read the review on #258 | PASS (independent review) |
| `alt-click-opens-usages` was silently lost after hardening | After #250 closed the panel's shadow root, the step fell from PASS (run 47598502976) to NOT_VERIFIED in runs 47600192050, 47601998438 and 47602953458 until #258 restored it (run 47604884168). A NOT_VERIFIED step does not fail a run | Compare the step in those runs' `github-fixture-evidence.json` (artifacts expire; see PR #258) | PASS now; the lesson is on the blog |
| Every worker API request in the fixture run was an expected fixture GET | Assertion `every-worker-api-request-was-an-expected-fixture-get` (8 requests, 0 unexpected) | As above | PASS |
| The built `lazy.js` holds exactly one `chrome.runtime.sendMessage`, one `location.assign` and one `location.reload` | PR [#243](https://github.com/Lightning-Dust-Mite/codebax-in-browser/pull/243) body (check-built output at head de58081) and the gate in PR [#247](https://github.com/Lightning-Dust-Mite/codebax-in-browser/pull/247); the lint is a raw-text check | `pnpm --filter @codebax/extension build` | PASS (gate); lint is not proof |
| The chunk gate review found and fixed two real flaws | PR [#247](https://github.com/Lightning-Dust-Mite/codebax-in-browser/pull/247): an earlier review at `40b1d0a` failed; fixes `9827c99` and `4dee2e1`; re-review PASS at `4dee2e1` with the old patterns reproducing the bypass and about 37 s on a hostile input, and the new head 12 ms at 200k and 113 ms at 2M (the review does not state the unit or the input of the 37 s run) | Read the review comment on #247 | PASS (independent review of the exact head) |
| The Python worker runs in the offscreen document and analyses a fixture | Job `chrome-e2e-python` in run [47598502947](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47598502947): 71 assertions, 0 failed | Read the job log | PASS (fixture, hosted); not wired to clicks in the TypeScript-only build |
| Real-compiler index and click path work on live github.com | None | None | NOT_VERIFIED |
| A usages row in the displayed file jumps within the page | Step `row-click-in-the-displayed-file-jumps-within-the-page` | Run 47647126048 | NOT_VERIFIED |
| After an in-app navigation Codebax fails closed (nothing sent, no navigation, stale chip with Refresh, no automatic reload) | Assertions `soft-nav-fail-closed`, `soft-nav-refresh-reloads-current-url-once`, `soft-nav-open-file-directly-works`; PRs [#273](https://github.com/Lightning-Dust-Mite/codebax-in-browser/pull/273) and [#274](https://github.com/Lightning-Dust-Mite/codebax-in-browser/pull/274), merged | Run [47660337999](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47660337999), head `ab0b0b0` of the #274 branch (`history.pushState` on a test page) | PASS (fixture) |
| The same on GitHub's own client navigation | None | None | NOT_VERIFIED |
| The code-row selector fix works on live github.com | PR [#272](https://github.com/Lightning-Dust-Mite/codebax-in-browser/pull/272), merged; fixture only | None | NOT_RUN |
| Definitions and references are accurate | None reported (Gate B) | None | NOT_RUN |
| The extension fits the 30 MiB idle memory budget | Hosted heap figures are informational | None | NOT_VERIFIED |

## About the real-Chrome runs

- The run verdict counts assertions. Fixture steps are reported separately, and a NOT_VERIFIED step does not fail the run.
- The harness answers requests for the fixture page and for GitHub API lookups itself, so nothing real is contacted.
- Run pages are linked instead of artifacts, because artifacts expire after 7 days.

## How the tooling is used

To repeat a hosted check, follow "Hosted real-Chrome checks" and "Quality gates" in the Developer documentation section.
Items without evidence are on the [Not verified](./not-verified.md) page.

## Discovery-phase measurements

Early measurements that shaped ADR-0002 were taken locally in headless Chrome on one fast machine, with small samples. They
are design inputs, not acceptance evidence for the product build.

| Measurement | Value | Limit |
|---|---|---|
| Service worker restart after an idle window | Restarted after 45 s idle (start counter 1 to 2) | The termination instant was not measured |
| Cold service worker wake on the click path | About 147 ms round trip, n=2 | Warm round trips were 3.7 to 24.8 ms; local page, headless |
| Resident analyzers | +43 to +189 MB process-tree RSS, depending on where the analyzer ran | Coarse whole-tree RSS, headless |
| Persisted occurrence index (definitions only) | 10.8 B per line of code on one 25k-line repository | Completeness unverified; JS heap 1.7 MB is not private memory |

Source: ADR-0002, "Measured constraints", which cites `RESULTS.md`. None of these is a hosted CI result.
