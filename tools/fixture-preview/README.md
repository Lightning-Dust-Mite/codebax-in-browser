# Fixture preview (CIB-21, plan item P6)

A clearly labelled page that renders the real, currently unwired lazy UI modules against prebuilt, deterministic fixtures, so the
Find Usages panel and the indexing progress/cancel states can be seen and clicked in any desktop browser.

**FIXTURE PREVIEW: mock data, not a working extension, not real-browser verification.** Every card and the sticky top bar say so.

## What it shows

| Card                         | Real module                                | Fixtures                                                                                                                                                                                                                                                |
| ---------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Find Usages panel            | `lazy/usagesView.ts` + `lazy/panelHost.ts` | 45 paged usages (Show more works), partial, none, unknown, loading, unavailable, stale, needs-reload, unindexed, unsupported-language, earlier-not-loaded                                                                                               |
| Indexing progress and cancel | `lazy/indexProgressView.ts`                | idle, starting, downloading / extracting / indexing with real counts and percent, Python phase, complete, partial, failed, cancelled, cancelling, cancel slow to confirm, unavailable, interrupted, busy; plus a scripted Start / Advance / Cancel flow |
| Stale-page chip              | `lazy/staleChip.ts`                        | show / hide                                                                                                                                                                                                                                             |

Callbacks (`onJump`, `onClose`, `onMore`, `onStart`, `onCancel`, `onRefresh`) only append a line to an on-page log. Nothing navigates,
downloads, reloads or stores anything. No `chrome.*` API and no network request is made by the page.

## How to open it

From the repository root (Node >= 22.18, dependencies installed):

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @codebax/extension exec wxt prepare   # writes apps/extension/.wxt/tsconfig.json, which the build reads
node tools/fixture-preview/build.mjs                # writes tools/fixture-preview/out/index.html
```

Then open `tools/fixture-preview/out/index.html` in a browser (double-click, or `open` / `xdg-open`). It is one self-contained file
with the script inlined, so it works from `file://`. The output directory is git-ignored.

The build uses the vite that WXT already pins (the technique of `tools/chrome-e2e/bundle.mjs`); no dependency was added. It is a
local command: no CI workflow runs it, and it is not part of `pnpm build`, the extension bundle, the manifest or the size gate.

## Files

- `fixtures.ts`: pure fixture data and the banner text.
- `main.ts`: the page script (mounts the modules, wires the mock callbacks). `@lazy/...` is a build-time alias for
  `apps/extension/src/lazy`.
- `template.html`: static shell with the banner.
- `build.mjs`: the local build command.

## What is and is not verified

Verified by hosted CI (see the PR): lint of these files, `apps/extension/tests/fixturePreview.test.ts` (each fixture renders the
state it is labelled with, in happy-dom, through the real modules; the banner is in the static shell; typecheck against the real
view types), and the repository quality gates.

NOT_VERIFIED:

- The built page in a real browser: nobody has opened `out/index.html` in CI. Layout, focus rings, keyboard behaviour and visual
  appearance are unchecked.
- `main.ts` and `build.mjs` are not run or type-checked by CI. The build is a local command.
- Anything about the extension itself: these modules are not wired into the content script, service worker or manifest, so this
  page says nothing about GitHub pages, the real indexer, the real client or real-browser behaviour.
