---
title: Find Usages
sidebar_position: 3
description: Alt-click a name on a GitHub file page to open the usages panel. In this preview it opens but does not yet list usages.
---

:::caution Status box (the one place to update when this changes)
**Today (Developer Preview): the panel opens, but it does not list usages yet.** After an Alt-click you will see
**Usages could not be determined for this symbol.** That is the expected result in this build, not a fault in your setup.

**Why:** the part of the extension that records where each name is used is not connected to the part that builds the index.
A change to connect them is in progress.

**Status:** usage rows are NOT_AVAILABLE. That the panel opens was seen in a later automated test, not in the build you
download, so for your download it is NOT_VERIFIED.
:::

## What works today

1. Open a TypeScript file page on a repository version that is already indexed (see
   [Index this version](./index-this-version.md)).
2. Hold **Alt** (**Option** on a Mac) and click a name in the code lines.
3. A panel opens and says **Usages could not be determined for this symbol.**
4. Press **Escape** to close it.

If the version is not indexed yet, the same Alt-click shows the indexing view instead.

The extension says it cannot tell rather than showing an empty or guessed list. That is deliberate.

*Screenshot pending: the panel with the message above. Real captures exist and will be added here. Not verified.*

## Planned: the usages list

This section describes what is **planned once usages are indexed**. None of it works in this preview.

- A list of places where the name is used, grouped by file, with line numbers.
- **Show more** for long lists, 20 at a time.
- Clicking a row (or pressing Enter on it) to jump there, at the same commit. A jump inside the same file would show a
  **Back to line N** note.
- Honest messages when the list is incomplete, such as **Partial results. Usages may be incomplete.** and **No usages found in
  this snapshot**.

## Safety rules (apply now)

- It reacts only to your own real Alt-click. A script on the page cannot trigger it.
- The panel is built so that the web page cannot read or click inside it.
- Any future jump will only open the same repository at the same full commit.

## Limits

- TypeScript only. A `.py` file says **Usages aren't available for this language.**
- Usages in libraries and the standard library are not planned for the first release.
- Accuracy has not been measured against a reference tool (a planned test called Gate B).
