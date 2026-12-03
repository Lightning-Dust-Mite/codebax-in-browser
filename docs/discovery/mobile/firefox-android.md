# CIB-62: Firefox for Android WebExtensions and WXT cross-browser build feasibility

Status: DRAFT for review. Authored by the implementing agent; not an independent review. Date: 2026-12-03. Base: `origin/main`
`dd15aee`. Companion: `oss-reuse.md` (CIB-64). Machine-readable: `data/firefox-android.json`. Epic: CIB-59 (mobile requirement
amended 2026-12-03).

## Verdict (read first)

| question | result |
|---|---|
| Can the product run in Firefox for Android at all? | FEASIBLE IN PRINCIPLE (docs-only evidence, NOT_VERIFIED on a device): content scripts on github.com, `runtime.sendMessage` to an event-page background and IndexedDB are all supported; the project's one unportable piece is the `offscreen` document. |
| Biggest blocker | The analyzer host is a Chrome-only `offscreen` document (ADR-0002 decision 4). Firefox has no `offscreen` API and Mozilla has decided not to add one (Bugzilla 1807830 RESOLVED WONTFIX, see D10; also absent from MDN browser-compat-data). The host must move to the Firefox event page (a DOM-capable background document), which changes the runtime topology and the idle-memory story; whether a persistent `scripts` event page can host a Worker for the Python engine host is UNTESTED and is the central feasibility question. This needs an ADR, not just a build flag. |
| Does the current build work for Firefox unchanged? | PREDICTED NO from source reading (A4-A7 below); the Firefox build itself is NOT_RUN (heavy admission refused, section 3). |
| Mobile UX | Net-new: no hover on touch; the intent trigger (`src/intent.ts`) keys on modifier keys / pointer entering code lines. Out of scope here; no precedent in the OSS study. |
| Recommended next step | Spike ticket: Firefox event-page-hosted analyzer (memory, lifetime, cold click) on desktop Firefox first, then Android. Do not widen permissions. |

Everything below states its evidence class: DOC (official documentation read on 2026-12-03), SRC (read from this repo),
RUN (executed here), NOT_RUN.

## 1. Official documentation findings (retrieved 2026-12-03)

