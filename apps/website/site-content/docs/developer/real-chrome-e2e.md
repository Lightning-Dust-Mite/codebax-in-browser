---
title: Hosted real-Chrome checks
sidebar_position: 4
---

The `chrome-e2e` workflow runs the built extension in a real browser on a GitHub-hosted Linux runner. It is the only
place where the extension is observed running in Chrome. This page says what it proves and what it does not. The full
assertion list is in the canonical note,
[HOSTED-CHROME-E2E.md](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/HOSTED-CHROME-E2E.md).

## How it runs

- Chrome for Testing 158.0.8127.107, pinned by version, URL and sha256 in `tools/chrome-e2e/chrome-for-testing.json`.
- Headed, under Xvfb, with the unpacked build loaded through `--load-extension`.
- Driven over raw Chrome DevTools Protocol (CDP) with Node's built-in WebSocket. No new dependency.
- Runs on a pull request that touches `apps/extension/**`, `tools/chrome-e2e/**`, the lockfile, `package.json` or the
  workflow, and on manual `workflow_dispatch`. It does not run on a push to `main`.

## Two kinds of result

The harness reports assertions and fixture steps. They differ.

| Kind | Effect | Example |
|---|---|---|
| Assertion | A failure fails the run. The run verdict counts them. | `no-prohibited-network-request-on-any-target` |
| Fixture step | Reported PASS or NOT_VERIFIED in `github-fixture-evidence.json`. A NOT_VERIFIED step does not fail the run. | `click-navigates-to-exact-commit-url` |

A green run therefore does not mean every step passed. Read the step list.

This difference has bitten the project twice. The positive row-click check in PR #268 was first written as a step, so a
missing navigation left the run green; the independent review failed it, and it became an assertion that records FAILED
on every early exit. And after the usages panel moved into a closed shadow root (#250), the step `alt-click-opens-usages`
quietly fell from PASS to NOT_VERIFIED in later runs, because the probe could no longer see the panel. #258 reads the
closed panel through the DevTools DOM domain and adds an assertion that the page's own world must not see it. The blog
post "Making a test that cannot pass by accident" tells both stories.

## Fixture, not live

The page that the extension acts on is a fixture. The harness uses CDP `Fetch` interception to answer requests for
`https://github.com/*` itself: it serves a blob page at a fixed fixture commit, and it answers the service worker's
GitHub API lookups for the fixture repository. The resolver rule `MAP * ~NOTFOUND , EXCLUDE 127.0.0.1` makes every
other name fail, so nothing real is contacted. The DOM and the Content-Security-Policy header of the fixture page are a
dated approximation of GitHub, not a capture.

The engineering blog post "Testing a browser extension in real Chrome without touching github.com" walks through this
design.

## What a passing run does prove

Observed in one pinned Chrome, on fixtures:

- The extension loads; the service worker and the offscreen document are created and closed by the production lifecycle.
- The real TypeScript compiler analyses a fixture and the stored shards decode to the expected positions.
- No CSP violation and no prohibited network request on any observed target, other than the harness's own negative
  controls.
- `lazy.js` is not requested before a trusted user intent, then is delivered exactly once.
- A trusted Cmd or Ctrl click on a token navigates to exactly one same-commit URL; a page that claims a different
  commit, or a file at an unindexed commit, never navigates.
- Alt-click shows rows in the closed usages panel (3 rows on the fixture), and a trusted click on a row navigates exactly
  once to the permalink at the displayed commit. A script's click and a wrong-commit hint navigate nowhere. Run
  47647126048 (head `b5305bc`): 51 assertions PASS, 0 failed.

## What it does not prove

- Behaviour on live github.com: its real DOM, CSP and network (NOT_VERIFIED).
- GitHub's own soft navigation (file tree, Back/Forward) on live github.com. Fixture checks for the fail-closed behaviour
  (`soft-nav-fail-closed` and two more, PR #274) are merged; the live case (`live-soft-navigation-fails-closed`) is NOT_VERIFIED.
- The code-row selector fix (PR #272) on live github.com: merged and fixture-checked; the live re-check is NOT_RUN.
- A usages row in the displayed file, which jumps within the page without a document request (NOT_VERIFIED).
- Behaviour on a Mac or on a real device, and performance there. A hosted Linux runner is not evidence for the 30 MiB
  memory budget.
- That the lazy chunk body executed. Parsing is observed; evaluation has no effect visible to the page today
  (`chunk-body-executed`, NOT_VERIFIED).
- The shipped `background.js` indexing flow. The harness composes the production analysis modules inside the service
  worker. The shard lookup that the page triggers is answered by the `background.js` worker target, whose GitHub API
  calls the harness answers.
- Accuracy of definitions and references (Gate B, NOT_RUN).
- Python in the shipped extension. The Python job calls the production analysis step directly; it does not go through
  click or routing.

## Adding more evidence

`tools/chrome-e2e/extras/<name>.mjs` files that export `run(env)` are executed in name order after the Alt-click step of the
fixture phase. An extra that throws, or has no `run`, is recorded as a failed assertion, so each new check can live in
its own small pull request. There is no per-extra timeout yet (a tracked Low), so a hung extra fails the job at its time
limit instead of passing.

## Run it yourself

The harness needs a pinned Chrome and Xvfb, so it is meant for hosted CI. To read a finished run, download its
artifact (7-day retention):

```sh
gh run download <run-id> --repo Lightning-Dust-Mite/codebax-in-browser -D <new empty dir>
```

The artifact holds `report.json`, `github-fixture-evidence.json`, `provenance.json` and `extension-files.sha256`. See
the [evidence index](../evidence/index.md) for the runs that back specific claims.
