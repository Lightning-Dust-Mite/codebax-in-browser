---
title: When it stays quiet
sidebar_position: 8
description: Where Codebax in Browser deliberately does nothing.
---

**Status: available, checked on a fixture.** A real-Chrome run saw the extension do nothing before your first intent. It has
not been checked on the live site.

## What it does

The extension only reacts on GitHub **file pages** (addresses that look like `github.com/<owner>/<repo>/blob/...`). Everywhere
else on github.com, and on every other website, it does nothing, makes no requests and loads no analysis code.

Even on a file page, the heavier part of the extension is not loaded until your first real (not script-made) Ctrl, Cmd or Alt key press,
or your first pointer movement over the code lines. Before that, no request is made.

## What you will see

Nothing. That is the point. If you click a name without a modifier key, GitHub behaves exactly as it does without the
extension.

## Limits

- GitHub often moves between pages without a full reload. The extension notices this through a browser feature for watching page changes (the Navigation API). It
  has not been checked on the live site. If the extension cannot confirm the commit after such a move, it does nothing and shows the out-of-date note with Refresh; see [After you open another file without a page reload](./back-and-out-of-date.md#after-you-open-another-file-without-a-page-reload).
- Pages other than file pages (pull request diffs, search results, the file tree, issues) are not supported.
