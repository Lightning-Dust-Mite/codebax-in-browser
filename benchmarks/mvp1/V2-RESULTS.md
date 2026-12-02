# V2 (CIB-20) results

Two harness generations. **Run 1** (section at the bottom) was confounded and is kept for history. **Harness v2**
(`run_v2.mjs`, `analyze_v2.py`, raw data in `v2-data/`) is the current evidence.

## Harness v2 (Intel i7-8850H 6c/12t, 16 GiB, macOS 15.7.9 x86_64, Chrome for Testing via Playwright 1.57, headless=new)
Method: macOS `footprint` per process of the browser tree; the collector replies to the service worker only after
the sample tied to the event; baseline taken after the tree settled (3 samples within 1%, >=30 s); per-process rows and
start/end timestamps kept; a `control` mode runs the same alarm/wall-clock cycle with no offscreen document. Sampling
blocks the collector for ~1.2-1.7 s per sample (`dur_ms` in the data) so "+N s" labels are approximate (`t_ms` is exact).

| Mode (headless) | cycles | Result |
| --- | --- | --- |
| control (no offscreen) | 5 | 235 MB at cycle start (service worker awake), 234 MB to +20 s, **213 MB at +30 s** |
| normal (create, 50 queries, close) | 10 | settled baseline 207; pre 237; **peak 302 (+65 vs pre)**; +10 s 242-284; +20 s 242; **+30 s 215 (9/10) or 220 (1/10); +45 s 215 (10/10)** |
| close during analysis | 5 | peak ~303; **+30 s 214 (5/5)**; closeDocument returned in 0-1 ms |
| cancel mid-run (worker.terminate) | 5 | peak ~302; ack 1-3 ms SW round trip, 0 ms in-worker; **+30 s 214 (5/5)** |

### What the data supports
- **The +20 s -> +30 s step (~-21..-27 MB) is NOT offscreen reclamation.** The control run without any offscreen
  document shows the same step: it is the idle extension service worker's renderer exiting. Run 1's "release" signal
  was confounded by it.
- Offscreen-attributable memory: the extension renderer (`renderer+ext`) goes ~22 -> ~86 MB (+64 MB) while the
  pyright worker is live; the browser process changes by ~1 MB; no new process was created. After close the
  whole-browser footprint falls to 242 MB (control plateau 234) by <=20 s in 10/10 cycles and to within 2 MB of the
  control floor (215 vs 213) at +30 s in 9/10 cycles (cycle 3: +7 MB, exact by +45 s).
- No growth: +45 s is 215 MB in all 10 cycles; steady per-cycle residual is ~+2 MB over the control floor.
- Cancel and close-during-analysis leave no residue beyond the same floor (214 vs 213).

### Operating definition used (mine, to be confirmed in the ADR amendment)
"Released" = whole-browser footprint within 10 MB of the matched control floor at +30 s. Under it: 10/10 normal,
5/5 close-during, 5/5 cancel.


### Headed Chrome (same machine; normal x5, control x3)
| Mode (headed) | Result |
| --- | --- |
| control | service worker alive level 265-266 MB; its renderer exits at a jittery time (244 or 230 MB at +45 s in 2/3 cycles, still 265 in the third) |
| normal | settled baseline 221 (not comparable, taken before the SW state matured); pre 265-266; peak 329-332 (+64..67 vs pre, same +64 MB attribution as headless); after close: **315 MB through +10 s in 5/5, 311-315 at +20 s in 2/5 ... 270-271 by +20 s in 2/5; every cycle <= 271 MB at +30 s** |

Per-cycle value at +20 s / +30 s / +45 s: c1 271/244/244, c2 315/270/270, c3 315/270/243, c4 270/243/242, c5 314/270/270.
Reading (values near 243-244 = service worker gone, near 265-271 = service worker alive, ~315 = offscreen still present):
the offscreen memory is gone by +30 s in 5/5 headed cycles (all within +5 MB of the matching control state), but in
3/5 cycles it is still present at +20 s, i.e. release lands in the 20-30 s bucket, closer to the 30 s limit than in
headless (always <=20 s). 10 s sampling resolution; no margin claim beyond "<=30 s observed in 5/5".
Two earlier headed attempts and a 3-cycle retry produced no cycles because the extension service worker vanished
mid-handler (a long polling handler); the driver was changed to short handlers (first alarm 90 s) and the failed raw files
are kept in `v2-data/failed/` and `normal-headed-attempt*-no-cycles.*`. The cause of losing the worker was not established.

