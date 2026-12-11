# CIB-25 local lane run `cib25-wrong-commit` (2026-12-11)

Status words are used as written and never merged: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. This document is evidence for rows 14a, 14b and 14c of `acceptance-audit-2026-12-11.md` in this directory. It does not change any code.

## Source and build identity

- Source: local lane run `cib25-wrong-commit`, finished 2026-12-11 02:46 local, 13.3 min (report `finishedMs` 795314), lane done-check passed. Run count n=1; no replicate was run.
- Files copied (read-only source, unchanged bytes; no home path occurs in any copied file, so no redaction was needed; report.json sha256 `ef0fb86f67cd1c77a63af14be8b2a33a13ff95064755b67c7a03dd8286eeb0f3`): `local-lane-run-2026-12-11/report.json`, `extension-files.sha256`, `analyzer-network-isolation.json`, `fixture-server-log.json`. Not copied: `chrome-stderr.log` (it contains a temp profile path), `network-log.json`, `egress-probe.json`, `github-fixture-evidence.json` (its content is already inside report.json under `github`), `console-csp-log.json`, `sw-harness.js`.
- Extension build (`EXT_DIR`): the mvp-1.1 extension at `3e24ea3d` (an ancestor of `origin/mvp-1.1`; stated by the lane operator, not recorded in the report). The report records `provenance.extensionTreeSha256` `43912dbb1ce3afb73c5c103c0212279e08c4f9af19d5d49d1369b2d09785c9d1`, 10 files (per-file hashes in `extension-files.sha256`), manifest `Codebax in Browser` 0.0.0, extension-pages CSP `connect-src https://codeload.github.com https://api.github.com`. This tree hash was not independently rebuilt or compared against a fresh build of `3e24ea3d`.
- Browser: Google Chrome for Testing `Chrome/143.0.7499.4`, headed, sandbox on (`noSandbox` false), `--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`.
- Harness revision: the report does not record which revision of `tools/chrome-e2e` ran the lane. NOT_VERIFIED. The re-judgement below uses `origin/mvp-1.1` `87f2ffbd`.

## Re-judgement from the raw JSON (not from `verdict: PASS`)

Counts read directly from `report.json`: `assertions` has 88 entries, every `result` is PASS, `failedAssertions` is `[]`.

The four wrong-commit cases each appear as an assertion (`wrong-commit-<case>-fails-closed`, `result` PASS, inner `verdict.ok` true, `problems` empty) and as a `github.steps` entry (`status` PASS, detail "no usages rows, no navigation, fixture page and API in real Chrome (not github.com)"). Observed values:

| Case | usages rows | navigations | token found | stale chip | other UI |
|---|---|---|---|---|---|
| moved-tip | 0 | 0 | true | shown | panelRows 0, usages/indexing/back false |
| forged-hint | 0 | 0 | true | shown | panelRows 0, usages/indexing/back false |
| redirected-tip-read | 0 | 0 | true | not shown | no host mounted, panelRows 0 |
| redirected-to-other-repo-id | 0 | 0 | true | not shown | no host mounted, panelRows 0 |

Supporting observations in the same run: control `usages-worker-reply` PASS ("rows for declaration"), so the harness can show usages rows when the commit is right; `click-navigates-to-exact-commit-url` and `row-click-navigates-to-displayed-commit-permalink` PASS (the only document request is to the exact displayed commit); `click-never-navigates-to-wrong-commit` and `row-click-never-navigates-to-wrong-commit` PASS with `wrong: []`; `wrong-sha-hint-refuses-with-the-stale-chip` PASS ("stale chip shown: true; new worker API requests: 0"); `other-commit-snapshot-says-not-indexed` PASS ("worker API requests for that page: 0"). The "worker API requests 0" figure is reported by those two steps, not by the four case assertions themselves. In the two redirected cases the UI shows nothing (no chip) rather than a stale chip; rows 0 and navigations 0 still hold, so they fail closed, but the report does not say the user is told why.

