# V2 (CIB-20) results: offscreen analyzer reclamation

Status: **NOT_VERIFIED** against the product criterion (<=30 s release, no growth). Valid evidence below; limits listed last.
Harness: `run_v2.mjs` + `v2-offscreen/` (plain JS, ARCHIVED-PENDING-PORT to maintained strict TypeScript, see CIB-37),
analysis `analyze_v2.py`, raw data `v2-data/`. Headless data was produced by the harness at commit 557f940 (identical
to the final `run_v2.mjs` except diagnostic logging added later); headed data by the final harness. Chrome for Testing
via Playwright 1.57.0, pyright browser build from the isolated toolchain (exact build version not recorded: gap, to be
fixed in the TS port). Machine: Intel i7-8850H 6c/12t, 16 GiB, macOS 15.7.9 x86_64.

## Method
`footprint` (private footprint) per process of the browser tree. The collector replies to the service worker only after
the sample tied to the event is taken. Baseline = after the tree settled (>=30 s, 3 samples within 1%). `control` mode runs
the same alarm cycle with no offscreen document. Peak is sampled mid-analysis (query 25 of 50, analyzer live). Samples keep
per-process rows and timestamps (`t_ms`); sampling blocks the collector 1.2-1.7 s, so "+N s" labels are approximate.

## Results (headless unless stated; cycles 2.. used for steady-state, cycle 1 is a warm-up outlier)
| Mode | cycles | whole-browser MB |
| --- | --- | --- |
| control | 5 | pre 235, +0..+20 s 234, +30 s 213 |
| normal | 10 | pre 237, peak 302-303, +20 s 242, +30 s 215 (9/10) / 220 (1/10), +45 s 215 (10/10) |
| close during analysis | 5 | peak 302-304, +30 s 214 (5/5) |
| cancel mid-run | 5 | peak 301-302, +30 s 214 (5/5) |
| headed normal | 5 | pre 265-266, peak 329-332, +30 s 243-270 |
| headed control | 3 | alive level 265-266; extension process exits at a jittery time (244/265/230 at +45 s) |

Extension-process (`renderer+ext`) footprint, the direct in-process evidence (MB; control stays 21-22 until the process exits):
headless normal pre 22 -> peak 85-87 -> +0 s 70-73 -> +10 s 27-28 in 4/9 cycles and 68-69 in 5/9 -> +20 s 27 in 9/9 -> exited at +30 s.
Headless close-during and cancel match (one close-during cycle still 68 at +20 s). Headed normal: 71-72 through +10 s,
27 in 1/4 cycles at +20 s and 4/4 (3 still alive at 27, one exited) by +30 s. Peak minus pre is +63 to +66 MB whole-browser,
all of it in the extension process (browser process +1 MB). Each offscreen cycle also retires one 19 MB `renderer` pid and
starts a new one (footprint-neutral). Cancel: SW round trip 1-3 ms and `worker.terminate()` returns in 0 ms (this measures the
call, not worker death). `closeDocument()` returns in 0-1 ms.

## What the data supports
- A control without any offscreen document shows the same ~-21 MB step at ~+30 s. That step coincides with the extension
  process (`renderer+ext`) disappearing and is most plausibly the idle service worker timing out; this is inferred (no
  keep-alive control, no worker-target listing), not proven. It is NOT offscreen reclamation; run 1's "release" signal was
  confounded by it.
- In-process reclamation: after close the extension process shrinks 86 -> ~70 MB at once, then to ~27 MB by <=20 s in the
  headless normal runs (and later in some cycles, up to +20-30 s in 1 close-during cycle and in headed runs). It stays ~6 MB
  (27 vs 21) above the control's in-process level until the process exits.
- Cancel and close-during-analysis end in the same state as a normal close.

## Falsifiable criterion going forward (registered now; the numbers above are evaluated against it post hoc)
Offscreen-attributable footprint = (extension-process MB) minus (control extension-process MB at the same time after close),
counted 0 if the process has exited. "Released" = <= 10 MB at +30 s. Post hoc: headless normal 9/9 steady cycles (residual 0 or +6),
close-during 4/4, cancel 4/4, headed normal 4/4. The 10 MB tolerance exceeds the largest observed residual, so this test is weak
by construction; the sharper finding is the +6 MB in-process residual and that 3 headed cycles still held ~71 MB at +20 s
(release in the 20-30 s bucket, little margin).

## Typed harness rerun (CIB-37, `tools/bench`, raw data `v2-ts-data/`, analysis `analyze_v2_ts.py` -> `v2-ts-data/analysis.txt`)
Run from commit 976ee5a of PR #13 (later commits touch lint and docs only) by the strict-TypeScript harness (schema v1, provenance recorded in each file: git commit, Chrome 143.0.7499.4, pyright worker
sha256 prefix, Node, host). A first partial rerun was discarded because its `close_during` mode had a bug (it also emitted `analyzer_done` and waited 3 s before closing, so
the analysis could finish first); the fixed head is covered by a regression test and the partial data is not used. Zero unreliable samples in every run (a failed measurement is
never read as zero); every run `outcome: complete`. Cycles 2.. are summarised (cycle 1 is a warm-up outlier). Extension-process = the `renderer+ext` footprint.

