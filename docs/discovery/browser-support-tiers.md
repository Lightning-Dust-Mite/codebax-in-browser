# CIB-105: Browser support tiers, capability matrix and maintenance economics

Status: **Proposed** (policy and discovery draft; not an independent review; not accepted by the founder). Date: 2026-12-07. Base: `origin/mvp-1.0` `5ff3d2b`. Epic: CIB-104. Jira: CIB-105 (Fix Version `codebax-in-browser MVP 0.0`).

**This document commits the product to nothing.** A tier here is a proposed priority and release slot taken from the existing Jira Fix Versions. It is not a promise of support, a date, a store submission or a spend. Support is claimed only per the epic acceptance rule: a browser/OS/version combination is "supported" only after real extension installation and the gates in CIB-104 pass on a real runtime, with exact tested artifacts recorded. Today no non-Chromium run exists (see "Evidence environment").

## 1. Evidence rules and labels

- **VERIFIED(source)**: the fact was read today (2026-12-07) from the named primary source (official documentation, MDN, browser-compat-data, vendor bug tracker, or this repository's source). Facts read through a summarising fetch tool are listed with the URL so a reviewer can re-read them; a reviewer should treat them as "read once, not independently re-verified".
- **NOT_VERIFIED**: anything else. Carried forward facts from CIB-61/62/63/65/66 are marked `NOT_VERIFIED (carried: <doc>)` because this task did not re-read their sources. Nothing marked NOT_VERIFIED is a claim.
- Result vocabulary for the matrix follows the epic: PASS / FAIL / NOT_VERIFIED / UNSUPPORTED, plus NOT_RUN where an experiment was possible but not run. **Planned** (a release slot) and **verified** (executed evidence) are always separate columns.
- Three questions are kept apart throughout, per the epic: **engine** (does the browser engine have the web platform feature), **extension compatibility** (does the browser's extension runtime implement the API/manifest we use), and **market coverage** (not researched here; no usage-share figure is cited, so none is claimed).

### Evidence environment

- Documentation and bug-tracker reads on 2026-12-07 (this task). No extension was installed, built, or run in any browser for this task (docs-only; light work).
- Prior repo evidence reused, all documentation-only: `docs/discovery/mobile/safari.md` (CIB-61, Xcode not installed, nothing executed), `docs/discovery/mobile/firefox-android.md` (CIB-62, Firefox build NOT_RUN), `docs/discovery/adr/0008-browser-adapters-and-index-providers.md` (CIB-66, PROPOSED). The capability probe of CIB-63 lives on branch `origin/mvp0/CIB-63/test/capability_probe`; its results were not re-read here (NOT_VERIFIED).
- The current product build is Chromium-only: `apps/extension/wxt.config.ts` declares `permissions: ["offscreen"]`, `host_permissions: ["https://codeload.github.com/*"]`, one web-accessible resource (`lazy.js`, `use_dynamic_url: true`), a service-worker background and an offscreen analyzer host (ADR-0002). SRC, read 2026-12-07.

## 2. Proposed tiers mapped to the actual Jira Fix Versions

Fix Versions were read from Jira on 2026-12-07. "Verified status" is NOT_VERIFIED for every row below because no non-Chromium extension run has happened; Chromium itself has product evidence (ADR-0002, RESULTS.md) but only for Chrome, and the family members are not individually verified.

| Tier | Browsers | Jira issue and Fix Version | Planned slot | Verified status |
|---|---|---|---|---|
| Tier 1, MVP1.0 | Chromium desktop family: Chrome, Edge, Brave, Arc | CIB-106 (shared WXT build, adapter contract) and CIB-107 (family parity), `codebax-in-browser MVP 1.0`; CIB-109 golden-journey lanes, MVP 1.0 | MVP1.0 | Chrome only has prior evidence; Edge, Brave, Arc NOT_VERIFIED |
| Tier 1, MVP1.1 | Safari macOS | CIB-108, `MVP 1.1` | MVP1.1 | NOT_VERIFIED (CIB-61 docs only) |
| Tier 1, MVP1.1 (see gap below) | Firefox desktop | Epic CIB-104 text: "MVP1.1: Firefox and Safari desktop production runtime". CIB-110 (per-browser release matrix) and CIB-111 (multi-store packaging) carry `MVP 1.1`. **No child issue among CIB-106..117 is titled for Firefox desktop.** | MVP1.1 per epic text only | NOT_VERIFIED (CIB-62 covers Firefox Android; desktop Firefox build NOT_RUN) |
| Tier 1, MVP1.2 candidate | Safari iOS/iPadOS, Firefox Android | CIB-60, `MVP 1.2 (candidate)` (entry: MVP1.1 released and mobile feasibility accepted) | MVP1.2 candidate | NOT_VERIFIED |
| Tier 2, MVP1.2 candidate | Edge Mobile, Vivaldi Android (experimental) | CIB-112, `MVP 1.2 (candidate)`: a feasibility and support decision, not an implementation | MVP1.2 candidate | NOT_VERIFIED |
| Tier 2, MVP3.0 | Opera/GX, Vivaldi desktop, Zen | CIB-113, `MVP 3.0` | MVP3.0 | NOT_VERIFIED |
| Tier 3, MVP3.0 | Samsung Internet, Orion, future mobile extension ecosystems (experimental) | CIB-114, `MVP 3.0` | Discovery only; not a release promise | NOT_VERIFIED |
| Unsupported | Chrome mobile, the native GitHub app | Epic CIB-104: "unsupported unless actual extension capability is established" | none | UNSUPPORTED by policy; not tested |

Notes on the mapping.

1. The epic text puts Firefox desktop, Safari macOS and mobile in "Tier 1 delivery targets", while release slots place only the Chromium family in MVP1.0. This document therefore separates **tier (priority and quality bar)** from **release slot**. A Tier 1 browser in a later slot is a planned target, not a current promise.
2. Tier 1 requires, per the epic: real extension installation, shared semantic correctness and immutable commit, golden navigation journeys (CIB-101..103/109), UX and accessibility, permissions and privacy, local performance and resource lifecycle, and regression gates. Tier 2 requires smoke tests and honest limitations. A smoke or install test never replaces full-feature parity or real-browser verification of the CIB-104 gates for any browser that is called supported: a browser with only a smoke result is labelled "smoke-only, not supported". Tier 3 is never a release promise.
3. **Gap for the founder or coordinator**: Firefox desktop has a release slot only in epic prose. A child issue is needed, or the slot must be confirmed (see section 9, decision D1).
4. Minimum supported browser versions are proposed only where a source below gives a number; otherwise NOT_VERIFIED and set by the first real run. No "latest N versions" policy is invented here.

## 3. Capability matrix

Columns are browsers; each cell is a status plus a source tag. Source tags are in section 4. Chromium-family cells other than Chrome are **inherited from Chrome by engine and are NOT_VERIFIED** for each product, because no run exists and the family members differ in store, policy and API-subset (see E-row 10 for Edge).

Legend: `V` = VERIFIED today from the tagged source (documentation, not execution; a documented API is not a tested one). `NV` = NOT_VERIFIED. `UNSUP` = documented as unsupported. Every cell is **documentation-level evidence**, never an executed PASS.

| # | Capability the product needs | Chrome / Chromium | Firefox desktop | Safari macOS | Firefox Android | Safari iOS/iPadOS |
|---|---|---|---|---|---|---|
| 1 | MV3 content script on github.com | V (product ships it; SRC S1) | NV (carried: CIB-62; MDN confirms MV3 `host_permissions` from 109, S6) | NV (carried: CIB-61; `host_permissions` Safari 15.4, S6) | NV (carried: CIB-62; mirrors Firefox in BCD, S6) | NV (carried: CIB-61; mirrors Safari in BCD, S6) |
| 2 | Background lifecycle | V: service worker; 30 s idle, 5 min per request, 30 s per `fetch` response (S2) | V: no `background.service_worker`; `background.scripts` event page (S3) | V: supports both service worker and scripts; defaults to `scripts` when both present (S3) | NV (carried: CIB-62: Android may kill idle processes) | NV (carried: CIB-61: wake latency UNKNOWN) |
| 3 | Offscreen document (current analyzer host, ADR-0002) | V: `offscreen` permission, Chrome 109+, one document per extension, only the `runtime` extension API available inside, reason `WORKERS` exists (S4) | V: **UNSUPPORTED**; Bugzilla 1807830 `RESOLVED WONTFIX` (S7) | NV: no BCD entry as of CIB-61 (BCD 8.1.11); WebKit bug 321513 shows work in progress; shipping status UNKNOWN (carried: CIB-61) | V: same engine decision as desktop Firefox (S7); Android build NOT_RUN | NV (same as Safari macOS) |
| 4 | Alternative analyzer host | n/a (offscreen is the current host) | NV: event page hosting a Worker is the candidate; **untested** (carried: CIB-62) | NV: hidden extension page or background Worker are candidates; **not evaluated** (carried: CIB-61) | NV (as Firefox desktop; Android memory and kill behaviour unmeasured) | NV |
| 5 | Web Worker for analyzers | V in repo: Python engine runs in a Worker in the offscreen document (SRC S1, ADR-0010) | NV: untested in an extension event page | NV: untested in extension pages (carried: CIB-61) | NV | NV |
| 6 | WASM and extension-page CSP (`wasm-unsafe-eval`) | V in repo: product CSP gate `EXTENSION_PAGES_CSP` (SRC S1) | NV | NV: WebKit 290153 fixed in 293854@main (2025-04-18) but no shipping-release verification (carried: CIB-61) | NV | NV |
| 7 | IndexedDB in extension origin (shard store, ADR-0007) | V in repo (SRC S1) | NV: not measured in an extension | NV: not measured in an extension; Safari 7-day eviction scope for extension storage unaddressed (carried: CIB-61) | NV | NV |
| 8 | OPFS availability and quota | NV (the product does not use OPFS today, ADR-0008 C7) | NV | NV | NV | NV |
| 9 | Storage quota and eviction behaviour, any store | NV: not measured in any browser for this product | NV | NV | NV | NV |
| 10 | Web-accessible resources, object form (`resources` + `matches`) | V: Chrome 88 (S5) | V: Firefox 109 (S5) | V: Safari 15.4 (S5) | V: **`false`** for Firefox Android in BCD (S5); the current manifest uses this form | V: mirror of Safari (S5) |
| 11 | WAR `use_dynamic_url` (used by the current manifest) | V: Chrome 130 (S5) | V: **`false`** (S5) | V: partial; "the extension's base URL is always dynamic in Safari" (S5) | V: mirror, `false` (S5) | V: partial (S5) |
| 12 | Host permissions (`host_permissions`, MV3) | V: Chrome 88 (S6) | V: Firefox 109 (S6); users can revoke host permissions (carried: CIB-62) | V: Safari 15.4 (S6); Safari never grants host access without a user action (carried: CIB-61) | V: mirror of Firefox (S6) | V: mirror of Safari (S6) |
| 13 | `chrome.scripting` | V: Chrome 88, MV3 (S6). **Not used by the product**; the manifest forbids it (SRC S1) | V: Firefox 102 (S6) | V: Safari 15.4 (S6) | V: mirror (S6) | V: mirror (S6) |
| 14 | `browser.*` namespace with promises | V: Chrome 148; Edge 136; Opera 121 (S3b) | V: native (S3b) | V: native (S3b) | V: native | V: native |
| 15 | Extension install and distribution | V: Chrome Web Store registration requires a one-time fee, amount not on the fetched page (S9); Edge: separate Edge Add-ons developer account (S10) | V: signing by Mozilla required for release and beta Firefox; listed (AMO) or unlisted self-distribution (S11) | V: Safari supports signed extensions only (macOS); distribution via App Store or Developer ID notarised outside it; requires Apple Developer Program membership (S12) | NV (carried: CIB-62; AMO listing is the expected route; not re-read) | V: signing required for device test and distribution; simulator may run unsigned extensions (S12) |
| 16 | Store policy specifics for our permission and local-index model | NV: policy text not re-read for this task | NV | NV: App Store Guideline 4.4.2, 2.5.2, 5.1.1(i) cited by CIB-61 (carried), not re-read | NV | NV |
| 17 | Minimum browser version (extension viability) | NV (derive from first run; Chrome 109+ for offscreen alone, S4) | NV (Firefox 121+ for `scripts` regardless of `service_worker`, S3; Navigation API needs 147, carried: ADR-0008 C8) | NV (Safari 15.4 for MV3 `host_permissions`/`scripting`, S5/S6; Navigation API needs 26.2, carried: ADR-0008 C8) | NV | NV |

Rows 10 and 11 are **concrete, sourced portability facts about our own manifest**: the current `web_accessible_resources` entry uses `use_dynamic_url: true` and the object form with `matches`. BCD records `use_dynamic_url` as unsupported in Firefox and the object form's `matches`/`resources` as `false` for Firefox for Android. A per-target manifest transform (not a code fork) is therefore justified by evidence, and the mobile Firefox Android row is a potential blocker that needs a real-device check.

### Other browsers (Tier 2 and 3)

| Browser | Chromium-family claim | Status |
|---|---|---|
| Edge desktop | Microsoft documents that Chrome extension APIs and manifest keys are code-compatible with Edge, with porting steps (remove `update_url`, rebrand if "Chrome" is in the name, check the supported-API list) and publishing through Edge Add-ons (S10). VERIFIED as documentation; whether our build passes in Edge is NOT_VERIFIED | Tier 1 MVP1.0 target |
| Brave, Arc | Brave's install-from-Chrome-Web-Store support page returned HTTP 403 to the fetch tool; **no source read for Brave or Arc**. Chromium base is common knowledge, not a cited fact | NOT_VERIFIED |
| Opera/GX, Vivaldi, Zen, Edge Mobile, Vivaldi Android, Samsung Internet, Orion | Not researched in this task. Opera 121 supporting `browser.*` is the only fact read (S3b). Zen is described by the epic as a candidate; its extension runtime was not read | NOT_VERIFIED |

## 4. Sources

| Tag | Source | Read | Facts used |
|---|---|---|---|
| S1 | This repository at `5ff3d2b`: `apps/extension/wxt.config.ts`, `docs/discovery/adr/0002-runtime-topology.md`, `0007`, `0008`, `0010` | 2026-12-07 | Current manifest, permissions, WAR form, hosts, product topology |
| S2 | [Chrome: extension service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle) | 2026-12-07 | 30 s idle, 5 min request, 30 s fetch response and reset rules |
| S3 | [MDN: manifest `background`](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background) | 2026-12-07 | Firefox has no `service_worker` (bug 1573659); event pages; Firefox 121; Safari supports both; cross-browser MV3 shape declaring both keys |
| S3b | [MDN: Build a cross-browser extension](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Build_a_cross_browser_extension) | 2026-12-07 | Per-browser background model; `browser.*` in Chrome 148, Edge 136, Opera 121; Safari packaged "similar to apps" |
| S4 | [Chrome: `chrome.offscreen`](https://developer.chrome.com/docs/extensions/reference/api/offscreen) | 2026-12-07 | Permission, Chrome 109+, single document, `runtime` API only, reasons incl. `WORKERS`, no lifetime limit except audio |
| S5 | [MDN BCD `web_accessible_resources.json`](https://raw.githubusercontent.com/mdn/browser-compat-data/main/webextensions/manifest/web_accessible_resources.json) | 2026-12-07 | Object-form and `use_dynamic_url` support by browser |
| S6 | MDN BCD [`scripting.json`](https://raw.githubusercontent.com/mdn/browser-compat-data/main/webextensions/api/scripting.json) and [`host_permissions.json`](https://raw.githubusercontent.com/mdn/browser-compat-data/main/webextensions/manifest/host_permissions.json) | 2026-12-07 | `scripting`: Chrome 88, Firefox 102, Safari 15.4; `host_permissions` MV3: Chrome 88, Firefox 109, Safari 15.4. "mirror" means derived from the parent engine's entry, not separately tested |
| S7 | [Bugzilla 1807830 "Implement chrome.offscreen"](https://bugzilla.mozilla.org/rest/bug/1807830) | 2026-12-07 | `RESOLVED WONTFIX`, last change 2025-05-27 |
| S9 | [Chrome Web Store: register](https://developer.chrome.com/docs/webstore/register) | 2026-12-07 | One-time registration fee; **amount not stated on the page** |
| S10 | [Microsoft Learn: Port a Chrome extension to Microsoft Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/port-chrome-extension) | 2026-12-07 | Code compatibility, porting steps, Edge Add-ons publishing |
| S11 | [Extension Workshop: signing and distribution overview](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/) | 2026-12-07 | Mozilla signing required for release/beta; listed vs unlisted. AMO fee status **not stated** on the page |
| S12 | Apple: [Distributing your Safari web extension](https://developer.apple.com/documentation/safariservices/distributing-your-safari-web-extension) (read via its `tutorials/data` JSON) and [Compare memberships](https://developer.apple.com/support/compare-memberships/) | 2026-12-07 | Signed-only on macOS; signing for device and distribution; Developer ID outside the Mac App Store; free Personal Team limits (10 App IDs and 3 devices, 7-day expiry, 3 apps per device). **Annual price not stated** on the pages read |

Not obtainable today: the Apple page for converting an extension (JSON endpoint returned 404; CIB-61 read the packager page earlier and recorded that the converter is now the "Safari web extension packager"; carried, NOT_VERIFIED) and Brave's extension-support page (HTTP 403).

## 5. Maintenance economics

No cost was measured in hours or money for this document, and none is estimated numerically. The figures below are structural counts and relative ordering derived from the evidence above. They are **proposals for the CIB-110/111 owners to measure**, not facts.

### What the shared WXT build can cover (proposal, NOT_VERIFIED by build)

- **One source, one analyzer, one protocol, one shard format.** ADR-0008 decision 3 already fixes this: no duplicate semantic engines; shard bytes and snapshot keys are identical across platforms.
- **Chromium family (Chrome, Edge, Brave, Arc)**: one MV3 artifact is the working assumption. Edge documents code-compatibility (S10). Per-store listings are separate publication work (Chrome Web Store, Edge Add-ons). How Brave and Arc obtain the extension was not verified.
- **Firefox desktop (and Android)**: same TypeScript and analyzers; a **different built manifest and background entry** (event page via `background.scripts`, S3), a different analyzer host (no offscreen, S7), WAR manifest changes (S5), and `browser_specific_settings`. WXT per-target builds are the expected mechanism (ADR-0008 cites WXT D11; whether WXT emits the right Firefox manifest for our build is NOT_RUN).
- **Safari**: the same web-extension payload wrapped by Apple packaging; needs Xcode and signing (S12). Not buildable without Xcode, which is not installed on the dev host (CIB-61 E1).

### What needs a per-browser adapter (evidence-backed only)

Only ADR-0008's evidence rows justify runtime adapters: analyzer host (C1), transport and sender checks (C5/C6), storage placement (C7), interaction source (C9), host permission handling (C11). This document adds **one build-time item**: the manifest profile for background keys, WAR form and `use_dynamic_url`, `browser_specific_settings` (rows 10 and 11 of the matrix). No adapter is justified for browsers with no evidence of a difference.

### Recurring cost per browser (structural, relative)

| Driver | Chromium family | Firefox | Safari |
|---|---|---|---|
| Extra test lanes vs Chrome | one per additional browser product and channel (count only; none exist yet) | one real-browser lane (desktop), plus Android device lane at MVP1.2 | one macOS lane; iOS/iPadOS real-device lane at MVP1.2; simulators labelled as simulators |
| Release steps | one upload per store | AMO submission and Mozilla signing (S11) | archive, signing, review and notarisation or App Store (S12) |
| Paid or agreement-bound steps | Chrome Web Store one-time fee (amount NOT_VERIFIED); Edge Add-ons account (fee NOT_VERIFIED) | none shown on pages read (AMO fee status NOT_VERIFIED) | Apple Developer Program membership (S12), amount NOT_VERIFIED, and agreement acceptance |
| Relative ongoing effort (proposal) | lowest | medium | highest (separate toolchain, review latency, unresolved offscreen status) |

The "relative ongoing effort" row is an engineering judgment from the table, not a measurement. Measuring it is the purpose of CIB-110 and CIB-111.

## 6. Explicit non-goals

- No claim of support, date or store listing for any browser beyond the planned slots in section 2.
- No implementation, no extension code, manifest, build or CI change in this ticket.
- No paid infrastructure, paid SaaS fallback or silent upload. SaaS (managed indexing) remains PARKED.
- No per-browser forks of the codebase, no duplicate backend, no permanent keep-alive, no speculative wrappers (epic Architecture).
- No Apple Developer Program purchase, Xcode installation with licence acceptance, App Store Connect account, store submission or agreement without explicit founder authorisation.
- No Chrome mobile or native GitHub app support unless an actual extension capability is established.
- No widening of permissions to obtain parity. No weakening of existing performance budgets.
- No performance claim for any browser from Chromium measurements (ADR-0008 C13: not transferable).

## 7. Risks

| # | Risk | Evidence | Mitigation (proposal) |
|---|---|---|---|
| R1 | The analyzer host, offscreen, does not exist in Firefox (WONTFIX) and is unresolved in Safari | S7; CIB-61 | Fail closed (analyzer host reports `unavailable`, UI abstains, ADR-0008 decision 6); spike an event-page or hidden-page host before any parity claim |
| R2 | Our manifest uses WAR features Firefox lacks (`use_dynamic_url`) or Firefox Android lacks (object form `matches`/`resources`) | S5 | Per-target manifest profile; verify on a real Firefox Android device before MVP1.2 |
| R3 | Safari requires Xcode, signing and an Apple Developer Program membership to distribute; real-device testing is bound by free-tier limits | S12; CIB-61 | **No spend without the founder.** macOS unsigned local testing needs no money but needs Xcode, which needs licence acceptance and disk admission |
| R4 | Safari background and storage behaviour (wake latency, IndexedDB/OPFS in extensions, eviction) unknown | CIB-61 | Run the CIB-61 experiments E6 once Xcode is authorised; do not claim before |
| R5 | Store policy changes could invalidate the permission/local-index model | policy text not re-read here | Re-read store policies at CIB-111; record the date |
| R6 | Version drift: the support matrix goes stale (BCD, store policy, browser versions change) | n/a | Each matrix row carries a read date; revalidate at each release window |
| R7 | Emulation or simulator results being mistaken for device evidence | Epic acceptance | Label simulator rows "Simulated"; never mark PASS on Tier 1 from emulation |
| R8 | Chromium-family members behave differently (store routing, extension API subset, policies) although they share an engine | S10 (Edge documents a supported-API list) | One smoke lane per family member is a minimum for any mention, not a basis for naming it supported: "supported" needs real installation plus the CIB-104 gates on that member; a smoke-only member is labelled "smoke-only, not supported"; do not infer from Chrome |
| R9 | Firefox desktop has no child issue; the slot could be lost | Jira scan | Founder decision D1 |

## 8. Proposed capability-adapter contract outline for CIB-106 (no code)

CIB-106 should **reuse ADR-0008**, not redefine it. ADR-0008 (PROPOSED, CIB-66) already specifies the interface seams: `HostCapabilities`, `AnalyzerHost`, `SnapshotStore`, `Transport`, `InteractionSource` and the `IndexProvider` seam, with migration tasks (including N1, target-aware gates). This document proposes the following additions and constraints for CIB-106 to consider. All are proposals.

1. **Target model.** A closed set of build targets (for example `chromium`, `firefox`, `safari`), each with a *manifest profile* generated at build time from one source manifest. Profile differences are limited to evidence-backed items: background key (`service_worker` vs `scripts`, S3), WAR shape and `use_dynamic_url` (S5), `browser_specific_settings`, and the `offscreen` permission (Chromium only). No target may add a permission that the Chromium target lacks without a recorded review.
2. **Capability report.** At runtime, `HostCapabilities` returns a typed record of probed capabilities (analyzer host available, Worker available, WASM available, IndexedDB available, host permission granted, navigation API available). Selection is by probe; build targets only fix what cannot be probed. The record is the machine-readable matrix input: one row per browser, version and OS, with the tested artifact hash, the environment label (real device, real desktop, simulator, emulation) and status PASS / FAIL / NOT_VERIFIED / UNSUPPORTED.
3. **Explicit unsupported state.** If a required capability is missing, the extension must not degrade silently. It reports `unavailable` with a reason code, builds no index, and shows an honest message. Version floors (`strict_min_version` and equivalents) are set only from the first real run.
4. **Gate parity.** Manifest lint, residue checks and the network allow-list must run for every target with no weaker rule than Chromium (ADR-0008 N1). The lint must not fail open on a `background.scripts` bundle (ADR-0008 C3).
5. **Single semantic path.** Adapters change where and how code runs, never what it computes. Golden journeys (CIB-101..103, CIB-109) are the shared registry; no second framework.
6. **Adapter admission rule.** A new adapter needs an evidence row (a cited or measured difference), a named owner issue and a fail-closed default. No adapter for a browser with no evidence of a difference.
7. **Machine-readable matrix.** CIB-105's Jira text names `docs/architecture/browser-support.md` and a machine-readable matrix as the evidence home. This discovery document is the proposed content source; promotion to that path and a JSON schema are deferred to CIB-106/110 (decision D2).

## 9. Open decisions and gaps for the founder or coordinator

| ID | Item | Recommendation | Impact if unanswered |
|---|---|---|---|
| D1 | Firefox desktop has a release slot (MVP1.1) only in CIB-104 prose and no child issue | Create a child issue under CIB-104 with Fix Version MVP 1.1, or confirm the slot | Firefox desktop may be dropped from MVP1.1 planning |
| D2 | Canonical location of the published matrix (`docs/architecture/browser-support.md` per CIB-105 text vs this discovery path) | Keep this file as discovery evidence; publish the policy at the architecture path when CIB-110 produces tested rows | Duplicate or stale policy documents |
| D3 | Authorise Xcode installation (licence acceptance, multi-GB download, disk admission) to run CIB-61 experiments | Authorise only when Safari macOS (CIB-108) is about to start; no purchase needed | Safari remains documentation-only |
| D4 | Apple Developer Program membership purchase and agreement | Do not buy before macOS and simulator experiments pass (CIB-61 recommendation) | No Safari distribution or real-device iOS test is possible |
| D5 | Whether the epic's "Tier 1" wording (includes Safari/Firefox/mobile) or the release slot governs what may be called "supported" | Support is claimed only after the epic acceptance gates pass for that exact browser, version and OS | Over-promising |
| D6 | Whether the MVP1.0 Chromium family must include a real run on each of Edge, Brave and Arc, or a Chrome run plus smoke on the others | Real installation plus the CIB-104 gates on each member before naming it supported; a Chrome run plus smoke on the others means the others are "smoke-only, not supported", never "supported" (R8) | Unverified family claims |

No ADR is created by this ticket. The decisions above are product or authorisation decisions, not architecture; the architecture already sits in ADR-0008. If CIB-106 changes ADR-0008 (for example the manifest profile), that change belongs in an ADR amendment. Next free ADR number on all remote branches read on 2026-12-07: 0018 (0017 is the golden-journey strategy on `origin/mvp1/CIB-102/test/golden_journey`).

## 10. NOT_VERIFIED summary (what was not done)

Any execution in any browser; Safari `offscreen`, Worker, WASM CSP, IndexedDB and OPFS in extension pages; Firefox event-page Worker hosting; quota and eviction anywhere; Brave, Arc, Opera/GX, Vivaldi, Zen, Edge Mobile, Vivaldi Android, Samsung Internet and Orion extension runtimes; store fees and the Apple Developer Program price (pages read did not state amounts); store policy text; market coverage; the CIB-63 probe results; Firefox Android distribution route.
