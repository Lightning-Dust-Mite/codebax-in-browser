# CIB-59: Mobile feasibility matrix (December 2026)

Status: **evidence audit and plan, 2026-12-08. Feasibility is not product support.** Nothing here commits the product to a mobile
browser, a date, a store or a spend. READY_FOR_RELEASE is false. MVP 1.2 stays a CANDIDATE: the CIB-60 entry condition ("MVP 1.1 released
AND the mobile feasibility epic accepted with evidence") is kept in its stricter reading, blocking development entry as well
(`docs/engineering/VERSION-DAG.md` section 3). This document is CIB-59 (MVP0 feasibility) work. It is not CIB-69 or 1.2 work, and it
adds no product code.

Base: `mvp-1.1@2bbbf91b`. It was chosen because the evidence this matrix cites lives only there: the Firefox Worker analyzer host
(#337, #338), ADR-0008 sections 13 to 15 and `docs/engineering/evidence/CIB-152/`. The 1.2 candidate's recorded source branch is also
`mvp-1.1` (VERSION-DAG). MVP0 has no branch, and `mvp-1.2` must not exist yet.

Author: the implementing agent. This is not an independent review.

## 1. Status vocabulary

| Status | Meaning here |
|---|---|
| `KNOWN` | Established by a cited primary source (DOC), by reading this repository (SRC) or by a run (RUN, with its environment label). The label limits what it proves: a `DESKTOP_REAL` or `DESKTOP_THROTTLED` result is never a mobile fact |
| `NOT_VERIFIED` | No primary source and no run on that platform. Proxy evidence (desktop Firefox for Firefox Android, for example) is named, but it does not change the status |
| `DESKTOP_EMULATION` (run label, not a status) | A desktop browser given synthesised touch input and, where stated, overridden pointer prefs (X3). Like `DESKTOP_THROTTLED` it is not a device and supports no mobile fact; it only shows what our own code does with such events |
| `BLOCKED` | The question cannot be answered without something outside this machine's authorization: an owner action, a purchase (never made), a deferred install, or a platform with no extension runtime |

Mapping to the CIB-59 acceptance vocabulary (FEASIBLE / NOT_FEASIBLE / UNKNOWN). That vocabulary needs a primary source AND an
executable experiment, or an explicit reason why none was possible:

| This document | CIB-59 acceptance term |
|---|---|
| `KNOWN` by a RUN on the target platform, showing the capability works | FEASIBLE. No cell reaches this today: no run was on a mobile platform |
| `KNOWN` by a RUN or a primary source, showing the capability is absent | NOT_FEASIBLE. No cell reaches this today. Product gaps found in our own source (C6c: no touch Go to Definition path) are outside this platform vocabulary and belong to CIB-69 |
| `KNOWN` by DOC only | UNKNOWN for acceptance. A source is present but the experiment is not, so the acceptance condition is unmet |
| `NOT_VERIFIED` | UNKNOWN |
| `BLOCKED` | UNKNOWN, with the explicit reason the acceptance text asks for (owner action, deferred install, no runtime) |

Environment labels follow `measurement-plan.md` section 2: `REAL_DEVICE`, `SIMULATOR`/`EMULATOR`, `DESKTOP_PROXY`/`DESKTOP_REAL`,
`DESKTOP_THROTTLED` (viewport or CPU emulation, which "may support nothing about mobile"), `DOCS_ONLY`. **No row of this document has a
`REAL_DEVICE`, `SIMULATOR` or `EMULATOR` result.**

## 2. Audit: what is already answered

Prior mobile work is all from 2026-12-03 and documentation-only (`firefox-android.md`, `safari.md`, `runtime-capabilities.md`,
`measurement-plan.md`, `ux-spec.md`). After it, three things changed:

1. **Firefox analyzer host (CIB-152, desktop only).** ADR-0008 section 13 (E1, stand-in extension) and section 15 (B2, the real built
   `analyzerWorker.js`) are `DESKTOP_REAL` runs on Firefox 161.0.1 headless on macOS. Results: a Worker constructed from the event page
   under the production CSP; nested Workers; IndexedDB in the event page and the Worker; a 65 s job that survives only with the 10 s
   `runtime.getPlatformInfo()` keep-alive. #337 and #338 merged it into `mvp-1.1`. Not run: the product's own `background.js` flow,
   github.com, Python, jobs longer than 65 s, and any Android build. The old central question in `firefox-android.md` ("can a persistent
   event page host a Worker?") is therefore KNOWN for **desktop** Firefox and still NOT_VERIFIED for Firefox for Android, where
   Mozilla documents that "the process model on Android kills idle processes" (S1). Whether such a kill defeats the keep-alive is untested.
2. **Firefox build exists.** `firefox-mv3` was built in the #338 review worktree. Its manifest (SRC) uses `background.scripts`, has no
   `offscreen` permission, has `strict_min_version: "147.0"` and `data_collection_permissions: {required: ["none"]}`, and has **no
   `gecko_android` key**. It keeps the `web_accessible_resources` object form (`resources` + `matches`, without `use_dynamic_url`).
3. **Touch code exists, unmeasured until now.** `intent.ts` loads the lazy chunk on a trusted `pointerover` over the code. `usagesWiring.ts`
   mounts a Navigate toggle when the pointer is coarse, and a qualifying touch or pen tap then opens Find Usages, with no `preventDefault`.
   The emulation run in this PR (section 5) is the first execution of these paths.

Also still open: no CIB-63 probe result exists, Xcode is not installed (deferred by the founder), and no phone was used.

## 3. Feasibility matrix

Cells: status, then evidence keys (S = sources, section 8; X/O = experiments, sections 5 and 6). "FF-A" is Firefox for Android. "Emu" is desktop
Chromium with mobile viewport and touch emulation (`DESKTOP_THROTTLED`).

| # | Capability the extension needs | FF-A (Tier 1 candidate) | Chrome Android, stock | Chrome Android "desktop" builds | Kiwi | Edge Android (incl. Canary) | Safari iOS | Safari iPadOS | Emu: desktop Chromium, narrow + touch |
|---|---|---|---|---|---|---|---|---|---|
| C1 | Content script runs on github.com mobile web | NOT_VERIFIED. BCD `content_scripts`: firefox 48, firefox_android mirror (S7). Desktop FF ran on a 127.0.0.1 fixture only (ADR-0008 13(7)). The real github.com mobile DOM was never read (X2) | BLOCKED: no extension runtime per policy (tiers doc, "unsupported unless actual extension capability is established"). Chromium issue 356905053 concerns experimental desktop-Android builds only (S9) | NOT_VERIFIED. Secondary reports only (S9) | BLOCKED: unmaintained after January 2025 per its own README (S8) | NOT_VERIFIED (S8, S10); CIB-112 | BLOCKED: needs Xcode (deferred) and signing (S12, CIB-61) | BLOCKED, as iOS | KNOWN (RUN, Emu): runs on the G1 fixture. Not github.com |
| C2 | MV3 background (FF: `background.scripts` event page; Chromium: service worker) | NOT_VERIFIED. Conflicting DOC: Mozilla 2024 "fully support MV3 on Firefox for Android" (S3); Extension Workshop today recommends MV2 for Android (S1b). Desktop FF event page KNOWN (ADR-0008 13) | BLOCKED (as C1) | NOT_VERIFIED | BLOCKED | NOT_VERIFIED | BLOCKED. DOC: nonpersistent background supported (CIB-61) | BLOCKED | KNOWN (RUN, Emu): the service worker answered the route lookups |
| C3 | Offscreen-less analyzer host (#337/#338 Worker in the event page + 10 s keep-alive) | NOT_VERIFIED. KNOWN on desktop FF 161 (ADR-0008 15, `DESKTOP_REAL`). Android idle-process killing vs the keep-alive is untested (S1) | BLOCKED | NOT_VERIFIED (Chromium builds use `offscreen`; whether `offscreen` exists there is NOT_VERIFIED) | BLOCKED | NOT_VERIFIED (same) | BLOCKED. Safari `offscreen` is UNKNOWN (CIB-61); the Worker host is not built for Safari | BLOCKED | n/a: Chromium uses `offscreen`, not exercised by this run (the snapshot was unindexed) |
| C4 | Lazy chunk delivery (`import()` of `lazy.js` via `web_accessible_resources` object form + `matches`) | NOT_VERIFIED, **potential blocker**. Current BCD: `web_accessible_resources` FF-A mirrors desktop, but its `matches` and `resources` sub-features are `false` for `firefox_android` (S5). The firefox build uses exactly that form (SRC) | BLOCKED | NOT_VERIFIED | BLOCKED | NOT_VERIFIED | BLOCKED. DOC: `matches` mirrors Safari 15.4; `use_dynamic_url` partial ("base URL is always dynamic") (S5) | BLOCKED | KNOWN (RUN, Emu): `lazy.js` loaded exactly once after the first tap |
| C5 | IndexedDB, quota and eviction | NOT_VERIFIED. IndexedDB KNOWN on desktop FF (ADR-0008 13(4)); quota and eviction on Android unmeasured | BLOCKED | NOT_VERIFIED | BLOCKED | NOT_VERIFIED | BLOCKED. Extension-storage eviction (7-day cap) UNKNOWN (CIB-61) | BLOCKED | not measured (desktop quota is not mobile evidence) |
| C6a | Touch tap counts as intent (lazy chunk loads on the first touch over code) | NOT_VERIFIED on Android. Gecko desktop emulation (X3, `DESKTOP_EMULATION`): a touch tap fires a trusted touch `pointerover` and, on a coarse-pointer configuration, the toggle mounts (PASS); stock desktop prefs offer no toggle (NOT_RUN) | BLOCKED | NOT_VERIFIED | BLOCKED | NOT_VERIFIED | BLOCKED | BLOCKED | KNOWN (RUN, Emu): trusted `pointerover` with `pointerType: "touch"` fires; chunk loads once |
| C6b | Find Usages by touch (Navigate toggle, then a tap) | NOT_VERIFIED on Android. Gecko desktop emulation (X3, `DESKTOP_EMULATION`): toggle ON by touch tap, then a touch tap reaches the usages (indexing) view (PASS, with a mouse Alt-click control) | BLOCKED | NOT_VERIFIED | BLOCKED | NOT_VERIFIED | BLOCKED | BLOCKED (iPad pointer and keyboard: CIB-71, NOT_VERIFIED) | KNOWN (RUN, Emu): toggle mounts OFF; OFF tap does nothing; ON tap reaches Find Usages; a drag does not; no `preventDefault`. **Defect candidate: the fixed toggle was outside the visual viewport** (section 5) |
| C6c | Go to Definition gesture (Cmd/Ctrl-click) on touch | KNOWN (SRC): **no touch path exists**. X3 (`DESKTOP_EMULATION`, Gecko 161) confirms by run: a plain touch tap and a Navigate-ON touch tap never reach Go to Definition (the Navigate tap opens usages), while a mouse Meta-click on the same token does. Meta plus touch: NOT_VERIFIED (the driver does not carry the modifier into touch events). Android: NOT_VERIFIED. `classifyGesture` needs Cmd or Ctrl; the Navigate tap calls only `openUsagesAt`. This is a gap against CIB-60/CIB-69 (CIB-69 owns the design) | same | same | same | same | same (a hardware keyboard on iPad may provide Cmd: NOT_VERIFIED) | same | same |
| C6e | Long-press (selection, context menu) left to the browser; selection guard of the Navigate tap | NOT_VERIFIED. Long-press cannot be produced faithfully with CDP or emulated touch | same | same | same | same | same | same | NOT_RUN (a script-set selection is collapsed by the tap's own `pointerdown`: informational, X1 H7) |
| C6d | Hover affordance | KNOWN (DOC/RUN): no hover on touch; `(hover: none)` is true under emulation. The product does not need hover: intent uses `pointerover`, which a tap fires (C6a) | same | same | same | same | same | iPad with pointer: NOT_VERIFIED | KNOWN (RUN, Emu) |
| C7 | Soft navigation (`window.navigation`, `routeWatch.ts`) | KNOWN (DOC): BCD `firefox_android` mirrors Firefox 147 (S6), and the build pins `strict_min_version` 147.0 (SRC). Runtime NOT_VERIFIED | BLOCKED | NOT_VERIFIED | BLOCKED | NOT_VERIFIED | KNOWN (DOC): BCD `safari_ios` mirrors Safari 26.2 (S6). Runtime BLOCKED | as iOS | not exercised (no soft navigation in the run) |
| C8 | Size budget B2 (initial content JS <= 30 KiB gzip) | KNOWN (RUN, bytes): `content.js` 5,529 B raw, 2,151 B `gzip -9`; `lazy.js` 53,040 B raw, 18,496 B gzip, identical in `chrome-mv3` and `firefox-mv3` at `a9b5134b`. Background: chrome 26,376 B gz, firefox 24,615 B gz. Byte counts do not depend on the device; parse cost does (NOT_VERIFIED) | n/a | same bytes as Chromium | n/a | same as Chromium | not built | not built | same as Chromium |
| C9 | CPU, memory, energy and lifecycle budgets (B1, B3 to B10) | NOT_VERIFIED. A `REAL_DEVICE` label is required (measurement-plan 1-2); an emulator gives functional evidence only | BLOCKED | NOT_VERIFIED | BLOCKED | NOT_VERIFIED | BLOCKED | BLOCKED | never mobile evidence (`DESKTOP_THROTTLED`) |
| C10 | A free development install path | KNOWN (DOC): `web-ext run -t firefox-android` over adb to Nightly, Beta or release, with a temporary install; "Android emulator or device"; `about:debugging` over USB (S1b). A self-distributed install on release FF-A: NOT_VERIFIED. AMO Android listing needs `gecko_android`, which the build lacks (SRC, S4); this matters only for distribution, not for `web-ext` | none | NOT_VERIFIED | sideload of an unmaintained APK; not pursued | NOT_VERIFIED. Canary has a developer-options path (S8); stable is a curated catalog per secondary reports (S10) | BLOCKED: Xcode (deferred). Device: paid membership, or the free Personal Team (UNKNOWN, CIB-61). No purchase. (macOS Safari, not iOS, has a free temporary install without Xcode: S11, O3a) | BLOCKED, as iOS | KNOWN (RUN): `--load-extension` |
| | **Cheapest next experiment** | X3 (Gecko touch, desktop), then X4 (emulator), then O1 (phone) | none (policy) | none until a primary source appears | none (drop) | O2 (owner device), CIB-112 | O3a (macOS Safari WebKit proxy, no Xcode, owner GUI step) for C1/C3/C4/C7; iOS itself: O3b (Xcode, deferred), then O4 | O3a, then O3b, then O4 | done (X1); add the toggle-visibility case to any future G3 lane design |

Enterprise or managed-device policy (MDM, managed Android profiles, managed Apple IDs) blocks none of the questions above today, because no
test uses a managed device. It could later block install paths (enterprise-disabled extensions or USB debugging), and it is out of
scope for this feasibility pass.

Summary per platform:

- **Firefox for Android** is the only Tier 1 mobile candidate where every remaining question can be answered with free tooling on this
  machine (Android emulator, adb, `web-ext`) or on an owner's Android phone. The two sharpest risks are C4 (BCD says the WAR object form is
  unsupported on Android) and C3 (Android process killing against the keep-alive).
- **Safari iOS and iPadOS** stay BLOCKED. The simulator needs Xcode (deferred), devices need signing, and Safari `offscreen` is UNKNOWN.
- **Safari macOS** is not a mobile column, but it is the cheapest free WebKit proxy and it does **not** need Xcode. Apple: "You can
  temporarily install your extension folder in macOS Safari for testing without setting up an Xcode project"; an Xcode project is needed
  only for iOS or distribution; temporary extensions are removed "after 24 hours or when you quit Safari" (S11). Safari 26.6.1 is installed
  here. One owner GUI step (O3a) would answer C1, C4, C7 and the UNKNOWN Safari `offscreen` question (C3) as `DESKTOP_REAL` WebKit
  evidence. It is not iOS evidence.
- **Chrome on Android** has no extension runtime in the stock app. Leave it UNSUPPORTED by policy until a primary source changes that.
- **Kiwi** is archived according to its own README (S8; the GitHub `archived` flag is false, last push 2025-06-12). Drop it from the candidate list and record that in CIB-112, which covers Edge Mobile and Vivaldi Android.
- **Edge on Android** is a Chromium extension runtime with a restricted catalog (secondary sources). It belongs to CIB-112 (a 1.2
  candidate), and every cell is NOT_VERIFIED.

## 4. Free tooling on this machine (macOS 15.7.9 x86_64), observed 2026-12-08

| Tool | State | Answers |
|---|---|---|
| Chrome for Testing 143.0.7499.4 (`~/.cache/codebax-toolchain/browsers/chromium-1200`) | present | C6 under emulation (done: X1) |
| Firefox 161.0.1 | present only as a downloaded `.dmg` and an extracted geckodriver 0.37.1 in the campaign scratch directory (used by the CIB-152 runs); not in `/Applications` | Gecko touch emulation (X3) |
| Android SDK `~/Library/Android/sdk` | old: emulator 29.1, platforms android-21 to 29, legacy `tools/`, `platform-tools` (adb 1.0.41). **No `system-images`, no AVD, no `cmdline-tools`** | X4 after an update |
| `web-ext` | not installed (npm package, free) | X4, X5 |
| Safari 26.6.1 (`/Applications/Safari.app`) | present. Temporary unsigned extension loading needs no Xcode (S11), but needs Safari's GUI: the "Allow unsigned extensions" setting with its authentication prompt, and "Add Temporary Extension…". The agent does not drive these prompts | O3a (owner GUI step) |
| Xcode / iOS Simulator | not installed; only Command Line Tools. **Deferred by the founder: do not install** | nothing iOS |
| Disk | 115 GiB free on the data volume (`df`); `disk-admission.py status --json` tier `stable`, no latch | an AVD image plus emulator update is estimated at a few GiB (NOT_VERIFIED) |

## 5. Experiment run in this PR

**X1, touch emulation, `DESKTOP_THROTTLED` (emulation, not a device).** Evidence:
`docs/engineering/evidence/CIB-59/mobile-emulation-2026-12-08/`. It used the built `chrome-mv3` (sources equal to `mvp-1.1@2bbbf91b`)
on the G1 fixture page, with a 390 x 844 mobile viewport, touch emulation, trusted CDP touch input and n = 1. 15 checks PASS (H1 to H6
plus controls). H7 (selection guard) is informational: a tap collapses a script-set selection before the guard reads it. Long-press:
NOT_RUN.

Finding: the fixture's code lines made the layout viewport 498 x 1078 against a 390 x 844 visual viewport. The `position: fixed` Navigate
toggle's centre then sat at (442, 958) in layout coordinates, outside the visible area. If real github.com mobile pages overflow the same way (NOT_VERIFIED), a user
would not see the toggle without panning. This is a CIB-69 design input (anchor to `visualViewport`). It is not a device fact.

### 5a. X3 addendum (CIB-69 work, not CIB-59): Gecko touch run, `DESKTOP_EMULATION`

This subsection is CIB-69 evidence (touch interaction gap), added after #344. It changes no status of any non-touch row. Evidence:
`docs/engineering/evidence/CIB-69/x3-gecko-touch-2026-12-08/` (README, `results.json`, `run.log`, harness as `.txt`). The matrix header's
"not CIB-69 work" applies to the rest of this document.

Setup in one line: unmodified `firefox-mv3` of `mvp-1.1@cd44e091` (extension sources equal `a9b5134b`), Firefox 161.0.1 headless, WebDriver touch actions, two
modes (A stock prefs, B coarse-pointer and touch prefs), G1 fixture, n = 1 per mode. Firefox was not in `~/.cache/codebax-toolchain`; the campaign-scratch dmg was
mounted read-only (see the README). Window 500 x 815, not phone size. BiDi did not see the extension background's requests, so the fake API was served by a local HTTPS server.

| Check | A | B | Meaning |
|---|---|---|---|
| mouse Meta-click reaches Go to Definition (control) | PASS | PASS | content script, lazy `import()` and the definition path work in Gecko 161 desktop |
| mouse Alt-click reaches Find Usages (control) | PASS | PASS | discriminates the two surfaces |
| touch tap: trusted `pointerType: "touch"` `pointerover`, nothing prevented | PASS | PASS | |
| C6a touch tap is intent | NOT_RUN | PASS | no toggle on a fine pointer |
| C6b toggle ON, then touch tap reaches usages | NOT_RUN | PASS | |
| C6c plain touch tap (Navigate OFF) reaches Go to Definition | GAP_CONFIRMED (log PASS) | GAP_CONFIRMED (log PASS) | no definition surface from touch |
| C6c Navigate-ON touch tap reaches Go to Definition | NOT_RUN | GAP_CONFIRMED (log PASS) | the Navigate tap opens usages, not a definition; matrix C6c (SRC) agrees |
| C6c Meta + touch tap | NOT_VERIFIED | NOT_VERIFIED | driver does not carry the modifier to touch events |
| drag opens nothing (control) | PASS | PASS | |
| C6e long-press | NOT_RUN | NOT_RUN | |

NOT_VERIFIED, unchanged by X3: Firefox for Android (touch stack, viewport, toggle visibility on a real page), any real device, an indexed repository's real definition result, the live github.com DOM.

## 6. Recommended order of the next experiments

| Order | Experiment | Answers | Who | Weight | Cheapest form |
|---|---|---|---|---|---|
| 1 | **X3 Gecko touch run (DONE in the CIB-69 addendum, section 5a)**: the merged `firefox-mv3` build in desktop Firefox 161 with WebDriver actions `pointerType: "touch"` on the same fixture (reuse `tools/firefox-e2e`, ephemeral ports, throwaway profile) | C6a/C6b in Gecko (does a touch tap fire `pointerover` there?), C1 content script plus C4 lazy import on the Firefox build. Label `DESKTOP_EMULATION` (Gecko, synthesised touch), not Android | agent, here | light (one headless Firefox) | mount the existing dmg read-only into scratch; no install into `/Applications` |
| 1a | **O3a macOS Safari temporary extension (no Xcode)**: the agent builds a WXT Safari target (`wxt build -b safari --mv3`) or whichever build loads; the owner, in Safari 26.6.1, enables "Allow unsigned extensions" (authentication prompt) and uses "Add Temporary Extension…" on the folder; the agent then reads results the owner exports. Whether an unconverted WXT build loads at all is NOT_VERIFIED | C1 content script (on the fixture or one public github.com page), C4 WAR + lazy `import()`, C7 Navigation API (Safari 26.2+), and Safari `offscreen` (C3, UNKNOWN; the Chromium host needs it). Label `DESKTOP_REAL` (WebKit, macOS), not iOS | **owner** GUI step (~15 min); agent prepares the build and a result page | light | removed after 24 h or Safari quit (S11); no purchase, no Xcode |
| 2 | **X4 Android emulator + Firefox for Android**: update the SDK with free `cmdline-tools`, install an x86_64 system image and an AVD, install a Firefox APK from Mozilla, then `web-ext run -t firefox-android --adb-device emulator-5554 --firefox-apk org.mozilla.firefox` | C2 (MV3 event page actually runs on Android), C4 (**the WAR `matches` question**), C3 (Worker host and keep-alive on Android Gecko), C5 IndexedDB and `storage.estimate` (functional only), C7, C10. Label `EMULATOR` | agent, here (the founder approved Firefox/Android tooling, 2026-12-03b) | **heavy**: several GiB download plus a running emulator; needs heavy memory admission and a disk reservation | Exact package names and the Firefox for Android minimum Android version are NOT_VERIFIED. Check them with `sdkmanager --list` and Mozilla's release notes before downloading. Content scripts match only `https://github.com/*`, so a functional check needs one public github.com blob page, not at-scale automation (founder decision 2026-12-04 D-native-panel) |
| 3 | **X5 CIB-63 web probe on the emulator**: `node benchmarks/mobile-probe/serve.mjs` on loopback, `adb reverse tcp:8765 tcp:8765`, open `/probe.html` variants in Firefox for Android | web-page capability rows of `runtime-capabilities.md` for Gecko Android (Worker, WASM, IndexedDB, OPFS, lifecycle listeners). Web-page context, not extension context | agent, here (after X4) | light once X4 exists | as documented in `runtime-capabilities.md` |
| 4 | **O1 real Android phone**: Firefox (release or Nightly), USB debugging, `web-ext run -t firefox-android` from this Mac | everything X4 answers, plus `REAL_DEVICE` C9 budgets (memory, CPU, battery, process kills), real long-press and selection, and the toggle visibility on real github.com mobile web | **owner** (physical device, USB authorization prompt on the phone) | owner time ~30 min | follows `measurement-plan.md` |
| 5 | **O2 Edge Android / CIB-112** (Canary developer options per S8): whether an unpacked or by-id extension can be loaded at all | C1 to C4 for Edge Android | **owner** (device) | light | owner taps; agent prepares the build |
| 6 | **O3b Xcode install (deferred), then iOS Simulator** (`safari.md` E6) | C1 to C7 for Safari iOS/iPadOS (simulator = functional only) | **owner decision** (licence acceptance; founder deferred it) | heavy (multi-GB) | not before the founder lifts the deferral |
| 7 | **O4 iPhone/iPad device** | Safari `REAL_DEVICE` rows | **owner**; needs signing. Free Personal Team UNKNOWN; **no purchase** | n/a | only after O3b passes |

Automatable here without an owner: X1 (done), X3, X4 and X5. Owner actions are O1, O2, O3a, O3b and O4. Row 1a is an independent owner step: it has no dependency on X3, X4 or X5 and can run in parallel with them. It is listed second because it is light and answers the open Safari `offscreen` question. Distribution (AMO, Edge Add-ons, App Store) is
out of scope for feasibility and needs accounts. Nothing is purchased.

## 7. Owner-action list (none is requested by this PR; each is independent)

| ID | Action | Unblocks | Not needed for |
|---|---|---|---|
| OA-1 | Connect an Android phone with Firefox for Android, enable USB debugging and Firefox's "Remote debugging via USB", and accept the adb authorization prompt on the phone | O1: the only `REAL_DEVICE` evidence available without spend | X3, X4, X5 |
| OA-2 | On that phone, install Edge Canary and enable its developer options (S8) | O2 / CIB-112 | everything else |
| OA-3 | Decide when to lift the Xcode deferral (licence acceptance, multi-GB download) | O3b: the iOS Simulator only | macOS Safari (O3a), Firefox for Android work |
| OA-4 | Provide an iPhone or iPad and decide on signing. The free Personal Team is unconfirmed; the paid membership is a purchase and is not made | O4 | Firefox for Android work |
| OA-5 | In Safari 26.6.1 on this Mac: enable "Allow unsigned extensions" (answer Safari's authentication prompt), then "Add Temporary Extension…" on the build folder the agent prepares | O3a: macOS Safari `DESKTOP_REAL` WebKit evidence, **no Xcode needed** (S11) | Xcode, any purchase; iOS/iPadOS (still BLOCKED) |

## 8. Sources (all accessed 2026-12-08)

- S1: Extension Workshop, "Differences between desktop and Android extensions": <https://extensionworkshop.com/documentation/develop/differences-between-desktop-and-android-extensions/> (unsupported APIs; "kills idle processes"; permissions granted automatically).
- S1b: Extension Workshop, "Developing extensions for Firefox for Android": <https://extensionworkshop.com/documentation/develop/developing-extensions-for-firefox-for-android/> (web-ext >= 7.12.0; adb; APK ids `org.mozilla.fenix`, `org.mozilla.firefox_beta`, `org.mozilla.firefox`; temporary install; emulator or device; `about:debugging`; "it's recommended you use Manifest V2 for extensions targeting Firefox for Android").
- S3: Mozilla Add-ons Blog, "Manifest V3 updates landed in Firefox 128" (2024-07-10): <https://blog.mozilla.org/addons/2024/07/10/manifest-v3-updates-landed-in-firefox-128/> ("we are now able to fully support MV3 on Firefox for Android"). It conflicts with S1b's MV2 recommendation, so C2 stays NOT_VERIFIED.
- S4: Extension Workshop, "Version compatibility": <https://extensionworkshop.com/documentation/publish/version-compatibility/> (without `gecko_android`, "AMO assumes that the extension is not compatible with Android"; omitting it "does not affect Firefox for Android's ability to install the extension").
- S5: MDN browser-compat-data, `webextensions/manifest/web_accessible_resources.json` (main branch): <https://github.com/mdn/browser-compat-data/blob/main/webextensions/manifest/web_accessible_resources.json> (`matches` and `resources`: firefox 109, firefox_android `false`, safari 15.4; `use_dynamic_url`: firefox `false`, safari partial).
- S6: MDN browser-compat-data, `api/Navigation.json` (main branch): <https://github.com/mdn/browser-compat-data/blob/main/api/Navigation.json> (firefox 147, firefox_android mirror, safari 26.2, safari_ios mirror, chrome 102).
- S7: MDN browser-compat-data, `webextensions/manifest/content_scripts.json` (main branch): <https://github.com/mdn/browser-compat-data/blob/main/webextensions/manifest/content_scripts.json> (firefox 48, firefox_android mirror; safari 14 and safari_ios 15, with notes that content scripts apply only after the user grants permission).
- S8: Kiwi Browser `kiwibrowser/src.next` README via `gh api` (repository last pushed 2025-06-12): <https://github.com/kiwibrowser/src.next> ("Kiwi Browser is now archived. It will no longer be maintained after January 2025"; extension code integrated into Microsoft Edge Canary, with install steps through Edge Canary settings).
- S9: Chrome on Android extensions. Chromium issue 356905053, "Support extensions on experimental desktop android builds": <https://issues.chromium.org/issues/356905053> (exists; reading it needs sign-in, so its current status was not read). No Google documentation states support in stock Chrome for Android. Secondary reports (e.g. <https://www.androidauthority.com/try-new-chrome-for-android-with-extensions-3569268/>) describe experimental "desktop Android" builds only. NOT_VERIFIED.
- S10: Edge on Android extensions. No Microsoft developer documentation was found; secondary reports (e.g. <https://mobilesyrup.com/2025/03/17/microsoft-officially-adds-extensions-to-edge-for-android/>) describe a curated stable catalog. NOT_VERIFIED.
- S11: Apple, "Running your Safari web extension" (page JSON behind developer.apple.com): <https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension> ("You can temporarily install your extension folder in macOS Safari for testing without setting up an Xcode project"; "Click 'Add Temporary Extension…', then respond to Safari's unsigned extension authentication prompt"; "Safari removes temporary extensions after 24 hours or when you quit Safari"; an Xcode project is needed to test in iOS or distribute). Agrees with `safari.md` E4.
- S12: Safari: `safari.md` (CIB-61) and its Apple sources, retrieved 2026-12-03, not re-fetched here.
- In-repo: ADR-0008 sections 12 to 15; `docs/engineering/evidence/CIB-152/firefox-e1-2026-12-08/` and `firefox-b2-2026-12-08/`;
  `browser-support-tiers.md`; `measurement-plan.md`; `GOLDEN-JOURNEYS.md` (G3 = `GJ-DEV-JOURNEY-001`, NOT_RUN, unchanged by this PR).

## 9. What this document does not change

G3 stays a NOT_RUN placeholder, because emulation does not fill a device layer. No Jira issue was edited. No ADR status changed. No
policy file, gate, workflow or product source was touched. CIB-60 stays a candidate with its entry condition unchanged.
