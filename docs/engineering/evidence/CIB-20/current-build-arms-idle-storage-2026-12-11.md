# CIB-20 V2: extension-idle arm with storage sampling (2026-12-11)

Evidence record. Docs and data only; no source changed. It adds one arm, `idle storage`: the extension
is loaded but receives no index request, and the harness was run with `--sample-storage`. Earlier
records: `current-build-arms-2026-12-10.md`, `current-build-arms-rep3-2026-12-10.md`.

## Status

- **Verdict on V2: NOT_VERIFIED.** Attribution: **NOT_VERIFIED**. Independent statistician review
  (founder item C6): **NOT_RUN**. n = 1 for this arm; far too few for a final verdict.
- **No PASS is claimed.** The printed `PASS` below is a whole-browser-tree number under unratified
  initial parameters, not a V2 pass.
- Historical FAILs are preserved verbatim: extension run 1 `FAIL` (net growth 18.7 MB exceeds 10 MB),
  extension rep2 `FAIL` (15.6 MB), the keep-alive literal 10 MB reading **FAIL 0/10** (probe, history).
  Current-build arms `ext cur rep2` (10.4 MB) and `ext cur rep3` (14.0 MB) also printed FAIL. Nothing
  here rewrites them.

## What this arm measures

Job `v2-product-path-session-idle-storage` (`~/.cache/codebax-lane/jobs.json`): argv
`node tools/chrome-e2e/productPathRun.mjs --extension-idle --sample-storage --navigations 100
--max-minutes 85`, weight heavy. Lane log: slice started 2026-12-10 23:02, ended 2026-12-11 00:02 after
60.5 min, `ok`, done check passed. So this is **idle-with-storage**: extension loaded and idle (no
index request, ledger 0 api / 0 tarball / 100 page / 1 favicon, no offscreen document created, no
service-worker perturbations), plus storage sampling.

The harness states that `--sample-storage` attaches a short-lived CDP session to the extension's
running service worker, perturbs the worker lifecycle, and so the run "is not comparable with unsampled
runs". The arm is therefore not a like-for-like replicate of `idle` and `idle rep2`.

Storage coverage was almost empty: a storage record exists in **1 of 100** navigations (source
extension service worker, `usageBytes` 6667, quota about 300 GB); it is null in 99 because the worker
was stopped before 99 navigations and the harness does not wake it. No storage growth can be read from
this arm (storage series NOT_VERIFIED; the compare tool prints `n/a`).

## Provenance

- Raw inputs copied unmodified from the harness checkout `~/lightning-dust-mite/cbx-v2-product`
  (`tools/bench/dist/`); no home path appears in the copies or outputs.
- Harness commit `59d67eaf5a6fe637c576b15e210655bdc32ba378`, equal to the earlier arms. Extension tree
  sha256 `0914187a01e0a0ce49ef240a2bd087608d33950c8ce61ff70e322c01c8a9cae0`, equal to `idle` and
  `idle rep2` (the older idle tree, not the current-build tree `8703454b...` of the `ext cur` arms).
  Whether it equals a fresh build was not re-verified (NOT_VERIFIED).
- Environment as all arms: Chrome for Testing 143.0.7499.4, macOS 15.7.9 x64 (i7-8850H, 12 cores,
  16 GB), Node v24.20.0, local TLS fixture, browser pid 89892. Outcome `complete`, 0 cleanup failures,
  0 overlaps, 0 unknown requests, session span 60.4 min. Host load not logged; "unperturbed"
  NOT_VERIFIED.

## Numbers

Verdicts are the unmodified `growth.json` verdicts. Per-kind figures: mean of navigations 2-11 versus
mean of the last 10 of summed `pre`-sample MB. Reproduced by
`v2-product-path-idle-storage-arm-2026-12-11/recompute_idle_storage.py` (output
`recompute_output_idle_storage.txt`).

