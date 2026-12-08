# CIB-61: Safari Web Extension feasibility (iOS, iPadOS, macOS)

Retrieved 2026-12-03. Machine-readable results: `data/safari-feasibility.json`.

**Feasibility is not product support.** Nothing here commits the product to Safari, to mobile, or to any date. It records what is known, what was run, and what was not.

## Findings

1. **No experiment could run on this Mac.** Xcode is not installed (only Command Line Tools), so the converter, simulators and builds are unavailable (E1). The heavy-work admission check also refused (E2). All matrix verdicts are from documentation only. Nothing was tested on macOS Safari, a simulator or a device.
2. **The critical blocker is `offscreen`.** ADR-0002 hosts the analyzer in an offscreen document. MDN browser-compat-data 8.1.11 has no `offscreen` entry for Safari (E3). WebKit bug 321513 (filed 2026-08-11) is a commit (318996@main) managing an offscreen web view as part of implementing `browser.offscreen`. Completeness and the default of the `WK_WEB_EXTENSIONS_OFFSCREEN` flag (bug 322782) are UNKNOWN, as is which shipping Safari or iOS release, if any, includes it.
3. Content scripts, messaging, `host_permissions` (Safari 15.4), nonpersistent MV3 background, and `scripting` are documented as supported on macOS and iOS.
4. Safari never grants host access without a user action. Options include single use, for the day, or all websites, and per-site Ask/Allow/Deny in Settings. The real iOS first-run UX was not seen.
5. Real-device install needs a paid Apple Developer Program membership according to Apple's running-extension page. Apple's compare-memberships page describes a free Personal Team limited to 3 devices, 3 apps per device, and 7-day App IDs and profiles. The two pages conflict, so the free-ID path is UNKNOWN until tried.

## Capability matrix

Environment for every row: documentation only. macOS Safari, simulator and real device are all NOT_RUN. `FEASIBLE_DOCS` means a source says it is supported and nothing was executed; it is not a tested FEASIBLE. Test targets once Xcode exists: host Safari 26.6.1, plus Safari 27 and Safari Technology Preview (an Aug-2026 WebKit commit may not be in 26.x).

