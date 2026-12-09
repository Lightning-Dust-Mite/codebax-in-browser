# V2 headed run with other extension frames: design (T3 prep, CIB-20)

Date: 2026-12-09. Design only. Nothing here was run; every claim about behaviour on the host is NOT_VERIFIED unless a source is named. It does not change any V2 criterion (ADR-0002 amendment of 2026-12-09, `docs/engineering/V2-REMAINING-PLAN.md`).

## What the criterion says

ADR-0002, validation condition V2: "analyzer processes reclaimed <= 30 s after closeDocument ..., measured with private-dirty footprint, n >= 10 cycles, headed, other extension frames open; no growth over 100 navigation cycles." CIB-20 repeats "headed Chrome with other extension frames open". Neither text defines "other extension frames" further. The reading used here, stated so a reviewer can object: other extensions' pages and frames (an options page, a popup, an extension page in a tab, an extension frame embedded in a page) are alive in the same browser while the probe's offscreen document is created and closed. The risk it guards against is that a headless, single-extension run overstates reclamation: with other extension content alive, process sharing, extra renderers or other windows could keep memory attributed to the extension process, and closing the offscreen document must not disturb the others. A founder or ticket owner who means something narrower (for example only a second tab of the product's own extension pages) should say so; the design below covers the broad reading only. The narrow reading needs a second tab of the probe's OWN extension page, which this design does not provide: with `bystanders = 0` no frame is added at all and the run equals today's headed run. If the owner means the narrow reading, a different small addition (a second launch URL for the probe's own page) is needed and is not designed here.

## What `--headed` does today

