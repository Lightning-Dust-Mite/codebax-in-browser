---
title: Known limitations and verification status
sidebar_position: 6
description: One honest table of what has been checked, what has not, and what is not available.
---

Codebax in Browser is a **Developer Preview**. This page says what is true today and where the proof is. If a row has no proof,
it says so.

## Where the project stands

- **Live github.com is NOT_VERIFIED.** In the first live run (2026-12-06, an older build) the extension loaded without errors, but clicking a name showed nothing, because GitHub's page markup no longer matched what the extension looks for. The fix for that (the code-row selector, PR #272) is merged and checked on a test page. The live re-check has not been run (NOT_RUN; the host could not reach the Chrome for Testing download). Everything below that says PASS was seen on a test page only.
- **Moving between files without a page reload.** After you open another file without a page reload (the GitHub file tree, or Back/Forward), Codebax cannot confirm which commit the page shows. It sends nothing, does not navigate, and shows "This page may be out of date" with a Refresh button. Click Refresh or open the file directly. It never reloads by itself. Seen on a test page only; GitHub's own navigation is NOT_VERIFIED.
- **Find Usages has been seen working only on a fixture.** Usage rows and the jump from a row were seen in an automated run (47647126048) on a fake GitHub page. Not checked on the live site or in your own browser.
- **Developer Preview.** For controlled testing only. Do not pass the build to other people. The licence audit needed
  before wider distribution has not been run (NOT_RUN).
- **Not ready for release.** The project's `READY_FOR_RELEASE` flag is false. No release claim is made.
- **TypeScript only.** Python is planned and is not in this download.
- **No store listing.** It is not on the Chrome Web Store, Firefox or Safari.
- **No accuracy claim.** The accuracy test that compares results with a reference tool (called "Gate B") has not been run. Results may be wrong or
  incomplete, and the extension says so (for example "Partial results") instead of guessing.
- **No performance claim.** Memory and speed budgets have not been measured on real computers or devices.

## Status words

| Word | Meaning |
|---|---|
| PASS | An automated check saw it, with a record. |
| NOT_VERIFIED | Built, but no check has seen it work in the setting that matters. It may work. |
| NOT_RUN | A check exists or is planned, and it has not been run. |
| NOT_AVAILABLE | Not built, or not in this download. |
| FAIL | A check ran and it did not work. |

In this table, PASS means: seen in an automated test on a fake GitHub page (a fixture), in one Chrome version on Linux. It does
not mean it works on the real github.com or on your computer.

## The table

The run named below is [CI run 47647126048](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47647126048)
(artifact kept 7 days). Its records are the files `github-fixture-evidence.json` and `report.json` inside the artifact. The long-term sources are
the [developer-preview build guide](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/DEV-BUILD.md)
and the [hosted Chrome checks](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/HOSTED-CHROME-E2E.md).

The checks in the table were read from that run. The build you download now comes from a newer run (47661533620, see the Build details on the Quick Start page). That run passed, but this table has not been re-checked item by item against it.

Which run supports what:

| Run | What it is | Supports |
|---|---|---|
| 47661533620 | The run that packaged your download (head `f0228dc`) | The build itself passed its automated checks. This table has not been re-read against it item by item. |
| 47647126048 | An earlier run | The PASS rows in the table below, except the soft-navigation rows |
| 47660337999 | A run on the PR #274 branch (head `ab0b0b0`), concluded success | The soft-navigation rows (`soft-nav-*` checks) |
| 47649735383 | An earlier screenshot run | The screenshots on these pages, not your download |

*On a phone, scroll the table sideways.*

