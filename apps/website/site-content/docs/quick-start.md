---
title: Quick Start
sidebar_position: 2
description: Install the Codebax in Browser developer preview and try Go to Definition on a TypeScript file, with real screenshots.
---

Install the developer preview, open one test file, and jump to a definition. Allow about 15 minutes.

:::warning Developer preview, for testing only
This build is not released and is not in any store. It works on **TypeScript** only, and only in **Chrome on a computer**. Its accuracy has not been measured yet. When a result comes from an incomplete index, the extension says so. Read [Known limitations](./limitations.md) before you start, and please do not pass the build file on.
:::

:::info How to read the pictures
Every picture below is a **real screenshot** from the developer preview build running on the live github.com site, on `sindresorhus/ky` at commit `3541888`, taken on 2026-12-07. Nothing is mocked up. The screenshot of `chrome://extensions` is also a real capture.
:::

## 1. What you get

Hold **Cmd** and click a name in a TypeScript file on GitHub. A small note appears and offers to open the place where that name is defined, at the same commit.

![A GitHub code page for HTTPError.ts. A note at the bottom right reads: Partial index: definition at source/errors/KyError.ts, line 8, with Open and Dismiss buttons.](/img/quick-start/definition-label.png)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07. GitHub's own Symbols panel on the right is GitHub's, not ours.*

## 2. Install

1. Get the build file from the project team (the interim build is `extension.tar.gz`; see "Build details" at the end of this page). Check that its checksum matches the one the team gave you, then unzip it into a **new, empty** folder.
2. Open Chrome with a **spare profile**, not your everyday one. On a Mac: `open -na "Google Chrome" --args --user-data-dir="$HOME/codebax-test-profile"`.
3. In that window, go to `chrome://extensions`, turn on **Developer mode** (top right), and choose **Load unpacked**.
4. Pick the unzipped folder that contains `manifest.json`. **Codebax in Browser** should appear in the list.

![The Chrome Extensions page showing one extension, Codebax in Browser, switched on, with Details and Remove buttons.](/img/quick-start/chrome-extensions-loaded.png)

*Real screenshot of chrome://extensions from a preview browser, 2026-12-07. That browser loaded the extension from the command line, so its Developer mode switch looks off; on your profile you turn Developer mode on to load the folder. The description mentions Python, but Python is not supported.*

## 3. Open the test file

Open this page in the spare profile:

[`https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/errors/HTTPError.ts`](https://github.com/sindresorhus/ky/blob/3541888878c4d303a8bc2ad61815f4e048f55a5d/source/errors/HTTPError.ts)

It is a short TypeScript file in a public repository, pinned to one commit so everyone sees the same code.

![The GitHub page for source/errors/HTTPError.ts at commit 3541888, showing the first 21 lines of code.](/img/quick-start/ky-file-page.png)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07.*

## 4. Index this version

The extension needs a private lookup table of the repository at this commit, built on your computer. Hold **Cmd** and click `KyError` on line 4. You should see **This version is not indexed yet.** Click **Index this version**, then **Start indexing**. **Cancel** stops it at any time.

![A note at the bottom right of the code page reading: This version is not indexed yet, with buttons Index this version and Dismiss.](/img/quick-start/not-indexed-offer.png)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07.*

![A small box at the bottom right showing the word Indexing and a Cancel button.](/img/quick-start/indexing-progress.png)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07.*

It took about 4 seconds in our run. When it ends, the note says **Partial index: some files were skipped**.

![A note at the bottom right reading: Partial index: some files were skipped.](/img/quick-start/partial-index-done.png)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07.*

:::caution Reload the page after indexing
The note stays on screen and clicks do nothing new until you **reload the page**. A fix is in progress. Also, the words "some files were skipped" are misleading: in our run no file was skipped.
:::

## 5. Go to Definition

After the reload, hold **Cmd** and click `KyError` on line 4 (or on line 15, after `extends`). The note should read **Partial index: definition at source/errors/KyError.ts, line 8.** Click **Open**. You land on line 8 of `KyError.ts` at the same commit. Use the browser's Back button to return.

![The page for source/errors/KyError.ts at commit 3541888 after clicking Open, with the GitHub symbols panel showing the class KyError.](/img/quick-start/definition-opened.png)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07.*

What you should see in the test file:

| You click | You should get |
|---|---|
| `KyError`, line 4 or line 15 of `HTTPError.ts` | `source/errors/KyError.ts`, line 8 |
| `Ky`, line 3 of `source/index.ts` | `source/core/Ky.ts`, line 348 |
| `createRequest`, line 35 of `source/index.ts` | The same file scrolls to its definition at line 17, and a **Back to line 35** note appears |
| A member access such as `this.#options` | **Not found in this version's partial index.** The extension does not guess. |

![A note at the bottom right reading: Not found in this version's partial index, with a Dismiss button.](/img/quick-start/not-found-partial.png)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07. Clicked on `request` in `this.request`.*

## 6. What "partial" means

- The extension indexed only part of the information it could use, so it may miss some definitions.
- When it finds one, it says **Partial index**. When it cannot find one, it says so instead of guessing.
- Accuracy has not been measured yet. Treat results as hints and tell us when one is wrong.

## 7. Find Usages

Hold **Alt** and click a name. In this build the answer is **Usages could not be determined for this symbol.** No list of usages is shown for a partial index, and that is expected.

![A note at the bottom right reading: Usages could not be determined for this symbol.](/img/quick-start/usages-unknown.png)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07.*

## 8. Stale pages

GitHub changes pages without a full reload when you click through its file tree. If the extension is not sure the page still matches, it shows **This page may be out of date**. Click **Refresh**; this reloads the whole page.

![A note at the bottom right reading: This page may be out of date, with a Refresh button.](/img/quick-start/stale-chip.png)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07.*

## Known limitations of this build

- After indexing, reload the page before you click (a fix is in progress).
- The message "some files were skipped" appears even when none were (a fix is in progress).
- GitHub's own Symbols panel can open next to our note when you click.
- On a Mac, use **Cmd**-click for Go to Definition and **Alt**-click for Find Usages. Ctrl-click is not supported there. Keys on Windows and Linux were not checked in this run.
- Phones and tablets are not supported. We only checked that the note fits inside a small window.
- TypeScript only. Python is not supported.

## 9. Send feedback

Tell us what worked and what did not, with the page address and what you clicked: [Send feedback](./feedback.md). Other pages: [Troubleshooting](./troubleshooting.md), [Security and Privacy](./security-and-privacy.md), [User Guide](./user-guide/index.md).

<details>
<summary>Build details (for developers)</summary>

This build is **interim** and will be replaced. Do not treat any value here as final.

| Item | Value |
|---|---|
| Source | Pull request #288, commit `405219330b580a83ec1fd07fc00d8e32a1d93011`, with the "serve partial results" switch on |
| File | `extension.tar.gz` |
| SHA-256 | `031adb754104eeb8356dcab92b8152e72aa70e800852d0e55f5975c0fc0a8603` |
| Location | `founder-test/preview-405219330/` on the project machine |
| Test browser | Chrome for Testing 143, fresh profile |
| Test date | 2026-12-07 |

What the status words mean in the project's reports: **PASS** means a check ran and saw it work; **NOT_VERIFIED** means it is built but nobody has confirmed it works in the real setting; **NOT_RUN** means a check has not been run yet. The live-site run recorded no failures, and accuracy remains NOT_VERIFIED. Phones and tablets were checked only for the note being inside the window.

</details>