- `tools/bench/src/args.ts`: `--headed` is a boolean; `run-v2.ts` omits `--headless=new` when set and records `headed` in the result (schema field, checked by `matched-control.ts` and the chunk runner so headed and headless are never compared).
- The browser is launched directly with `--user-data-dir=<fresh temp dir>`, `--disable-extensions-except=<probe dir>`, `--load-extension=<probe dir>`, `--no-first-run`, `--disable-features=DisableLoadExtensionCommandLineSwitch` and `about:blank`. No remote-debugging port is passed: the collector listens on an ephemeral loopback port and the probe reports events to it.
- Consequence for this criterion: `--disable-extensions-except` names only the probe, so no other extension can load today, and the only page open is `about:blank`. A headed run today therefore has no other extension frames. The old JS harness (PR #8 data in `benchmarks/mvp1/V2-RESULTS.md`, headed n=5) had the same property.
- Process attribution: `proc.ts` classifies a process as `renderer+ext` when its command line carries `--extension-process`. The kind does not carry an extension id, so with two extensions there can be several `renderer+ext` processes and the existing sum would mix them.

## Smallest harness addition

One new optional run parameter, `bystanders: n` (default 0), implemented as a second static extension plus launch URLs. No product code and no protected path is touched.

1. `tools/bench/static-bystander/` : a minimal MV3 extension with a fixed `key` in its manifest (stable extension id, so the harness can build `chrome-extension://<id>/frame.html`), a trivial service worker, `frame.html` (a page with an `<iframe src="about:blank">` and a timer-free body) and no permissions. Idle by design: it must not add timers or network.
2. `run-v2.ts` / `args.ts`: new `--bystanders <n>` (0 or 1 at first). When 1: add the bystander dir to `--load-extension` and `--disable-extensions-except` (comma separated) and add `chrome-extension://<id>/frame.html` as a second launch URL, so a real extension page is open in a tab from the start. `ProbeConfig` is unchanged because the probe does not need to know.
3. `schema.ts`: optional `bystanders` field (absent means 0), validated as a non-negative integer; schema version stays 1 because old files stay valid. T3a requirement: `matched-control.ts` and `chunked.ts` must treat a differing `bystanders` like a differing `headed` (pair invalid / chunk rejected). Today neither does: `--bystanders` and the field do not exist, and the merged `chunked.ts` (#397) checks mode, headed, cycles and the Chrome, harness-commit and pyright identity, but nothing about bystanders. Until T3a lands, a bystander run could be mispaired with a plain one; the runs must not be compared before then.
4. Attribution without a debug port: keep the sum over `renderer+ext` processes as today, and rely on the matched control carrying the same bystander (`control_keepalive` with `--bystanders 1`). The bystander's footprint then appears in both and cancels in the incremental figure. With a bystander there are at least two `renderer+ext` processes, and sample rows carry only pid, kind and MB, no extension id, so the bystander's process is NOT identified in the data; only the summed incremental (test minus matched control) is meaningful, and it is unaffected by not knowing which process is which. Per-extension attribution would need an id source (for example CDP target listing, which needs a debug port and is out of scope here). No CDP attach is needed for the summed figure, which also avoids a debugging port and any effect of an attached debugger on memory.
5. Tests (all hosted-CI safe, no browser): args parsing, schema validation of the optional field, pair/chunk rejection on bystander mismatch, and a launch-argument builder extracted from `run-v2.ts` as a pure function so the flag list (extensions, URLs, headless or not) is asserted.

Estimated size: about 120 lines of code plus about 60 lines of tests, one PR (M-S). Not estimated by running.

## Runs needed (not run)

First-run checks, besides the verdict: (a) the open `frame.html` tab keeps the bystander extension process alive for the whole run, shown by the control's `renderer+ext` footprint never dropping to a lone-extension level and by the process count in the sample rows staying at least two at every sample; if the bystander process exits or is never present, the run is NOT_VERIFIED for this criterion; (b) the probe's own extension process is still the one that shows the 70 MB peak and release.

| Run | Mode | Bystanders | Headed | Cycles |
| --- | --- | --- | --- | --- |
| matched control | `control_keepalive` | 1 | yes | 10 |
| test | `keepalive` | 1 | yes | 10 |
| optional reclaim check | `normal` | 1 | yes | 10 |

Verdict rule is the ADR-0002 matched definition unchanged: `compareToMatchedControl` (release at +30 s within control + 10 MB in at least 9 of 10 cycles). Result would be reported as a probe result for headed with one bystander extension, one run, n=10, Chrome for Testing 143; not as a product result and not as branded Chrome.

Time per run: arithmetic from the earlier headless runs (about 12 min per 10-cycle mode), headed expected to be similar or slightly longer; NOT_VERIFIED until run.

## Host questions (headed Chrome for Testing on macOS)

- Does it work on this host? Yes in principle: the earlier headed runs (JS harness, Chrome for Testing via Playwright, n=5) were taken on this machine per `benchmarks/mvp1/V2-RESULTS.md`, and two headed attempts and a retry lost the service worker mid-handler for an unestablished cause (raw files kept there), so headed is less reliable than headless here. It needs a logged-in macOS GUI session; it cannot run from a pure SSH or locked-screen context (NOT_VERIFIED on this host today).
- Focus and the user's work: launching the binary directly creates a window and can take foreground focus and keyboard input on macOS. This cannot be ruled out without running it. Mitigations, none verified: (a) schedule the headed windows when the owner is away and say so in the workload description; (b) launch through `open -g -j -n -a "Google Chrome for Testing" --args ...` (background, hidden) and find the browser pid by its unique `--user-data-dir` in `ps`, which changes how `launchBrowser` tracks and terminates the tree and would need its own tests; (c) a second macOS Space or a spare display. Recommended: (a) for the first run, (b) as a follow-up only if focus stealing is observed.
- Ports and profiles: the harness uses an ephemeral loopback port for its collector and passes no remote-debugging port, so ports 9333, 9339, 9340, 3333 and 9350 are not used (a requirement in `HEAVY-LANE-SCHEDULING.md`). It uses a fresh temporary `--user-data-dir`, never `founder-test/chrome-profile*` or any existing profile. Process cleanup is by the exact pid tree the harness started (`terminateTree`), never by name.
- Branded Chrome: not applicable; branded Chrome 137 and later ignores `--load-extension` (see `V2-REMAINING-PLAN.md` for the legitimate routes).

## Lane workload proposal (not registered, not run)

Two entries modelled on `v2-reclaim-keepalive` in `tools/campaign/workloads.json`, added by the implementation PR after the harness change merges:

- `v2-headed-control-keepalive-bystander`: `node tools/bench/dist/run-v2.js --chrome {ENV:CHROME_BIN} --pyright {ENV:CODEBAX_PYRIGHT_DIR} --mode control_keepalive --cycles 10 --headed --bystanders 1 --out {REPO}/tools/bench/dist/v2-headed-control-keepalive-bystander.json`
- `v2-headed-keepalive-bystander`: same with `--mode keepalive` and its own output file.
- Both: weight heavy, priority batch, `window_min` 30, `grace_min` 10, `max_failures` 2, `done_check` `test -s` on the result file (as the existing V2 entries), `requires_env` `CHROME_BIN` and `CODEBAX_PYRIGHT_DIR`, and `requires_decisions: ["headed-run-approved"]` so the lane does not start a window that can take the owner's screen without an explicit go-ahead (the same pattern as `live-github-run-approved`; this is a proposal, the decision name is new). `CHROME_BIN` is the local Chrome for Testing binary named in `V2-REMAINING-PLAN.md`.
- Admission: `memory-admission.py check --weight heavy` before each window, one heavy lane at a time.

## Tasks

| ID | Task | Size |
| --- | --- | --- |
| T3a | Harness: `--bystanders`, static bystander extension, launch-arg builder, schema/pair/chunk checks, tests | M-S, one PR |
| T3b | Register the two workloads and the `headed-run-approved` decision (after T3a) | S, one PR |
| T3c | Owner go-ahead for an attended or away window, then the two runs and an evidence directory with the recomputed comparison | S docs, two windows of about 15 min |

## Not changed

All V2 criteria and the matched-control definition are unchanged; the 100-navigation, product-path, second-tab and network-isolation items stay as in `V2-REMAINING-PLAN.md`.