| Feature or claim | Status | Evidence |
|---|---|---|
| Works on live github.com | NOT_VERIFIED | Older build, 2026-12-06 on logged-out pages (`ky`, `vuejs/core`): the extension loaded and made only the expected api.github.com lookups, but Ctrl/Cmd-click and Alt-click showed nothing (FAIL for that build). The fix, PR #272, is merged; the live re-check is NOT_RUN. |
| Find Usages lists usage rows | PASS (fixture) | Check `usages-panel-shows-rows-for-displayed-commit` (3 rows) in run 47647126048 |
| Jump from a usages row goes once to the exact commit | PASS (fixture) | Check `row-click-navigates-exactly-once-to-displayed-commit` in run 47647126048 |
| A script's click on a row, or a page naming another commit, never navigates | PASS (fixture) | Same run: script click never navigates; wrong-commit hint never navigates and shows the out-of-date chip |
| Same-file jump from a row and the Back note after it | NOT_VERIFIED | Not seen in a real browser |
| Ctrl/Cmd-click Go to Definition opens the exact commit (fixture) | PASS | Check `click-navigates-to-exact-commit-url` in run 47647126048 |
| A page that names a different commit is refused and shows the out-of-date chip | PASS | Check `wrong-sha-hint-refuses-with-the-stale-chip`, same run |
| A different commit that was not indexed says so and goes nowhere | PASS | Check `other-commit-snapshot-says-not-indexed`, same run |
| Does nothing before your first real Ctrl/Cmd/Alt key press or pointer movement over the code lines; the heavy part loads once | PASS | Check `dormancy-status`, same run; build guide section 4 |
| The extension loads in real Chrome; no blocked-network violation seen | PASS | Run report `report.json`, same artifact; hosted Chrome checks |
| Alt-click opens the Find Usages panel | PASS (fixture) | Check `alt-click-opens-usages` in run 47647126048  |
| "Index this version": real download, indexing, progress and Cancel | NOT_VERIFIED | Build guide section 5: not seen in real Chrome |
| Refresh button after opening another file without a reload, on a test page: reloads the current address once | PASS (fixture) | Check `soft-nav-refresh-reloads-current-url-once` (PR #274, run 47660337999) |
| Refresh button on live github.com | NOT_VERIFIED | Not exercised |
| Back to line N chip | NOT_VERIFIED | Unit tests only |
| Touch Navigate toggle and bottom sheet | NOT_VERIFIED | Unit tests only; no device run |
| Index storage settings page | NOT_VERIFIED | Unit tests only |
| After opening another file without a reload: nothing is sent, no navigation, "This page may be out of date" with Refresh, no automatic reload | PASS (fixture) | Checks `soft-nav-fail-closed`, `soft-nav-refresh-reloads-current-url-once`, `soft-nav-open-file-directly-works` (PR #274, run 47660337999, test page with `history.pushState`) |
| The same on live github.com (file tree, Back/Forward) | NOT_VERIFIED | GitHub's own navigation was not exercised |
| Works in your own Chrome, on macOS, on Windows | NOT_VERIFIED | Only Chrome for Testing on Linux was used |
| Memory budget (30 MiB), speed, real-device performance | NOT_VERIFIED | Hosted Linux runners are not evidence for these |
| Accuracy of definitions and usages (Gate B) | NOT_RUN | Build guide section 5 |
| Python navigation | NOT_AVAILABLE | Build guide section 1; the Python switch is off in this download |
| Firefox, Safari, Chrome Web Store, any mobile browser | NOT_AVAILABLE | [Mobile capability report](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/mobile/runtime-capabilities.md) says nothing is a supported target |
| Private repositories, library and standard-library definitions | NOT_AVAILABLE | [ADR-0004 note](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0004-navigation-conventions.md) |
| Licence audit for external distribution | NOT_RUN | Build guide, top of page |
| Release readiness | NOT_AVAILABLE | `READY_FOR_RELEASE` is false |
| These documentation pages built and checked by hosted CI | NOT_RUN | The website build is not yet in CI; links were checked by hand |

## Size and limits worth knowing

- The part loaded on first use (`lazy.js`) was 17311 bytes after compression in the measured run, against a 17920-byte limit.
  The size of the whole extension has not been recorded.
- Indexing limits (ceilings set in code, not tested on real repositories): 64 MB download, 256 MB unpacked, 4 MiB per file,
  100,000 files, 2 minutes download, 2 minutes unpacking, 5 minutes indexing.
  See the [limits table](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/SNAPSHOT-CAPS.md).
- Anonymous GitHub requests are limited by GitHub (about 60 per hour).

## What we ask you to test

Anything marked NOT_VERIFIED is exactly where your report helps most. See [Send feedback](./feedback.md).
