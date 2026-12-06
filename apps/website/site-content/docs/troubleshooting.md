---
title: Troubleshooting
sidebar_position: 4
description: Symptoms, likely causes and fixes for Codebax in Browser.
---

Each entry gives the **symptom**, the likely **cause** and what to **do**. Some causes are guesses because the preview has not
been run on the live site. Where that is true, the entry says so.

## Nothing happens when I click a name

- **Cause.** This build includes the fix for GitHub's current page layout (PR #272), checked on a test page only. Live github.com behaviour is NOT_VERIFIED, so a click that shows nothing may be a real bug. Other causes: the page is not a file page, the file is not TypeScript, or you opened the file without a page reload (see "This page may be out of date" below).
- **Do.** Reload the page, hold Ctrl/Cmd (or Alt for usages) and click a name again. If nothing happens, tell us on the [feedback page](./feedback.md): the address of the page, your Chrome version and what you saw.

## Installing

### The checksum does not say OK

- **Cause.** The download is damaged, or it is a different file from the one in the [Build details](./quick-start.md).
- **Do.** Delete the folder, download again into a new empty folder and check again. If it still fails, do not load the file.
  Tell us through [feedback](./feedback.md) with the run id and the two checksum values (they are not secret).

### `sha256sum: command not found`

- **Cause.** macOS does not include `sha256sum`.
- **Do.** Use `shasum -a 256 -c codebax-extension-chrome-mv3.zip.sha256`.

### `gh run download` says it needs authentication, or the artifact is not found

- **Cause.** Downloading artifacts needs a signed-in GitHub account. Or the artifact has expired (GitHub keeps it 7 days).
- **Do.** Run `gh auth login`, then try again. If the artifact is gone, download from the Actions page (still needs sign-in) or
  ask us for a newer build.

### "Load unpacked" says the manifest is missing or invalid

- **Cause.** You selected the wrong folder, usually one level too high.
- **Do.** Select the folder that contains `manifest.json` directly. Unzip into a new empty folder if unsure.

### The extension loads but Chrome shows an error on its card

- **Cause.** Chrome version too old, or a damaged unzip.
- **Do.** Use a recent Chrome (the checks used version 158). Unzip again. Click the card's **Errors** button and include the
  text in your [feedback](./feedback.md).

## Using it

### Nothing happens when I Ctrl/Cmd-click

Work through these in order.

1. **Are you on a file page?** The address must look like `github.com/<owner>/<repo>/blob/...`. Other pages are ignored.
2. **Is the extension on in your test profile?** Check `chrome://extensions`. Reload the GitHub page after loading it.
3. **Are you clicking a name inside the code lines?** Clicks on links, the file tree or the page margins are left alone.
4. **Right key?** Ctrl on Windows and Linux, Cmd on Mac. Alt (Option) is for Find Usages.
5. **Is it a real, plain click?** Drags and clicks made by other tools do not count.
6. **Is it a language we support?** Only TypeScript. A `.py` file or other languages do nothing useful.

If all of these are right, nothing happening may be a real bug on the live site, which has not been checked. Please
[report it](./feedback.md).

### "This version is not indexed yet."

- **Cause.** The extension has not built an index for this repository at this commit.
- **Do.** Click **Index this version**, then **Start indexing**. See [Index this version](./user-guide/index-this-version.md).
  A new commit (for example after the branch moves on) needs its own index.

### Indexing never finishes, fails, or says "Partial index"

- **Cause.** The repository is large or slow, GitHub is rate limiting anonymous requests (about 60 per hour), the network
  dropped, or the repository is private. Real downloads have not been checked in a real browser, so a failure may also be a
  bug.
- **Do.** Press **Cancel**, wait some minutes and try again. Try a smaller public repository. If it keeps failing, report it with the
  repository name and the message shown.

### "No definition found."

- **Cause.** The name comes from a library, `node_modules` or the standard library, or the extension cannot tell where it is
  defined. It never invents a location.
- **Do.** Nothing. Try a name you know is defined in the same repository.

### "This page may be out of date" and Refresh

- **Cause.** The page and the index do not agree on the commit. This also happens after you open another file without a page
  reload (the GitHub file tree, or your browser's Back or Forward button): Codebax cannot confirm which commit the page shows,
  so it sends nothing, does not navigate, and shows this note.
- **Do.** Click **Refresh**, or open the file directly, and try again. Codebax never reloads the page by itself. That this
  works on the live GitHub site is NOT_VERIFIED (it was checked on a test page only).
- **Still there?** If the chip keeps returning on the same page, [report it](./feedback.md).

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