| Mode | cycles | extension process: pre / peak / +30 s / +45 s (MB) | whole browser pre -> peak (MB) |
| --- | --- | --- | --- |
| control (headless) | 5 | 22 / - / 21 / exits at ~+45 s in 2 of 4 | 236 |
| normal (headless) | 10 | 22 / 85-88 / 0 (exited) in 6 of 9, 28-29 in 3 of 9 / 0 | 236 -> 301 |
| close during analysis (headless) | 5 | 22 / 85-86 / 0 in 3 of 4, 28 in 1 of 4 / same | 232 -> 297 |
| cancel mid-run (headless) | 5 | 22 / 85-87 / 0 in 3 of 4, 29 in 1 of 4 / same | 240 -> 305 |
| keep-alive (headless; MEASUREMENT-ONLY ping keeps the extension process alive) | 10 | 22-27 / 82-86 / 24-29 / 24-28 | 227 -> 289 |
| normal (headed) | 5 | 22 / 86-87 / 0 in 3 of 4, 29 in 1 of 4 / 0 | 268 -> 334 |
| control (headed) | 3 | 22 / - / 21 / exits ~+45 s | 270 |

**Release time (extension-process footprint falls from ~70 MB to <= control + 10 MB = 31 MB, or the process is gone):** observed in 30 of 30 steady cycles
across the five offscreen modes by +30 s (normal 9, close-during 4, cancel 4, keep-alive 9, headed 4); by +20 s in only 16 of 30 (normal 7/9, close-during 2/4, cancel 1/4, keep-alive 5/9, headed 1/4). So reclamation is bimodal: some cycles free within 10 s, others hold
~70 MB until between +20 s and +30 s. With 0 failures in 30 cycles the exact one-sided 95% upper bound on the rate of exceeding 30 s is 9.5% (pooled across modes and assumes independent cycles, which keepalive cycles sharing one process are not); the 10 s sampling resolution means the true
release time in the slow cycles is only known to lie in (20, 30] s. This meets "released <= 30 s in >= 9/10 cycles" on this probe but with little margin; it does not establish a product-level result.

**First valid cross-cycle test (keep-alive):** the extension process stayed alive across cycles 3-10 (one process restart between cycles 2 and 3 despite the ping, cause unexplained) with extension-process footprint at +45 s of
24-28 MB in cycles 3-10 (flat, no upward trend), and whole-browser footprint at +45 s flat at 226-227 MB for cycles 5-10. No growth is visible over 8-10 cycles; this does not
substitute for the 100-cycle navigation criterion, which remains unmeasured, and the ping is a measurement device only (the product must not keep its service worker alive).

**Residual:** after release the in-process footprint sits 2-7 MB above the control's 21 MB (24-29) until the extension process exits; the offscreen-attributable idle residual is therefore bounded by ~7 MB in this probe, not 0.

**Equivalence with the JS harness (PR #8 data):** peak in-process footprint (85-88 vs 85-87 MB), +0 s (70-73 vs 70-73 MB) and the control floor (21-22 MB) agree. Release timing differs between runs (JS headless normal: 27 MB by +20 s in 9 of 9;
typed headless normal: 2 of 9 still ~72 MB at +20 s) so the two harnesses are consistent on levels and not claimed equal on timing; run-to-run variance in release time is itself a finding. Baselines differ (settled 207 vs 192-221 across runs).

Still NOT demonstrated: 30 MiB idle budget; real-repository analysis; 100 navigation cycles; concurrent tabs; duplicate-analysis prevention; analyzer network isolation; close during initialization/indexing; a product-level service worker lifecycle.

## NOT demonstrated
- **No cross-cycle leak test.** The extension process exits and respawns every cycle (new pid), so "215 MB at +45 s in 10/10
  cycles" cannot show absence of leakage across create/close cycles in a live process. A measurement-only keep-alive run is needed.
- "Released" above is conditional on the extension process exiting; the real product keeps its service worker alive.
- **30 MiB idle budget** and per-tab incremental memory: whole-browser footprint of a throwaway probe on a 7-line input.
- Close during initialization/indexing: cancel and close fire at query 25 of 50, after init.
- 100 navigation cycles, concurrent tabs, duplicate-analysis prevention (need product code: CIB-27/30), analyzer network isolation
  (needs an isolated-CSP probe), real-repository analysis.
- Baseline is unstable across states: settled 207 vs later floor 213-215 headless; headed settled 221 vs 266 control.
- Single machine, single Chrome version, one analyzer, n=10 headless / n=5 headed.
- Two headed attempts and a retry lost the service worker mid-handler (cause not established); raw files kept in
  `v2-data/failed/` and `normal-headed-attempt*`. The driver was changed to short handlers before the valid headed runs.

