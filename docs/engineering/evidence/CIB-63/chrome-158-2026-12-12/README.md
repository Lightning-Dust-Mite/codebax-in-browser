# CIB-63: probe in Chrome 158 (2026-12-12)

Two schema-valid result files from `benchmarks/mobile-probe/run.mjs` (harness flags from PR #661). Details and commands: `provenance.json`. Plan: `../chrome-158-and-device-plan-2026-12-12.md`.

| File | Label | Status |
|---|---|---|
| `chromium-158.0.8127.108-2026-12-12.json` | DESKTOP_REAL Chrome 158.0.8127.108, macOS 15.7.9, headless, no emulation (file field `environment` is `desktop-proxy`, the schema's only desktop value) | PASS as report: exit 0, 4 CSP variants, validator ok |
| `chromium-158.0.8127.108-cdp-emulated-2026-12-12.json` | Same binary with CDP emulation (CPU 4x, network 150 ms / about 1.6 Mbit/s, 390x844 DPR3 mobile metrics, touch). Emulation of CPU, network and viewport only | PASS as report: exit 0, 4 CSP variants, validator ok |

Reading the results (default variant): 22 SUPPORTED, 2 UNSUPPORTED (`wasm.threads`, `perf.measure_memory`). The `ext-like` and `no-wasm-keyword` variants show ERROR for worker and OPFS sync-handle checks and (no-wasm-keyword) `wasm.basic`, which are CSP effects the variants exist to measure. Every check status is identical to Chromium 143 (Playwright build, PR #357) in all four variants: Chrome 158 adds no new capability finding, it confirms the pinned major.

n = 1 per variant per file; no timing or performance claim is made. Machine was not idle (other sessions active, load average about 4).

Not provided by this evidence, and not PASS: iOS Safari, Android, any phone, simulator or emulator (NOT_RUN); eviction, jetsam, memory pressure, real storage quota (NOT_VERIFIED); extension context (NOT_VERIFIED). CPU throttling does not reproduce mobile hardware.
