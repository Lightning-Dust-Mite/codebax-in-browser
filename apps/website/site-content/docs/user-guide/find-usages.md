---
title: Find Usages
sidebar_position: 3
description: Alt-click a name on a GitHub file page to list where it is used.
---

:::note Developer preview status (live test, 2026-12-07)
Seen working on the live github.com site once, in a Mac Chrome test of an interim preview build, on one repository (`sindresorhus/ky`). Accuracy has not been measured, and Windows, Linux and phones were not checked. See [Quick Start](../quick-start.md) and [Known limitations](../limitations.md).
:::

:::note Status
**Live site (2026-12-07):** on a partial index, Alt-click showed **Usages could not be determined for this symbol.** and no rows. This is expected for partial indexes.

**Usage rows:** seen only on a fixture (a fake GitHub page) in an automated run. Not seen on the live site (NOT_VERIFIED), and not shown for partial indexes.
:::

## What it does

It shows a panel listing the places in the repository where a name is used, at the commit you are viewing.

## How to use it

1. Open a TypeScript file page on a repository version that is already indexed. If it is not, Alt-click shows the indexing
   view instead; see [Index this version](./index-this-version.md).
2. Hold **Alt** (**Option** on a Mac; the live test used a Mac) and click a name in the code lines.
3. Read the list. Click a row, or focus it and press **Enter**, to jump there.
4. Press **Escape** to close the panel.

## What you will see

- With a complete index (fixture only, so far): a heading **Usages in this snapshot**, then rows grouped by file, each saying the file and line number.
- **Show more** (or **Show 20 more**) at the bottom of a long list. Results come 20 at a time.
- A row jump goes to the exact same commit you are viewing, never the latest version or another commit. A jump to another
  file loads that file at the same commit; a jump inside the same file scrolls there.

![Fixture only, not the live site: a plain page listing three usages: src/main.ts line 1, src/main.ts line 4 and src/util.ts line 7, with the declaration at src/util.ts line 1.](/img/preview/usages-panel-desktop.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site (run 47649735383).* The panel looks plain because the fixture page is plain. Not seen on the live site.

![On a narrow phone-sized screen, the same three usages in a sheet at the bottom of the page.](/img/preview/usages-sheet-mobile.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site (run 47649735383).* Narrow-screen layout; not seen on a real device.


## Messages when the list is not complete

The extension prefers saying "I cannot tell" to guessing.

| Message | Meaning |
|---|---|
| Looking up usages | Working. |
| Partial results. Usages may be incomplete. | The index covered only part of the repository, for example because a file was too big. There may be more usages than shown. |
| No usages found in this snapshot | The index is complete and the name is not used anywhere else. |
| Usages could not be determined for this symbol. | The extension cannot tell where this name comes from, or the index is partial. It does not guess. **This is what the live test showed.** |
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
- It needs the version indexed first. For a partial index it shows no rows.
- A row that jumps within the same file has not been seen in a real browser (NOT_VERIFIED).
- Accuracy has not been measured against a reference tool (a planned test called Gate B).
