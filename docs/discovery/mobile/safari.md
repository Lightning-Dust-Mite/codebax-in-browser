# CIB-61: Safari Web Extension feasibility (iOS, iPadOS, macOS)

Retrieved 2026-12-03. Machine-readable results: `data/safari-feasibility.json`.

**Feasibility is not product support.** Nothing here commits the product to Safari, to mobile, or to any date. It records what is known, what was run, and what was not.

## Findings

1. **No experiment could run on this Mac.** Xcode is not installed (only Command Line Tools), so the converter, simulators and builds are unavailable (E1). The heavy-work admission check also refused (E2). All matrix verdicts are from documentation only. Nothing was tested on macOS Safari, a simulator or a device.
2. **The critical blocker is `offscreen`.** ADR-0002 hosts the analyzer in an offscreen document. MDN browser-compat-data 8.1.11 has no `offscreen` entry for Safari (E3). WebKit bug 321513 shows a commit (318996@main, 2026-08-11) implementing `browser.offscreen`, and bug 322782 mentions an iOS compile flag `WK_WEB_EXTENSIONS_OFFSCREEN` (E5). Which shipping Safari/iOS release includes it, and with what limits, is UNKNOWN.
3. Content scripts, messaging, `host_permissions` (Safari 15.4), nonpersistent MV3 background, and `scripting` are documented as supported on macOS and iOS.
4. Safari never grants host access silently. The user grants per site (Ask/Allow/Deny), so first use on iOS needs a visible grant step.
5. Real-device install needs a paid Apple Developer Program membership according to Apple's running-extension page. Apple's compare-memberships page describes a free Personal Team limited to 3 devices and 7-day profiles. The two pages conflict, so the free-ID path is UNKNOWN until tried.

## Capability matrix

Environment for every row: documentation only. macOS Safari, simulator and real device are all NOT_RUN.

