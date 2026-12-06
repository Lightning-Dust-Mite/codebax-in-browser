---
title: Go to Definition
sidebar_position: 2
description: Ctrl-click or Cmd-click a name on a GitHub file page to jump to where it is defined.
---

:::warning Live site status
Seen working on a test page only. This build includes the fix for GitHub's current page layout (PR #272), checked on a test page only. Live github.com behaviour is NOT_VERIFIED. If nothing happens, tell us on the [feedback page](../feedback.md).
:::

**Status: available, checked on a fixture** (see [Known limitations](../limitations.md)). The code-row fix (PR #272) is merged and checked on the fixture. The live github.com re-check is NOT_RUN, so live behaviour is NOT_VERIFIED.

## What it does

It takes you from a name in the code (a function, class or variable) to the place where that name is defined. For a
definition in another file, it opens that file **at the exact same commit** you are looking at, never the latest version and
never another commit.

## How to use it

1. Open a TypeScript file page on github.com, for example `https://github.com/<owner>/<repo>/blob/<branch>/src/app.ts`.
2. Hold **Ctrl** (Windows, Linux) or **Cmd** (Mac).
3. Click a name inside the code lines.

The first time you do this for a repository version, the version has to be indexed first. See
[Index this version](./index-this-version.md).

## What you will see

| Situation | What happens |
|---|---|
| The definition is in the same file | The page scrolls to it. A **Back to line N** note appears; see [Back and out-of-date notes](./back-and-out-of-date.md). |
| The definition is in another file of the same repository | The browser loads that file at the same commit, at the definition's line. Use the browser's own Back button to return. |
| The version is not indexed | A note says **This version is not indexed yet.** with **Index this version** and **Dismiss** buttons. Nothing is downloaded until you press the button and then Start. |
| No definition found | A note says **No definition found.** This also appears for names that come from libraries, `node_modules` or the standard library. |
| The page does not match the index | The yellow chip **This page may be out of date** with **Refresh**. No navigation happens. |
| Something failed | A note says **Go to definition is unavailable.** or **Navigation may not have completed.** |

![The fixture file src/main.ts, eight lines of code, before any click.](/img/preview/blob-idle-desktop.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site. Screenshot from earlier run 47649735383, not the run of your download.* Before: the file page.

![The fixture file src/util.ts, nine lines, showing the add function and the Counter class.](/img/preview/definition-after-desktop.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site. Screenshot from earlier run 47649735383, not the run of your download.* After: the page for the definition, loaded at the same commit.

![A note at the bottom left reading This version is not indexed yet, with the buttons Index this version and Dismiss.](/img/preview/not-indexed-offer-desktop.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site. Screenshot from earlier run 47649735383, not the run of your download.* The note shown when the version is not indexed.


## Safety rules you can rely on

- It only ever opens a page in the same repository, at the full 40-character commit shown by the page. If the answer would
  point to any other commit, it refuses and shows a note instead.
- It reacts only to your own real click. A click made by a script on the page is ignored.
- A Ctrl/Cmd-click on a link, on the file tree or outside the code lines is left to GitHub as normal.

## Limits

- TypeScript only. Python is not yet available.
- Names defined in libraries, `node_modules` or the standard library are not followed.
- Private repositories are not supported.