| Arm | n | growth.json verdict (as printed) | tree@pre net | browser | gpu | renderer | utility | total |
|---|---|---|---|---|---|---|---|---|
| Control / rep2 / rep3 | 3 | printed PASS x3 | +2.5 / +8.1 / +6.4 | +2.2 / +3.1 / +2.2 | -0.6 / +2.4 / +3.9 | +3.1 / +4.6 / +4.2 | about 0 | +4.6 / +10.1 / +10.2 |
| Idle / idle rep2 | 2 | printed PASS x2 | +3.7 / +5.3 | +2.5 / +2.6 | +1.6 / +2.9 | +4.7 / +4.9 | -0.1 | +8.7 / +10.3 |
| **Idle storage (new)** | 1 | **printed PASS** (+3.2 MB; not a V2 PASS) | +3.2 | +3.3 | +1.1 | +4.6 | -0.1 | +8.9 |
| Active, current build | 3 | PASS (+0.1), FAIL (10.4), FAIL (14.0) | +0.1 / +10.4 / +14.0 | +10.4 / +12.2 / +11.9 | -7.7 / +0.2 / +3.6 | +3.3 / +3.8 / +4.2 | about 0 | +5.9 / +16.1 / +19.7 |
| Active, older build | 2 | FAIL (18.7), FAIL (15.6) | +18.7 / +15.6 | +12.2 / +10.9 | +8.1 / +6.2 | +4.4 / +3.8 | about 0 | +24.6 / +20.9 |

Longest increasing run for `idle storage`: 4. `renderer+ext` growth +0.0. `ext@pre`, `ext@post_+0s`,
`ext@post_+30s` NOT_VERIFIED (extension process absent at baseline in 99/100 navigations, at +30 s
in 100/100). Process count 8 at `pre` in navigations 2-100.

## Compare output (`productPathCompare.mjs`, PROPOSED / unratified)

Run from the harness checkout on the saved files only (outputs `compare_idle_storage_vs_*.txt`):

| Pair | browser | gpu-process | renderer | utility | total |
|---|---|---|---|---|---|
| idle storage vs control rep3 (nearest in time) | +3.3 vs +2.2 (+1.1) | +1.1 vs +3.9 (-2.8) | +4.6 vs +4.2 (+0.4) | +0.0 | +8.9 vs +10.2 (delta -1.3) |
| idle storage vs idle | +3.3 vs +2.5 (+0.8) | +1.1 vs +1.6 (-0.5) | +4.6 vs +4.7 (-0.1) | +0.0 | +8.9 vs +8.7 (delta +0.2) |

The tool warns for the second pair that `idle` is not a control session (expected; it is the
unsampled idle arm used as the comparator). Other differences from the script: idle storage minus
idle rep2 total -1.4; minus control +4.3, control rep2 -1.2.

## Reading (descriptive; attribution NOT_VERIFIED)

- The idle-with-storage arm sits inside the ranges of the controls (total +4.6 to +10.2) and of the
  unsampled idle arms (+8.7 to +10.3); browser kind +3.3 against +2.2 to +3.1 (controls) and +2.5 to
  +2.6 (idle). The browser-kind excess of about +10 to +12 MB seen in the extension-active arms is
  absent here. This is a description only. It is **not attributed**: with n = 1 and run-to-run
  differences of this size between controls, a difference of this order is not an effect.
- The sampling perturbs the worker lifecycle and captured 1 storage value, so this arm adds little
  about storage and is not interchangeable with unsampled idle replicates.
- Sequential runs, not interleaved; host load not logged; one platform; local fixture; 10 MB
  detection floor over 100 navigations.
- What would help (none done): more idle replicates with and without sampling, a sampler that can read
  storage while the worker is stopped, per-process attribution inside the browser kind, interleaved
  runs, and independent statistician review (C6).

## Requirement status

| Requirement | Status |
|---|---|
| 100 navigations, no monotonic growth, product path | NOT_VERIFIED (historical FAILs +18.7, +15.6 and current-build FAILs +10.4, +14.0 preserved; idle storage printed PASS +3.2 at n = 1) |
| Storage growth (usage estimate) | NOT_VERIFIED (1 of 100 samples) |
| Keep-alive literal 10 MB reading, probe | FAIL 0/10 (history, retained verbatim) |
| 30 MiB idle budget per tab on the product | NOT_VERIFIED |
| Attribution of growth to the product | NOT_VERIFIED |
| Independent review of replicates and parameters (C6) | NOT_RUN |
| Product-level V2 | NOT_VERIFIED |

## Files and integrity

In `v2-product-path-idle-storage-arm-2026-12-11/`: the two raw files, `recompute_idle_storage.py`
(stdlib only, read-only; run `python3 -I recompute_idle_storage.py` from its own directory in a copy
of the evidence tree), `recompute_output_idle_storage.txt`, the two compare outputs, and
`SHA256SUMS.txt` (verify with `shasum -a 256 -c SHA256SUMS.txt` there).