| # | finding | evidence | URL |
|---|---|---|---|
| D1 | Firefox for Android supports extensions; unsupported/limited items include `menus`, `commands`, `omnibox`, `sidebarAction`, `bookmarks`, `history`, `sessions`, `windows`, `devtools.*`, `runtime.connectNative`/`sendNativeMessage`, `storage.managed`; `storage.sync` does not sync to the Mozilla account; `tabs` partially. `browserAction`/`pageAction` popups open as an overlay. None of these is used by this repo (SRC: no `browser.*` use other than `runtime.onMessage` and `runtime.id`). | DOC | https://extensionworkshop.com/documentation/develop/differences-between-desktop-and-android-extensions/ |
| D2 | On Android "permissions are granted automatically and the user isn't given the option to deny them." Relevant to permissions UX and to the minimal-permission promise. | DOC | same |
| D3 | Android "kills idle processes to maintain device performance"; Mozilla recommends event pages (non-persistent background scripts). Matches the existing stateless-background design, but an offscreen-like long-lived analyzer host would be killed at will. | DOC | same |
| D4 | Firefox MV3 uses event pages, not service workers. `background.service_worker` is not supported (bug 1573659); `background.scripts` works. From Firefox 121 giving both keys is safe: Firefox uses `scripts`, Chrome uses `service_worker`. | DOC | https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background |
| D5 | Firefox MV3: host permissions are user-grantable/revocable; from Firefox 127 host permissions in `host_permissions` and `content_scripts` are shown in the install prompt; MV3 CSP `script-src` may only be `'self'` and `'wasm-unsafe-eval'`; `web_accessible_resources` supports `matches`/`resources`/`extension_ids`, not `use_dynamic_url`. | DOC | https://extensionworkshop.com/documentation/develop/manifest-v3-migration-guide/ (first 100,000 of 104,706 characters read) |
| D6 | `browser_specific_settings.gecko.id` is required for signing MV3 extensions (AMO does not assign one). `strict_min_version`; `gecko_android` has only min/max version; to be offered on Android the key must exist (`"gecko_android": {}` is enough), otherwise the add-on is desktop-only. `data_collection_permissions` is mandatory for new AMO submissions from 2025-11-03 (`{"required": ["none"]}` expresses no collection). | DOC | https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/browser_specific_settings |
| D7 | Android development: `web-ext` >= 7.12.0, adb from Android Platform Tools, Firefox (Nightly/Beta/release) on the device with USB debugging; `web-ext run -t firefox-android --adb-device <id> --firefox-apk org.mozilla.fenix\|org.mozilla.firefox_beta\|org.mozilla.firefox`. The add-on is installed temporarily. The page does not document installation of an unsigned extension on release Firefox for Android or custom collections. | DOC | https://extensionworkshop.com/documentation/develop/developing-extensions-for-firefox-for-android/ |
| D8 | AMO requires uploading source code for built/minified/bundled extensions; the reviewer rebuilds and the output must have "no differences"; only open-source tools, local builds, a lockfile, README build steps; default reviewer env Ubuntu 24.04.4, Node 24.14.0, npm 11.9.0 (not pnpm: state the pnpm version in the README). | DOC | https://extensionworkshop.com/documentation/publish/source-code-submission/ |
| D9 | Web Navigation API (`window.navigation`, used by `routeWatch.ts`): Firefox 147 (Firefox for Android mirrors Firefox), Chrome 102, Safari 26.2. MDN labels it Baseline 2026 "newly available". Source: browser-compat-data commit `57a953838754769a780422b1374d5f018a68e94f`, `api/Navigation.json`. | DOC | https://developer.mozilla.org/en-US/docs/Web/API/Navigation_API ; https://github.com/mdn/browser-compat-data |
| D10 | `offscreen` extension API: no `webextensions/api/offscreen.json` in browser-compat-data at the commit above (HTTP 404) and no MDN page (HTTP 404). Conclusion: not supported in Firefox, and not planned. Primary source (per the independent review of this PR; not re-fetched by the author): Bugzilla 1807830 "Implement chrome.offscreen", RESOLVED WONTFIX 2022-12-28, comment: "Firefox supports Event Pages in MV3, which already provide access to DOM APIs ... Closing as wontfix"; a 2023-05-08 comment says offscreen "is a Chrome-only API that is subject to change without notice"; see_also w3c/webextensions#170. (An earlier author web search missed this bug.) | DOC (Bugzilla 1807830 + absence) | https://github.com/mdn/browser-compat-data |
| D11 | WXT: `-b firefox`, `-b firefox-android`; `--mv2`/`--mv3`; "Safari and Firefox default to MV2 ... `firefox-android` always uses MV3"; per-entrypoint `include`/`exclude` by browser; `import.meta.env.BROWSER`/`FIREFOX`; manifest can be a function receiving `{browser}`; `wxt zip -b firefox` produces extension zip and sources zip. | DOC | https://wxt.dev/guide/essentials/target-different-browsers.html ; https://wxt.dev/guide/essentials/config/manifest.html ; https://wxt.dev/guide/essentials/publishing.html |

Doc gaps (NOT established from official pages read): the Firefox 127 install-prompt claim and the CSP / `web_accessible_resources` claims in D5 are single-page reads, unverified against Mozilla's release notes; the minimum Firefox for Android version for event pages and persistent-permission APIs; whether a persistent `scripts` event page can host a Worker for the Python engine host (the central feasibility question, untested); whether release Firefox for Android can install an unsigned or
self-distributed add-on without Nightly (D7 page is silent); which Firefox for Android version first supports each API used;
how WXT 0.21.5 emits the Firefox MV3 background key (NOT_RUN: no WXT install was available without the refused heavy install).

## 2. Chromium-only assumptions in the current code

All line references are at `origin/main` `dd15aee`, paths under `apps/extension/`.

