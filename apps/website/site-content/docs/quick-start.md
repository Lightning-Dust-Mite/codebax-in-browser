---
title: Quick Start
sidebar_position: 2
description: Install the Codebax in Browser Developer Preview and try Go to Definition on a TypeScript repository.
---

This page takes you from nothing to your first Go to Definition click. Allow about 20 minutes.

**In short:**

1. Download the build with `gh`, check its checksum, unzip it and load it unpacked into a spare Chrome profile (steps 1 to 3).
2. Open a TypeScript file on GitHub, hold Ctrl/Cmd and click a name, then choose **Index this version** (steps 4 and 5).
3. Ctrl/Cmd-click for Go to Definition, Alt-click for Find Usages (steps 6 and 7). Tell us how it went.

:::warning Not checked on the live site
This build includes the fix for GitHub's current page layout (PR #272), checked on a test page only. Live github.com behaviour is NOT_VERIFIED. If nothing happens, tell us on the [feedback page](./feedback.md).
:::

:::warning Developer Preview, controlled testing only
This build is not released and is not in any store. The licence audit needed before wider distribution has not been run, so
please do not pass the build file on. This documentation site is public and anyone may read it; only the preview **build** is for controlled testing. It is TypeScript only. It has been run in a real browser only against a **fixture** (a small
fake GitHub page that automated tests use), not on the live github.com site, your own Chrome or a Mac. Read
[Known limitations](./limitations.md) before you start.
:::

## Words used for status

| Word | Meaning |
|---|---|
| PASS | An automated check saw it work, and there is a record. |
| NOT_VERIFIED | It is built, but nobody has seen it work in the setting that matters. |
| NOT_RUN | A check is planned or exists, and has not been run. |
| NOT_AVAILABLE | Not built, or not in this download. |
| FAIL | A check ran and it did not work. |

## What you need

- **Chrome or another Chromium browser.** The automated checks used Chrome for Testing 158 on Linux. Your own Chrome is
  NOT_VERIFIED.
