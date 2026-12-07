---
title: Quick Start
sidebar_position: 2
description: Install the Codebax in Browser developer preview and try Go to Definition on a TypeScript file, with real screenshots.
---

Install the developer preview, open one test file, and jump to a definition. Allow about 15 minutes.

:::warning Developer preview, for testing only
- **Mac only.** This build was tested on macOS with Chrome. Windows, Linux, phones and tablets are not supported or not checked.
- **TypeScript only.** Python is not supported.
- **Accuracy has not been measured yet.** When a result comes from an incomplete index, the extension says "Partial index".
- It is not released and is not in any store. Please do not pass the build file on. Read [Known limitations](./limitations.md) first.
:::

:::info The pictures are real
Every screenshot below was taken from the developer preview build on the live github.com site, on `sindresorhus/ky` at version `3541888`, on 2026-12-07. Nothing is mocked up. The one edit is a masked description line in the chrome://extensions picture (see step 2).

The record of what each picture shows, how it was taken, what was edited and what is still NOT_VERIFIED is `docs/engineering/evidence/CIB-146/quick-start-screenshots/README.md` in the project repository.
:::

## 1. What you get

Hold **Cmd** and click a name in a TypeScript file on GitHub. A small note offers to open the place where that name is defined, in the same version of the code.

![A GitHub code page for HTTPError.ts. A note at the bottom right reads: Partial index: definition at source/errors/KyError.ts, line 8, with Open and Dismiss buttons.](/img/quick-start/definition-label.jpg)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07. GitHub's own Symbols panel on the right is GitHub's, not ours.*

The screenshots in this guide show source code from `sindresorhus/ky` (MIT, Copyright Sindre Sorhus) and the GitHub web page; see [Third-party notices](./notices.md).

## 2. Install

1. **Get the file** `extension.tar.gz` from the project team (ask through [feedback](./feedback.md)). Check it in Terminal:

   ```bash
   shasum -a 256 extension.tar.gz
   ```

   The result must be exactly this (this build is interim and will be replaced):

   ```text
   031adb754104eeb8356dcab92b8152e72aa70e800852d0e55f5975c0fc0a8603
   ```

   If it differs, stop and ask the team.
2. **Extract it** into a new, empty folder:

   ```bash
   mkdir codebax-preview && tar -xzf extension.tar.gz -C codebax-preview
   ```

3. **Open a spare Chrome profile**, not your everyday one:

   ```bash
   open -na "Google Chrome" --args --user-data-dir="$HOME/codebax-test-profile"
   ```

4. In that window open `chrome://extensions`, turn on **Developer mode** (top right), choose **Load unpacked**, and pick the `codebax-preview` folder (the one holding `manifest.json`). **Codebax in Browser** should appear.

