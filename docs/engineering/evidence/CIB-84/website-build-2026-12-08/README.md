# CIB-84 website production build: verification record (2026-12-08)

Status: **PASS** for build, typecheck, `check:output`, tagline absence in the website, and rendering at the pages and widths listed below. **NOT_VERIFIED**: a CI job (none exists; see Proposal), pixel-level content of the bundled screenshots, every page (only three were viewed).

## Subject

- Tested commit: `6a7e3bad32fa3c65b9533f351624d9c1cf0a8139` (`origin/mvp-1.0`, merge of PR #321). Fresh worktree, no local changes to `apps/website`.
- Machine: macOS 15.7.9 (24G830) x86_64; Node v24.20.0; pnpm 12.25.1; Docusaurus 3.10.2 (from `apps/website/package.json`).
- Browser: Playwright MCP Chromium, user agent `Chrome/158.0.0.0`, headless-driven, viewports 1280x800 (desktop) and 390x844 (mobile), `prefers-color-scheme` emulated light and dark.
- Label of every screenshot: **local static build** (served from `apps/website/.output` on `127.0.0.1:3411`, stopped afterwards). Not the live site; no site is deployed.

## Commands, expected and observed

| Step | Command | Expected | Observed |
|---|---|---|---|
| Install | `pnpm install --frozen-lockfile --ignore-scripts --offline` | lockfile satisfied from the local store | exit 0, 1268 packages, 100% reused |
| Typecheck | `pnpm --filter @codebax/website typecheck` | no errors | exit 0 |
| Build | `pnpm --filter @codebax/website build` (`docusaurus build --out-dir .output`; `onBrokenLinks` throws) | build completes, no broken links | exit 0, server and client compiled, "Generated static files" (about 24 s wall clock), 38 HTML files |
| Output check | `pnpm --filter @codebax/website check:output` | no remote scripts, stylesheets or analytics hosts | `check:output ok (102 files)` |
| Tests, lint | none defined in `apps/website` (scripts: typecheck, build, start, serve, check:output) | n/a | NOT_RUN: nothing to run. The root `pnpm lint` (biome) covers its markdown and TS files |

`apps/website/.output` is gitignored and was not committed.

## Pending-decision tagline

The string `IDE-grade navigation. Without the IDE footprint.` (case-insensitive search for `IDE-grade` and `IDE footprint`) is **absent** from `apps/website` source, `site-content`, `static` and the built `.output`: PASS. The site tagline is "Local-first go to definition and find usages for TypeScript on GitHub. Developer Preview.". Limitation: text inside raster screenshots was not OCR-checked; the SVGs and image file names contain no such text.

The string **does** appear outside the website, which this record does not change: `README.md` line 2, root `package.json` `description`, `apps/extension/wxt.config.ts` line 55 (the extension manifest description), `docs/discovery/mobile/ux-spec.md` (lines 7, 482). `docs/engineering/DEV-BUILD.md` line 95 contains only the words "IDE-grade navigation" in another sense. Whether these must change is the pending decision's owner, not this PR.

## Rendering

Pages: home `/`, Quick Start `/docs/quick-start/`, ADR index `/docs/adr/`. Light and dark each at desktop and mobile width: 12 JPEGs in this directory (`<page>-<light|dark>-<desktop|mobile>.jpg`, viewport only, each under 300 KB).

Observed: the colour scheme follows `prefers-color-scheme` (`data-theme` read as `light` and `dark` as emulated); text is legible in both; at 390 px the navbar collapses to a menu and `scrollWidth` equals the viewport width (390) on all three pages, so no page-level horizontal scroll. Home and Quick Start images are visible at mobile width. On desktop the ADR index table is wider than the content column and is clipped at the right edge of the viewport screenshot (it is scrollable inside its container); that is a minor layout observation, not checked further.

Third party and privacy: screenshots show only site content built from this repository; the Quick Start images inside them are the CIB-146 images (public `sindresorhus/ky`, MIT; attribution in `site-content/docs/notices.md`; record in `docs/engineering/evidence/CIB-146/quick-start-screenshots/README.md`). No personal data, tokens or local paths appear in the captures. The Playwright browser was shared with another session; only its own tab was used.

## Proposal (CI)

No CI job builds the website. `docs/engineering/proposals/website-ci.workflow.yml` already exists and was not duplicated; its status header is updated to note that its steps (frozen install, typecheck, build, `check:output`) were run locally with exit 0. The job itself is still NOT_VERIFIED because `.github/workflows/**` is protected: adopting it is an owner action.

## Reproduce

```
git worktree add <dir> origin/mvp-1.0 && cd <dir>
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @codebax/website typecheck
pnpm --filter @codebax/website build
pnpm --filter @codebax/website check:output
python3 -m http.server 3411 --bind 127.0.0.1 --directory apps/website/.output
```
