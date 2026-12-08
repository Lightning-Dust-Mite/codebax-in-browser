# CIB-63 capability probe: desktop engine runs (2026-12-09)

Probe: `benchmarks/mobile-probe/` at base `fb2347b0` (origin/mvp-1.1). Command: `node benchmarks/mobile-probe/run.mjs --out-dir <dir>` (Playwright 1.57.0 from `~/.cache/codebax-toolchain/bench`, headless, loopback `127.0.0.1` static server, own Playwright contexts only). Heavy admission: the run was preceded by an ADMIT from `memory-admission.py check --weight heavy`; no artifact of that output is stored (NOT_VERIFIED). The report filenames carry the UTC date 2026-12-08 (run happened late 2026-12-08 UTC); the directory is named for the evidence date.

## Labels (read before using)

| Layer | Status |
|---|---|
| Chromium 143.0.7499.4 (Playwright chromium build), macOS | DESKTOP_EMULATION, RAN |
| Firefox 144.0.2 (Playwright Firefox build) | DESKTOP_EMULATION, RAN. This is NOT Firefox 161 (the version the ticket mentions): the installed Playwright pins 144. Playwright's Firefox is a patched build, not stock release Firefox. |
| WebKit 26.0 (Playwright WebKit build), macOS | DESKTOP_EMULATION, RAN. Not Safari, not iOS. |
| iOS Safari / iPadOS, Android Chrome / Firefox, any phone, simulator or emulator | NOT_RUN (no device or simulator image used) |
| Extension-context capabilities (offscreen, event pages, background lifecycle, real eviction/suspension) | NOT_RUN. The page is a plain web page; CSP variants only approximate extension CSP. |
| Memory pressure behaviour, storage quota-exceeded and eviction behaviour | NOT_RUN. Probe records `estimate()` and API presence only; `persist()` is never called. |

A desktop engine result is not mobile evidence. Nothing here is product support.

## Results

One file per engine, four CSP variants each (`default`, `ext-like`, `no-wasm-keyword`, `isolated`). All three files validate against the probe schema; no variant failed to produce a report.

Default variant, differences between engines:

| Probe | Chromium | Firefox | WebKit |
|---|---|---|---|
| worker (dedicated, module, shared, nested), wasm basic, SIMD, EH, IndexedDB, estimate, persist API, BroadcastChannel, large ArrayBuffer clone, lifecycle listeners | SUPPORTED | SUPPORTED | SUPPORTED |
| opfs.root, opfs.sync_access_handle | SUPPORTED | SUPPORTED | ERROR (`UnknownError: The operation failed for an unknown transient reason (e.g. out of memory).` (a worker-context variant reports `Error: worker error: unknown`)). Treat as inconclusive: may be a property of the Playwright WebKit context, not of Safari. Needs a real Safari / simulator run. |
| wasm.threads (default) | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED (no SharedArrayBuffer without cross-origin isolation) |
| wasm.threads (`isolated` variant, COOP+COEP) | SUPPORTED | SUPPORTED | SUPPORTED |
| perf.longtask | SUPPORTED | UNSUPPORTED | UNSUPPORTED |
| perf.measure_memory | UNSUPPORTED (default) | UNSUPPORTED | UNSUPPORTED |
| idle.requestidlecallback | SUPPORTED | SUPPORTED | UNSUPPORTED |
| navigation.api | SUPPORTED | UNSUPPORTED (144) | SUPPORTED |

Notes:
- ERROR rows under `ext-like` and `no-wasm-keyword` are worker/wasm probes blocked by the CSP variant (blob-URL workers, missing `'wasm-unsafe-eval'`); see `cspViolations` in each run. They are data about the CSP variant, not engine failures. Packaged-file workers in a real extension are not tested.
- Storage quota numbers (for example WebKit 1000 MiB, Firefox 10 GiB) belong to ephemeral Playwright profiles on a desktop and must not be read as device quotas.
- Feature detection only: presence of a lifecycle listener or API is not evidence it fires or behaves usefully under mobile suspension.
