---
title: Index storage
sidebar_position: 7
description: The extension's only settings page, where you can see and clear stored indexes.
---

**Status: available, NOT_VERIFIED in a real browser.** It has unit tests only; no real-browser run has used it.

## What it does

Codebax keeps its indexes on your computer. This page lists them and lets you delete them. It is the only settings page the
extension has. There are no other options.

## How to open it

1. Open `chrome://extensions`.
2. Find **Codebax in Browser** and choose **Details**.
3. Choose **Extension options**. The page **Codebax index storage** opens in a tab.

## What you will see

- A summary such as **2 snapshots in 1 repository** with the space used compared with a 256 MiB budget. The budget is a
  provisional default, not a setting you can change.
- Each repository, shown as `Repository <number>`, with each stored commit (first characters of the commit ID), the name and version of the tool
  that built it, how many pieces (called shards, the files the index is split into) it has and its size.
- Buttons: **Refresh**, **Clear this repository**, and **Clear all** (which asks you to **Confirm clear all**).

Clearing frees disk space and sends nothing anywhere. An index you clear is rebuilt the next time you ask for it.

## Limits

- Repositories are shown by a number, not by name.
- When the stored indexes are over budget the extension removes the least recently used ones. This eviction has not been
  checked on real repositories.
- Removing the extension removes its stored data through the browser. That has not been separately verified.
