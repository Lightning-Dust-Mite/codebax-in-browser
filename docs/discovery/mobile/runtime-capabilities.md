# CIB-63: Mobile runtime capability probe and report

Retrieved 2026-12-03. Probe: `benchmarks/mobile-probe/`.

**Nothing here is product support.** This is feature detection plus documentation reading. It commits the product to no browser, no mobile platform and no date. A desktop engine result is never mobile evidence.

## Run status

| Run | Status | Reason |
|---|---|---|
| Probe in desktop Chromium (Playwright, `desktop-proxy`) | NOT_RUN as of 2026-12-03; SUPERSEDED by the next row (evidence dir `docs/engineering/evidence/CIB-63/desktop-probe-2026-12-09/`, PR #357) | `python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy` returned REFUSE (exit 77, `hysteresis: recovering (0/3 good checks >= 30s apart)`) on every attempt over about 15 minutes of polling on 2026-12-03. Not bypassed. |
| Probe in desktop Chromium, Firefox (Playwright build 144.0.2, not Firefox 161) and WebKit 26.0 (Playwright build) | DESKTOP_EMULATION, RAN 2026-12-08 UTC | Reports and labels: `docs/engineering/evidence/CIB-63/desktop-probe-2026-12-09/`. Supersedes the NOT_RUN rows for desktop engines; mobile devices remain NOT_RUN. |
| Probe on iOS Safari, Android Firefox, any phone, simulator or emulator | NOT_RUN | No device or Xcode/Android image available here. |
| Probe page served over localhost and its CSP variants fetched | PASS (headers only) | `node` request to `serve.mjs` returned the expected `Content-Security-Policy` per `?variant=`; no browser executed the page. |
| `node --test benchmarks/mobile-probe/probe-core.test.js benchmarks/mobile-probe/serve.test.mjs` | PASS | 9 tests (schema validator, pure helpers, server robustness and variant headers). |
| `node --check` of all probe sources | PASS | Syntax only. |

Consequence: **no probe result file exists**, and the probe's browser-side checks (`probe.js`) have never executed in any browser. Treat them as unverified code until the first run. The runner (`run.mjs`) will write `benchmarks/mobile-probe/results/<engine>-<date>.json` when admitted.

## Capability table

Columns: Chromium desktop-proxy = probe result (none obtained); Safari / Firefox Android = docs-derived from `safari.md` (CIB-61) and `firefox-android.md` (CIB-62). Docs-derived cells were not executed. UNKNOWN = the docs do not say.

| Probe id | Chromium (probe) | Safari iOS/macOS (docs-derived) | Firefox Android (docs-derived) |
|---|---|---|---|
| worker.dedicated / module / shared | NOT_RUN | UNKNOWN for Worker and SharedWorker in extension pages | UNKNOWN (page contexts); event page background is documented, not a Worker |
| worker.nested | NOT_RUN | UNKNOWN | UNKNOWN |
| wasm.basic | NOT_RUN | UNKNOWN; WebKit 290153 `wasm-unsafe-eval` rejection reported fixed in 293854@main (2025-04-18), maintainer could not reproduce a compile failure | MV3 CSP `script-src` may only be `'self'` and `'wasm-unsafe-eval'` (D5), so wasm is expected to work; not run |
| wasm.simd / threads / exception_handling | NOT_RUN | UNKNOWN (not covered by the docs) | UNKNOWN |
| wasm.csp_effect | NOT_RUN | UNKNOWN (see above) | Expected to need `'wasm-unsafe-eval'` (D5) |
| idb.basic | NOT_RUN | UNKNOWN in extension context | IndexedDB listed as supported (D1 context) |
| storage.estimate / persist_api | NOT_RUN | UNKNOWN; 7-day cap on script-writable website storage, extension storage not addressed | UNKNOWN |
| opfs.root / sync_access_handle | NOT_RUN | UNKNOWN | UNKNOWN |
| broadcastchannel | NOT_RUN | UNKNOWN | UNKNOWN |
| clone.large_arraybuffer | NOT_RUN | UNKNOWN | UNKNOWN |
| perf.longtask / measure_memory | NOT_RUN | UNKNOWN (docs silent) | UNKNOWN (docs silent) |
| lifecycle.listeners (pagehide, visibilitychange, freeze, resume) | NOT_RUN | UNKNOWN | Android kills idle processes (D3); event pages recommended |
| idle.requestidlecallback | NOT_RUN | UNKNOWN | UNKNOWN |
| navigation.api | NOT_RUN | Safari 26.2 (BCD, via D9) | Firefox 147 (D9); Android mirrors Firefox |
| input.pointer_touch | NOT_RUN | UNKNOWN | UNKNOWN; hover does not exist on touch, `src/intent.ts` keys on modifiers/pointer entering lines (net-new UX) |
| viewport.visualviewport | NOT_RUN | UNKNOWN | UNKNOWN |
| intl.basics | NOT_RUN | UNKNOWN | UNKNOWN |
| (context) `offscreen` extension API | not a probe item | Absent in BCD; WebKit 321513 UNKNOWN completeness | Absent; Bugzilla 1807830 WONTFIX |

## Capability to design decision or adapter

| Capability | Decision it informs | Adapter or fallback if missing | Open question |
|---|---|---|---|
| Worker (dedicated, module, nested) | ADR-0002 decision 4: analyzer in a bounded worker | Run the analyzer in a worker created from the Firefox event page or a hidden extension page; non-module fallback | Can the host create workers from extension pages on Safari? Are blob-URL workers blocked by extension CSP (probe reports as data under `ext-like`)? |
| `offscreen` API (not probed) | ADR-0002 decision 4 host | Per-browser analyzer host adapter (event page on Firefox, hidden page or background worker on Safari) | Release status of WebKit `browser.offscreen`; design change not evaluated |
| WebAssembly basic, SIMD, threads, EH | Analyzer wasm packaging (pyright/ty/tsserver variants) | Build non-SIMD, non-threaded variant; threads need `crossOriginIsolated`, which extension pages may not provide | Which analyzer builds need SIMD/threads/EH? |
| `wasm-unsafe-eval` CSP effect | MV3 extension CSP | Required CSP keyword; on failure the analyzer cannot run in that browser | Does Safari honour the keyword after 293854@main? |
| IndexedDB, `storage.estimate`, `persist` | ADR-0007 shard store, budget default, open question 4 | Rebuildable index; treat quota as unknown; no `persist()` call (it can prompt) | Real quota and eviction on mobile; does iOS 7-day cap hit extension storage? |
| OPFS and sync access handle | Possible alternative shard store (not decided) | Stay on IndexedDB | Worth considering only if IndexedDB read latency is a problem |
| BroadcastChannel | One heavy job per machine, dedupe across tabs (ADR-0002 decision 4) | `runtime` messaging via the background | Reliability on mobile where background pages are killed |
| Structured clone / transfer of large buffers | Shard transport content script to background (ADR-0002 V3, ADR-0007 section 5) | base64 or port-based transfer | Cost per MiB on a phone CPU |
| `longtask`, `measureUserAgentSpecificMemory` | Measurement plan instrumentation | Use coarse proxies; report NOT_VERIFIED | Mobile memory attribution needs a device profiler, not these APIs |
| Page lifecycle events, `requestIdleCallback` | Checkpointing and cancellation on freeze/discard; idle scheduling | Checkpoint on `visibilitychange` hidden; timeout-based idle fallback | Whether events fire before Android/iOS kill the process (not observable by listener attach) |
| Navigation API | `routeWatch.ts` SPA soft-nav detection | Dormant on older engines; fallback needs a spike | Safari below 26.2, Firefox below 147 |
| Pointer/touch, `visualViewport` | Mobile intent trigger and UI placement | Tap or long-press trigger design | Net-new UX, out of scope here |
| Intl | UI text only | None expected | None |

## Probe design limits

- Feature detection and one tiny round trip per capability. It does not measure performance or memory, and attaching a lifecycle listener is not evidence the event fires.
- Quota-exceeded aborts cannot be simulated; only `estimate()` numbers and `persist` API presence are recorded. `persist()` is never called.
- Workers are created from blob URLs, so under the CSP variants they fail as data. The page cannot tell "blob workers blocked" from "workers unsupported" except through the `securitypolicyviolation` records in `cspViolations`. Packaged-file worker URLs in an extension are not tested.
- Browser checks are bounded (3 s each, concurrent); the report fails validation if `durationMs` exceeds 10 s. No network requests; temporary IndexedDB databases and OPFS directories are deleted in `finally`.
- CSP variants served by `serve.mjs`: `default` (none), `ext-like` (`script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`), `no-wasm-keyword` (`script-src 'self'`), `isolated` (no CSP; `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, to see whether shared memory and `crossOriginIsolated` become available). `wasm.threads` records module validation, `new WebAssembly.Memory({shared:true})`, `SharedArrayBuffer` presence and `crossOriginIsolated`.
- Engines word CSP failures differently and `securitypolicyviolation` is delivered asynchronously. `wasm.csp_effect` waits one short task, classifies a failure as CSP-caused only when a violation event was seen, and records the raw error name and message as data.

## Owner steps to run on a device (NOT_RUN)

1. On a Mac with this checkout: `node benchmarks/mobile-probe/serve.mjs --port 8765` (binds 127.0.0.1 only).
2. Secure context matters. IndexedDB, Workers and WebAssembly work in insecure contexts; what is lost is `navigator.storage` (`estimate`, `persist`, `getDirectory`, so OPFS), the async clipboard, and `crossOriginIsolated`. Opening the page over plain `http://<lan-ip>` would therefore report storage and OPFS rows as UNSUPPORTED for that reason, a false negative; the report's `secureContext` field shows it. Prefer:
   - Android (Firefox or Chrome over USB): serve on loopback only, `node benchmarks/mobile-probe/serve.mjs` (default host 127.0.0.1), then `adb reverse tcp:8765 tcp:8765` and open `http://localhost:8765/probe.html` on the phone. Do not bind 0.0.0.0.
   - iOS Simulator (Mac host): `http://localhost:8765/probe.html` works as a secure context, with the default 127.0.0.1 server.
   - Physical iPhone/iPad: needs trusted HTTPS (a tunnel or a locally trusted certificate; tool choice is the owner's, none is provided here), reached through a tunnel to the loopback server, or an explicit owner decision to bind beyond loopback.
3. Open `/probe.html`, `/probe.html?variant=ext-like` and `/probe.html?variant=no-wasm-keyword` and `/probe.html?variant=isolated`. Each runs automatically within about 3 s.
4. Tap "Copy JSON" or "Download JSON" for each. Record device model, OS version, browser version, battery saver on/off and whether a private tab was used.
5. Save as `benchmarks/mobile-probe/results/<engine>-<device>-<date>.json`, set `environment` to `real-device` (or `simulator` / `emulator`), and wrap the runs as `{schema: "cib63-probe-results/1", environment, engine, date, note, runs: [...]}`; the validator in `probe-core.js` checks the shape.
6. Do not claim extension-context behaviour from a web-page run: the probe runs in a normal page, which differs from an extension page in CSP, storage partitioning and worker rules.

## Open questions

1. First desktop Chromium result (needs admission) to validate `probe.js` itself.
2. Which probe rows must hold in an extension page rather than a web page; a second harness (an extension that loads the probe as its own page) is the follow-up and is not built here.
3. Safari offscreen status and Safari extension storage eviction (from CIB-61).
4. Founder decision on whether mobile is in scope at all; this report does not assume it is.
