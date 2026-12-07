---
title: When it stays quiet
sidebar_position: 8
description: Where Codebax in Browser deliberately does nothing.
---

**Status: checked on a fixture, and partly on the live site.** On 2026-12-07 a click on a comment word or inside a string showed nothing on the live site. The "nothing before your first Cmd or Alt action" check was run on a fixture only.

## What it does

The extension only reacts on GitHub **file pages** (addresses that look like `github.com/<owner>/<repo>/blob/...`). Everywhere
else on github.com, and on every other website, it is designed to do nothing, make no requests and load no analysis code. This was checked on a test fixture only, not on the live site.

Even on a file page, the heavier part of the extension is not loaded until you first hold Cmd or Alt
or move the pointer over the code lines. Before that, no request is made.

## What you will see

Nothing. That is the point. If you click a name without a modifier key, GitHub behaves exactly as it does without the
extension.

## Limits

- GitHub often moves between pages without a full reload. The extension notices this through a browser feature for watching page changes (the Navigation API). It was seen once on the live site (the out-of-date note appeared after moving inside the page); see [Troubleshooting](../troubleshooting.md) if clicks stop working after you move between pages.
- Pages other than file pages (pull request diffs, search results, the file tree, issues) are not supported.