| Capability | Verdict | Experiment | Source and note |
|---|---|---|---|
| Content scripts on github.com | FEASIBLE | E3, E4 | [permissions](https://developer.apple.com/documentation/safariservices/managing-safari-web-extension-permissions); needs per-site grant |
| Host-permission prompt UX (iOS/iPadOS) | FEASIBLE | E4 | same page; More menu or Settings > Safari > Extensions; real UX not seen |
| Nonpersistent background / service worker | FEASIBLE | E3, E4 | [compat page](https://developer.apple.com/documentation/safariservices/assessing-your-safari-web-extension-s-browser-compatibility); wake latency UNKNOWN |
| `offscreen` API | UNKNOWN | E3, E5 | [WebKit 321513](https://bugs.webkit.org/show_bug.cgi?id=321513) |
| Worker / SharedWorker | UNKNOWN | none | not tested in extension pages |
| WASM and wasm CSP | UNKNOWN | E5 | [WebKit 290153](https://bugs.webkit.org/show_bug.cgi?id=290153) `wasm-unsafe-eval` rejection (Mar 2025), marked fixed, release unverified |
| IndexedDB / OPFS | UNKNOWN | none | not tested in extension context |
| Storage eviction (7-day cap) | UNKNOWN | E5 | [WebKit blog](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/): cap covers website script-writable storage; extension storage not addressed in what was read. Plan for a rebuildable index |
| Messaging | FEASIBLE | E3 | Safari 14 / iOS 15 (BCD) |
| `declarativeNetRequest` | FEASIBLE | E3 | 15 / iOS 15; unused by the project |
| `runtime.getContexts` | NOT_FEASIBLE | E3 | [webkit.org/b/294456](https://webkit.org/b/294456) |
| Manifest differences | FEASIBLE | E3 | `host_permissions` 15.4, `optional_host_permissions` 15.5, `scripting` 15.4, `storage.session` 16.4; `userScripts`, `sidePanel` unsupported |

## Experiments

Home paths are shown as `~`.

- **E1 toolchain probe, FAIL.** `xcodebuild -version` gives "tool 'xcodebuild' requires Xcode, but active developer directory '/Library/Developer/CommandLineTools' is a command line tools instance". `xcrun --find safari-web-extension-converter` gives "unable to find utility". `xcrun simctl list runtimes` gives "unable to find utility 'simctl'". `ls -d /Applications/Xcode*` has no match. Host: macOS 15.7.9 (24G830), Safari 26.6.1.
- **E2 admission, BLOCKED.** `python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy` printed `REFUSE heavy | pressure=1 swapIO=47.2MiB/s ... reason: sustained swap I/O 47.2 MiB/s >= 16`. The WXT build was not attempted.
- **E3 compat data, PASS.** Queried `@mdn/browser-compat-data` 8.1.11 (`https://cdn.jsdelivr.net/npm/@mdn/browser-compat-data/data.json`, fetched 2026-12-03) for the `safari` and `safari_ios` support entries. Absent for Safari: `offscreen`, `contextMenus`, `declarativeContent`. Not supported: `userScripts`, `sidePanel`, `runtime.getContexts`.
- **E4 Apple docs, PASS.** Read the page JSON behind developer.apple.com for the safariservices pages: running, distributing, managing-permissions, packaging-a-web-extension, and assessing-browser-compatibility (2026-12-03). The HTML pages are JS-rendered and WebFetch returned nothing; the JSON endpoints worked. Inline code tokens (API names) were stripped from the compatibility page, so API-level claims rely on E3.
  - The converter is now called the "Safari web extension packager" (formerly `safari-web-extension-converter`). A web-based packager exists in App Store Connect, which needs an account.
  - macOS: "Add Temporary Extension" and "Allow unsigned extensions" need no account. Temporary extensions are removed after 24 hours or on Safari quit.
  - iOS simulator: unsigned testing is allowed "before you join the Apple Developer Program". The page says device testing requires membership.
  - Guideline 4.4.2 (Safari extensions should not claim more sites than necessary) and 2.5.2 (no downloading code that changes features) apply. 5.1.1(i) requires a privacy policy even for a local-first extension. The guidelines page was truncated after about 100k characters.
- **E5 WebKit sources, PASS.** Bugs 321513 (Resolved Fixed, filed 2026-08-11), 290153, and the 2020 ITP post. The Safari 18.2 post has no offscreen content.
- **E6 converter, simulator and macOS builds, NOT_RUN.** The packager on a hello-world extension and on the WXT output, `xcodebuild ... CODE_SIGNING_ALLOWED=NO`, and temporary install were not run. Reason: no Xcode (E1), no GUI automation, admission refused (E2).

## Blockers

- Xcode is not installed here. Installing it is outside this task's constraints and may need an Apple ID sign-in.
- The `offscreen` release status is unresolved. Without it the current topology (ADR-0002, also `permissions: ["offscreen"]` in `apps/extension/wxt.config.ts`) cannot run in Safari. The fallback would be a hidden extension page or a Worker in the background page, which is a design change and not evaluated.
- Real-device testing probably needs money and agreement acceptance (below).

## Cost and authorization list (nothing was done)

| Item | Needs |
|---|---|
| Apple Developer Program membership | Paid and annual (price not verified); founder purchase and acceptance of the Apple Developer Agreement |
| Real-device install (iPhone/iPad) | Membership per Apple's running page; free Personal Team (3 devices, 7-day profiles per compare-memberships) is unconfirmed |
| TestFlight and App Store submission | Membership, App Store Connect, privacy policy URL |
| Developer ID notarized macOS distribution | Membership |
| macOS unsigned local testing | No money; developer-only, resets on Safari quit |
| Installing Xcode | Free download, large disk and swap cost; owner action |

## Recommendation

Do not commit to Safari or mobile yet. Cheapest next steps, in order:

1. Owner installs Xcode (no purchase). Then run the E6 commands. They are free and cover macOS Safari with unsigned extensions, plus iOS simulator builds with `CODE_SIGNING_ALLOWED=NO`.
2. Test `offscreen`, Worker, WASM CSP and IndexedDB inside a minimal extension on macOS Safari 26.x and the simulator.
3. Decide on the founder purchase only if steps 1 and 2 pass. Until then real-device behavior (permissions UX, memory kills, 7-day eviction) stays UNKNOWN.

## Not run

Converter and packager, WXT build, unsigned macOS and simulator builds, temporary install, any simulator or device test, real-device free-ID install, App Store review, membership price.