Recomputation: `node tools/chrome-e2e/wrongCommitCheck.mjs docs/engineering/evidence/CIB-25/local-lane-run-2026-12-11/report.json` at `origin/mvp-1.1` `87f2ffbd` printed `wrongCommit: all live cases PASS`, exit 0.

## Items reported NOT_VERIFIED by the run (`report.notVerified`, 10)

1. Mac-specific behaviour and the 30 MiB offscreen memory budget (a hosted Linux runner proves neither).
2. Performance or latency on any real device.
3. Content script to `background.js handleMessage` to GitHub API and codeload fetch path (needs github.com; this run only allows the local fixture server).
4. `lazy.js` delivery and intent trigger on the real github.com site (the live DOM, CSP and soft navigation are NOT_VERIFIED; the fixture phase uses a dated approximation).
5. The exact `background.js` bytes wiring these modules (the harness composes the same production modules in the real service worker).
6. Safari, Firefox and mobile browsers.
7. Complete network containment of the Python worker (finite egress probes, one run, one Chrome version).
8. A real fetch to codeload.github.com or api.github.com under the manifest CSP (the resolver rule fails them with ERR_NAME_NOT_RESOLVED, which only shows the CSP did not block them).
9. Residual channels beside CSP: requests to the two allowlisted GitHub hosts, DNS and browser-level traffic, WebRTC.
10. `wxt dev` (WXT rewrites the policy in dev mode).

Also NOT_VERIFIED in `github.steps`: `live-github-dom-and-csp` (DOM and CSP are a dated approximation of github.com, not captured from it), `live-soft-navigation-fails-closed`, `soft-nav-history-back-shows-rows`, `soft-navigation-usages-after-arming`, `row-click-in-the-displayed-file-jumps-within-the-page`. `python` is NOT_RUN (`PY_VERIFY` not set). `soft-nav-fail-closed` is PASS on the fixture only.

## Row status

| Row | Status | Basis |
|---|---|---|
| 14c local lane run of the four cases on the fixture | PASS | Own reading of report.json agrees (88 assertions, 0 failed, four case assertions PASS with rows 0 and navigations 0, positive control PASS); `wrongCommitCheck.mjs` exit 0. Fixture page and harness-answered API in real Chrome 143.0.7499.4, n=1, extension tree `43912dbb...`. Not github.com. |
| 14a hosted fixture run | unchanged by this document | see the audit |
| 14b real github.com and real GitHub API, release-blocking | NOT_RUN | Nothing here contacted github.com (`--host-resolver-rules` blocks all but 127.0.0.1). 14c does not satisfy 14b. |
| soft-navigation items (18, 15b-style) | NOT_VERIFIED | as reported above |
| `live-github-dom-and-csp` | NOT_VERIFIED | dated approximation |

## Owner decision needed for 14b

14b needs an authorised run against the real site. Proposed design for the owner to approve, change or decline (nothing here is authorised or started):

- Network: an unauthenticated or throwaway-account Chrome for Testing profile, real egress to github.com, api.github.com and codeload.github.com only, no personal credentials. Unauthenticated GitHub API is limited to 60 requests per hour per IP, so the run budget must stay well under that (the four cases need a handful of reads; one run per hour).
- Repository and commits: a public repository the project controls, with a branch whose tip is moved after indexing (moved-tip), a page loaded at an old commit (forged-hint, using a hint taken from another commit), and a second repository id or a renamed or transferred repository reachable by redirect (redirected-to-other-repo-id). The redirected-tip-read case needs a real redirect on the tip read, which may not be producible against GitHub without a repository rename; the owner should say whether that case may stay fixture-only.
- Also required: an extension build that includes the wired lazy chunk (`3e24ea3d` per the lane operator), memory admission, and a decision on who may run against the live site and publish the report.
- Open items inside 14b: live DOM and CSP capture, GitHub client-side soft navigation (rows 17 and 18).

## Recommendation

KEEP_OPEN for CIB-25: 14c is PASS on the fixture, but 14b (release-blocking) is NOT_RUN and rows 17 and 18 are NOT_VERIFIED.
