---
title: Known limitations and verification status
sidebar_position: 6
description: One honest table of what has been checked, what has not, and what is not available.
---

RefWing is a **Developer Preview**. This page says what is true today and where the proof is. If a row has no proof,
it says so.

## Where the project stands

- **One live test so far.** On 2026-12-07 an interim preview build (commit `405219330`) was tested on the live github.com site, in Chrome for Testing 143 on macOS, on one repository (`sindresorhus/ky`, version `3541888`). Go to Definition, indexing, Cancel and the Back note worked there; the out-of-date note was seen once, on one path (PARTIAL). See the [Quick Start](./quick-start.md).
- **Results can be partial.** Indexing that repository finished as "Partial index" because its `tsconfig` extends a package that is not in the repository. Definitions found this way are labelled "Partial index". Member accesses such as `this.request` say "Not found in this version's partial index" instead of guessing. Find Usages says "Usages could not be determined" and shows no rows for a partial index.
- **Mac only so far.** Windows, Linux, other browsers and phones were not checked (NOT_VERIFIED). Phone-sized and tablet-sized windows were checked only to see that the note fits in the window.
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
| PARTIAL | Seen once, or on one path only. |

In this table, "PASS (live)" means seen in the 2026-12-07 live test on a Mac. "PASS (fixture)" means seen in an automated test on a fake GitHub page, in one Chrome version on Linux. The live rows were driven by a human-style script that sent real trusted mouse and keyboard events (Cmd-click, Alt-click), not by the automated test suite. Neither kind means it works on every site, browser or computer.

## The table

Sources: the live test report of 2026-12-07 (kept by the project team), and [CI run 47647126048](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47647126048) for the fixture rows (its artifact has expired). Long-term sources: the [developer-preview build guide](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/DEV-BUILD.md) and the [hosted Chrome checks](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/HOSTED-CHROME-E2E.md).

*On a phone, scroll the table sideways.*

| Feature or claim | Status | Evidence |
|---|---|---|
| Go to Definition on the live site, partial index | PASS (live, one repository, one Mac) | `KyError` line 4 and 15 gave `source/errors/KyError.ts` line 8; `Ky` gave `source/core/Ky.ts` line 348; **Open** went to the same version. One repository, one Mac. |
| Same-file jump and Back note | PASS (live, seen once) | `createRequest` scrolled in place to line 17; **Back** returned to line 35 |
| Member accesses (`this.request`) | PASS (live, seen twice, one repository) | Said "Not found in this version's partial index"; no guess |
| Comment words and strings | PASS (live, seen once) | One comment word and one string: nothing shown |
| "Index this version", progress and Cancel | PASS (live) | Finished in about 4 seconds as "Partial index"; Cancel (pressed while downloading and while indexing, once each) said "Indexing was cancelled." The "Still cancelling" and "Cancel was not confirmed" messages were not seen. |
| Out-of-date note after moving inside the page | PARTIAL (live, seen once) | Appeared once, after using GitHub's file list. **Refresh** reloaded the whole page and no lookup was shown afterwards. Other ways of moving were not tried. |
| Network use | PASS (live, one run, one repository) | Hosts contacted: only `api.github.com` and `codeload.github.com`; no console errors. Request headers were not inspected. |
| Clicks right after indexing, without a reload | FAIL (live) | The old note stayed; it worked after a reload (ticket CIB-99) |
| "Some files were skipped" wording | FAIL (live) | Misleading: an offline check found 98 files indexed, none skipped (CIB-87, PR #278) |
| Find Usages says it cannot tell for a partial index | PASS (live, seen once) | "Usages could not be determined for this symbol."; no rows |
| Find Usages lists usage rows | PASS (fixture) | Check `usages-panel-shows-rows-for-displayed-commit` (3 rows). Not seen on the live site. |
| Jump from a usages row goes once to the exact commit | PASS (fixture) | Check `row-click-navigates-exactly-once-to-displayed-commit` in run 47647126048 |
| A script's click never navigates | PASS (fixture) | Same run |
| Same-file jump from a usages row | NOT_VERIFIED | Not seen in a real browser |
| Touch Navigate toggle and bottom sheet | NOT_VERIFIED | Unit tests only; no touch or device run |
| Index storage settings page | PARTLY VERIFIED | Listing, clearing and restart ran in an installed Chrome (hosted, 2026-12-28); Firefox, a running job with Cancel, the cache limit field and the counters in use are NOT_VERIFIED |
| Phone and tablet windows | NOT_VERIFIED | Only checked that the note is inside the window |
| Windows, Linux, your own Chrome profile | NOT_VERIFIED | The live test used a fresh profile on a Mac |
| Memory budget (30 MiB), speed, real-device performance | NOT_VERIFIED | Not measured on real devices |
| Accuracy of definitions and usages on a labelled set (Gate B) | NOT_RUN | Not run |
| Python navigation | NOT_AVAILABLE | The Python switch is off in this build |
| Firefox, Safari, Chrome Web Store, any mobile browser | NOT_AVAILABLE | [Mobile capability report](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/mobile/runtime-capabilities.md) says nothing is a supported target |
| Private repositories, library and standard-library definitions | NOT_AVAILABLE | [ADR-0004 note](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/adr/0004-navigation-conventions.md) |
| Licence audit for external distribution | NOT_RUN | Not run |
| Release readiness | NOT_AVAILABLE | `READY_FOR_RELEASE` is false |
| These documentation pages built and checked by hosted CI | NOT_RUN | The website build is not yet in CI; links were checked by hand |

## Size and limits worth knowing

- The part loaded on first use (`lazy.js`) was 18418 bytes after compression in the 2026-12-07 build.
  The size of the whole extension has not been recorded.
- Indexing limits (ceilings set in code, not tested on real repositories): 64 MB download, 256 MB unpacked, 4 MiB per file,
  100,000 files, 2 minutes download, 2 minutes unpacking, 5 minutes indexing.
  See the [limits table](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/SNAPSHOT-CAPS.md).
- Anonymous GitHub requests are limited by GitHub (about 60 per hour).

## What we ask you to test

Anything marked NOT_VERIFIED is exactly where your report helps most. See [Send feedback](./feedback.md).
