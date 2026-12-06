---
title: Back and out-of-date notes
sidebar_position: 5
description: The "Back to line N" chip and the "This page may be out of date" chip with Refresh.
---

:::warning Live site status
Seen working on a test page only. This build includes the fix for GitHub's current page layout (PR #272), checked on a test page only. Live github.com behaviour is NOT_VERIFIED. If nothing happens, tell us on the [feedback page](../feedback.md).
:::

**Status.**

- **Out-of-date chip and Refresh button: checked on a fixture.** A real-Chrome run on a test page saw the chip appear when a
  page named a different commit, and saw Refresh reload the current address once (`soft-nav-refresh-reloads-current-url-once`,
  PR #274, run 47660337999). Live github.com is NOT_VERIFIED.
- **Back to line N chip: NOT_VERIFIED.** Unit tests only; nobody has seen it work in a real browser.

## Back to line N

**What it does.** After a Go to Definition jump inside the same file, the page scrolls to the definition and shows a small note at the bottom
left: **Back to line N** with a **Back** button. N is the line you jumped from.

**How to use it.** Click **Back**. The page scrolls to line N. Up to 20 jumps are remembered; each click goes back one jump.

**Limits.**

- It remembers the line only, not your scroll position, text selection or panel state.
- A jump to a different file is a normal page load. Use your browser's own Back button for that. The chip never changes the
  address bar or the browser history.
- The chip goes away when you move to another page.

## This page may be out of date, with Refresh

**What it does.** The extension only answers when the page you see and the index agree on the commit. If they disagree, or if
the page was changed by GitHub without a full reload and the extension lost track of it, it refuses to guess and shows a
yellow chip at the bottom right: **This page may be out of date** with a **Refresh** button.

**How to use it.** Click **Refresh**. This reloads the page once. It never reloads by itself.

**What you will see.** After the reload, try your click again. If the chip keeps coming back, see
[Troubleshooting](../troubleshooting.md).

**Limits.**

- It only appears when the extension notices a mismatch. A page that is out of date but looks consistent to the extension is
  not detected.
- Moving between GitHub pages without a full reload (GitHub does this often) is handled as described below. It has not been checked on the live site (NOT_VERIFIED).

## After you open another file without a page reload

GitHub often changes the file on screen without reloading the page (for example when you click a file in the file tree, or use your browser's Back or Forward button). After that, Codebax cannot confirm which commit the page shows. So it sends nothing, does not navigate, and shows **This page may be out of date** with a **Refresh** button.

To use Go to Definition and Find Usages on that file, click **Refresh** or open the file directly (for example from its address). Codebax never reloads the page by itself.

Evidence: an automated real-Chrome run on a test page that simulates this (merged in PR #274; checks `soft-nav-fail-closed`, `soft-nav-refresh-reloads-current-url-once`, `soft-nav-open-file-directly-works`). GitHub's own file tree and Back/Forward on the live site are NOT_VERIFIED.

![A note at the bottom left reading Back to line 4 with a Back button, under a list of three usages.](/img/preview/back-chip-desktop.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site. Screenshot from earlier run 47649735383, not the run of your download.* This image was captured by the screenshot run; the Back note itself has no passing automated check (NOT_VERIFIED).

![A yellow chip at the bottom right reading This page may be out of date, with a Refresh button. The usages list behind it is left over from the test.](/img/preview/stale-chip-desktop.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site. Screenshot from earlier run 47649735383, not the run of your download.*
