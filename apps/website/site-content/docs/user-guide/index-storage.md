---
title: Index storage
sidebar_position: 7
description: The extension's only settings page, where you can see and clear stored indexes, see the current indexing job and read local cache counters.
---

**Status: available.** Listing, the latest-index line, clearing one repository, **Clear all** with its in-page confirmation, and a Chrome restart that keeps what you did not clear have run in an installed Chrome in the project's hosted check (2026-12-28). **Not verified:** Firefox, and a running indexing job shown and cancelled from this page in a real browser.

## What it does

RefWing keeps its indexes on your computer. This page lists them and lets you delete them. It is the only settings page the
extension has. There are no other options.

## How to open it

1. Open `chrome://extensions`.
2. Find **RefWing** and choose **Details**.
3. Choose **Extension options**. The page **RefWing index storage** opens in a tab.

## What you will see

- A summary such as **2 snapshots in 1 repository** with the space used compared with a 256 MiB budget. The budget is a
  provisional default, not a setting you can change.
- Each repository, shown as `Repository <number>`, with each stored commit (first characters of the commit ID), the name and version of the tool
  that built it, how many pieces (called shards, the files the index is split into) it has and its size.
- Under each repository, a line such as **Latest indexed: 1234567 · TypeScript · indexed 2026-12-28 · last used 2026-12-28**: the newest stored commit, its language and two dates. It does not say whether that commit is still the newest on GitHub, because this page never goes online.
- **Index job**: the state of the indexing job the extension is running or last ran (for example `unknown` when it knows of none), with its progress and, while it is indexing, a **Cancel job** button. This page cannot start a job. To retry a failed one, open a file of the repository on github.com and choose the index button again.
- **Cache diagnostics**: how many lookups were answered from the stored index (**hits**) and how many were not (**misses**), the hit rate (or **no samples**), how many indexes were removed to stay in budget, how long the last build took or why it failed, and the space used. The counts cover the time since the extension's background worker last started, and the browser restarts that worker from time to time, so they reset. **Reset counters** clears only these numbers, never your indexes.
- Buttons: **Refresh**, **Clear this repository**, and **Clear all** (which asks you to **Confirm clear all**). While a job is indexing, the **Clear** buttons are disabled until you cancel it or press **Refresh** after it ends.

Clearing frees disk space and sends nothing anywhere. An index you clear is rebuilt the next time you ask for it.

## Limits

- Repositories are shown by a number, not by name.
- The job state and the counters are read when the page opens and when you press **Refresh**; they do not update by themselves.
- There is no per-repository switch to turn indexing off and no analyzer setting yet.
- When the stored indexes are over budget the extension removes the least recently used ones. This eviction has not been
  checked on real repositories.
- Removing the extension removes its stored data through the browser. That has not been separately verified.
