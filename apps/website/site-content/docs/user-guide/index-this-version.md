---
title: Index this version
sidebar_position: 4
description: How the extension builds its local lookup table for a repository version, and how to cancel it.
---

:::danger Live site status
Seen working on a test page only. In the first live check (2026-12-06, an older build) it showed **nothing** on github.com. A fix for the cause (the code-row selector, PR #272) is merged and checked on the test page. Whether it works on the live site is NOT_VERIFIED: the live re-check has not been run (NOT_RUN).
:::

**Status: available, NOT_VERIFIED in a real browser.** The offer, its buttons and the progress text have unit tests. A real
download and indexing run has not been seen in real Chrome.

## What it does

Go to Definition and Find Usages need an index of the repository at the commit you are viewing. "Index this version" builds
it on your computer. It runs once per commit. A different commit of the same repository needs its own index.

## How to use it

1. Ctrl/Cmd-click or Alt-click a name on a file page of a version that is not indexed.
2. Press **Index this version** (the note at the bottom left of the page) when it appears.
3. In the indexing view, press **Start indexing**. **Nothing is downloaded until you press Start.**
4. Watch the progress. Press **Cancel** to stop. If the extension cannot confirm the stop it says so (**Cancel was not confirmed. Indexing may still be running.**).

## What you will see

The progress line moves through steps such as **Downloading 3.2 MB of 5.0 MB**, **Extracting**, **Indexing** and finally
**Indexing complete**. Other messages you may see:

| Message | Meaning |
|---|---|
| Partial index: some files were skipped | Some files were too large or too slow. Results can be incomplete. |
| Indexing was cancelled. | You cancelled. |
| Indexing failed. | See [Troubleshooting](../troubleshooting.md). |
| Indexing was interrupted. It can be started again. | The browser stopped the work. Start again. |
| Another indexing job is already running. | Only one job runs at a time. |
| This page is out of date. Reload it to index. | Reload the page first. |

![A note at the bottom left reading This version is not indexed yet, with the buttons Index this version and Dismiss.](/img/preview/not-indexed-offer-desktop.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site (run 47649735383).* There is no screenshot of the progress view yet.


## What is downloaded

The extension downloads a public archive of that one commit from `codeload.github.com`, builds the index in memory and
stores the index (names and positions, not your source code) on your computer. See
[Security and Privacy](../security-and-privacy.md).

## Limits

- Public repositories only. There is no sign-in and no private-repository support.
- Safety limits apply: about 64 MB downloaded, about 256 MB unpacked, files over 4 MiB skipped, and a time limit per step.
  These numbers are ceilings set in the code and have not been tested on real repositories.
- GitHub limits anonymous requests (about 60 per hour). Heavy use can be rate limited.
- One job at a time.