## NOT demonstrated by this evidence
- **The 30 MiB idle budget.** This is a throwaway probe with a tiny analyzer input; the +64 MB analysis-phase
  increment is for a 7-line file and says nothing about a real repository, and idle memory of the real extension
  (content script + shard) is not measured here. Whole-browser footprint is not per-tab incremental memory.
- Product-level release: the probe's offscreen document is closed 3 s after analysis; the real product's close timing,
  indexing duration and index writes are not covered.
- 100 navigation cycles on a supported page, concurrent tabs, duplicate-analysis prevention for the same snapshot,
  and analyzer network isolation: not measured; the first three need product code (CIB-27/CIB-30), the last needs an
  isolated-CSP probe. Tracked as open CIB-20 items.
- 100 navigation cycles, concurrent tabs and duplicate-analysis prevention remain unmeasured (see above).
- Single machine, single Chrome version, one analyzer (pyright browser build), n=10 headless.

## Run 1 (historical, confounded; see caveats inside)

Raw data: `v2-offscreen-headless-run1.json` (71 samples). Method: `run_v2.mjs` samples macOS `footprint` (private
footprint, summed over every process in the browser tree) at `pre` (cycle start), `peak` (1 s after analyzer done),
and 0/10/20/30/45 s after the offscreen document was closed. 10 create/analyze/close cycles, pyright browser build.
Chrome for Testing (Playwright 1.57), headless=new, no debugger attached.

| Measure | Result |
| --- | --- |
| Whole-browser footprint at `pre`, cycles 2-10 | 288-291 MB |
| After close, +10 s / +20 s / +30 s / +45 s | ~229 / ~229-233 / 201-203 / 201-203 MB |
| Freed by +30 s | ~87-90 MB per cycle; process count 8 -> 7 |
| Drift across cycles 2-10 (+30 s value) | 201-203 MB: no growth, no leak signal |

## What this supports
- Memory returns to a stable floor within 30 s of closing the offscreen document, every cycle (9/9 steady cycles).
- No accumulation over 10 cycles.

## What it does NOT support (do not cite as passing the founder budget)
- The <=30 s release criterion is NOT_VERIFIED against the product requirement: the floor reached (~202 MB) is
  *below* `baseline_idle` (255 MB, sampled 4 s after install while the browser was still settling), so the baseline is
  not a valid reference and "returns to pre-offscreen level" cannot be stated.
- `pre` is NOT a pre-offscreen sample. The collector answers the service worker before it runs the (multi-second,
  blocking) `footprint` sampling, and the worker's next call is `offscreen.createDocument`, so `pre` races with
  document creation and most likely already includes it. This explains why `pre` is within <=2 MB of `peak`. The ~90 MB
  freed is therefore about (offscreen-loaded state) minus floor, not a clean peak-to-idle delta. Fix before the next
  run: send the HTTP response only after `mark("pre")` returns.
- Sampling uses blocking `execSync` (`ps` + `footprint` per process), so the "+N s" labels are approximate (actual
  spacing is recorded in `t_s`; ~10 s steps observed).
- Cycle 1 is excluded from the table: it is non-monotonic (180 MB at +30 s, 204 MB at +45 s) and lower than the
  later floor; treated as warm-up/noise, cause unexplained.
- The release time is only bounded to <=30 s: the floor appears as a step between the +20 s and +30 s samples.
- Whole-browser footprint, not incremental per-tab memory; it says nothing about the 30 MiB idle budget.
- Headless only, n=1 run, one machine.

## Follow-up (same ticket)
Run `pnpm add -D playwright`-equivalent setup outside the repo (the harness imports `playwright`, not a repo
dependency). Re-run with a settled baseline (>=60 s after install, plus a no-offscreen control run), sample `peak` during
analysis, and add a headed run.
