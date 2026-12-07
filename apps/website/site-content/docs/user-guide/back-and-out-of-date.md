---
title: Back and out-of-date notes
sidebar_position: 5
description: The "Back to line N" chip and the "This page may be out of date" chip with Refresh.
---

:::note Developer preview status (live test, 2026-12-07)
Seen working on the live github.com site once, in a Mac Chrome test of an interim preview build, on one repository (`sindresorhus/ky`). Accuracy has not been measured, and Windows, Linux and phones were not checked. See [Quick Start](../quick-start.md) and [Known limitations](../limitations.md).
:::

**Status: Back note seen once on the live site; out-of-date note partly seen** (2026-12-07, Mac Chrome). After a same-file jump from line 35 to line 17 the **Back to line 35** note appeared and **Back** returned to line 35. After moving inside the page through GitHub's file list, the out-of-date note appeared once and **Refresh** reloaded the whole page (one path tried).

## Back to line N

**What it does.** After a Go to Definition jump inside the same file, the page scrolls to the definition and shows a small note near the bottom of the page: **Back to line N** with a **Back** button. N is the line you jumped from.

**How to use it.** Click **Back**. The page scrolls to line N. One **Back** click was seen to return to the line you jumped from. Repeated jumps and how many are remembered were not checked on the live site.

**Limits.**

- It remembers the line only, not your scroll position, text selection or panel state.
- A jump to a different file is a normal page load. Use your browser's own Back button for that. The chip never changes the
  address bar or the browser history.
- The chip goes away when you move to another page.

## This page may be out of date, with Refresh

**What it does.** The extension only answers when the page you see and the index agree on the commit. If they disagree, or if
the page was changed by GitHub without a full reload and the extension lost track of it, it refuses to guess and shows a
yellow chip at the bottom right: **This page may be out of date** with a **Refresh** button.

**How to use it.** Click **Refresh**. This reloads the whole page once. It never reloads by itself. In the live test no lookup was shown after the reload; click again.

**What you will see.** After the reload, try your click again. If the chip keeps coming back, see
[Troubleshooting](../troubleshooting.md).

**Limits.**

- It only appears when the extension notices a mismatch. A page that is out of date but looks consistent to the extension is
  not detected.
- Moving between GitHub pages without a full reload (GitHub does this often) was seen once on the live site: the note appeared. Other ways of moving were not checked.

![A note at the bottom left reading Back to line 4 with a Back button, under a list of three usages.](/img/preview/back-chip-desktop.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site (run 47649735383).* This image was captured by the screenshot run; the Back note itself has no passing automated check (NOT_VERIFIED).

![A note at the bottom right reading: This page may be out of date, with a Refresh button.](/img/quick-start/stale-chip.jpg)

*Real screenshot from the developer preview build on github.com (sindresorhus/ky @3541888), 2026-12-07.* There is no real screenshot of the Back note yet (the Back note above is a fixture demonstration).
