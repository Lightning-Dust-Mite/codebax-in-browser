---
title: Troubleshooting
sidebar_position: 4
description: Symptoms, likely causes and fixes for Codebax in Browser.
---

Each entry gives the **symptom**, the likely **cause** and what to **do**. Some causes are guesses because the preview has had only one
live test, on a Mac. Where that is true, the entry says so.

## Nothing happens when I click a name

- **Cause.** The version may not be indexed yet, or you have not reloaded the page after indexing. Also check you are on a file page in Chrome on a Mac, and that the file is TypeScript.
- **Do.** Follow steps 3 to 5 of the [Quick Start](./quick-start.md) on the test file. If it still shows nothing, tell us through [feedback](./feedback.md) which page you tried.

## Installing

### The checksum does not match

- **Cause.** The file is damaged, or it is a different file from the one in the [Build details](./quick-start.md).
- **Do.** Delete the folder, get the file again and check again with `shasum -a 256 extension.tar.gz`. If it still differs, do not load it. Tell us through [feedback](./feedback.md) with both checksum values (they are not secret).

### `tar` says the file is not in gzip format

- **Cause.** The download is incomplete or is not the right file.
- **Do.** Get the file again and check its checksum first.

### "Load unpacked" says the manifest is missing or invalid

- **Cause.** You selected the wrong folder, usually one level too high.
- **Do.** Select the folder that contains `manifest.json` directly. Extract into a new empty folder if unsure.

### The extension loads but Chrome shows an error on its card

- **Cause.** Chrome version too old, or a damaged extract.
- **Do.** Use a recent Chrome (the live test used Chrome for Testing 143 on macOS). Extract again. Click the card's **Errors** button and include the
  text in your [feedback](./feedback.md).

## Using it

### Nothing happens when I Cmd-click

Work through these in order.

1. **Are you on a file page?** The address must look like `github.com/<owner>/<repo>/blob/...`. Other pages are ignored.
2. **Is the extension on in your test profile?** Check `chrome://extensions`. Reload the GitHub page after loading it.
3. **Are you clicking a name inside the code lines?** Clicks on links, the file tree or the page margins are left alone.
4. **Right key?** Cmd-click on a Mac for Go to Definition. Alt (Option) is for Find Usages. Windows and Linux were not checked.
5. **Is it a real, plain click?** Drags and clicks made by other tools do not count.
6. **Is it a language we support?** Only TypeScript. A `.py` file or other languages do nothing useful.

If all of these are right, nothing happening may be a real bug. Please
[report it](./feedback.md).

### "This version is not indexed yet."

- **Cause.** The extension has not built an index for this repository at this commit.
- **Do.** Click **Index this version**, then **Start indexing**. See [Index this version](./user-guide/index-this-version.md).
  A new commit (for example after the branch moves on) needs its own index.

### Indexing never finishes, fails, or says "Partial index"

- **Cause.** A "Partial index" result is **normal** for a project whose `tsconfig` extends a package that is not in the repository (for example `ky`, used in the Quick Start). It is not a failure: results are limited and labelled partial. For a real failure, the repository may be large or slow, GitHub may be rate limiting anonymous requests (about 60 per hour), the network may have dropped, or the repository is private. One real download and index completed in the live test (2026-12-07, one small repository), so larger repositories are untested and a failure may also be a bug.
- **Do.** Press **Cancel**, wait some minutes and try again. Try a smaller public repository. If it keeps failing, report it with the
  repository name and the message shown.

### "No definition found."

- **Cause.** The name comes from a library, `node_modules` or the standard library, or the extension cannot tell where it is
  defined. It never invents a location.
- **Do.** Nothing. Try a name you know is defined in the same repository.

### "This page may be out of date" and Refresh

- **Cause.** The page and the index do not agree on the commit, or GitHub changed the page without a full reload and the
  extension lost track.
- **Do.** Click **Refresh** (or reload the page yourself) and try again. If the chip keeps returning on the same page,
  [report it](./feedback.md).

### "This page is out of date. Reload it to navigate."

- **Cause.** The same as the chip above, shown in the usages panel or indexing view.
- **Do.** Reload the page.

### "Go to definition is unavailable." or "Navigation may not have completed."

- **Cause.** The extension refused the answer for safety (for example the answer named another commit), or the
  background part was not running.
- **Do.** Reload the page and try again. If it persists, [report it](./feedback.md).

### Find Usages says "Usages could not be determined for this symbol."

- **Cause.** The extension cannot tell where the name comes from, or it comes from outside the repository (the standard library
  or `node_modules`). It never guesses.
- **Do.** Try a name defined in the same repository and used in several files. If a name that should work says this, please
  [tell us](./feedback.md).

### Find Usages says "Partial results"

- **Cause.** The index skipped some files (for example very large ones), so the list may be missing usages.
- **Do.** Nothing. Treat the list as a lower bound.

### Find Usages does not open a panel at all

- **Linux:** your window manager may take Alt-click for moving windows. Change that setting.

- **Cause.** The version may not be indexed (then you get the indexing view), or you used the wrong key.
- **Do.** Hold Alt (Option on Mac) and click a name in the code lines of an indexed version. If still no panel or indexing view
  appears, please [tell us](./feedback.md) with your Chrome version and operating system.

### The page looks slow or my computer is busy

- **Cause.** Indexing is working. It is limited to one job and has time limits. Performance on real computers has not been
  measured.
- **Do.** Press **Cancel** in the indexing view. Close other heavy tabs. Report large slowdowns.

## Storage

### I want to remove everything the extension stored

Open the extension's options page (see [Index storage](./user-guide/index-storage.md)) and choose **Clear all**. Or remove
the extension in `chrome://extensions`.

### The repository is too large, or private

- **Cause.** Safety limits (about 64 MB download, 256 MB unpacked) stop very large repositories. Private repositories are
  not supported: there is no sign-in.
- **Do.** Use a smaller public repository.