- **The GitHub command-line tool, `gh`,** signed in. GitHub only lets signed-in users download build files. Install it from
  [cli.github.com](https://cli.github.com), then run `gh auth login` once and follow the prompts. If you prefer not to use `gh`,
  use option B in step 1.
- **A spare Chrome profile.** Do not use your everyday profile. Step 3 shows how.
- **macOS and Linux are the instructions below.** Windows commands are given but are NOT_VERIFIED: nobody on the project has run
  them.

## Build details

The exact build. If the build is replaced, only this block changes.

| Item | Value |
|---|---|
| Artifact name | `chrome-e2e-f0228dc42d04f8519fe39671a9c818ff3b7e30eb` |
| Zip SHA-256 (`codebax-extension-chrome-mv3.zip`) | `45f12db731ec1385f890ad79827f7ec85716f90bc193a73210871158585c9d96` |
| Expires | After 2026-12-13 14:36 UTC (GitHub keeps these for 7 days) |

If the artifact has expired, open a [feedback](./feedback.md) issue titled "New preview build please" and the team will point you to a fresh one. Do not use any other file
unless its checksum matches a value the team gave you.

<details>
<summary>Build details (for developers)</summary>

| Item | Value |
|---|---|
| Repository | `Lightning-Dust-Mite/codebax-in-browser` |
| Code version | Built from head `f0228dc` of pull request #270 (the preview website branch), which contains `main` at `5ff3d2b`. The extension code tree (`e99fcdb`) is identical to `main` at `5ff3d2b`. This is a pull request run: `chrome-e2e` does not run on `main` itself, so no build of `main` exists |
| Hosted CI run | `47661533620` (PASS, verdict PASS in its `report.json`) |
| Zip size | 1,413,080 bytes |
| Extension name and version in `manifest.json` | Codebax in Browser, 0.0.0 (Manifest V3) |
| Permissions in `manifest.json` | `offscreen`; host permission `https://codeload.github.com/*` |
| Browser used by the automated checks | Chrome for Testing 158.0.8127.107, Linux |

</details>

## Step 1. Download the build

This download expires after 2026-12-13 14:36 UTC. After that, open a [feedback](./feedback.md) issue titled "New preview build please".

**Option A, command line.** These lines create a new empty folder and download into it. `gh` unpacks the download for you.

```bash
mkdir codebax-preview && cd codebax-preview
gh run download 47661533620 \
  --repo Lightning-Dust-Mite/codebax-in-browser \
  -n chrome-e2e-f0228dc42d04f8519fe39671a9c818ff3b7e30eb \
  -D .
ls
```

You should see `codebax-extension-chrome-mv3.zip` and `codebax-extension-chrome-mv3.zip.sha256`. The other files (such as
`report.json` and `network-log.json`) are the test run's records. You can ignore them.

**Option B, browser.** Open
[the CI run](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47661533620), scroll to **Artifacts** and
download `chrome-e2e-f0228dc42d04f8519fe39671a9c818ff3b7e30eb`. The browser gives you **one zip that contains the files**,
including the extension zip. Unzip the outer zip into a new empty folder first. The extension zip,
`codebax-extension-chrome-mv3.zip`, stays zipped until step 3.

```bash
# macOS or Linux: replace the file name with the one you downloaded
unzip -d codebax-preview chrome-e2e-f0228dc42d04f8519fe39671a9c818ff3b7e30eb.zip
cd codebax-preview
```

```powershell
# Windows (NOT_VERIFIED)
Expand-Archive chrome-e2e-f0228dc42d04f8519fe39671a9c818ff3b7e30eb.zip -DestinationPath codebax-preview
cd codebax-preview
```

## Step 2. Check the file is the right one

If even one byte of a file changes, its checksum changes. In the folder from step 1:

```bash
# macOS
shasum -a 256 -c codebax-extension-chrome-mv3.zip.sha256

# Linux
sha256sum -c codebax-extension-chrome-mv3.zip.sha256
```

Expect `codebax-extension-chrome-mv3.zip: OK`. If you do not get `OK` (for example `shasum` says "no properly formatted checksum lines"), run
`shasum -a 256 codebax-extension-chrome-mv3.zip` (macOS) or `sha256sum codebax-extension-chrome-mv3.zip` (Linux) and compare the printed value with
`45f12db731ec1385f890ad79827f7ec85716f90bc193a73210871158585c9d96`. On Windows (NOT_VERIFIED), run
`Get-FileHash codebax-extension-chrome-mv3.zip -Algorithm SHA256` in PowerShell and compare the result the same way.

If the result is anything other than `OK` or a match, stop and read [Troubleshooting](./troubleshooting.md). A matching
checksum shows the file is the one the CI run packaged. It is not a signature.

## Step 3. Unzip and load it into a spare Chrome profile

1. Unzip `codebax-extension-chrome-mv3.zip` into a **new, empty** folder.

   Run this from the same folder as step 2:

   ```bash
   unzip -d ../codebax-extension codebax-extension-chrome-mv3.zip
   ```

   Windows (NOT_VERIFIED): `Expand-Archive codebax-extension-chrome-mv3.zip -DestinationPath ..\codebax-extension`.
   Open the new folder and confirm that `manifest.json` is directly inside it, not inside another folder.
2. Start Chrome with a throwaway profile, so nothing touches your normal browsing data.

   ```bash
   # macOS
   open -na "Google Chrome" --args --user-data-dir="$HOME/codebax-test-profile"

   # Linux (the command may be google-chrome-stable or chromium instead)
   google-chrome --user-data-dir="$HOME/codebax-test-profile"
   ```

   ```text
   Windows (NOT_VERIFIED), in Command Prompt:
   "C:\Program Files\Google\Chrome\Application\chrome.exe" --user-data-dir="%USERPROFILE%\codebax-test-profile"
   ```

3. In that new Chrome window, open `chrome://extensions`.
4. Turn on **Developer mode** (top right). Chrome only lets you load an extension from a folder (an "unpacked" extension) when this is on.
5. Choose **Load unpacked** and select the folder you just unzipped into. Keep that folder: Chrome reads the extension from it every time it starts, so deleting or moving it removes the extension.
6. You should see **Codebax in Browser** in the list with no error button. Its version reads `0.0.0`, which is expected
   for a preview. Its description mentions Python; Python is **not** in this download.

No screenshot of the extensions page exists yet.

## Step 4. Choose a TypeScript repository

**Suggested, not yet tested by the project:** [`sindresorhus/ky`](https://github.com/sindresorhus/ky), a small, public HTTP
library written in TypeScript. Its `source` folder has about 30 short files that import from each other. Open
`https://github.com/sindresorhus/ky/blob/main/source/core/Ky.ts` by pasting the address into the address bar, so the page loads fresh. Near the top, `HTTPError` and `NetworkError` are imported
from other files. A good first click is `HTTPError`. Be aware that `ky` writes `.js` in its import lines for files that are really `.ts`; the extension may not follow those lines. Try a use of the name inside a function as well as the import line. Your first attempt is itself part of the test, so tell us what happened.

If you pick your own repository, choose one that is:

- **public** (private repositories are not supported),
- **mostly TypeScript** (other languages do nothing useful),
- **small**, ideally a few hundred files (very large ones can exceed the preview's safety limits; see
  [Limitations](./limitations.md)).

Use a **file page**: an address like `https://github.com/<owner>/<repo>/blob/<branch>/src/something.ts`.

## Step 5. Index the repository version (once per commit)

A **commit** is one saved snapshot of a repository, and a file page shows one commit. The extension needs an **index** for it:
a private lookup table, built on your computer, of where each name is defined. Each commit needs its own index, built once.

1. Hold **Ctrl** (Windows or Linux) or **Cmd** (Mac) and click a name in the code, such as `HTTPError`.
2. You should see a note at the bottom left: **This version is not indexed yet.** with the buttons **Index this version** and
   **Dismiss**.
3. Click **Index this version**, then **Start indexing**. A progress view shows download and indexing steps. **Cancel** stops
   it at any time.
4. Wait for **Indexing complete**.

:::caution This step is NOT_VERIFIED
Downloading a real repository and indexing it in a real browser has not been run yet. The automated checks used a prepared
index. If indexing fails or never finishes, that is useful feedback: see [Troubleshooting](./troubleshooting.md) and
[send feedback](./feedback.md).
:::

![A plain code page for a fake repository, with a note at the bottom left reading This version is not indexed yet and two buttons, Index this version and Dismiss.](/img/preview/not-indexed-offer-desktop.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site. Screenshot from earlier run 47649735383, not the run of your download.* There is no screenshot of the indexing progress view yet.


## Step 6. Try Go to Definition

Hold **Ctrl** (**Cmd** on a Mac) and click a name used in the code. For a first try, click `HTTPError` in `source/core/Ky.ts`; it is imported from another file (not yet tested by the project, so tell us what happens).

**Opened the file from GitHub's file tree, or with your browser's Back or Forward button?** Then the page changed without a reload and Codebax cannot confirm which commit it shows. Press **Refresh** on the yellow note, or open the file directly by its address. Codebax never reloads by itself.

- If it is defined in the **same file**, the page scrolls to it and a **Back to line N** note appears. Click **Back** to
  return.
- If it is defined in **another file**, the browser loads that file at the **exact same commit**, at the line of the
  definition. Use the browser's Back button to return.
- If you see **No definition found.**, the name may come from a library or the standard library. Those are not supported yet.

## Step 7. Try Find Usages

Hold **Alt** (**Option** on a Mac) and click a name that is used in several places, such as `HTTPError`. A panel opens and lists
where the name is used, grouped by file, with line numbers. Press **Escape** to close it. Click a row to jump there.

On Linux, many window managers use Alt-click to move windows. If the click does nothing, change that setting or try another
window manager.

This needs the version to be indexed first (step 5). The list can be partial or say it cannot tell; see
[Find Usages](./user-guide/find-usages.md). Rows and the row jump were seen in an automated run on a fixture (run 47647126048, an earlier run than this download's), not on live github.com.

![A plain page showing three usages grouped under src/main.ts, two rows, and src/util.ts, one row, under the heading Usages in this snapshot.](/img/preview/usages-panel-desktop.png)

*Fixture demonstration: automated test of a fake GitHub page, not the live site. Screenshot from earlier run 47649735383, not the run of your download.* The panel looks plain here because the fixture page is plain; real GitHub pages look different.

## What to do next

- Learn every feature in the [User Guide](./user-guide/index.md).
- Something did not work? Try [Troubleshooting](./troubleshooting.md).
- Read what the extension can see and send in [Security and Privacy](./security-and-privacy.md).
- Tell us how it went, good or bad: [Send feedback](./feedback.md).