| Capability | Verdict | Experiment | Source and note |
|---|---|---|---|
| Content scripts on github.com | FEASIBLE_DOCS | E3, E4 | [permissions](https://developer.apple.com/documentation/safariservices/managing-safari-web-extension-permissions); needs per-site grant |
| Host-permission prompt UX (iOS/iPadOS) | UNKNOWN (docs-only) | E4 | same page describes the flow (More menu or Settings > Safari > Extensions; Ask/Allow/Deny per site); the real UX was never seen |
| Nonpersistent background / service worker | FEASIBLE_DOCS | E3, E4 | [compat page](https://developer.apple.com/documentation/safariservices/assessing-your-safari-web-extension-s-browser-compatibility); wake latency UNKNOWN |
| `offscreen` API | UNKNOWN | E3, E5 | [WebKit 321513](https://bugs.webkit.org/show_bug.cgi?id=321513) |
| Worker / SharedWorker | UNKNOWN | none | not tested in extension pages |
| WASM and wasm CSP | UNKNOWN | E5 | [WebKit 290153](https://bugs.webkit.org/show_bug.cgi?id=290153) `wasm-unsafe-eval` rejection in an extension iframe (filed 2025-03-20). The maintainer said Safari had moved to WebKit's CSP parser and the fix removes the restriction on the keyword; fixed in 293854@main on 2025-04-18. She could not reproduce a WebAssembly compile failure in extension pages, so the bug does not show WASM working or broken in a current release. Shipping release unverified |
| IndexedDB / OPFS | UNKNOWN | none | not tested in extension context |
| Storage eviction (7-day cap) | UNKNOWN | E5 | [WebKit blog](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/): cap covers website script-writable storage; extension storage not addressed in what was read. Plan for a rebuildable index |
| Messaging | FEASIBLE_DOCS | E3 | Safari 14 / iOS 15 (BCD) |
| `declarativeNetRequest` | FEASIBLE_DOCS | E3 | 15 / iOS 15; unused by the project |
| `runtime.getContexts` | NOT_FEASIBLE | E3 | [webkit.org/b/294456](https://webkit.org/b/294456) |
| Manifest differences | FEASIBLE_DOCS | E3 | `host_permissions` 15.4, `optional_host_permissions` 15.5, `scripting` 15.4, `storage.session` 16.4; `userScripts`, `sidePanel` unsupported |

## Experiments

Home paths are shown as `~`.

- **E1 toolchain probe, FAIL.** `xcodebuild -version` gives "tool 'xcodebuild' requires Xcode, but active developer directory '/Library/Developer/CommandLineTools' is a command line tools instance". `xcrun --find safari-web-extension-converter` gives "unable to find utility". `xcrun simctl list runtimes` gives "unable to find utility 'simctl'". `ls -d /Applications/Xcode*` has no match. Host: macOS 15.7.9 (24G830), Safari 26.6.1.
- **E2 admission, BLOCKED.** `python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy` printed `REFUSE heavy | pressure=1 swapIO=47.2MiB/s ... reason: sustained swap I/O 47.2 MiB/s >= 16`. The WXT build was not attempted.
- **E3 compat data, research only.** Queried `@mdn/browser-compat-data` 8.1.11 (`https://cdn.jsdelivr.net/npm/@mdn/browser-compat-data/data.json`, fetched 2026-12-03) for the `safari` and `safari_ios` support entries. Absent for Safari: `offscreen`, `contextMenus`, `declarativeContent`. Not supported: `userScripts`, `sidePanel`, `runtime.getContexts`.
- **E4 Apple docs, research only (claims not independently verified).** Read the page JSON behind developer.apple.com for the safariservices pages: running, distributing, managing-permissions, packaging-a-web-extension, and assessing-browser-compatibility (2026-12-03). The HTML pages are JS-rendered and WebFetch returned nothing; the JSON endpoints worked. Inline code tokens (API names) were stripped from the compatibility page, so API-level claims rely on E3.
  - The converter is now called the "Safari web extension packager" (formerly `safari-web-extension-converter`). A web-based packager exists in App Store Connect, which needs an account.
  - macOS: "Add Temporary Extension" and "Allow unsigned extensions" need no account. Temporary extensions are removed after 24 hours or on Safari quit.
  - iOS simulator: unsigned testing is allowed "before you join the Apple Developer Program". The page says device testing requires membership.
  - Guideline 4.4.2 (Safari extensions should not claim more sites than necessary) and 2.5.2 (no downloading code that changes features) apply. 5.1.1(i) requires a privacy policy even for a local-first extension. The guidelines page was truncated after about 100k characters.
- **E5 WebKit sources, research only (claims not independently verified).** Bugs 321513 (Resolved Fixed, filed 2026-08-11), 290153, and the 2020 ITP post. The Safari 18.2 post has no offscreen content.
- **E6 converter, simulator and macOS builds, NOT_RUN.** The packager on a hello-world extension and on the WXT output, `xcodebuild ... CODE_SIGNING_ALLOWED=NO`, and temporary install were not run. Reason: no Xcode (E1), no GUI automation, admission refused (E2).

## Blockers

- Xcode is not installed here. Installing it needs explicit owner authorization (licence agreement, multi-GB download, admission) and is outside this task's constraints.
- The `offscreen` release status is unresolved. Without it the current topology (ADR-0002, also `permissions: ["offscreen"]` in `apps/extension/wxt.config.ts`) cannot run in Safari. The fallback would be a hidden extension page or a Worker in the background page, which is a design change and not evaluated.
- Real-device testing probably needs money and agreement acceptance (below).

## Cost and authorization list (nothing was done)

| Item | Needs |
|---|---|
| Apple Developer Program membership | Paid and annual (price not verified); founder purchase and acceptance of the Apple Developer Agreement |
| Real-device install (iPhone/iPad) | Membership per Apple's running page; free Personal Team (compare-memberships: up to 10 App IDs and 3 devices, both expiring after 7 days; 3 apps per device; 7-day profiles; an extension needs an app target plus an extension target, so App ID use is at least two) is unconfirmed |
| TestFlight and App Store submission | Membership, App Store Connect, privacy policy URL |
| Developer ID notarized macOS distribution | Membership |
| macOS unsigned local testing | No money; developer-only, resets on Safari quit |
| Installing Xcode | Needs explicit owner authorization: accepts the Xcode/SDK licence agreement, multi-GB download plus simulator runtimes, subject to disk and memory admission. Not done |

## Recommendation

Do not commit to Safari or mobile yet. Cheapest next steps, in order:

1. Only with explicit owner authorization (installing Xcode accepts the Xcode/SDK licence agreement and needs a multi-GB download plus simulator runtimes, subject to disk and memory admission), install Xcode. No purchase is needed. Then run the E6 commands on Safari 26.6.1, Safari 27 and Safari Technology Preview where available. They cover macOS Safari with unsigned extensions, plus iOS simulator builds with `CODE_SIGNING_ALLOWED=NO`.
2. Test `offscreen`, Worker, WASM CSP and IndexedDB inside a minimal extension on macOS Safari 26.x and the simulator.
3. Decide on the founder purchase only if steps 1 and 2 pass. Until then real-device behavior (permissions UX, memory kills, 7-day eviction) stays UNKNOWN.

## Not run

Converter and packager, WXT build, unsigned macOS and simulator builds, temporary install, any simulator or device test, real-device free-ID install, App Store review, membership price.

## Note added 2026-12-08 (CIB-59, append-only)

The statements above that put macOS Safari unsigned testing behind an Xcode install (the matrix environment note, E6 and recommendation
step 1) are superseded for macOS only. Apple's "Running your Safari web extension" page says an extension folder can be installed
temporarily in macOS Safari "without setting up an Xcode project". It is removed after 24 hours or when Safari quits, and an Xcode project
is needed only for iOS or distribution. See `FEASIBILITY-MATRIX-2026-12.md` source S11 and experiment O3a. iOS, iPadOS and the simulator
still need Xcode, which stays deferred. The text above is kept unchanged as the 2026-12-03 record.
