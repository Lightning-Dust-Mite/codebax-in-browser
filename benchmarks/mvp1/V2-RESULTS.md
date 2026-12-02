# V2 (CIB-20): offscreen analyzer document reclamation — run 1 (headless=new)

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