![The Chrome Extensions page showing one extension, Codebax in Browser, switched on, with Details and Remove buttons. The extension's description line is blanked out.](/img/quick-start/chrome-extensions-loaded.png)

*Real screenshot of chrome://extensions, 2026-12-07, edited: the extension's description line was masked (see below).*

<details>
<summary>About this screenshot</summary>

It comes from a preview browser that loaded the extension from the command line, so its Developer mode switch looks off. On your profile you turn Developer mode on to load the folder.

The picture was edited: the description line under the extension name was masked with a solid fill, because the product description wording is pending a decision. Nothing else was changed. On your own screen you will see a description there, and it may mention Python; Python is not supported.

</details>

## 3. Open the test file

Open this page in the spare profile. It is a short TypeScript file at one fixed version, so everyone sees the same code:

[`https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/errors/HTTPError.ts`](https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/errors/HTTPError.ts)

![The GitHub page for source/errors/HTTPError.ts at version 3541888, showing the first 21 lines of code.](/img/quick-start/ky-file-page.jpg)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07.*

## 4. Prepare this version for navigation

The extension has to read this version of the code once and build a small private lookup on your computer. This is called indexing.

1. Hold **Cmd** and click `KyError` on line 4. A note says **This version is not indexed yet.**
2. Click **Index this version**.
3. Click **Start indexing**. Cancel was seen to stop it during the download and during indexing.
4. Wait about 5 seconds. The note says **Partial index: some files were skipped.**
5. **Reload the page.**

![A note at the bottom right of the code page reading: This version is not indexed yet, with buttons Index this version and Dismiss.](/img/quick-start/not-indexed-offer.jpg)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07. Sub-step 1.*

![A note at the bottom right reading: This version is not indexed yet, with a Start indexing button.](/img/quick-start/start-indexing.jpg)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07. Sub-step 3.*

![A small box at the bottom right showing the word Indexing and a Cancel button.](/img/quick-start/indexing-progress.jpg)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07. While indexing runs.*

![A note at the bottom right reading: Partial index: some files were skipped.](/img/quick-start/partial-index-done.jpg)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07. Sub-step 4.*

:::caution Why reload, and what "some files were skipped" means
In the live test, clicks showed nothing new after indexing until the page was reloaded. Improvements are being worked on under ticket CIB-99; no date is promised.

The words "some files were skipped" are misleading here. An offline analysis of the same repository version (ticket CIB-87, pull request #278) found 98 files indexed and none skipped. The index is labelled partial because this project's `tsconfig` extends a package that is not in the repository, so results are limited.
:::

## 5. Go to Definition

After the reload, hold **Cmd** and click `KyError` on line 4 of `HTTPError.ts` (line 15, after `extends`, works too). The note reads **Partial index: definition at source/errors/KyError.ts, line 8.** Click **Open**. You land on line 8 of `KyError.ts` in the same version. Use the browser's Back button to return.

![The page for source/errors/KyError.ts at version 3541888 after clicking Open, with GitHub's symbols panel showing the class KyError.](/img/quick-start/definition-opened.jpg)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07.*

Optional: more things to try. Hold **Cmd** and click the name on the line shown.

| Page | Click | You should get |
|---|---|---|
| [`source/index.ts`](https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/index.ts) | `Ky`, line 3 | **Open** leads to `source/core/Ky.ts`, line 348 |
| [`source/index.ts`](https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/index.ts) | `createRequest`, line 35 | The page scrolls in place to its definition at line 17, and a **Back to line 35** note appears. Click **Back**. |
| [`source/core/Ky.ts`](https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/core/Ky.ts) | `request` in `this.request`, line 549 (scroll there with your mouse wheel first) | **Not found in this version's partial index.** The extension does not guess. |

![A note at the bottom right reading: Not found in this version's partial index, with a Dismiss button.](/img/quick-start/not-found-partial.jpg)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07. This is `source/core/Ky.ts`, line 549, `this.request`.*

## 6. What "partial" means

- The extension has only part of the information it could use, so it may miss some definitions.
- When it finds one it says **Partial index**. When it cannot find one it says so instead of guessing.
- Accuracy has not been measured yet. Treat results as hints, and tell us when one is wrong.

## 7. Find Usages

Hold **Alt** and click `KyError` on line 4. In this build the answer is **Usages could not be determined for this symbol.** No list is shown for a partial index, and that is expected.

![A note at the bottom right reading: Usages could not be determined for this symbol.](/img/quick-start/usages-unknown.jpg)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07.*

## 8. Stale pages

Optional. GitHub sometimes changes the page without a full reload. If the extension is not sure the page still matches, it says so. The note may not always appear; it was seen once, on this path:

1. Open the `HTTPError.ts` page from step 3.
2. In the breadcrumb at the top, click `errors`. In GitHub's file list, click `KyError.ts`. This moves inside the page without a reload.
3. Hold **Cmd** and click `KyError` on line 8.
4. The note says **This page may be out of date.** Click **Refresh**. This reloads the whole page.

![A note at the bottom right reading: This page may be out of date, with a Refresh button.](/img/quick-start/stale-chip.jpg)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07.*

## 9. Send feedback

Open an issue at [Send feedback](./feedback.md) and include the build commit and checksum from the block below, the page address, and what you clicked. See also [Troubleshooting](./troubleshooting.md), [Security and Privacy](./security-and-privacy.md) and the [User Guide](./user-guide/index.md).

## Known limitations of this build

- After indexing, reload the page before you click (see ticket CIB-99).
- The message "some files were skipped" can be wrong (see step 4).
- GitHub's own Symbols panel can open next to our note when you click.
- On a Mac, use **Cmd**-click for Go to Definition and **Alt**-click for Find Usages. Ctrl-click was not tested; use Cmd.
- Phones and tablets: we only checked that the note fits inside a small window.
- TypeScript only. No Python.

<details>
<summary>Build details (for developers)</summary>

This build is **interim** and will be replaced. Do not treat any value here as final.

| Item | Value |
|---|---|
| Source | Pull request #288, commit `405219330b580a83ec1fd07fc00d8e32a1d93011`, with the "serve partial results" switch on |
| File | `extension.tar.gz` |
| SHA-256 | `031adb754104eeb8356dcab92b8152e72aa70e800852d0e55f5975c0fc0a8603` |
| Kept by | The project team (ask for it; there is no public download yet) |
| Test browser | Chrome for Testing 143 on macOS, fresh profile |
| Test date | 2026-12-07 |

What the status words mean in the project's reports: **PASS** means a check ran and saw it work; **NOT_VERIFIED** means it is built but nobody has confirmed it in the real setting; **NOT_RUN** means a check has not been run yet. The live-site run recorded no failures, and accuracy remains NOT_VERIFIED. Phones and tablets were checked only for the note being inside the window.

</details>
