# CIB-146 Quick Start screenshots: visual-evidence record

Covers the 11 images in `apps/website/static/img/quick-start/`, used by `apps/website/site-content/docs/quick-start.md`. Machine-readable detail, with full sha256 per image, is in `manifest.json` next to this file.

Status of the set: **evidence of a developer preview, not a released build. Accuracy is NOT_VERIFIED.** The ten JPEGs are real captures from live github.com, all of them pages of `sindresorhus/ky`; `chrome-extensions-loaded.png` is a different kind of image and its origin is NOT_VERIFIED.

## Provenance (the ten JPEGs)

- Label: `live github.com` (real site, signed out, real Chrome, real extension build). Not a fixture, mock, emulation or real device.
- Tested commit: `405219330b580a83ec1fd07fc00d8e32a1d93011` (PR #288 head).
- Build: `extension.tar.gz`, sha256 `031adb754104eeb8356dcab92b8152e72aa70e800852d0e55f5975c0fc0a8603`, built with `CODEBAX_SERVE_PARTIAL_TIER_A=1` (preview flag ON).
- Browser and OS as recorded: Chrome for Testing 143 headful, fresh profile; macOS on Darwin 24.6.0 x86_64. The macOS marketing version for this run is NOT_VERIFIED.
- Test repository: `sindresorhus/ky` at `3541888878c4d303a8bc2ad61815f4e048f55a5d`, file `source/errors/HTTPError.ts`.
- Date: 2026-12-07. Time of day not recorded.
- Recorded source: `founder-test/screens/preview-405219330/LIVE-PREVIEW-REPORT.md` and `founder-test/preview-405219330/BUILD-INFO.txt`. These are the author's local data and are not in the repository; the originals are 2400x1556 PNGs there.

## Known gaps (NOT_VERIFIED)

- The original file name of each website image is not recorded, so the link from each JPEG to a specific original capture rests on the author's statement and on matching the state shown. `ky-file-page.jpg` shows GitHub's Files sidebar open, unlike the others, so it may come from another moment.
- `chrome-extensions-loaded.png`: tested commit, build identity, browser version and OS are NOT_VERIFIED. It is not among the files of the report above.
- Time of day of capture and the macOS marketing version.
- Accuracy of the index: NOT_VERIFIED for every image (preview flag).

## Edits and redactions

- All JPEGs: resized to 1200 px wide and converted to JPEG (commits `0dd7519`, `c02afe3`). No pixels masked. Each image was viewed in the CIB-146 review: signed out of GitHub, public repository content only, no tokens, emails or private names. The only person shown is the public repository owner `sindresorhus` and the public avatar.
- `chrome-extensions-loaded.png`: **edited.** The extension description line was masked with a solid fill (the card colour) because the product description wording is a pending decision. The unedited original (sha256 `57de166258e57f748156ba2aaa9bbb246d734d030ec599acef11e610b7b86e4a`) is kept outside the repository and is not committed. Metadata chunks were dropped on re-encoding.

## Third-party content

All ten JPEGs show source code and pages of `sindresorhus/ky` (MIT). Attribution is in `apps/website/site-content/docs/notices.md`.

## Per image

| File | sha256 (first 12) | Label | Status | Expected |
|---|---|---|---|---|
| `definition-label.jpg` | `348bd82bc1d1` | live github.com | PASS | Cmd-click KyError on line 4 of HTTPError.ts shows 'Partial index: definition at source/errors/KyError.ts, line 8.' with Open and Dismiss |
| `definition-opened.jpg` | `c934d79ca8c1` | live github.com | PASS | Open navigates to .../source/errors/KyError.ts#L8 at the same commit |
| `indexing-progress.jpg` | `98a14a310ad6` | live github.com | PASS | A small box shows 'Indexing' with a Cancel button |
| `ky-file-page.jpg` | `908eec822a56` | live github.com | PASS | HTTPError.ts at the pinned commit loads, first lines visible |
| `not-found-partial.jpg` | `436795bf3113` | live github.com | PASS | Cmd-click this.request on Ky.ts line 549 says 'Not found in this version's partial index.' with Dismiss and no guessed target |
| `not-indexed-offer.jpg` | `c8bcce2ac8fc` | live github.com | PASS | Cmd-click on an unindexed version shows 'This version is not indexed yet.' with Index this version and Dismiss |
| `partial-index-done.jpg` | `e547ee96dfe8` | live github.com | PASS | After indexing the note reads 'Partial index: some files were skipped' |
| `stale-chip.jpg` | `bb1ecc72cc26` | live github.com | PASS | After a same-page move, Cmd-click shows 'This page may be out of date' with Refresh |
| `start-indexing.jpg` | `8f1b9c8ce7b2` | live github.com | PASS | After Index this version, the panel offers a Start indexing button |
| `usages-unknown.jpg` | `12a8e2e50879` | live github.com | PASS | Alt-click KyError on line 4 says 'Usages could not be determined for this symbol.' with no rows |
| `chrome-extensions-loaded.png` | `ea94097e1fed` | real chrome://extensions page (not github.com) | NOT_VERIFIED | The extension Codebax in Browser is listed and switched on |

Observed result, limitations and reproduction steps per image are in `manifest.json`.

## Reproduction

Build with `CODEBAX_SERVE_PARTIAL_TIER_A=1 pnpm --filter @codebax/extension build` (or use the recorded `extension.tar.gz`), load it unpacked in a fresh Chrome profile signed out of GitHub, open
`https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/errors/HTTPError.ts`, then follow `apps/website/site-content/docs/quick-start.md` steps 4 to 8. The same sibling set for the CIB-99 fixes is in `docs/engineering/evidence/CIB-99/README.md`.

Check hashes: `shasum -a 256 apps/website/static/img/quick-start/*` and compare with `manifest.json`.