| # | assumption | file:line | breaks on Firefox? | reversibility |
|---|---|---|---|---|
| A1 | Permission `offscreen` is the exact required permission list (`sameJson` against `["offscreen"]`). | `wxt.config.ts:13`; `src/gates/manifest-lint.ts:28,73-76` | Firefox: unknown permission, warning at load (web-ext lint); the lint itself would still demand it | Easy: per-target allowlist; the founder decision names `offscreen` for the Chrome build, a Firefox list needs the same authority (permissions narrowing, not widening). |
| A2 | Offscreen document is a required build output (`offscreen.html`) and the whole offscreen lint is wired into the build. | `entrypoints/offscreen/index.html`; `scripts/check-built.ts:16-24,49`; `src/gates/manifest-lint.ts:208-220` | Firefox build would either emit it uselessly or fail check-built if excluded | Medium: needs a Firefox-specific analyzer host (event page) and its own lint rules. Architectural. |
| A3 | Analyzer host topology: ADR-0002 decision 4 places the analyzer in an offscreen document with no network API; the background is a stateless service worker (decision 3). | `docs/discovery/adr/0002-runtime-topology.md`; `entrypoints/background.ts:5-18` | Firefox has no offscreen API; event page is DOM-capable and could host the analyzer, but its lifetime and memory differ | Hard: needs an ADR amendment and measurements (objectives to be demonstrated, not results: idle aggregate incremental memory <= 30 MiB for one tab, reclaim <= 30 s, which ADR-0002 records as not yet demonstrated even on Chromium). |
| A4 | Lint reads `background.service_worker` only; with Firefox's `scripts` key the background bundle lint is silently skipped. | `src/gates/manifest-lint.ts:125-137` | Silent gate bypass (fails open) | Easy: also resolve `background.scripts`; negative-control test. |
| A5 | Manifest top-level allowlist lacks `browser_specific_settings` (required by AMO for MV3). | `src/gates/manifest-lint.ts:11-22` | Lint error on a valid Firefox manifest | Easy: allow it for Firefox targets with a value check (id, min versions, `data_collection_permissions`). |
| A6 | Build output dir hard-coded to `.output/chrome-mv3`; `pnpm build` is `wxt build && check-built` (Chrome only). | `scripts/check-built.ts:1,9`; `package.json` scripts | `.output/firefox-mv3` is never checked | Easy: take the target from an env var / argv. |
| A7 | Manifest lint requires `manifest_version === 3`. WXT defaults Firefox to MV2 unless `--mv3` or target `firefox-android` is used. | `src/gates/manifest-lint.ts:72`; D11 | A plain `wxt build -b firefox` fails the lint on `manifest_version` | Easy: always pass `--mv3` for firefox (or set `manifestVersion: 3` in config). |
| A8 | Comment: modulepreload polyfill disabled because "Chromium 100+ supports modulepreload natively". Firefox has supported `<link rel=modulepreload>` since 115 (not verified here; DOC gap). | `wxt.config.ts:4-6` | Probably no (only matters if the polyfill-free build is run on old Firefox) | Easy. |
| A9 | Sender validation uses `sender.id`, `sender.frameId`, `sender.tab`, `sender.url`. Present in Firefox too (DOC: not individually verified). | `src/messages.ts:40-46`; `entrypoints/background.ts:8-13` | Not expected to break; NOT_VERIFIED | n/a |
| A10 | Soft-nav detection uses only `window.navigation`; stays dormant if absent. | `entrypoints/content.ts:21-27`; `src/routeWatch.ts:22-33` | Dormant (silently) on Firefox < 147 | Medium: fallback needs a spike (see oss-reuse T5). Minor today: Firefox 147 shipped January 2026, so this is mostly a `strict_min_version` setting (>= 147), not a live risk. |
| A11 | WXT's own content-script runtime: `noScriptStartedPostMessage` and the lint's check that exactly one gated `postMessage` exists in the content bundle. | `entrypoints/content.ts:12-14`; `src/gates/manifest-lint.ts:109-117` | Same WXT runtime on Firefox; the regex check is bundler-output dependent | Easy to check once a Firefox build can run (NOT_RUN). |
| A12 | Comments and `domHit.ts` assume real Chromium layout for hit-testing; tests run under happy-dom. | `src/lazy/domHit.ts:21` | Gecko layout differences untested | Needs real Firefox tests (NOT_RUN). |
| A13 | Performance and memory evidence (cold-click, offscreen reclaim, idle budget) exists only from coarse-RSS, mostly headless Chromium 143 probes on one macOS x86_64 machine (CIB-14, CIB-16 sections). It is not release evidence and is not transferable to Gecko/Android. | `docs/discovery/RESULTS.md` (CIB-14/15 and CIB-16 sections) | Not transferable to Gecko/Android | Needs re-measurement. |
| A14 | Install-time grants assumed: content script on `https://github.com/*` and fetch of `https://codeload.github.com/*` assume host permissions are granted. Firefox desktop MV3 lets users revoke host permissions (D5); there is no `permissions.contains` check and no request UX, so a revoked grant means a silent no-op or failed fetch. Android auto-grants (D2). | `wxt.config.ts:13-14`; `src/fetcher.ts`, `entrypoints/content.ts:10` | Desktop Firefox only, when the user revokes | Medium: needs a check plus a request UI under the narrow-permission decision; no new permission. |

