# V2 remaining work plan (CIB-16 / CIB-20)

Date: 2026-12-09. Status of every item below: NOT_RUN unless stated. This is an inventory and plan; it claims no PASS.

Context: the 2026-12-09 probe run (`docs/engineering/evidence/CIB-20/v2-reclaim-2026-12-09/`, PR #386) measured 10 offscreen create/close cycles per mode with the throwaway probe in headless Chrome for Testing 143. Under the founder ruling of 2026-12-09 the incremental-memory criterion uses a lifecycle-matched alive-process control (ADR-0002 amendment, `benchmarks/mvp1/V2-RESULTS.md`). The keep-alive literal 10 MB reading remains FAIL 0/10 as history.

## Browser constraints (what is possible; nothing here bypasses an installation restriction)

- Chrome for Testing (local: `~/.cache/codebax-toolchain/browsers/chromium-1200/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`) honours `--load-extension`. This is the only path that loads the unpacked probe or the unpacked product build, headless or headed. It is what `tools/campaign/lane` workloads use today (`CHROME_BIN`).
- Branded Chrome 137 and later ignores `--load-extension`. The unpacked probe and the unpacked product cannot be loaded there, and this plan does not try to defeat that.
- Legitimate paths for the shipping branded browser, each needing an owner decision or action, none run yet:
  1. Install a signed build through the normal channel (Chrome Web Store unlisted or trusted-tester listing, or a signed CRX self-hosted under an enterprise update URL) by a person on a profile they control; measure with the harness attached over `--remote-debugging-port` only if that flag is permitted for that profile, otherwise measure with OS tools (`footprint`) and the extension's own timing events.
  2. On a machine the owner manages, an enterprise policy (`ExtensionInstallForcelist`) delivered by a configuration profile. Needs the owner to enrol or approve that machine; not something an agent sets up on its own.
  3. Developer mode "Load unpacked" by hand in branded Chrome (manual, not automatable here), useful as a spot check only.
  Branded-Chrome results are reported separately from Chrome for Testing results and never merged into one PASS.
- Chrome for Testing stands in for branded Chrome for lifecycle questions. Whether it reproduces branded memory numbers is NOT_VERIFIED; the plan keeps the branded-path task (T9) to answer that.

## Inventory

| Remaining V2 criterion | Harness that exists | Missing | Est. runtime | Runs under lane via Chrome for Testing |
| --- | --- | --- | --- | --- |
| Lifecycle-matched alive control (new reading of keepalive) | `tools/bench` `run-v2` modes `control`, `normal`, `keepalive`, `close_during`, `cancel`; analysis in the evidence dir | a `control_keepalive` mode (service worker pinged, no offscreen document), the analysis change that compares per offset against it, schema mode entry | about 10-12 min per 10-cycle mode (45 s tail per cycle plus analysis) | Yes, headless or headed, one registry entry per mode |
| Headed run with other extension frames | `--headed` flag in `run-v2.ts`; headed data exists from the old JS harness (n=5) | loading one or more additional extensions (or extension frames) beside the probe, recording their footprint as a separate series, a typed run using them | about 12-15 min per mode, headed needs a display session (not Xvfb on macOS) | Headed works with Chrome for Testing when a desktop session exists; not unattended |
| Actual-product (shipping extension build) run | `tools/chrome-e2e/run.mjs` (hosted headed e2e, real service worker and offscreen document, informational memory only), `swHarness.ts`, `apps/extension/.output/chrome-mv3` build | a product-path driver for `run-v2`-style cycles: start a real analysis through the product message path, close via the product lifecycle, sample `renderer+ext` with `footprint`. Probe code (`tools/bench/src/probe`) cannot stand in for it | build 2-5 min plus about 15 min per 10-cycle mode | Yes, the unpacked product loads in Chrome for Testing |
| 100 navigation cycles, no monotonic growth | `navCyclesScenario` and `BUDGETS` / `NAV_CYCLES` in `tools/bench/src/scenarios.ts` (runs against a fake `ScenarioHost` in unit tests only); the 10-cycle probe | a real `ScenarioHost`; a resumable runner (state file with cycle index, partial result file merged on resume, browser restart between chunks recorded as such); a growth analysis over the stitched series | about 60-75 s per cycle with a +30 s release wait, so about 100-125 min total. Does not fit one 30-minute lane window | Yes, as chunked resumable windows (10-20 cycles per window) |
| Second-tab same-snapshot dedupe | `secondTabSameSnapshotScenario` (replaced `concurrentTabsScenario`, see `V2-SECOND-TAB-DEDUPE.md`) and `duplicateAnalysisScenario` (fake host only); `HOSTED-CHROME-E2E` shows how to drive real tabs | product dedupe by snapshot key across tabs (product code, CIB-27/30 area) and a real host; the existing concurrent-tabs scenario asserts one offscreen document per tab, which conflicts with ADR-0002 decision 4 (deduped by snapshot key). The scenario expectation must be reconciled before it is run | about 5 min | Yes once product code exists |
| Cancellation 250 ms acknowledgement on the product path | `closeDuringInit` in the scenario host contract; probe cancel mode measures the call, not worker death | real host implementation; close during initialization and indexing (the probe cancels at query 25 of 50) | about 5 min | Yes |
| Analyzer network isolation capture | `checkNetworkIsolation` (fake host); `tools/chrome-e2e/egress.mjs` with CSP probes, run in hosted CI headed under Xvfb | a CDP network capture across a full real analysis (not only CSP probes), asserting no non-extension request and zero telemetry | about 5 min | Yes (this is what hosted e2e already does on Linux) |
| 30 MiB idle budget per tab, 2 MiB per extra same-snapshot tab | `checkIdleBudget` in scenarios (fake host); whole-browser footprint in probe runs | per-tab attribution of worker, offscreen and renderer memory on the product path. `checkIdleBudget` covers only the 30 MiB per-tab budget; the 2 MiB per additional same-snapshot tab is NOT covered anywhere in `scenarios.ts` and needs a new check | about 10 min | Yes |

Runtime figures in this plan are arithmetic from the 45 s post-close tail and the +30 s release wait per cycle (plus analysis time), not measured on a run of the proposed harness (NOT_VERIFIED).

## Task list (each a separate PR / lane workload)

| ID | Task | Size | Depends on | Notes |
| --- | --- | --- | --- | --- |
| T1 | Add `control_keepalive` mode to `run-v2` (probe ping, no offscreen), schema and analyzer update with matched-control comparison; unit tests | S (about 150 lines) | none | Code, protected paths not involved |
| T2 | Register `v2-reclaim-control-keepalive` and rerun `keepalive` under the lane (10 cycles each, headless); commit raw data and analysis | S (docs and registry), 2 windows of about 12 min | T1 | First possible PASS or FAIL under the matched definition |
| T3 | Headed run with other extension frames: add a second dummy extension fixture and per-extension footprint series; run headed `normal` and matched control | M, one attended session of about 30 min | T1 | Needs a macOS desktop session |
| T4 | Real `ScenarioHost` for Chrome for Testing over CDP (open and close tab, navigate, analysis start, `footprint` idle sample, network log) | M (about 400 lines plus tests) | none | Foundation for T5 to T8 |
| T5 | Resumable 100-navigation runner: state file, chunks of 10 cycles (about 12 min each), stitched result, monotonic-growth analysis; registry entry resumable with `--max-minutes` style stop | M | T4 | Not resumable today; about 10 windows of 12 min, or 5 of 25 min |
| T6 | Product-path 10-cycle lifecycle run (shipping build, matched control, keepalive ping disabled in product so exit counts as in V2-RESULTS) | M | T4 | Reports separately from the probe |
| T7 | Second-tab dedupe check on the product build; the scenario is reconciled with ADR-0002 decision 4 (`secondTabSameSnapshotScenario`) | S to M, may need product code | product dedupe (CIB-27/30) | Blocked on product behaviour if absent |
| T8 | Network-isolation capture over one full real analysis and cancel and close-during-init timing | S | T4 | Reuses `egress.mjs` probes plus CDP network log |
| T9 | Design note for the branded-Chrome verification path (signed Web Store or enterprise-managed install on an owner-approved machine) and a spot-check procedure | S docs; execution needs owner action | none | Decision: which of the three legitimate paths the owner accepts |

T4 contract note: `ScenarioHost.cancelledAnalyses()` counts analyses cancelled, not finished normally, so the second-tab guard ("closing tab 2 must not cancel tab 1") accepts a normal completion of tab 1's analysis. The real host must therefore tell a cancellation from a normal finish; the fixture does not have to keep the analysis running for the whole scenario. `startAnalysis` must report `coalesced` only when an analysis was already running, and a refused second tab as `refused: "busy"`.

Suggested order: T1, T2 (decides the keep-alive reading), T4, T5 (long pole, runs in background lanes), T8, T6, T7, T3, T9.

## Lane fit

- Update 2026-12-09 (founder ruling: one uninterrupted session, restarted chunks are not equivalent): the 100-navigation run is `tools/chrome-e2e/productPathRun.mjs`, registered as `v2-product-path-session` with one long slice; see `V2-PRODUCT-PATH-RUNNER.md`. The chunked-runner rows above remain for the probe.
- Update 2026-12-10: the product-path sessions are recorded in `docs/engineering/evidence/CIB-20/v2-product-path-session-2026-12-09/` (extension run 1), `.../v2-product-path-control-replicate-2026-12-10/` (extension rep2, no-extension control) and `.../v2-product-path-idle-arm-2026-12-10/` (extension-idle arm). Growth parameters (10 MB head/tail bound, ten consecutive increasing samples) are initial operational parameters approved 2026-12-10 subject to independent methodological verification; control and idle replicates are NOT_RUN in those records. Product-level V2 stays NOT_VERIFIED.
- Update 2026-12-10 (replicates): control rep2 and idle rep2 are recorded in `docs/engineering/evidence/CIB-20/v2-product-path-replicates-2026-12-10/` (n = 2 per arm type). Control total growth ranges +4.6 to +10.1 MB, idle +8.7 to +10.3, active extension +20.9 to +24.6, so idle is not distinguishable from control within noise while the active arms are higher, mostly browser and GPU kinds. Historical FAILs, the keep-alive FAIL 0/10 and all limits are unchanged; attribution, the independent methodological review (C6) and product-level V2 stay NOT_VERIFIED.
- One 30-minute window holds at most two 10-cycle runs. The 100-navigation run needs T5's resumable design; without it, it stays unregistered, as the registry note says.
- Heavy admission applies: `scripts/memory-admission.py check --weight heavy` before each window, one heavy lane at a time.
- Each run records the Chrome build, so Chrome for Testing and branded results cannot be mixed.

## Not changed by this plan

Release <= 30 s, incremental <= matched control + 10 MB, 30 MiB idle budget, no monotonic growth over 100 navigation cycles, cancellation, second-tab dedupe and analyzer network isolation are unchanged.
