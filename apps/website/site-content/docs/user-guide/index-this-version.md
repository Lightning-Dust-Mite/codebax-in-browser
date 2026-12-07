---
title: Index this version
sidebar_position: 4
description: How the extension builds its local lookup table for a repository version, and how to cancel it.
---

:::note Developer preview status (live test, 2026-12-07)
Seen working on the live github.com site once, in a Mac Chrome test of an interim preview build, on one repository (`sindresorhus/ky`). Accuracy has not been measured, and Windows, Linux and phones were not checked. See [Quick Start](../quick-start.md) and [Known limitations](../limitations.md).
:::

**Status: seen on the live site** (2026-12-07, Mac Chrome, `sindresorhus/ky`). Offer, **Start indexing**, progress and **Cancel** worked. Indexing took about 4 seconds and finished as **Partial index**.

## What it does

Go to Definition and Find Usages need an index of the repository at the commit you are viewing. "Index this version" builds
it on your computer. It runs once per commit. A different commit of the same repository needs its own index.

## How to use it

1. Cmd-click or Alt-click a name on a file page of a version that is not indexed.
2. Press **Index this version** (the note at the bottom right of the page) when it appears.
3. In the indexing view, press **Start indexing**. **Nothing is downloaded until you press Start.**
4. Watch the progress. Press **Cancel** to stop. The live test showed **Indexing was cancelled.** within a fraction of a second. The message for a cancel that cannot be confirmed (**Cancel was not confirmed. Indexing may still be running.**) was not seen.

## What you will see

The progress line moves through steps such as (for example) **Downloading 142.0 KB** and **Indexing 26/98 files** (what the live test showed), **Extracting**, **Indexing** and finally
**Indexing complete**. Other messages you may see:

| Message | Meaning |
|---|---|
| Partial index: some files were skipped | The result is labelled partial. An offline check of the same repository (ticket CIB-87) found none skipped; in the live test the partial label came from the project's `tsconfig` extending a package that is not in the repository, so the words are misleading (improvements are tracked in ticket CIB-99). |
| Indexing was cancelled. | You cancelled. |
| Indexing failed. | See [Troubleshooting](../troubleshooting.md). |
| Indexing was interrupted. It can be started again. | The browser stopped the work. Start again. |
| Another indexing job is already running. | Only one job runs at a time. |
| This page is out of date. Reload it to index. | Reload the page first. |

![A note at the bottom right reading: This version is not indexed yet, with buttons Index this version and Dismiss.](/img/quick-start/not-indexed-offer.jpg)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07.*

After indexing finishes, reload the page before you click (ticket CIB-99).

## What is downloaded

The extension downloads a public archive of that one commit from `codeload.github.com`, builds the index in memory and
stores the index (names and positions, not your source code) on your computer. See
[Security and Privacy](../security-and-privacy.md).

## Limits

- Public repositories only. There is no sign-in and no private-repository support.
- Safety limits apply: about 64 MB downloaded, about 256 MB unpacked, files over 4 MiB skipped, and a time limit per step.
  These numbers are ceilings set in the code. Only one small repository was tried on the live site.
- GitHub limits anonymous requests (about 60 per hour). Heavy use can be rate limited.
- One job at a time.
