# CIB-63 capability probe: Firefox 161.0.1 and WebKit (2026-12-10)

Probe: `benchmarks/mobile-probe/` at base `a117953f` (origin/mvp-1.1). Machine-readable reports and `provenance.json` (browser version, OS, probe revision, commands) are in this directory. Report filenames carry the UTC date 2026-12-09; the run happened on 2026-12-10 local time. Heavy admission returned ADMIT before the runs. Complements `../desktop-probe-2026-12-09/` (Playwright Chromium 143, Firefox 144, WebKit 26.0).

All results are desktop-proxy evidence. They are not mobile evidence and not product support.

## Run labels

| Layer | Status |
|---|---|
| Stock Firefox 161.0.1 release build, macOS 15.7.9, via geckodriver 0.37.1 (headless, scratch profile) | RAN (all four CSP variants produced a report; schema validation passed) |
| WebKit 26.0 (Playwright webkit-2227, already installed locally), macOS | RAN (all four variants; schema validation passed). Not Safari, not iOS. No browser was installed or downloaded. |
| iOS Safari / iPadOS, Android Chrome / Firefox, phone, simulator, emulator | NOT_RUN (no device or simulator used) |
| Extension-context capabilities (offscreen, event pages, background lifecycle, eviction, suspension) | NOT_RUN. Plain web page; CSP variants only approximate extension CSP. |
| Memory pressure, quota-exceeded and eviction behaviour | NOT_RUN. Probe records `estimate()` and API presence only. |
| Page Visibility / freeze / discard events actually firing | NOT_RUN (listener presence only; NOT_VERIFIED that they fire usefully) |

## Per-capability results (default variant)

Statuses are the probe's own: PASS = SUPPORTED, FAIL = UNSUPPORTED/ERROR as reported.

| Probe id | Firefox 161.0.1 | WebKit 26.0 (Playwright) |
|---|---|---|
| worker.dedicated / module / shared / nested | PASS | PASS |
| wasm.basic, wasm.simd, wasm.exception_handling | PASS | PASS |
| wasm.threads | FAIL (UNSUPPORTED without cross-origin isolation); PASS in `isolated` variant (COOP+COEP) | same as Firefox |
| wasm.csp_effect | PASS (keyword effect observed: `no-wasm-keyword` blocks wasm) | same |
| idb.basic, storage.estimate, storage.persist_api (API presence; `persist()` never called) | PASS | PASS |
| opfs.root | PASS | FAIL (ERROR in all variants) |
| opfs.sync_access_handle | PASS | FAIL (ERROR in all variants) |
| broadcastchannel, clone.large_arraybuffer | PASS | PASS |
| perf.longtask | FAIL (UNSUPPORTED) | FAIL (UNSUPPORTED) |
| perf.measure_memory | FAIL (UNSUPPORTED) | FAIL (UNSUPPORTED) |
| lifecycle.listeners (listener presence only) | PASS | PASS |
| idle.requestidlecallback | PASS | FAIL (UNSUPPORTED) |
| navigation.api | PASS | PASS |
| input.pointer_touch, viewport.visualviewport, intl.basics | PASS | PASS |

Notes:
- Firefox 161.0.1 differs from the earlier Playwright Firefox 144 run in `navigation.api`: now SUPPORTED (144 reported UNSUPPORTED). `perf.longtask` is still UNSUPPORTED. Compare the JSON files for other fields.
- WebKit OPFS ERROR reproduces the earlier 2026-12-09 result (same Playwright build). It remains inconclusive for Safari: it may be a property of the Playwright WebKit context. A real Safari or simulator run is still needed; that is NOT_RUN.
- ERROR rows under `ext-like` and `no-wasm-keyword` for workers and `opfs.sync_access_handle` on Firefox are blob-URL workers blocked by the CSP variant (see `cspViolations`), data about the CSP variant and not engine failures. Packaged-file workers in a real extension were not tested.
- Storage quota numbers belong to ephemeral desktop profiles and must not be read as device quotas.
- Playwright Firefox 144 was a patched build; this stock Firefox 161.0.1 run supersedes it for the "Firefox 161" requirement of CIB-63 on desktop only.

## What this does not establish

- ADR-0008 acceptance is not claimed here.
- Mobile, device and lifecycle criteria of CIB-63 remain NOT_RUN. The ticket's documented design-decision mapping (docs/discovery/mobile/runtime-capabilities.md) is not updated by this change: NOT_VERIFIED.
