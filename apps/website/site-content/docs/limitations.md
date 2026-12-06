---
title: Known limitations and verification status
sidebar_position: 6
description: One honest table of what has been checked, what has not, and what is not available.
---

Codebax in Browser is a **Developer Preview**. This page says what is true today and where the proof is. If a row has no proof,
it says so.

## Where the project stands

- **Find Usages lists usages only on a fixture so far.** Rows were seen in an automated test of the same code on a fake GitHub page. The check attached to your download only confirms the panel opens. Not checked on the live site, and clicking a row has not been checked in a real browser.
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

In this table, PASS means: seen in an automated test on a fake GitHub page (a fixture), in one Chrome version on Linux. It does
not mean it works on the real github.com or on your computer.

## The table

The run named below is [CI run 47645663607](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47645663607)
(artifact kept 7 days). Its record is the file `github-fixture-evidence.json` inside the artifact. The long-term sources are
the [developer-preview build guide](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/DEV-BUILD.md)
and the [hosted Chrome checks](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/HOSTED-CHROME-E2E.md).

| Feature or claim | Status | Evidence |
|---|---|---|
| Find Usages lists usage rows (3 rows seen) | PASS (fixture), in a different run | Hosted run 47644785933 on draft PR #268 (not merged) saw 3 rows with the same extension code. The run attached to your download (47645663607) only shows the panel mounted with 0 rows. |
| Jump from a usages row to the exact commit; Back note after it | NOT_VERIFIED | No real-Chrome row-click check yet; a check is in progress |
| Ctrl/Cmd-click Go to Definition opens the exact commit (fixture) | PASS | Check `click-navigates-to-exact-commit-url` in run 47645663607 |
| A page that names a different commit is refused and shows the out-of-date chip | PASS | Check `wrong-sha-hint-refuses-with-the-stale-chip`, same run |
| A different commit that was not indexed says so and goes nowhere | PASS | Check `other-commit-snapshot-says-not-indexed`, same run |
| Does nothing before your first Ctrl/Cmd/Alt action; the heavy part loads once | PASS | Check `dormancy-status`, same run; build guide section 4 |
| The extension loads in real Chrome; no blocked-network violation seen | PASS | Run report `report.json`, same artifact; hosted Chrome checks |
| Alt-click opens the Find Usages panel | PASS (fixture) | Check `alt-click-opens-usages` in run 47645663607 (panel mounted, loading state, 0 rows) |
| "Index this version": real download, indexing, progress and Cancel | NOT_VERIFIED | Build guide section 5: not seen in real Chrome |
| Back to line N chip; Refresh button | NOT_VERIFIED | Unit tests only |
| Touch Navigate toggle and bottom sheet | NOT_VERIFIED | Unit tests only; no device run |
| Index storage settings page | NOT_VERIFIED | Unit tests only |
| Works on the live github.com site (real page layout, security rules) | NOT_VERIFIED | The tests use a dated approximation of GitHub's page (`live-github-dom-and-csp`) |
| Works after moving between GitHub pages without reload | NOT_VERIFIED | `soft-navigation-rearms-intent`, same run |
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
