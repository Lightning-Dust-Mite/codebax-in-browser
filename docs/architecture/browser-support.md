# Browser support policy (CIB-105)

Status: PROPOSED policy, authored 2026-12-10 at `origin/mvp-1.1` `c62b83e3`. It needs an independent review; it is not self-accepted and promotes no browser to "supported". Sources, per-browser capability tables and the full risk list stay in [`docs/discovery/browser-support-tiers.md`](../discovery/browser-support-tiers.md) (the content source, PR #293). The machine-readable matrix is [`docs/engineering/browser-support-matrix.json`](../engineering/browser-support-matrix.json) (reading copy: [`BROWSER-SUPPORT-MATRIX.md`](../engineering/BROWSER-SUPPORT-MATRIX.md)), guarded by `apps/extension/tests/browserSupportMatrix.test.ts`.

Labels: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. A browser is "supported" only with a REAL_DEVICE or DESKTOP_REAL artifact for the full gates of CIB-104. No row meets that today.

## 1. Tiers

| Tier | Browsers | Planned slot | Verified status today |
|---|---|---|---|
| 1 | Chromium desktop family (Chrome, Edge, Brave, Arc) | MVP1.0 | Chrome has prior product evidence; Edge, Brave, Arc NOT_VERIFIED (matrix rows `chromium-*`) |
| 1 | Firefox desktop | MVP1.1 (epic text only) | Scoped PASS: product background on Firefox 161.0.1 headless, fixture repos, n = 3 per run (row `firefox-desktop-product-background`; evidence `docs/engineering/evidence/CIB-152/product-background-run-2026-12-09/` and `product-background-real-index-2026-12-10/`). Full support NOT_VERIFIED (row `firefox-desktop-supported`) |
| 1 | Safari macOS | MVP1.1 | NOT_VERIFIED; needs Xcode, deferred |
| 1, candidate | Safari iOS/iPadOS, Firefox Android | MVP1.2 candidate | NOT_RUN (no device) |
| 2 / 3 | Opera/GX, Vivaldi, Zen, Samsung Internet, Orion; Chrome/Edge/Vivaldi mobile | MVP3.0 / none | DEFERRED / NOT_VERIFIED |

Browser engine, extension API compatibility and market coverage are separate questions; an engine capability result never promotes a browser (see section 3).

## 2. Minimum versions

Floors come from a source or a real run, never from a "latest N" rule.

| Browser | Floor | Basis | Status |
|---|---|---|---|
| Firefox desktop | 147 | `strict_min_version` is enforced at or above the first Firefox with the Navigation API by `apps/extension/src/gates/manifest-lint.ts:158-159` (`FIREFOX_MIN_STRICT_MAJOR = 147`) and tested in `apps/extension/src/gates/target-profile.test.ts:301-311` | Gate PASS (existing tests); behaviour below 147 NOT_VERIFIED. Run evidence exists only for 161.0.1 (README of `docs/engineering/evidence/CIB-63/ff161-webkit-2026-12-10/`, where `navigation.api` is SUPPORTED in 161.0.1 and was UNSUPPORTED in Playwright Firefox 144) |
| Chrome / Chromium | 109 (documented minimum for `offscreen` alone) | `docs/discovery/browser-support-tiers.md` S4, matrix row 17 | NOT_VERIFIED; real floor set by the first real run |
| Safari | 15.4 for MV3 `host_permissions`; 26.2 for the Navigation API | `docs/discovery/browser-support-tiers.md` S5, S6, row 17 | NOT_VERIFIED; no Safari run |

## 3. Evidence rules

- A capability probe result in a web page (`benchmarks/mobile-probe/`) is desktop-proxy evidence. It is not extension-context, not mobile, not support. Firefox 161.0.1 stock: probe reports produced, PASS as a report (matrix row `firefox-desktop-capability-probe`, PR #451). Playwright WebKit 26.0 is not Safari: matrix row `safari-webkit-engine-probe` stays NOT_VERIFIED (OPFS ERROR there may be a Playwright-context property).
- Smoke tests never substitute for parity or real-browser gates (commit `76937247`).
- No paid infrastructure is assumed. Chrome Web Store, Edge Add-ons and Apple Developer fees are NOT_VERIFIED amounts and are founder or owner actions.

## 4. Upgrade and retirement rules (PROPOSED)

1. A floor rises only when a gate or a real run shows a required capability absent below it; the change updates this file, the matrix and the gate in one reviewed PR sequence (gate edits are protected paths and need an owner ASK).
2. A browser or channel is retired from a tier when its required capability disappears or its real-browser lane has been red for a release with no fix owner. Retirement is announced in release notes before the floor changes.
3. A missing required capability yields the explicit `unavailable` state with a reason code, never a silent degrade (`docs/discovery/browser-support-tiers.md` section 8, item 3).
4. Do not block Chrome delivery on speculative platforms.

## 5. Maintenance economics (structural, not measured)

No hours or money are measured or estimated numerically. Evidence-based structure: one source, analyzer, protocol and shard format (ADR-0008 decision 3). Build targets exist for both `build` and `build:firefox` (`apps/extension/package.json:11-12`). Per-browser recurring cost (extra test lanes, store submissions, signing) is ordered Chromium family lowest, Firefox medium, Safari highest, an engineering judgment from `docs/discovery/browser-support-tiers.md` section 5 to be measured by CIB-110 and CIB-111. Measured cost: NOT_VERIFIED.

## 6. Acceptance of CIB-105 (this document's claim)

| Criterion | Status |
|---|---|
| Versioned, machine-readable matrix with sources, artifacts, environment, planned vs verified | PASS: `docs/engineering/browser-support-matrix.json` schema 1; guard test `pnpm exec vitest run tests/browserSupportMatrix.test.ts` in `apps/extension`: 6 passed at the PR head |
| Policy published in docs (`docs/architecture/browser-support.md`) | PASS as a PROPOSED text; independent review NOT_RUN |
| Capability probes across the listed browsers | NOT_VERIFIED / PARTIAL: Chromium, Firefox 144 and 161.0.1, WebKit 26.0 desktop engines only; Edge, Brave, Arc, Safari, mobile and the Tier 2/3 set NOT_RUN |
| Published minimum versions | PARTIAL: Firefox 147 enforced by a gate; others NOT_VERIFIED |
| Maintenance cost estimate from evidence | NOT_VERIFIED (structural only) |

CIB-105 therefore stays open for probes on the remaining browsers and measured cost; none of that can be completed with documents alone.
