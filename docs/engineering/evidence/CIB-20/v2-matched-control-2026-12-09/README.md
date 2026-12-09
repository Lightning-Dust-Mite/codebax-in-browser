# CIB-20 V2 matched-control comparison, 2026-12-09

**Label (mvp-1.0 copy):** measured on an mvp-1.1 head (harness `2d22c6bf`, Chrome for Testing 143.0.7499.4). It counts for MVP 1.0 only after a re-measure on a mvp-1.0 head; until then it is traceability evidence, not 1.0 acceptance evidence. It references `../v2-reclaim-2026-12-09/` (#386) and the ADR-0002 amendment (#387), which arrive in their own propagation PRs; those links are dangling until then.

Applies the lifecycle-matched alive-process control of the ADR-0002 amendment (PR #387) to the keep-alive probe run. Status: **PASS under the matched definition for this probe, one run, n=10; NOT_VERIFIED as a product result.** No product claim is made.

## What was run

- Control: `node tools/bench/dist/run-v2.js --mode control_keepalive --cycles 10` through the lane workload `v2-reclaim-control-keepalive` (headless). The extension service worker is pinged like in keep-alive mode and no offscreen document is ever created. File: `v2-reclaim-control-keepalive.json` (this directory).
- Test: the existing `keepalive` run, `../v2-reclaim-2026-12-09/v2-reclaim-keepalive.json` (PR #386; not copied, referenced; byte-identical to the lane output).
- Browser: Google Chrome for Testing 143.0.7499.4, headless, x64. Host: Intel i7-8850H, 6 cores / 12 threads, 16 GB, macOS 15.7.9, Node v24.20.0, pyright build `sha256:f1227e0146c44a87`.
- Both files: `outcome: complete`, `settle.settled: true`, `unreliableSamples: 0`, no cleanup failures, 10 cycles, headed false. The raw files were searched for `/Users/`, `/private/` and `/var/folders`: no matches.

### Provenance difference (stated, not hidden)

The two files come from **different harness commits**: keepalive from `bed16034` (PR #386 evidence) and control_keepalive from `2d22c6bf` (a bench rebuilt after the control_keepalive mode was added in #391). `control_keepalive` did not exist at `bed16034`. The two runs also happened at different times, not interleaved. The code path they share (probe ping, sampling, settle) is not claimed to be byte-identical across the two commits; I did not diff them for this evidence.

## Reproduce

From the repository root, after `pnpm install` and `pnpm --filter @codebax/bench build`:

```
node tools/bench/dist/compare-matched.js \
  docs/engineering/evidence/CIB-20/v2-reclaim-2026-12-09/v2-reclaim-keepalive.json \
  docs/engineering/evidence/CIB-20/v2-matched-control-2026-12-09/v2-reclaim-control-keepalive.json
```

`tools/bench/src/compare-matched.ts` validates both files and calls `compareToMatchedControl` from `tools/bench/src/matched-control.ts` (exit 0 only on PASS). The table below is its output, recomputed from the raw JSON by repository code at the head of this PR.

## Result (extension-process MB: test / control / incremental)

Verdict PASS; released 10/10 (required 9 of 10); NOT_VERIFIED cells 0; pair validity problems: none.

| Cycle | +0 s | +10 s | +20 s | +30 s | +45 s |
| --- | --- | --- | --- | --- | --- |
| 1 | 69/21/48 | 29/21/8 | 29/21/8 | 28/21/7 | 28/21/7 |
| 2 | 69/21/48 | 25/21/4 | 25/21/4 | 25/21/4 | 25/21/4 |
| 3 | 68/21/47 | 25/21/4 | 25/21/4 | 25/21/4 | 25/21/4 |
| 4 | 70/21/49 | 25/21/4 | 25/21/4 | 25/21/4 | 25/21/4 |
| 5 | 69/21/48 | 25/21/4 | 25/21/4 | 25/21/4 | 25/21/4 |
| 6 | 69/21/48 | 26/21/5 | 26/21/5 | 25/21/4 | 25/21/4 |
| 7 | 70/21/49 | 26/21/5 | 26/21/5 | 25/21/4 | 25/21/4 |
| 8 | 71/21/50 | 26/21/5 | 26/21/5 | 25/21/4 | 25/21/4 |
| 9 | 69/21/48 | 26/21/5 | 26/21/5 | 26/21/5 | 26/21/5 |
| 10 | 71/22/49 | 26/22/4 | 26/22/4 | 25/22/3 | 25/22/3 |

Release criterion read at +30 s: incremental 7, 4, 4, 4, 4, 4, 4, 4, 5, 3 MB, all at or below the 10 MB bound. The control stayed alive at 21-22 MB at every sample, so no cell is NOT_VERIFIED.

## Historical readings, retained

- Literal 10 MB threshold against an exited control (control counted 0): keepalive **FAIL 0/10** (live process 25-28 MB).
- Alive-level 31 MB (un-pinged control's alive level 21 MB plus 10): keepalive 10/10.
- Matched pair (this directory): 10/10, incremental 3-7 MB at +30 s. The earlier FAIL is history and is not rewritten; it measured a different (exited) control.

## Caveats

- One run per side, n=10 cycles, one machine, headless Chrome for Testing 143 (not branded Chrome, which ignores `--load-extension`), throwaway probe analyzer, not the product.
- The 4-7 MB residual above the control (cycle 1: 7 MB) is real and sits inside the 10 MB bound by 3 MB at worst; no variance estimate exists from a single run.
- Test and control are from different harness commits and times (see above).
- Keep-alive ping is a measurement device only; the product must not keep its service worker alive.
- Peak/release timing at +0 s (incremental about 48 MB) is not part of the criterion; release was complete by the +10 s sample (the sampling grid is 10 s).

## NOT_RUN

Headed run with other extension frames; actual-product (shipping build) run; 100 navigation cycles; second-tab same-snapshot dedupe; analyzer network-isolation capture; per-tab 30 MiB idle budget on the product. See `docs/engineering/V2-REMAINING-PLAN.md`.