## Run 1 (historical, superseded)
`v2-offscreen-headless-run1.json`: 10 cycles, floor ~202 MB, offscreen "released" by +30 s. Invalid as acceptance evidence:
the baseline (255 MB) was sampled before the browser settled, the `pre` sample raced `createDocument`, and the step it
interpreted as release also occurs without any offscreen document. Kept for provenance only.


## Protocol clarification 2026-12-09 (CIB-16 / CIB-20 founder ruling)

The registered criterion above ("control extension-process MB at the same time after close") is made precise. The control is a **lifecycle-matched, alive-process control**: same build, flags, extension package, settle, cycle count, event timeline and sample offsets (+0, +10, +20, +30, +45 s after the close marker) as the test mode, with the extension service worker kept alive for the same duration by the same measurement-only keep-alive ping as the `keepalive` test mode, and no offscreen document ever created. Its value at each offset is the live `renderer+ext` footprint; an exited process is not a valid control sample (the offset is NOT_VERIFIED, never 0). Incremental memory = test footprint minus matched control footprint at the same offset; the bound stays control + 10 MB. Full definition and the list of unchanged criteria: ADR-0002 amendment of 2026-12-09 (`docs/discovery/adr/0002-runtime-topology.md`).

Not changed: release <= 30 s in >= 9/10 cycles, incremental <= matched control + 10 MB, 30 MiB idle budget, no monotonic growth over 100 navigation cycles, cancellation and second-tab dedupe, analyzer network isolation.

Historical readings retained: literal 10 MB threshold against an exited control (keep-alive **FAIL 0/10**) and alive-level 31 MB against the un-pinged control's 21 MB (keep-alive 10/10); data in `docs/engineering/evidence/CIB-20/v2-reclaim-2026-12-09/`. The un-pinged `control` mode is not a matched control. The matched keep-alive control run is NOT_RUN, so no PASS is claimed by this clarification. Remaining V2 work: `docs/engineering/V2-REMAINING-PLAN.md`.

## Growth-run parameters, 2026-12-09 (chunked 100-cycle runner, `tools/bench` `run-chunked`)

**Proposed operationalisation, founder to ratify.** CIB-20 states only "no monotonic growth over 100 cycles". The chunked runner judges the live extension-process footprint at +45 s (mode `keepalive`) with these parameters, which the founder has NOT ratified: FAIL if the mean of the last 10 cycles exceeds the mean of the first 10 by more than 10 MB, or if 10 consecutive cycles inside one chunk are strictly increasing (equal readings do not count). Results are reported only as PASS/FAIL under the proposed parameters, never as a ratified V2 verdict; `growth.json` carries `parametersRatified: false` and this label. Missing, exited or unmeasured points, incomplete or unsettled chunks, or chunks whose Chrome version, harness commit or pyright build differ from chunk 1 give NOT_VERIFIED.

Limitations carried in every `growth.json`: the browser restarts at every chunk boundary (baselines differ across chunks); the longest-run rule counts inside one chunk only; chunk 1 warm-up falls in the head block. The runner exits 0 when an invocation did what it could, which does not mean the run is done: the lane `done_check` must read `state.json` (all cycles recorded). One invocation per state directory at a time, enforced by `run.lock`; a crash can leave a stale lock to remove by hand after checking that no run is active. No fsync is used: state is written by atomic rename, and an interrupted write loses at most the last chunk record, which is re-adopted from its valid chunk file.

## Uninterrupted 100-navigation product-path session, 2026-12-09

One browser launch, 100 navigations, build `9a13e9b2`, Chrome for Testing 143. Growth verdict **FAIL under the proposed, unratified parameters** (tree@pre net +18.7 MB against the 10 MB bound; ext@post_+0s PASS, -1.3 MB; ext@pre and ext@post_+30s NOT_VERIFIED). Growth is concentrated in the browser and GPU processes; extension-specific growth is not attributable from this run, so this is not an extension-leak finding and not a PASS. Data, recompute script and limitations: `docs/engineering/evidence/CIB-20/v2-product-path-session-2026-12-09/README.md`.

### Control and replicate, 2026-12-10

Two further uninterrupted 100-navigation sessions: a no-extension control and a second extension session (rep2). Growth verdicts under the proposed, unratified parameters: rep2 **FAIL** (tree@pre +15.6 MB), control as printed `PASS` (+2.5 MB, no extension loaded, no indexing). Per-kind growth (navs 2-11 vs last 10): extension run 1 +24.6 MB, rep2 +20.9 MB, control +4.6 MB, mostly browser and GPU processes. Extension attribution at process level remains NOT_VERIFIED; n=2 extension, n=1 control; unquantified concurrent host load during rep2; no third arm (extension loaded, no indexing) yet. Not a leak finding and not a PASS. Details, hashes, recompute script: `docs/engineering/evidence/CIB-20/v2-product-path-control-replicate-2026-12-10/README.md`.
