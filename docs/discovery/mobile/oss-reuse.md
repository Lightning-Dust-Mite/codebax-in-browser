# CIB-64: OSS reuse study for the cross-browser / mobile requirement

Status: DRAFT for review. Authored by the implementing agent; not an independent review. Date: 2026-12-03.
Data: `docs/discovery/mobile/data/oss-reuse.json` (machine-readable copy of the tables below).

Scope: how comparable open-source GitHub browser extensions handle (a) Firefox / Safari builds, (b) GitHub DOM drift,
(c) soft-navigation (Turbo / PJAX / React) detection, (d) mobile detection, (e) permissions UX. Output: a REUSE / ADAPT /
REJECT decision per technique. Related: `firefox-android.md` (CIB-62), epic CIB-59.

## Method and limits

Shallow clones (`--depth 1`) of the default branch were made into a scratch directory on 2026-12-03 and read with grep and
by hand. No code was executed, no extension was installed, nothing was copied. Findings are source-reading evidence at the
pinned commit, not behavioural evidence on a live github.com. Whatever is not listed under "inspected" below was not read.

Licence discipline: the product is Apache-2.0. **No code is copied from any project below.** Techniques are re-implemented
from the described idea. Copying or vendoring any file needs a separate ADR recording the licence compatibility; none exists.
"Idea reuse" of an AGPL project is permitted only as a general technique the study describes in our own words; no file of
Octotree was copied.

| project | repo | licence (file read) | commit studied | commit date | status |
|---|---|---|---|---|---|
| Refined GitHub | github.com/refined-github/refined-github | MIT (`license`; GitHub API: MIT) | `06d22eeac079e507b95604b770b936dd96e7a1e2` | 2026-11-30 | active, 32.6k stars |
| Gitako | github.com/EnixCoda/Gitako | MIT (`LICENSE`; API: MIT) | `a4c7ac87619279d9b89f473270f73c93367296d8` | 2026-11-19 | active, 2.6k stars |
| Octotree | github.com/ovity/octotree | AGPL-3.0 (`LICENSE`; API: AGPL-3.0) | `470747c7007c8335981ea7a10a631bbf9bbb11f7` | 2023-09-30 | public source stale since 2023; legacy code only |
| Sourcegraph browser extension | github.com/sourcegraph/sourcegraph-public-snapshot, `client/browser/` | repo root: enterprise licence except directories with a superseding licence; `client/browser/LICENSE` is Apache-2.0 (header read) | `c864f15af264f0f456a6d8a83290b5c940715349` | 2024-08-22 | repo archived 2024-09-02 |

`github.com/sourcegraph/browser-extension` does NOT exist (GitHub API 404 on 2026-12-03); the extension lives in the
archived monorepo snapshot above. Per ADR-0001 the Sourcegraph extension only opens Sourcegraph and is not local-first; it is
studied for build structure and DOM fixtures only. GitHub-Dark-style (userstyles) was not studied: it is CSS-only and has no
navigation or build logic relevant here.

Not inspected: Safari/Xcode packaging of Gitako beyond the existence of a `Safari/` directory; any runtime telemetry; the
licences of Refined GitHub's `webext-*` helper packages (author-maintained npm packages; licences NOT verified here, so they
are not recommended as dependencies without a separate licence and dependency review per the founder's dependency decision).

## Findings per question

### (a) Firefox / Android / Safari builds

| project | technique (source evidence) |
|---|---|
| Refined GitHub | ONE `source/manifest.json` for all browsers. Contains `background: {service_worker, scripts: [same file]}` (MDN-recommended dual key), `browser_specific_settings.gecko` with `id`, `strict_min_version: 133.0`, `data_collection_permissions: {required: ["none"]}`, `gecko_android: {strict_min_version: "133.0"}` and a `safari` block (18.2). README: "including Firefox Android" and "Mac, iOS and iPadOS". Safari is built by an Xcode project in `safari/` plus `build/prepare-safari-release.sh` (tag checkout, version bump, `npm run build`), i.e. a manual, macOS-only packaging step. Bundler: tsdown; `build/verify-bundle.ts` asserts the number of emitted feature files within a tolerance. |
| Gitako | One manifest in `src/manifest.json` (MV3, `background.service_worker`); `webpack.config.ts` rewrites it per target (`default`, `firefox`, `safari`): Firefox gets `background.scripts` and loses `service_worker`, plus a `gecko.id`; Safari deletes `background` and `optional_permissions`. Ships `firefox-shim.js` and `browser-polyfill.js` as content scripts. `web-ext run` for Firefox debugging; a separate `dist-firefox` zip. No `gecko_android` key was found. |
| Octotree | gulp tasks per browser (`chrome`, `opera`, `firefox`), legacy pre-MV3 layout. Not a model for MV3. |
| Sourcegraph | `manifest.spec.json` with `background.scripts` (no service worker), `gecko.id`, `optional_permissions` for arbitrary hosts (self-hosted instances). |

