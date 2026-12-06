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
| Every worker API request in the fixture run was an expected fixture GET | Assertion `every-worker-api-request-was-an-expected-fixture-get` (8 requests, 0 unexpected) | As above | PASS |
| The built `lazy.js` holds exactly one `chrome.runtime.sendMessage`, one `location.assign` and one `location.reload` | PR [#243](https://github.com/Lightning-Dust-Mite/codebax-in-browser/pull/243) body (check-built output at head de58081) and the gate in PR [#247](https://github.com/Lightning-Dust-Mite/codebax-in-browser/pull/247); the lint is a raw-text check | `pnpm --filter @codebax/extension build` | PASS (gate); lint is not proof |
| The chunk gate review found and fixed two real flaws | PR [#247](https://github.com/Lightning-Dust-Mite/codebax-in-browser/pull/247): an earlier review at `40b1d0a` failed; fixes `9827c99` and `4dee2e1`; re-review PASS at `4dee2e1` with the old patterns reproducing the bypass and about 37 s on a hostile input, and the new head 12 ms at 200k and 113 ms at 2M (the review does not state the unit or the input of the 37 s run) | Read the review comment on #247 | PASS (independent review of the exact head) |
| The Python worker runs in the offscreen document and analyses a fixture | Job `chrome-e2e-python` in run [47598502947](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47598502947): 71 assertions, 0 failed | Read the job log | PASS (fixture, hosted); not wired to clicks in the TypeScript-only build |
| Real-compiler index and click path work on live github.com | None | None | NOT_VERIFIED |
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
