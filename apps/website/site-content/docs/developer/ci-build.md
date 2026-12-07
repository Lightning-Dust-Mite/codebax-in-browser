---
title: Installable build from CI
sidebar_position: 6
---

Developer Preview only. The build is for controlled development and verification. It is not a release, it is not
signed, and the engine and bundled-dependency licence audit has not been run (NOT_RUN). Do not hand it to end users.

The canonical, longer version is
[DEV-BUILD.md](https://github.com/Lightning-Dust-Mite/codebax-in-browser/blob/main/docs/engineering/DEV-BUILD.md).

## What you can get today

| Build | Where it comes from | State |
|---|---|---|
| TypeScript-only zip | The `chrome-e2e` artifact of a hosted pull request run | Available while the 7-day retention lasts |
| Python-capable zip | Packaged by the `chrome-e2e-python` job in `pyright-overlay-build.yml`. Upload is off unless the repository variable `PY_DEV_ARTIFACT_PUBLISH` is `true` | No `py-dev` artifact was found among the 100 most recent repository artifacts on 2026-12-06 (NOT_VERIFIED that one exists) |

## Get the TypeScript-only zip

`chrome-e2e` does not run on a push to `main`. Pick a pull request run whose head tree equals `main`, or start a run
with `workflow_dispatch`.

```sh
gh run list --repo Lightning-Dust-Mite/codebax-in-browser --workflow chrome-e2e --limit 10
gh run download <run-id> --repo Lightning-Dust-Mite/codebax-in-browser -n chrome-e2e-<head-sha> -D <new empty dir>
cd <that dir> && sha256sum -c codebax-extension-chrome-mv3.zip.sha256
```

Treat the download as untrusted: extract it into its own new, empty directory. The sha256 shows the file is the one
that run packaged. It is not a signature, and the zip is not shown to be reproducible (NOT_VERIFIED).

Example: run 47598502976 (head `2346129`) produced a 1,412,707 B zip with sha256
`f54d4f414cb636c19b77b1d2949042e4d80cb670fbe69ea756c641cdcff61623`. Artifacts expire after 7 days, so use the run page
rather than expecting the download to exist.

## Load it

1. Unzip into a new, empty directory. `manifest.json` must be at the top.
2. Open `chrome://extensions`, turn on Developer mode, choose Load unpacked, select the directory.
3. Use a throwaway profile.

Only the hosted harness's pinned Chrome for Testing on Linux is verified. Loading it into your own Chrome, on any
operating system, is NOT_VERIFIED.

## Build it yourself

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @codebax/extension exec wxt prepare
pnpm --filter @codebax/extension build
```

The output directory is `apps/extension/.output/chrome-mv3/`. A local build is not the artifact a CI run packaged;
compare hashes if you need to know whether they match.

## Report sizes honestly

Report the bootstrap, the lazy chunk, the engine and the zip separately, with the tool, command, revision and
environment, and never add them into one number. The measured values with run ids are on the evidence pages.
