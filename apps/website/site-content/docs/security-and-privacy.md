---
title: Security and Privacy
sidebar_position: 5
description: What Codebax in Browser stores, which network requests it makes, which permissions it asks for and what it cannot do.
---

This page is a plain-English summary of what the Developer Preview does with your data. It is read from the extension's
manifest and source code, and from the project's design documents. It is **not** an audit and **not** legal advice. Network behaviour was observed once on the live site (see below); the rest is not verified. See [Known limitations](./limitations.md).

## The short version

- The index is built and kept on **your computer**.
- There is **no telemetry**, no analytics and no tracking.
- It downloads **no code to run**. All extension code is inside the extension package.
- It makes only a small number of requests, to two GitHub hosts, and only for the repository you are looking at.
- It cannot navigate you to a different commit, and it ignores clicks made by web page scripts.

## What stays on your machine

| Data | Where | Notes |
|---|---|---|
| The index (names, file paths, line and column positions) | The extension's own browser storage (a database called IndexedDB) | Not your source text. The project policy is not to store source lines, snippets or comments. |
| Index bookkeeping (repository number, commit, size, last used) | The same storage | Shown on the [Index storage](./user-guide/index-storage.md) page. |
| The downloaded archive and unpacked files | Memory only, during an indexing job | Released when the job finishes, fails or is cancelled. |

Two honest notes. File paths can reveal what a project is about, so they are kept because navigation needs them. A separate
feature that would store short declaration text for hover previews exists in the code but is **switched off** and is not
stored by any code path today; that is read from the code, not tested in a browser. See the
[data retention policy](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/DATA-RETENTION.md).

## Network requests it makes

All requests are made by the extension's background part, never by the web page. What was observed in the live test is which hosts were contacted (below). Request headers (cookies, referrer, sign-in) were not inspected, so that is NOT_VERIFIED.

| When | Where to | What |
|---|---|---|
| The first time you click a name on a repository's file page | `api.github.com` | A read-only lookup of that public repository (for example the commit a branch points to). |
| You press **Start indexing** | `codeload.github.com` | A download of one archive of that repository at one commit. |

While an indexing job that you started is running, the page asks the extension about every half second how far it is, to update the progress view. That check stays inside your browser and sends nothing to the network.

GitHub can see these requests like any other visit, including your network address. The extension's own pages are blocked by
the browser from contacting any other host. There is no idle polling and nothing is sent when you are not using it.

In a live run on 2026-12-07 (the test browser was not signed in to GitHub, as the screenshots show; Chrome for Testing 143 on macOS, `sindresorhus/ky`), the extension's background code contacted only `api.github.com` and `codeload.github.com`. There were three archive downloads: two cancelled, one completed. No console errors were recorded. What is **not** verified: other repositories, other browsers and operating systems, and a longer period of use. The automated checks used fake GitHub answers and
saw no request to any other host.

## Permissions it asks for, and why

Read from `manifest.json` in the checked build.

| Permission | Why |
|---|---|
| Runs on `https://github.com/*` | So it can notice your clicks on file pages. Chrome describes this as reading and changing your data on github.com. It does nothing on other pages. |
| `offscreen` | Lets the extension run its code analysis in a hidden page that belongs to the extension, away from GitHub's page. |
| Host access to `https://codeload.github.com/*` | To download the repository archive for indexing. This is the only entry in the manifest's `host_permissions`. |
| Network allow-list (the `connect-src` rule of the extension's content security policy) | Lists `https://codeload.github.com` and `https://api.github.com`: the archive download and the read-only repository lookup. |
| One file, `lazy.js`, that github.com pages may load (Chrome calls this "web accessible") | The part that does the work. It is loaded from inside the extension package, once, after your first Cmd or Alt action. |

It does **not** ask for access to all websites, tabs, your browsing history, cookies, downloads or the clipboard. A page on
github.com can in principle tell that the extension is installed, because the extension emits one page-visible event; this
is a known, accepted residual.

## What it cannot do

- **It cannot send you to another commit.** A jump is only allowed to the same repository at the full 40-character commit
  the page shows. Any other answer is refused with a note.
- **It ignores script-made clicks.** Only your own real clicks and key presses trigger it. A script on the page that pretends to click is ignored.
- **It does not run the repository's code.** It reads files as text.
- **It does not load code from the internet.** The extension's security policy forbids loading scripts from other hosts.
- **It does not work with private repositories** and never asks for a GitHub token.

## Go deeper

- [Threat model](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/discovery/threat-model-draft.md) (a draft; several defences are marked NOT_VERIFIED)
- [Data retention policy](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/DATA-RETENTION.md)
- [Snapshot size and time limits](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/SNAPSHOT-CAPS.md)
- [Hosted Chrome checks](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/HOSTED-CHROME-E2E.md)

To report a security problem, see [Send feedback](./feedback.md).
