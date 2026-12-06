---
title: Known limitations and verification status
sidebar_position: 6
description: One honest table of what has been checked, what has not, and what is not available.
---

Codebax in Browser is a **Developer Preview**. This page says what is true today and where the proof is. If a row has no proof,
it says so.

## Where the project stands

- **Find Usages does not list usages yet.** The Alt-click panel opens and says **Usages could not be determined for this symbol.** The part that records usages is not connected to the indexer yet (status NOT_AVAILABLE for usage rows; evidence: hosted runs 47604551558 and 47604884168; panel-opening check in draft PR #258). A change is in progress.
- **Developer Preview.** For controlled testing only. Do not pass the build to other people. The licence audit needed
  before wider distribution has not been run (NOT_RUN).
- **Not ready for release.** The project's `READY_FOR_RELEASE` flag is false. No release claim is made.
- **TypeScript only.** Python is planned and is not in this download.
- **No store listing.** It is not on the Chrome Web Store, Firefox or Safari.
- **No accuracy claim.** The accuracy test against a reference tool ("Gate B") has not been run. Results may be wrong or
  incomplete, and the extension says so (for example "Partial results") instead of guessing.
- **No performance claim.** Memory and speed budgets have not been measured on real computers or devices.

## Status words

| Word | Meaning |
|---|---|
| PASS | An automated check saw it, with a record. |
| NOT_VERIFIED | Built, but no check has seen it work in the setting that matters. It may work. |
| NOT_RUN | A check exists or is planned, and it has not been run. |
| NOT_AVAILABLE | Not built, or not in this download. |

Unless a row says otherwise, "PASS" means: one pinned Chrome for Testing 158 on Linux, a fixture page, hosted CI. That is not
the live github.com site and not your computer.

## The table

The run named below is [CI run 47601998438](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47601998438)
(artifact kept 7 days). Its record is the file `github-fixture-evidence.json` inside the artifact. The long-term sources are
the [developer-preview build guide](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/DEV-BUILD.md)
and the [hosted Chrome checks](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/HOSTED-CHROME-E2E.md).

| Feature or claim | Status | Evidence |
|---|---|---|
| Usage rows, Show more, jump from a row | NOT_AVAILABLE | The panel says "Usages could not be determined for this symbol." Runs 47604551558 and 47604884168. |
| Ctrl/Cmd-click Go to Definition opens the exact commit (fixture) | PASS | Check `click-navigates-to-exact-commit-url` in run 47601998438 |
| A page that names a different commit is refused and shows the out-of-date chip | PASS | Check `wrong-sha-hint-refuses-with-the-stale-chip`, same run |
| A different commit that was not indexed says so and goes nowhere | PASS | Check `other-commit-snapshot-says-not-indexed`, same run |
| Does nothing before your first Ctrl/Cmd/Alt action; the heavy part loads once | PASS | Check `dormancy-status`, same run; build guide section 4 |
| The extension loads in real Chrome; no blocked-network violation seen | PASS | Run report `report.json`, same artifact; hosted Chrome checks |
| Alt-click opens the Find Usages panel | PASS | Pierced-DOM check in draft PR #258 (fixture; that PR is not merged yet). Earlier hosted runs could not see inside the panel, so they reported NOT_VERIFIED. |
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