No `chrome.*` global is used in `entrypoints/` or `src/` (grep, SRC): WXT's `browser` global is used, which maps to the
polyfill-free `browser` namespace on Firefox. That part is portable.

## 3. Executable results

Nothing in this section is a build or browser result. The executable parts of CIB-62 are NOT_RUN. What was actually done:

| step | outcome | evidence |
|---|---|---|
| Heavy admission (`python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy`) | REFUSE on every attempt, repeatedly over about 25 minutes of polling on 2026-12-03: sustained swap I/O 72.1, 22.1, 38.6, 180.6 MiB/s (threshold 16); once "hysteresis: recovering (0/3, then 1/3 good checks)". | RUN |
| `pnpm install` + `wxt build -b firefox --mv3` + lint of `.output/firefox-mv3` | NOT_RUN: heavy, refused. No existing `wxt@0.21.5` install found under `~/lightning-dust-mite/*/node_modules` to inspect instead. | RUN (search) |
| Playwright Firefox / desktop Firefox | NOT_RUN: the Playwright browsers cache dir (`codebax-toolchain/browsers`) holds only `chromium-1200`, `chromium_headless_shell-1200`, `ffmpeg-1011`; no Firefox in `/Applications`; `web-ext` and `adb` not on PATH. Playwright's patched Firefox also cannot load WebExtensions, so a real Firefox plus `web-ext` would be required (D7). | RUN (listing) |
| Android emulator | NOT_RUN: the Android SDK (`Library/Android/sdk`) exists (3.4 GB: platform-tools, emulator, build-tools) but has no `system-images` and the AVD dir (`.android/avd`) is empty; creating one needs a system image download (likely > 1 GB) and a Firefox APK, both beyond what was authorised without admission. | RUN (listing) |
| Responsive-mode approximation | NOT_RUN. If done later it must be labelled an approximation: desktop Firefox responsive design mode emulates viewport and touch events only, not Android process killing, the Android WebView/Gecko layout, or Fenix permission UX. | n/a |

Nothing resumes automatically after this document is committed. To resume: with an ACCEPT from the admission check, run
`corepack pnpm install --frozen-lockfile --ignore-scripts`, `corepack pnpm --filter @codebax/extension exec wxt prepare`,
then `wxt build -b firefox --mv3` in `apps/extension`, and run the `manifest-lint.ts` functions against
`.output/firefox-mv3` from a scratch script (`scripts/check-built.ts` is hard-coded to `chrome-mv3`, A6). Expected failures
to confirm: A1 (permission list), A4 (background lint skip), A5 (`browser_specific_settings`), A2 (offscreen output).

## 4. WXT feasibility summary (DOC only)

WXT 0.21.5 documents everything needed for a Firefox / Firefox-Android build target: `-b firefox`/`-b firefox-android`,
`--mv3`, per-target manifest function, per-entrypoint `include`/`exclude` (so `entrypoints/offscreen` can be excluded
from the Firefox build and a Firefox analyzer host added), `wxt zip -b firefox` with a sources zip. Gaps: the exact
background key WXT writes for Firefox MV3 and whether `defineBackground`'s event-page output satisfies the stateless
design are unverified (NOT_RUN). Build-side effort estimate for a first Firefox artifact (manifest + lint per target):
small. The analyzer host redesign (A2/A3) is the real cost and is not a build-config task.

## 5. Recommendations

1. Do not start Firefox Android UI work until a spike answers: can the analyzer (including a Worker for the Python engine) run in a
   persistent Firefox `scripts` event page, and what idle memory and reclaim time result on desktop Firefox, against the objectives
   (idle <= 30 MiB aggregate incremental, reclaim <= 30 s; objectives, not yet demonstrated)? Needs ADR amendment.
2. Make the manifest lint and `check-built.ts` target-aware (A1, A4, A5, A6, A7) before any Firefox artifact is produced, with
   negative controls, so the Firefox build cannot pass with a weaker gate.
3. Set `strict_min_version` to at least 147 (Navigation API) and `data_collection_permissions: {required: ["none"]}` once
   the build runs; add `gecko_android: {}`.
4. Defer Safari (needs an Apple account; forbidden by this ticket).
