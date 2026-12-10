# Browser support matrix (CIB-105)

Machine-readable source: `browser-support-matrix.json` (schema 1). Guarded by `apps/extension/tests/browserSupportMatrix.test.ts`. Prose, sources and the documentation-level capability matrix: `docs/discovery/browser-support-tiers.md`.

Planned slot and verified status are separate columns. No row is a support claim. Statuses: PASS, NOT_RUN, NOT_VERIFIED, DEFERRED. A row may only be called SUPPORTED with a REAL_DEVICE or DESKTOP_REAL artifact; none is today.

| Row id | Browser | Tier | Planned slot | Claim | Status | Evidence level |
|---|---|---|---|---|---|---|
| `chromium-chrome-desktop` | Chrome desktop | Tier 1 | MVP1.0 | Product extension installs and runs (supported claim) | NOT_VERIFIED | DOCS_ONLY |
| `chromium-edge-desktop` | Edge desktop | Tier 1 | MVP1.0 | Extension passes in Edge | NOT_VERIFIED | DOCS_ONLY |
| `chromium-brave-desktop` | Brave desktop | Tier 1 | MVP1.0 | Extension passes in Brave | NOT_VERIFIED | NONE |
| `chromium-arc-desktop` | Arc desktop | Tier 1 | MVP1.0 | Extension passes in Arc | NOT_VERIFIED | NONE |
| `firefox-desktop-product-background` | Firefox desktop 161.0.1 (macOS, headless) | Tier 1 | MVP1.1 (epic text only) | Product background keeps a 65 s fixture snapshot download alive and completes indexing (n=3) | PASS | DESKTOP_REAL |
| `firefox-desktop-capability-probe` | Firefox desktop 161.0.1 stock (macOS) | Tier 1 | MVP1.1 (epic text only) | CIB-63 capability probe reports produced (desktop web page, not extension context; PR #451) | PASS | DESKTOP_REAL |
| `safari-webkit-engine-probe` | WebKit 26.0 Playwright build; not Safari | Tier 1 | MVP1.1 | Engine probe ran; Safari behaviour inferred | NOT_VERIFIED | NONE |
| `firefox-desktop-supported` | Firefox desktop | Tier 1 | MVP1.1 (epic text only) | Supported (full CIB-104 gates) | NOT_VERIFIED | DESKTOP_REAL |
| `safari-macos` | Safari macOS | Tier 1 | MVP1.1 | Extension runs in Safari | NOT_VERIFIED | DOCS_ONLY |
| `safari-ios-ipados` | Safari iOS/iPadOS | Tier 1 | MVP1.2 candidate | Extension runs on device | NOT_RUN | NONE |
| `firefox-android` | Firefox Android | Tier 1 | MVP1.2 candidate | Extension runs on device | NOT_RUN | NONE |
| `mobile-chromium` | Chrome mobile; Edge Mobile; Vivaldi Android | Unsupported / Tier 2 | none / MVP1.2 candidate | Extension capability established | NOT_VERIFIED | NONE |
| `tier2-3-other` | Opera/GX, Vivaldi, Zen, Samsung Internet, Orion | Tier 2/3 | MVP3.0 | Extension runs | DEFERRED | NONE |
