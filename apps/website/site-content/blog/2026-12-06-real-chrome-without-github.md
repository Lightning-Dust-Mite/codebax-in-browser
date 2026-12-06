---
title: Testing a browser extension in real Chrome without touching github.com
slug: real-chrome-without-github
---

Unit tests with a fake DOM cannot tell you whether an extension loads, whether its service worker wakes, or whether a
content script ever fetches the code it is supposed to fetch later. A real browser can. But the extension acts on
github.com, and a test that depends on the live site measures GitHub's mood as much as the product. This post describes
how the project runs the built extension in real Chrome with no real GitHub traffic, and what that does and does not
prove.

<!-- truncate -->

## The setup

A GitHub Actions job (`chrome-e2e`) downloads Chrome for Testing 158.0.8127.107, checks its sha256 against a pinned
value, and runs it headed under Xvfb with the built extension loaded unpacked. A small harness drives it over the
Chrome DevTools Protocol (CDP) using Node's built-in WebSocket, so no dependency was added.

The browser is isolated by a resolver rule, `MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`: every name fails to resolve except
the local fixture server. If the extension tried to reach anything else, the attempt fails and the run records it.

## A fixture page that GitHub never served

The harness enables CDP `Fetch` interception for `https://github.com/*` only and answers the request itself, with a blob
page at a fixed fixture commit. The page has the DOM shape the extension reads (code lines, the cursor textarea, the
embedded-data script that names the commit) and a GitHub-like Content-Security-Policy header. That DOM and header are a
dated approximation, not a capture. Any other github.com request gets a recorded 404, and an unanswered one fails the
run.

## A fake API for the service worker

Clicking a token makes the extension's service worker resolve the commit through the GitHub API. The harness attaches to
the service worker's target and answers exactly the GET requests that resolution needs: the repository id, empty branch
and tag matches, and the commit object for two commits. Everything else (another method, host, path or id) is refused
and logged as unexpected.

The index the worker finds is not forged. An earlier phase of the same run analyses the fixture with the real TypeScript
compiler and stores real shards in the extension's IndexedDB. The fixture API only supplies the answers GitHub would
give.

## What the run showed

Run [47598502976](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47598502976): 43 assertions,
0 failed. In `github-fixture-evidence.json`:

| Name | Kind | Result |
|---|---|---|
| `dormancy-no-lazy-js-before-trusted-intent` | assertion | PASS: zero `lazy.js` requests before a trusted intent |
| `click-navigates-to-exact-commit-url` | step | PASS: one document request, to the fixture permalink |
| `wrong-sha-hint-never-navigates` | assertion | PASS: 0 navigations, 0 new worker API requests |
| `other-commit-snapshot-never-navigates` | assertion | PASS: 0 navigations |
| `every-worker-api-request-was-an-expected-fixture-get` | assertion | PASS: 8 requests, 0 unexpected |
| `chunk-body-executed` | step | NOT_VERIFIED |
| `soft-navigation-rearms-intent` | step | NOT_VERIFIED (as of run 47598502976; since superseded by the #274 fixture checks, run 47660337999) |
| `live-github-dom-and-csp` | step | NOT_VERIFIED |

The two negative controls matter as much as the positive one. Swapping the commit in the page's embedded data must end
in a stale chip and no navigation; a file at a commit with no snapshot must end in "not indexed". An independent review
checked that these controls are real and that the fake API is enabled only on the service-worker session.

## Since this run

The harness has grown. The usages panel now lives in a closed shadow root, so the harness reads it through the DevTools
DOM domain and also asserts that the page's own world cannot see it. A later run, 47647126048, has 51 assertions and
checks the rows and a row click. An extension point (`tools/chrome-e2e/extras/`) lets each further check be its own small
file; a check that throws is recorded as a failed assertion. The next post covers why some of these checks were first
written so that they could not fail.

## Assertions and steps are not the same

An assertion fails the run. A fixture step is reported PASS or NOT_VERIFIED, and a NOT_VERIFIED step does not fail the
run. So a green run does not mean every step passed. The review of the click path recorded this as a tracked low
finding. Read `github-fixture-evidence.json`, not only the verdict.

## What it cannot prove

- Live github.com: its real DOM, CSP, network behaviour and soft navigation. The fixture is a single document.
- Mac or device behaviour. A hosted Linux runner is not evidence for them, nor for the 30 MiB memory budget.
- That the lazy chunk body ran. The harness sees it parsed; evaluation has no visible effect on the page yet.
- The shipped `background.js` indexing flow. The harness composes the production analysis modules inside the service
  worker. The page's shard request is answered by the `background.js` worker target, but the snapshot was written by
  that harness composition.
- A containment claim. "No prohibited request" is a finite negative from one Chrome version in one run.

The reviewers also tracked smaller flaws in the harness itself: a misleading detail string in one step, and a service
worker session that is resolved once, which could cause a flaky failure, not a false pass, if the worker restarted.

## Reproducing it

The harness needs the pinned Chrome and Xvfb, so it is meant for hosted CI. Pull request runs upload an artifact for
seven days with `report.json`, `github-fixture-evidence.json` and the packaged zip. The Developer documentation section
explains how to download and read it.

Status: a draft for founder review. Authorship and disclosure rules for the blog are an open question (ADR-0015, section
12); this post was drafted with AI assistance and has no named author.
