---
title: Find Usages
sidebar_position: 3
description: Alt-click a name on a GitHub file page to list where it is used.
---

:::warning Live site status
Seen working on a test page only. This build includes the fix for GitHub's current page layout (PR #272), checked on a test page only. Live github.com behaviour is NOT_VERIFIED. If nothing happens, tell us on the [feedback page](../feedback.md).
:::

:::note Status box (the one place to update when this changes)
**Available, seen on a fixture.** In an automated Chrome run on a fake GitHub page (run 47647126048, an earlier run than your download's), the panel listed 3 usage rows and a click
on a row went once to the exact same commit. That run used a fixture (a fake GitHub page).

**Not verified:** the live github.com site (the code-row fix, PR #272, is merged and checked on the fixture; the live re-check is NOT_RUN, so live behaviour is NOT_VERIFIED), your own Chrome and a Mac (NOT_VERIFIED), and a jump to a place in the same file from a row.
:::

## What it does

It shows a panel listing the places in the repository where a name is used, at the commit you are viewing.

## How to use it

1. Open a TypeScript file page on a repository version that is already indexed. If it is not, Alt-click shows the indexing
   view instead; see [Index this version](./index-this-version.md).
2. Hold **Alt** (**Option** on a Mac) and click a name in the code lines.
3. Read the list. Click a row, or focus it and press **Enter**, to jump there.
4. Press **Escape** to close the panel.

## What you will see

- A heading **Usages in this snapshot**, then rows grouped by file, each saying the file and line number.
- **Show more** (or **Show 20 more**) at the bottom of a long list. Results come 20 at a time.
- A row jump goes to the exact same commit you are viewing, never the latest version or another commit. A jump to another
  file loads that file at the same commit; a jump inside the same file scrolls there.

![A plain page listing three usages: src/main.ts line 1, src/main.ts line 4 and src/util.ts line 7, with the declaration at src/util.ts line 1.](/img/preview/usages-panel-desktop.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site. Screenshot from earlier run 47649735383, not the run of your download.* The panel looks plain because the fixture page is plain.

![On a narrow phone-sized screen, the same three usages in a sheet at the bottom of the page.](/img/preview/usages-sheet-mobile.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site. Screenshot from earlier run 47649735383, not the run of your download.* Narrow-screen layout; not seen on a real device.


## Messages when the list is not complete

The extension prefers saying "I cannot tell" to guessing.

| Message | Meaning |
|---|---|
| Looking up usages | Working. |
| Partial results. Usages may be incomplete. | The index covered only part of the repository, for example because a file was too big. There may be more usages than shown. |
| No usages found in this snapshot | The index is complete and the name is not used anywhere else. |
| Usages could not be determined for this symbol. | The extension cannot tell where this name comes from, or it comes from outside the repository. It does not guess. |
| This version isn't indexed yet. | Index it first. |
| This page is out of date. Reload it to navigate. | The page and the index disagree. Reload. |
| Usages aren't available for this language. | Only TypeScript is supported. |

Names from the standard library or `node_modules` are treated as outside the repository. They are shown as external, never as
a file in the repository.

## Safety rules

- It reacts only to your own real Alt-click. A script on the page cannot trigger it.
- A row only jumps when **you** click it or press Enter. A script cannot click it for you.
- The panel is built so that the web page cannot read or click inside it.
- A jump only opens the same repository at the same full 40-character commit.

## Limits

- TypeScript only. A `.py` file says **Usages aren't available for this language.**
- It needs the version indexed first, and that step is itself NOT_VERIFIED on a real repository.
- A row that jumps within the same file, and the Back note after it, have not been seen in a real browser (NOT_VERIFIED).
- Accuracy has not been measured against a reference tool (a planned test called Gate B).