### (b) GitHub DOM drift defences

| project | technique |
|---|---|
| Refined GitHub | Features are small single-purpose modules (about 308 files under `source/features`, including CSS), each gated by URL predicates (helpers under `source/github-helpers`; not read in detail), initialised with an `AbortSignal` that is aborted on navigation. An error catcher is installed globally (`catchErrors` in `feature-manager.tsx`); per-feature isolation was not verified. A public CSV of broken features (`build/broken-features.ts` reads `refined-github/yolo/broken-features.csv`) lets a release disable a feature known to be broken without removing it. Policy file `agents.md`: a change is only "verified" when demonstrated on the real github.com; fixtures and mocked DOM are explicitly not accepted as proof. |
| Gitako | Selector-heavy platform adapter (`src/platforms/GitHub`), a `MutationObserver` helper in `src/utils/DOMHelper.ts`. No drift-specific defence found. |
| Sourcegraph | Large archive of saved real GitHub / GHE HTML pages as test fixtures (`client/browser/src/shared/code-hosts/github/__fixtures__`) with snapshot tests of the code-host adapter. |

### (c) Soft-navigation detection

| project | technique |
|---|---|
| Refined GitHub | Listens to Turbo events on `document`: `turbo:before-fetch-request` and `turbo:visit` to tear down; `turbo:render` and a React-page event `soft-nav:react-done` (also `soft-nav:payload`) to re-run. Comment in source: React navigations do not fire the Turbo events, so the previous run must be stopped separately. Depends on GitHub-internal event names. |
| Gitako | `pjaxMode` setting: native or the `pjax-api` library. Legacy. |
| Octotree | `pjax:start/end` jQuery events plus a `MutationObserver` on the pjax container. Legacy (pre-Turbo). |
| This repo today | `apps/extension/src/routeWatch.ts` uses only the web Navigation API `currententrychange`, no polling, and stays dormant when the API is absent (CIB-27). |

MDN browser-compat-data (commit `57a953838754769a780422b1374d5f018a68e94f`, read 2026-12-03) lists `Navigation` as
added in Firefox 147 (Firefox for Android mirrors), Chrome 102, Safari 26.2. So the existing route watcher works on Firefox
only from 147; on older Firefox it is permanently dormant (silent feature loss, not an error).

### (d) Mobile detection

| project | technique |
|---|---|
| Refined GitHub | No viewport-based mobile mode. Uses `isMobileFirefox()` from `webext-detect` in `source/helpers/safe-create-tab.ts` to avoid `openerTabId` (unsupported on Android), and CSS-only responsive fixes (`mobile-tabs.css`). No touch-gesture UX. |
| Gitako, Octotree, Sourcegraph | No mobile handling found (grep for mobile/android hit only an icon-name table in Gitako). |

None of the studied projects provides a touch interaction model for code navigation. That part of the mobile requirement has
no precedent to reuse; it is net-new design (hover cannot exist on touch).

### (e) Permissions UX

| project | technique |
|---|---|
| Refined GitHub | Narrow required hosts (`github.com`, `api.github.com`), broad `optional_host_permissions: ["*://*/*"]` for GitHub Enterprise, and `webext-permission-toggle` (a context-menu "Enable on this domain" item; needs `contextMenus`, `activeTab`, `scripting`). `chrome.permissions.contains` is checked in the background. A comment notes Safari may reset base permissions, which the code re-checks. |
| Gitako | Same shape: `optional_host_permissions: ["*://*/*"]`, plus `*.sentry.io` and its own domain as required hosts (telemetry). |
| Sourcegraph | `optional_permissions` for arbitrary hosts. |

## Decisions per technique

Our constraints that decide most rows: founder decision 2 (permissions exactly `offscreen` and
`https://codeload.github.com/*`, no telemetry, anything broader needs separate authorization) and the manifest lint that
enforces it.

