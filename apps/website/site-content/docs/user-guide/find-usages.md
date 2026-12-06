---
title: Find Usages
sidebar_position: 3
description: Alt-click a name on a GitHub file page to list where it is used.
---

**Status: available, NOT_VERIFIED on the current build.** An earlier automated real-Chrome run saw the panel appear. After a
later security change, the latest run did not (result NOT_VERIFIED, not FAIL). Unit tests cover the panel. Please
[tell us](../feedback.md) what you see.

## What it does

It shows a panel listing the places in the repository where a name is used, at the commit you are viewing.

## How to use it

1. Open a TypeScript file page on a repository version that is already indexed (see
   [Index this version](./index-this-version.md)).
2. Hold **Alt** (**Option** on a Mac) and click a name in the code lines.
3. Read the list. Click a row, or focus it and press **Enter**, to jump to that place.
4. Press **Escape** to close the panel.

If the version is not indexed yet, the same Alt-click shows the indexing view instead.

## What you will see

- A heading **Usages in this snapshot** and rows grouped by file, each saying the file and line number.
- **Show more** (or **Show 20 more**) at the bottom when there are many results. Results come 20 at a time.
- A jump to a place in the same file scrolls there and shows **Back to line N**. A jump to another file loads that file at the
  same commit.

Honest messages for the cases where the list is not complete:

| Message | Meaning |
|---|---|
| Looking up usages | Working. |
| Partial results. Usages may be incomplete. | The index covered only part of the repository, for example because a file was too big. |
| No usages found in this snapshot | The index is complete and the name is not used elsewhere. |
| Usages could not be determined for this symbol. | The extension cannot tell. It does not guess. |
| This version isn't indexed yet. | Index it first. |
| This page is out of date. Reload it to navigate. | The page and the index disagree. Reload. |
| Usages aren't available for this language. | Only TypeScript is supported. |

*Screenshot pending: the Find Usages panel with grouped rows. Not verified.*

## Safety rules

- A row only jumps when **you** click it or press Enter. A script cannot click it for you.
- The panel is built so that the web page cannot read or click its rows.
- A jump only ever opens the same repository at the same full commit.

## Limits

- TypeScript only. A `.py` file says usages are not available for this language.
- The list can only be as accurate as the index. Accuracy against a reference tool (called Gate B) has **not** been run.
- Library and standard-library usages are not listed.
