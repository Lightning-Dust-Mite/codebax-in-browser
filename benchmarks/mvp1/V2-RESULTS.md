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
- `pre` is taken when the cycle starts and `peak` barely differs from it (<=1 MB), so the sampler did not capture the
  analyzer's real peak; the ~90 MB freed is a lower bound on neither peak nor idle-increment.
- Whole-browser footprint, not incremental per-tab memory; it says nothing about the 30 MiB idle budget.
- Headless only, n=1 run, one machine.

## Follow-up (same ticket)
Re-run with a settled baseline (>=60 s after install, plus a no-offscreen control run), sample `peak` during
analysis, and add a headed run.