| # | technique | source | decision | reasoning |
|---|---|---|---|---|
| T1 | Dual-key background (`service_worker` + `scripts`) in one manifest | Refined GitHub; MDN | ADAPT | MDN documents it; Firefox 121+ handles it. Our manifest lint reads only `background.service_worker`, so it must be extended (see firefox-android.md). Re-implement in `wxt.config.ts`, not copied. |
| T2 | Per-target manifest rewrite in the bundler (delete/replace keys per browser) | Gitako webpack; WXT does this natively | ADAPT | Use WXT's manifest function / `-b` targeting instead of hand-rolled rewriting. |
| T3 | `gecko` id + `strict_min_version` + `data_collection_permissions: {required:["none"]}` + `gecko_android` | Refined GitHub; MDN | REUSE (as a documented pattern; our own values) | Facts from the platform docs, not code. Min version for us is driven by Navigation API (147), see firefox-android.md. |
| T4 | `verify-bundle.ts` style output-shape assertion | Refined GitHub | ADAPT | We already have `check-built.ts`; extend it per target rather than adopt. |
| T5 | Turbo event listening (`turbo:*`, `soft-nav:*`) | Refined GitHub | REJECT as primary, ADAPT as fallback | Undocumented GitHub internals that already changed once (React pages). Keep Navigation API as primary (Firefox >= 147). A fallback for older Firefox may listen to `turbo:render` / `soft-nav:*`, behind the same dormant gate and without polling; needs a spike and an ADR amendment first. |
| T6 | `MutationObserver` on a pjax container | Octotree | REJECT | Legacy; violates the no-observer-while-idle budget unless tightly scoped; AGPL source, idea only. |
| T7 | Per-feature `AbortSignal` torn down on navigation | Refined GitHub | ADAPT | Matches our dormant-bootstrap model; use for the lazy chunk lifecycle on route change. |
| T8 | URL-predicate gating of features | Refined GitHub | REUSE (idea) | We already do this in `src/route.ts`. |
| T9 | Public broken-feature kill switch (CSV fetched at build time) | Refined GitHub | REJECT | Needs network at build/run time and a hosted file; conflicts with local-first and no-telemetry. A build-time local list is fine but premature. |
| T10 | Saved real GitHub HTML fixtures + snapshot tests of the DOM adapter | Sourcegraph | ADAPT | Strongest cheap drift defence. We have `githubDom.test.ts` on synthetic DOM; add captured real pages (own captures, not copied fixtures; check GitHub ToS and privacy) plus a scheduled live-DOM canary. Needs a ticket. |
| T11 | "Verified only on real github.com" PR rule | Refined GitHub `agents.md` | REUSE (policy idea) | Consistent with our benchmarks being headed real-browser runs. |
| T12 | `isMobileFirefox()` (`webext-detect`) | Refined GitHub | REJECT as dependency, ADAPT as feature detection | New dependency needs founder approval; licence unverified. Prefer capability detection (`matchMedia('(pointer: coarse)')`, `navigator.maxTouchPoints`) in our own code. User-agent sniffing is a last resort. |
| T13 | Optional broad host permission + permission-toggle context menu (GHES support) | Refined GitHub, Gitako | REJECT for now | Violates founder decision 2 and the lint (`optional_host_permissions` forbidden). Revisit only with a separate authorization. |
| T14 | `permissions.contains` re-check after install because Safari may drop base permissions | Refined GitHub | ADAPT (Safari only) | Relevant only if Safari ships; Firefox Android grants permissions automatically per Mozilla docs. |
| T15 | Safari packaging via manual Xcode project | Refined GitHub | DEFER | Needs macOS, Apple developer account (forbidden by this ticket's constraints). `xcrun safari-web-extension-converter` was not run. |
| T16 | Vendoring any source file | all | REJECT | No licence ADR exists; the only candidate with a compatible licence (MIT/Apache) offers nothing we cannot write in a few lines. |
| T17 | Touch interaction model for code navigation | none | NO PRECEDENT | Net-new design under epic CIB-59. |

## Open items

1. Dependency approval is a founder matter if any `webext-*` helper is wanted; not requested here.
2. T10 and the older-Firefox fallback in T5 need tickets; neither is created by this document.
3. Re-verify commit pins before relying on any row: all four projects change often (Refined GitHub weekly).
