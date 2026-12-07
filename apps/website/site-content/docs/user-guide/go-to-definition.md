---
title: Go to Definition
sidebar_position: 2
description: Cmd-click a name on a GitHub file page to jump to where it is defined.
---

:::note Developer preview status (live test, 2026-12-07)
Seen working on the live github.com site once, in a Mac Chrome test of an interim preview build, on one repository (`sindresorhus/ky`). Accuracy has not been measured, and Windows, Linux and phones were not checked. See [Quick Start](../quick-start.md) and [Known limitations](../limitations.md).
:::

**Status: seen on the live site** (Mac, one repository, partial index; see [Known limitations](../limitations.md)).

## What it does

It takes you from a name in the code (a function, class or variable) to the place where that name is defined. For a
definition in another file, it opens that file **at the exact same commit** you are looking at, never the latest version and
never another commit.

## How to use it

1. Open a TypeScript file page on github.com, for example `https://github.com/<owner>/<repo>/blob/<branch>/src/app.ts`.
2. Hold **Cmd** (Mac). Ctrl-click is not supported on a Mac. Windows and Linux keys were not checked (NOT_VERIFIED).
3. Click a name inside the code lines.

The first time you do this for a repository version, the version has to be indexed first. See
[Index this version](./index-this-version.md).

## What you will see

| Situation | What happens |
|---|---|
| The definition is found in a partial index | A note says **Partial index: definition at <file>, line N.** with **Open** and **Dismiss**. **Open** goes there at the same version. |
| The definition is in the same file | The page scrolls to it. A **Back to line N** note appears; see [Back and out-of-date notes](./back-and-out-of-date.md). |
| It is a member access such as `this.request` | **Not found in this version's partial index.** The extension does not guess. |
| The version is not indexed | **This version is not indexed yet.** with **Index this version** and **Dismiss**. Nothing is downloaded until you press the button and then Start. |
| The page does not match the index | **This page may be out of date** with **Refresh**. No navigation happens. |
| Something failed | **Go to definition is unavailable.** or **Navigation may not have completed.** |

A click on a comment word or inside a string showed nothing in the live test.

![A GitHub code page for HTTPError.ts. A note at the bottom right reads: Partial index: definition at source/errors/KyError.ts, line 8, with Open and Dismiss buttons.](/img/quick-start/definition-label.jpg)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07.*

## Safety rules you can rely on

- It only ever opens a page in the same repository, at the full 40-character commit shown by the page. If the answer would
  point to any other commit, it refuses and shows a note instead.
- It reacts only to your own real click. A click made by a script on the page is ignored.
- A Cmd-click on a link, on the file tree or outside the code lines is left to GitHub as normal.

## Limits

- TypeScript only. Python is not yet available.
- Accuracy has not been measured (NOT_VERIFIED). Only one repository was tried on the live site.
- Names defined in libraries, `node_modules` or the standard library are not followed.
- Private repositories are not supported.
