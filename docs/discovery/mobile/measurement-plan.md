# CIB-65: Mobile performance, battery and thermal measurement methodology and device-validation plan

Status: **plan only. No mobile measurement has been taken and no number below is an achievement** (NOT_RUN). Budget values are candidate engineering targets to be calibrated by evidence. Machine-readable spec: [`data/budgets.json`](data/budgets.json). Written 2026-12-03.

Related: `docs/discovery/adr/0002-runtime-topology.md` (V1-V5), `adr/0002-addendum-offscreen-permissions.md`, `adr/0007-shard-store.md`, `FOUNDER-DECISIONS-2026-12-03.md` (rows 4, 8, 9), `benchmarks/mvp1/V1-RESULTS.md`, `benchmarks/mvp1/v1h/V1-HEADED.md` and `docs/discovery/mobile/safari.md`, `firefox-android.md` (open PRs #86, #87 at the time of writing, read from those branches; their content may change).

## 1. Honest scope statement

1. Every performance, memory and battery number in this repository today comes from one Intel macOS machine, mostly headless Chromium 143, with coarse process-tree RSS (RESULTS.md, V1-RESULTS.md). None of it transfers to a phone.
2. **Desktop emulation, viewport emulation and CPU throttling (for example `Emulation.setCPUThrottlingRate` 4x used in V1) are never proof of mobile performance.** They scale one thread's CPU time on a desktop core; they do not reproduce mobile memory limits, process killing, big.LITTLE scheduling, thermal throttling, storage speed, radio behaviour or the OS lifecycle. V1 itself notes the throttle was applied to the page target only, not to the extension worker. Such runs are labelled `DESKTOP_THROTTLED` and can only support "no worse than" logic arguments, never a mobile verdict.
3. iOS Simulator and Android emulator run on the host's CPU, memory and power; they are `SIMULATOR`/`EMULATOR`: functional evidence only, never memory-pressure, battery or thermal evidence. (Engineering judgement; not a documented guarantee.)
4. As of CIB-61/CIB-62 this Mac has no Xcode (no simulator), no Firefox, no `adb`/`web-ext` on PATH, and an Android SDK without system images. The Safari and Firefox Android feasibility of the product itself (offscreen, workers, WASM, IndexedDB) is UNKNOWN. A budget can only be measured where the product can run; where it cannot, the budget is `NOT_VERIFIED`, not waived.

## 2. Environment labels (mandatory on every result)

| Label | Meaning | May support |
|---|---|---|
| `REAL_DEVICE` | physical phone/tablet, release OS, extension installed as a user would, minimal attachment during timing | the only label that can produce a mobile PASS/FAIL |
| `SIMULATOR` / `EMULATOR` | host-run virtual device | functional behaviour, byte counts, logic |
| `DESKTOP_PROXY` | macOS Safari, desktop Firefox, Chromium desktop | logic, relative/differential evidence, harness validation |
| `DESKTOP_THROTTLED` | desktop plus CPU throttling or viewport emulation | nothing about mobile |
| `DOCS_ONLY` | documentation only | planning |

Each result record carries: label, device model, OS build, browser build, extension build id and commit, power state (battery %, charging, Low Power / Battery Saver), thermal state, refresh rate, network type, tab/process set, harness commit.

## 3. Metrics that must not be mixed

Each is reported separately with its own n and never summed into another.

| Metric | Starts / ends | Notes |
|---|---|---|
| Cold startup | browser launch or page load to bootstrap executed and gated route recognised | bootstrap parse/exec cost; B2 bytes are a proxy only |
| Cold indexing (first index of an unindexed SHA) | consented job start to index persisted, per LOC tier 25k/100k/500k where resource-safe | **no numeric budget** (founder row 9, DEFERRED); report progress responsiveness, cancel ack (<= 250 ms), peak and idle-after footprint |
| Warm query | input timeStamp to two rAFs after paint, index persisted and loaded | B5, B6, B7 |
| Cold click (indexed) | as warm but worker/event page terminated or shard not loaded | founder row 8: P95 AND max <= 100 ms, headed real-browser, n >= 200 before any P99 vs max distinction. Not relaxed here; mobile has no result |
| End-to-end navigation | SPA/soft navigation start to answer available | includes shard load; separate from the query |
| Network transfer | bytes by request and host, per job | only codeload.github.com allowed (founder row 2) |
| Storage footprint | persisted shard bytes and quota used, per snapshot | ADR-0007 default budget 256 MiB is a default, not a requirement; mobile quota behaviour UNKNOWN |

## 4. Budgets (candidate; details in budgets.json)

| ID | Budget (candidate) | Kind |
|---|---|---|
| B1 | idle incremental aggregate extension memory <= 15 MiB (existing stretch; founder provisional <= 30 MiB, <= 2 MiB per extra same-snapshot tab) | differential footprint |
| B2 | initial content JS <= 30 KiB gzip | bytes |
| B3 | idle CPU indistinguishable from baseline | equivalence test |
| B4 | idle network polling 0 | zero-event |
| B5 | warm definition P95 <= 100 ms | latency |
| B6 | warm references first page P95 <= 150 ms | latency |
| B7 | interaction acknowledgement P95 <= 100 ms | latency |
| B8 | indexing-induced main-thread long tasks >= 50 ms: 0 | zero-event |
| B9 | duplicate same-snapshot indexing jobs: 0 | zero-event (logic) |
| B10 | no persistent heavy background analyzer | state + footprint |

No battery or thermal budget is set: battery is derived from B3, B4, wakeups and indexing work and reported with intervals; thermal is a validity condition (section 9). Whether the founder wants a battery number is OQ-1.

## 5. Tools per platform

"Documented" means confirmed in an official page retrieved on **2026-12-03** (section 15). "DOC_UNVERIFIED" means a plausible tool I could not confirm against an official page in this session: confirm before relying on it.

### Safari iOS/iPadOS (REAL_DEVICE; Simulator for function only)
- Web Inspector on a USB-connected device: enable under Settings > Safari > Advanced > Web Inspector, then use the Mac's Develop menu (documented). Timelines include CPU, Memory (initially disabled; it can slow the page while recording) and JavaScript Allocations (documented). Attaching changes timing: use it only in separate perturbed runs, never in latency runs.
- Safari web extension inspection from Web Inspector: the page read does not cover extensions. DOC_UNVERIFIED.
- Xcode Instruments (Time Profiler, Allocations, Energy/Power, Thermal State, Activity Monitor): DOC_UNVERIFIED this session (the Apple pages fetched returned 404). Xcode is not installed here; installing needs explicit owner authorization (CIB-61).
- Thermal: `ProcessInfo.thermalState` (`nominal`, `fair`, `serious`, `critical`) and `ProcessInfo.thermalStateDidChangeNotification` (documented). Needs a host app/logging harness to read on device.
- `performance.measureUserAgentSpecificMemory()`: MDN marks it experimental, limited availability, secure context and cross-origin isolation required, rejects with `SecurityError` otherwise, available in workers. github.com pages are not cross-origin isolated by the extension; whether an extension page can be isolated, and whether Safari ships it, are NOT_VERIFIED. Treat as unavailable until feature-detected on the device.

### Firefox Android (REAL_DEVICE; emulator for function only)
- about:debugging over USB (enable Developer options, USB debugging and Remote Debugging via USB; Wi-Fi adb on Android 11+): lists temporary and installed extensions and workers; recommends the Browser Toolbox for WebExtension debugging; the page does not cover memory or the profiler (documented).
- `adb shell dumpsys meminfo [-d] <package|pid>`: PSS, Private Dirty, Private Clean per process; Private Dirty is the most expensive and not reclaimable without destroying the process; use Pss Total and Private Dirty (documented). `dumpsys procstats --hours N`: PSS/USS/RSS min-avg-max over time (documented).
- `dumpsys batterystats [--charged <pkg>] [--checkin]`: per-UID and component estimates, history, wakelocks, per-UID network and process times (documented). Estimates are approximations. Battery History visualisation via Battery Historian exists (linked, not fetched).
- `dumpsys netstats detail`: per-UID rx/tx with `set=DEFAULT` foreground vs `BACKGROUND` (documented). The extension shares Firefox's UID, so only a differential separates it.
- Perfetto battery counters: capacity %, charge uAh, instantaneous current uA, optional voltage; Android 10+ and hardware-dependent resolution; USB charging distorts lab measurements (documented). Perfetto CPU/sched tracing and Android power rails: the power-rails page returned 404; DOC_UNVERIFIED.
- Firefox Profiler for Android: the official pages fetched returned no usable content; DOC_UNVERIFIED.
- Thermal: `PowerManager.getCurrentThermalStatus()` (levels NONE ... SHUTDOWN), `getThermalHeadroom()` (Android 11+, not more than once per 10 s; NaN means unsupported OR called more than once per 10 s; some devices report NONE regardless) (documented). `adb shell dumpsys thermalservice`: DOC_UNVERIFIED.

### macOS Safari (DESKTOP_PROXY)
- Web Inspector Timelines as above; Activity Monitor/`vmmap`/`footprint`/Time Profiler for process attribution (DOC_UNVERIFIED). Currently NOT_RUN: Safari 26.6.1 is installed, Xcode is not. Useful to validate the harness and to test offscreen/Worker/WASM/IndexedDB in the Safari engine before a phone is involved.

### Chromium desktop (DESKTOP_PROXY)
- Existing harnesses: coarse process-tree RSS (`bench/mem_probe.mjs`), V1 (`run_v1.mjs`), V1 headed (`v1h/`, PR #85, harness only, NOT_RUN). `PerformanceObserver` type `longtask` (>= 50 ms main-thread tasks; MDN: experimental, limited availability, so feature-detect with `PerformanceObserver.supportedEntryTypes`). Compute Pressure API (`PressureObserver`, sources `thermals`, `cpu`; experimental, secure context): optional thermal hint, not a temperature.
- Private-footprint tools (macOS `footprint`/`vmmap`, Linux `smaps`) replace RSS for B1/B10; RSS-tree numbers in RESULTS.md stay labelled coarse.

## 6. Resolution, noise floor and how to estimate it

For every (device, browser, metric) before any budget run:

1. **Timer/frame floor**: record `refresh_hz` (60 vs 120 Hz changes the two-rAF floor from about 33 ms to about 17 ms; V1 measured about 32 ms at 60 Hz). Browsers coarsen `performance.now()`; record the observed granularity.
2. **Null-workload run (A/A)**: the identical harness path with a no-op handler, n >= 200 per device and session, in at least 3 sessions on different days. Report P50, P95, max and the between-session spread. This is the noise floor.
3. **Memory floor**: A/A (extension disabled in both arms, interleaved) for footprint over >= 5 pairs; the spread of the difference is the floor. Page-state drift (GitHub A/B experiments, ads-free but dynamic content) is part of it.
4. **CPU floor**: A/A over the same 10 min windows as B3.
5. **Rule**: a budget is verifiable on a platform only if the null-workload P95 floor is <= 50% of the budget (engineering convention, not derived from a standard); otherwise the result is `NOT_VERIFIABLE_AT_THIS_RESOLUTION`. Example: a 100 ms budget with a 60 Hz two-rAF floor of about 33 ms passes the rule only if the whole-path P95 floor stays <= 50 ms.
6. Battery counters are coarse (Android capacity % and hardware-dependent uAh; iOS integer %), so a short run cannot resolve a small drain; report the counter resolution and require windows long enough that the expected drain exceeds several counter steps, else NOT_VERIFIED.

## 7. Pass/fail rule and uncertainty

Reused repo conventions: nearest-rank percentile `ceil(p/100 * n)`; P99 only when n >= 200 and samples are independent (`benchmarks/mvp1/v1h/stats.mjs`); latency reports include max and the count over the threshold; dependent repeats are labelled and never produce a P99.

| Budget kind | PASS | FAIL | Otherwise |
|---|---|---|---|
| Latency (B5-B7) | `PASS_BOUNDED`: n >= 59 independent samples and max <= budget (the sample maximum bounds the true P95 at 95% confidence since 1 - 0.95^59 = 0.951) on REAL_DEVICE and floor rule met | P95 of a valid sample > budget | 30 <= n < 59 with P95 <= budget is `PASS_POINT_ESTIMATE`, reported NOT_VERIFIED for the criterion; n < 30 NOT_VERIFIED |
| Zero-event (B4, B8, B9) | 0 events in all N independent trials, reported with the rule-of-three bound about 3/N (95%) | any event | unsupported measurement API or N too small: NOT_VERIFIED, never PASS |
| Differential (B1, B3) | upper end of the paired-difference interval (method: exact sign-test confidence bound on the median of paired differences, or Hodges-Lehmann estimate with a bootstrap-over-pairs interval; fixed before the first B run) <= budget (B1) / interval inside +/- delta (B3), delta set before the first B run from A/A noise | lower end > budget (B1) | interval straddles: NOT_VERIFIED |
| Bytes (B2) | deterministic <= budget | > budget | n/a |
| State (B10) | context absent and footprint within A/A noise of baseline by +30 s in every cycle | present or footprint above noise at +30 s | killed-by-OS is recorded as its own outcome, not PASS |

Invalid runs (hidden or unfocused page, thermal state not nominal at start, charging during a battery run, harness error, GitHub error page) count against the run and are listed, as in V1-HEADED (`meets_*` is null when undecidable). "Independent" means distinct pages, tokens and sessions; report `distinct_file_token_pairs` and sessions beside n. The 4x-throttle P95 reasoning in ADR-0002 decision 7 is a desktop reporting basis only and is not reused for mobile.

## 8. Memory attribution: multi-tab, worker/WASM

- Attribute by **differential footprint** (extension on vs off) summed over all processes of the browser, not by JS heap. JS heap and WASM linear memory (36.6 MB for ty_wasm in RESULTS.md) are components, not the total.
- Record the process list in every sample (names, count). The footprint of a shared WebContent/content process is not separable from the page; the A/B difference is the only attribution on iOS. On Firefox Android, how many content processes serve tabs and where an extension's page runs is NOT_VERIFIED: record it per run from `dumpsys meminfo`.
- Multi-tab: N = 1, 2, 4 tabs on the same snapshot (and one control with different snapshots), idle, >= 5 interleaved repetitions; report the per-additional-tab slope with an interval against the founder condition <= 2 MiB. Mobile browsers may discard background tabs: record whether each tab was alive and rendered at sampling time.
- Worker/WASM: separately sample (a) peak during a job, (b) idle after release, per LOC tier. Only (b) enters B1 and B10; (a) is reported for the build-peak provisional budget (founder row 4: about 25k LOC build peak 512 MiB, next tier investigate 1 GiB, only where resource-safe; this plan does not run those tiers).
- Prior desktop numbers (RESULTS.md: resident analyzers +43..+189 MB; worker.terminate returned about half within 30 s) show why the idle baseline must be re-measured after release, not assumed.

## 9. Resource reclamation and lifecycle, thermal sampling

**Lifecycle without bypassing OS restrictions.** The harness never uses keepalives (no audio/wake locks/foreground services, no battery-optimization exemptions, no ping loops, no debugger attached to the worker, which keeps it alive as V1 observed). Defaults stay on: Doze/App Standby, Battery Saver state recorded (not changed except where a scenario names it), iOS Low Power Mode recorded. Scenarios, each repeated n >= 10:

1. Foreground idle -> job -> end -> footprint at +5/+10/+30/+60 s (reclamation <= 30 s, founder row 4).
2. Cancel mid-job: ack <= 250 ms, then as 1.
3. Background the browser mid-job and after the job; return after 1, 5 and 30 min: record whether the host process, the job and the persisted checkpoint survived; resumption behaviour. A kill by the OS is data about the platform, not a harness failure; the product must tolerate it (stateless worker, checkpoints, ADR-0002 decision 3-4).
4. Tab discard and restore, device lock/unlock, memory-pressure event (open other apps; do not kill other apps from the harness).
5. 100 navigation cycles for growth (ADR-0002 V2), headed/real.

**Thermal sampling.** Start every run at nominal (iOS `nominal`, Android `THERMAL_STATUS_NONE` and a stable headroom), after a recorded cool-down, at a recorded ambient condition, same case, not charging for battery runs (Perfetto doc: USB power distorts current readings; use Wi-Fi adb on Android 11+ per the about:debugging doc). Sample thermal state at every state-change notification plus a 10 s timer (Android headroom no faster than every 10 s). Record state at start, end and every change. A run whose state leaves nominal is flagged and either discarded or reported in a separate `thermally_loaded` group; throttling then explains latency, it is not hidden. Android devices that return NONE regardless of load are detected with the headroom heuristic in the official page and recorded as `thermal_unobservable`. Sustained-load protocol (indexing a 100k LOC tier repeatedly) is run only where resource-safe and only on REAL_DEVICE, with a hard abort at `serious`/`SEVERE` to protect the device.

## 10. What is NOT observable (stated plainly)

- Per-extension CPU, memory or energy inside a shared browser process on iOS and Firefox Android, other than by A/B differential.
- Absolute energy in joules from a page or extension; only OS-estimated or battery-counter-derived relative values with coarse resolution; iOS offers no public per-extension energy attribution known to this plan.
- Compositor paint time; the two-rAF proxy overstates by up to one frame.
- Input latency before the event timeStamp.
- Whether `longtask`, Event Timing, `measureUserAgentSpecificMemory` or Compute Pressure exist on a given mobile browser (unverified; feature-detect and record).
- The OS's decision to suspend or kill, except through the observed outcome.
- Anything on a device the project does not have access to, which is currently every mobile device (section 11).

## 11. Device inventory protocol (no purchases)

Ask nothing to be bought. The owner records, in a table appended to this file by PR or in the ticket, for each device already owned and willing to be used: model and year, SoC if known, RAM, OS and version and whether it can update, browser (Safari / Firefox release channel), battery health %, storage free, a spare/test Apple ID or Android account, whether USB debugging or Web Inspector may be enabled, whether the device may be used for multi-hour battery or thermal runs, and whether it may be left unlocked on a stand. The harness records the same fields per run. Cover, in priority order, what exists: one low-RAM device (the most informative for B1/B10), one mid/high device, an iPhone, an iPad, an Android phone; absent classes stay `NOT_RUN` and are never filled in by emulation.

### Device inventory table (CIB-65)

Rows are the device classes this plan names (section 11 priority list; founder packet B6 OQ-2/OQ-8 name iPhone, iPad and Android as targets; Safari on iOS/iPadOS and Firefox on Android per the same packet). No model, OS version, RAM or ownership is recorded anywhere in the repository, so none is stated here: unknown is `NOT_VERIFIED`, a class not yet attempted is `NOT_RUN`. Nothing is invented and no purchase is requested. Harness profile names are in `benchmarks/mobile-perf/`.

| Device | OS | Browser | Access (owned/borrowed/none) | Status | Owner step |
|---|---|---|---|---|---|
| Low-RAM phone (most informative for B1/B10) | NOT_VERIFIED | NOT_VERIFIED | NOT_VERIFIED | NOT_VERIFIED | Owner states model, RAM and OS of an owned low-RAM device, or records "none" (OQ-2); profile `LOW_RAM_DEVICE` |
| Mid/high phone | NOT_VERIFIED | NOT_VERIFIED | NOT_VERIFIED | NOT_VERIFIED | Same owner record; profile `MIDHIGH_DEVICE` |
| iPhone | NOT_VERIFIED | Safari (target per B6) | NOT_VERIFIED | NOT_RUN | Owner records model/iOS; CIB-63 probe then CIB-72 real-device run; profile `IPHONE_SAFARI` |
| iPad | NOT_VERIFIED | Safari (target per B6) | NOT_VERIFIED | NOT_RUN | Owner records model/iPadOS; CIB-63/CIB-72; profile `IPAD_SAFARI` |
| Android phone | NOT_VERIFIED | Firefox for Android (Tier 1 candidate) | NOT_VERIFIED | NOT_RUN | Owner records model/Android; USB debugging allowed?; CIB-63/CIB-72; profile `ANDROID_PHONE_FIREFOX` |
| Android tablet (proposed class, not in the priority list above) | NOT_VERIFIED | Firefox for Android | NOT_VERIFIED | NOT_RUN | Owner records model, or "none"; profile `ANDROID_TABLET_FIREFOX` |
| iOS Simulator (host Mac) | NOT_VERIFIED | Safari | owned host Mac; Xcode not installed per CIB-61 (`safari.md`) | NOT_RUN | Xcode install is an owner/B3 decision; functional evidence only, never memory, battery or thermal |
| Android emulator (host Mac) | NOT_VERIFIED | Firefox for Android | owned host Mac; emulator/system image not installed (NOT_VERIFIED) | NOT_RUN | Install per B4 when resource-safe; functional evidence only |

Absent classes stay `NOT_RUN` and are never filled in by emulation. Desktop machines are `DESKTOP_PROXY` and are not inventory rows.

### Open question list (owner answers; nothing here authorizes spending)

Resolved by founder packet B, 2026-12-03 (`../FOUNDER-DECISIONS-2026-12-03b.md` B6); the questions are kept as asked and the resolutions follow the list. Budget numbers in this plan are unchanged and no budget is weakened.
- OQ-1 Does the founder want a battery or thermal acceptance number, or only B3/B4 and "no sustained thermal escalation during indexing"?
- OQ-2 Which iPhone/iPad and which Android phone/tablet does the owner already have, with OS versions and RAM?
- OQ-3 Does the 30 KiB initial-content budget cover the bootstrap only (the 5 KiB gate already enforces it) or bootstrap + lazy chunk (the lazy chunk has its own real 4 KiB gate since ADR-0009; the combined gate is 50 KiB)?
- OQ-4 May Xcode be installed (needs licence acceptance and a multi-GB download, CIB-61) to unblock macOS Safari and simulator functional tests and Instruments? May Firefox, `web-ext`, `adb`, an Android system image be installed (CIB-62)?
- OQ-5 Can an Apple Developer Personal Team (free, 7-day profiles per CIB-61 reading, unconfirmed) install on the owner's device, or is a membership needed? That is a spend decision for the founder; it is not requested here.
- OQ-6 What is "first page" of references (count of rows)?
- OQ-7 Does B1 15 MiB replace the founder's provisional 30 MiB idle figure for mobile, or remain the stretch?
- OQ-8 Is a mobile-supported claim wanted for iPhone-class RAM at all, or is the first mobile claim "Firefox Android and desktop Safari only"?
- OQ-9 Which LOC tiers are resource-safe on a phone (25k only?), and may a phone be left running a multi-hour run?

Resolutions (B6):
- OQ-1 Measure energy, wakeups, sustained CPU and thermal behaviour; no arbitrary battery percentage; no sustained thermal escalation during normal reading.
- OQ-2 Inventory the authorized devices; no invented specifications; otherwise NOT_VERIFIED.
- OQ-3 Bootstrap <= 5 KiB gz; mobile total initial JS target <= 30 KiB gz; deferred code measured separately.
- OQ-4 Tooling approved (Xcode conditional per B3; Firefox, `web-ext`, `adb`, emulator per B4).
- OQ-5 Free routes first; no paid membership.
- OQ-6 First page = 20 positions plus grouping metadata; line context on demand, measured separately.
- OQ-7 The <= 30 MiB incremental idle ceiling stays; <= 15 MiB on mobile (B1 here) is an optimisation objective until measurements justify making it mandatory.
- OQ-8 iPhone, iPad and Android are all targets, subject to feasibility and real-device validation.
- OQ-9 Device-aware repository size and resource tiers by measurement; bounded, interruptible experiments; no uncontrolled multi-hour workloads on the founder's personal phone.

## 12. Calibration plan (ordered; each step gated on the previous)

C0 Inventory (section 11) and answers to OQ-2, OQ-4.
C1 Harness self-test on `DESKTOP_PROXY` (Chromium and Safari/Firefox desktop once installed): null workload, stats unit tests reuse `stats.mjs`, validity flags, thermal logger, process-list recorder. Nothing here is mobile evidence.
C2 Instrument validation on each REAL_DEVICE: confirm each tool actually reports (feature detection table filled: longtask, event timing, memory API, thermal API, counters), record granularity, with extension disabled.
C3 A/A noise runs (section 6). With 5 pairs an exact sign-test interval is very weak (the 95% two-sided interval from 5 pairs spans the full range of the differences), so calibration must raise n, typically to >= 10 to 20 pairs, until the interval is narrower than the budget margin: latency, memory, CPU; set delta for B3; apply the 50% rule; mark non-verifiable budgets.
C4 Functional smoke on device: can the product run (offscreen/worker/WASM/IndexedDB, CIB-61/62 UNKNOWNs). If not, B-budgets needing it are `BLOCKED` with the cause.
C5 Budget runs in the order B2 (CI), B4, B9, B10, B1, B3, B5-B7, B8; each result carries label, n, floor, verdict.
C6 Recalibrate: budgets whose floor or observed distribution show the candidate was unrealistic are proposed KEEP/SIMPLIFY/DEFER (per the standing contract), never silently edited.

## 13. Checkable in CI today vs device only

| Budget | CI today | Device |
|---|---|---|
| B2 initial content JS | **Yes, partially.** `pnpm build` (CI step "Build and content-script size gate") runs `apps/extension/scripts/check-built.ts`: bootstrap content scripts <= 5 KiB gzip (level 9), bootstrap + `lazy.js` <= 50 KiB gzip. Delivery has been truly lazy since ADR-0009 (CIB-29), so the lazy gate is real (`lazy.js` <= 4 KiB gzip on its own, `LAZY_CHUNK_BUDGET_GZ_BYTES` in `size-gate.ts`). 30 KiB itself is not enforced | execution cost on REAL_DEVICE |
| B4 | supporting only: exact manifest permission/host lint, offscreen bundle substring lint (not a security control; obfuscation undetected) | idle capture on REAL_DEVICE; no network capture exists yet |
| B10 | supporting only: inert offscreen skeleton lint | lifecycle/reclamation on REAL_DEVICE |
| B9 | no component to test on main yet; a deterministic dedupe unit test is possible later (logic, not performance) | restart/kill scenarios on REAL_DEVICE |
| B1, B3, B5, B6, B7, B8 | not checkable | REAL_DEVICE only |

I did not run the build or CI in this task (docs only); the CI description is from reading `ci.yml`, `size-gate.ts` and `check-built.ts` on `origin/main` at ac6fa05 and re-checked on 02db2ee (2026-12-03): the gate files `apps/extension/src/gates`, `apps/extension/scripts` and `.github` are unchanged between the two. Current actual gzip sizes on main are NOT_VERIFIED here. RESULTS.md recorded a 137,979 B gz content chunk with React in an early prototype, which predates the present architecture.

## 14. NOT_VERIFIED

Everything measured: no device, simulator, emulator or desktop run was taken for CIB-65. Product feasibility on Safari and Firefox Android (CIB-61/62) is documentation only. Tool availability on any phone browser. All DOC_UNVERIFIED items. The 50% noise rule, n >= 59 PASS_BOUNDED and the candidate budget values are proposals for review, not accepted criteria. The statistical order-statistic bound assumes independent, identically distributed samples, which repeated page interactions only approximate.

## 15. Sources (retrieved 2026-12-03)

- MDN `Performance.measureUserAgentSpecificMemory()`: https://developer.mozilla.org/en-US/docs/Web/API/Performance/measureUserAgentSpecificMemory (limited availability, secure context and cross-origin isolation; compatibility table not extracted)
- MDN `PerformanceLongTaskTiming`: https://developer.mozilla.org/en-US/docs/Web/API/PerformanceLongTaskTiming (50 ms; experimental, limited availability; per-browser table not extracted)
- MDN Compute Pressure API: https://developer.mozilla.org/en-US/docs/Web/API/Compute_Pressure_API
- Android `dumpsys` (meminfo, procstats, batterystats, netstats, gfxinfo): https://developer.android.com/tools/dumpsys
- Android Thermal API (ADPF): https://developer.android.com/games/optimize/adpf/thermal
- Perfetto battery counters: https://perfetto.dev/docs/data-sources/battery-counters
- Apple `ProcessInfo.ThermalState` (page body not extracted; values and notification name as returned by the fetch tool, consistent with Apple's API): https://developer.apple.com/documentation/foundation/processinfo/thermalstate
- WebKit Web Inspector Timelines tab: https://webkit.org/web-inspector/timelines-tab/
- WebKit Enabling Web Inspector: https://webkit.org/web-inspector/enabling-web-inspector/
- Firefox about:debugging: https://firefox-source-docs.mozilla.org/devtools-user/about_colon_debugging/index.html
- Fetch attempts that returned 404 or no content (claims left DOC_UNVERIFIED): Android power profiling setup and power rails pages, Apple Instruments energy/thermal pages, Firefox Profiler Android guide and built-in profiler page.
