---
title: Quick Start
sidebar_position: 2
description: Install the Codebax in Browser Developer Preview and try Go to Definition and Find Usages.
---

This page takes you from nothing to your first Go to Definition click. Allow about 15 minutes.

:::warning Developer Preview, controlled testing only
This build is not released and is not in any store. The licence audit needed before wider distribution has not been run, so
please do not pass the file on to other people. It is TypeScript only, and it has been run in a real browser only against a
**fixture** (a small fake GitHub page used by automated tests), not against the live github.com site. Read
[Known limitations](./limitations.md) before you start.
:::

## What you need

- Google Chrome or another Chromium browser. The automated checks used Chrome for Testing 158 on Linux. Your own Chrome on
  your own computer has **not** been tested (status: NOT_VERIFIED).
- A GitHub account that is signed in to the `gh` command-line tool, because GitHub only lets signed-in users download build
  artifacts. Run `gh auth login` once if you have not used `gh` before. If you prefer, you can download the same file from the
  Actions page in your browser (step 1, option B).
- A spare Chrome profile. Do not use your everyday profile. See step 3.

## Build details

This block is the one place that names the exact build. If the build is replaced, only this block changes.

| Item | Value |
|---|---|
| Repository | `Lightning-Dust-Mite/codebax-in-browser` |
| Code version | `main` at commit `8c194cb` (the extension code is identical to the checked build below) |
| Hosted CI run | `47601998438` |
| Artifact name | `chrome-e2e-f3a080b373899e5206d02411f2d1464b0b5df31a` |
| Zip file | `codebax-extension-chrome-mv3.zip` |
| Zip SHA-256 | `ed890ca0c9ff001ba1701874c5c6af8ee19abbabc50ae106b71d2e070818b7b8` |
| Browser used by the automated checks | Chrome for Testing 158.0.8127.107, Linux |
| Artifact expires | 2026-12-13 (GitHub keeps these for 7 days) |

If the artifact has expired, ask the project team for a newer one through [feedback](./feedback.md). Do not use a different
file unless you check its checksum against a value the team gave you.

## Step 1. Download the build

**Option A, command line.** Run these three lines. They create a new empty folder and download into it.

```bash
mkdir codebax-preview && cd codebax-preview
gh run download 47601998438 --repo Lightning-Dust-Mite/codebax-in-browser -n chrome-e2e-f3a080b373899e5206d02411f2d1464b0b5df31a -D .
ls
```

You should see `codebax-extension-chrome-mv3.zip` and `codebax-extension-chrome-mv3.zip.sha256` in the list, with other files
that record the test run.

**Option B, browser.** Open
[the CI run](https://github.com/Lightning-Dust-Mite/codebax-in-browser/actions/runs/47601998438), scroll to **Artifacts**,
download `chrome-e2e-f3a080b373899e5206d02411f2d1464b0b5df31a` and unzip it into a new empty folder.

## Step 2. Check the file is the right one

A checksum is a short fingerprint of a file. If even one byte changed, the fingerprint changes. In the folder from step 1:

```bash
# macOS
shasum -a 256 -c codebax-extension-chrome-mv3.zip.sha256

# Linux
sha256sum -c codebax-extension-chrome-mv3.zip.sha256
```

You should see `codebax-extension-chrome-mv3.zip: OK`. Also compare the value in the `.sha256` file with the SHA-256 in
the Build details table. If the result is anything other than `OK`, stop and read
[Troubleshooting](./troubleshooting.md). A matching checksum shows the file is the one the CI run packaged. It is not a
signature and does not prove the build is safe to use outside a test profile.

## Step 3. Unzip and load it into a spare Chrome profile

1. Unzip `codebax-extension-chrome-mv3.zip` into a **new, empty** folder, for example `codebax-extension`. Open the folder
   and confirm that `manifest.json` is directly inside it, not inside another folder.
2. Start Chrome with a throwaway profile, so nothing touches your normal browsing data. Pick the line for your system and
   change the folder path if you like.

   ```bash
   # macOS
   open -na "Google Chrome" --args --user-data-dir="$HOME/codebax-test-profile"

   # Linux
   google-chrome --user-data-dir="$HOME/codebax-test-profile"
   ```

3. In that new Chrome window, open `chrome://extensions`.
4. Turn on **Developer mode** (top right).
5. Choose **Load unpacked** and select the folder you just unzipped into.
6. You should see **Codebax in Browser** in the list, with no error button. Its version reads `0.0.0`. That is expected for
   a preview.

*Screenshot pending: the extensions page with the extension loaded. See the
[screenshot list](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/PREVIEW-SCREENSHOTS.md).
Not verified.*

## Step 4. Choose a TypeScript repository to try

Pick a **public** repository that is mostly TypeScript and is small, ideally a few hundred files. Very large repositories can
exceed the preview's safety limits (see [Limitations](./limitations.md)). Private repositories are not supported.

The project team has not published a tested example repository. Any repository you pick, including a well-known one, has
**not** been checked on live github.com, so treat your first attempt as part of the test. Good candidates are small
open-source libraries written in TypeScript.

Open a **file page** of that repository, that is, a page whose address looks like
`https://github.com/<owner>/<repo>/blob/<branch>/src/something.ts`. Choose a `.ts` file that calls a function defined in
another file.

## Step 5. Index the repository version (first time only)

The extension needs a local index, a private lookup table of where every name is defined. It builds this on your computer.
It has to do this once for each repository version (each commit) you want to navigate.

1. Hold **Ctrl** (Windows or Linux) or **Cmd** (Mac) and click a function name in the code.
2. You should see a small note at the bottom left: **This version is not indexed yet.** with the buttons **Index this
   version** and **Dismiss**.
3. Click **Index this version**, then click **Start indexing**. A progress view shows download and indexing steps. Click
   **Cancel** at any time to stop.
4. Wait for **Indexing complete**.

:::caution This step is NOT_VERIFIED
Downloading a real repository and indexing it inside the extension has not been run in a real browser yet. The automated
checks used a prepared index for a fixture page instead. If indexing fails or never finishes, that is useful feedback: see
[Troubleshooting](./troubleshooting.md) and [send feedback](./feedback.md).
:::

*Screenshot pending: the "This version is not indexed yet." note and the indexing progress view. Not verified.*

## Step 6. Try Go to Definition

Hold **Ctrl** (or **Cmd** on a Mac) and click the name of a function or variable that is used in the code.

- If it is defined in the **same file**, the page scrolls to it and a **Back to line N** note appears. Click **Back** to
  return.
- If it is defined in **another file**, the browser loads that file at the **exact same commit**, with the definition's
  line selected. Use the browser's Back button to return.
- If you see **No definition found.**, the name may come from a library or the standard library. Those are not supported yet.

## Step 7. Try Find Usages

Hold **Alt** (Option on a Mac) and click the name of a function. A panel lists the places where that name is used, grouped by
file. Click a row to jump there, or press **Escape** to close the panel. If the list is long, use **Show more**.

:::caution Find Usages is NOT_VERIFIED on this build
In the latest automated real-Chrome run, the check that the usages panel appears did not pass: the result was NOT_VERIFIED,
not FAIL. An earlier run before a later change had it passing. Please tell us what you see. See
[Known limitations](./limitations.md).
:::

*Screenshot pending: the Find Usages panel. Not verified.*

## What to do next

- Learn every feature in the [User Guide](./user-guide/index.md).
- Something did not work? Try [Troubleshooting](./troubleshooting.md).
- Read what the extension can see and send in [Security and Privacy](./security-and-privacy.md).
- Tell us how it went: [Send feedback](./feedback.md).
