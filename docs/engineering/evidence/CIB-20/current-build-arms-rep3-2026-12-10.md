# CIB-20 V2: third replicates of control and current-build extension-active arms (2026-12-10)

Evidence record. Docs and data only; no source changed. It adds the third replicates of two arms,
`control rep3` (no extension) and `ext cur rep3` (extension active, current `mvp-1.1` build), so the
current-build active arm now has n = 3 and the control arm n = 3. Earlier records:
`current-build-arms-2026-12-10.md`,
`v2-product-path-session-2026-12-09/`, `v2-product-path-control-replicate-2026-12-10/`,
`v2-product-path-idle-arm-2026-12-10/`, `v2-product-path-replicates-2026-12-10/`.

## Status

- **Verdict on V2: NOT_VERIFIED.** Attribution: **NOT_VERIFIED**. Independent statistician review
  (founder item C6): **NOT_RUN**. n = 3 per arm is still too few for a final verdict.
- **No PASS is claimed.** Every printed `PASS` below is a whole-browser-tree number under unratified
  initial parameters, not a V2 pass.
- Historical FAILs are preserved verbatim: extension run 1 `FAIL` (net growth 18.7 MB exceeds
  10 MB), extension rep2 `FAIL` (15.6 MB), the keep-alive literal 10 MB reading **FAIL 0/10**
  (probe, history, `../v2-mvp10-head-2026-12-09/README.md`, `../v2-reclaim-2026-12-09/README.md`).
  Nothing here rewrites them.

## Initial operational parameters (subject to independent methodological verification)

These are initial operational acceptance parameters, not final-ratified; `parametersRatified:
false` in every raw growth file is historical and kept as produced. They are subject to independent
methodological verification:

- 10 MB head/tail growth bound (mean of last 10 minus mean of first 10 navigations).
- Ten-consecutive-increasing-samples rule.
- 30 MiB idle budget per tab (unchanged requirement).
- 30 s offscreen reclamation (unchanged requirement).
- Uninterrupted 100 navigations (unchanged requirement).

Before any final product verdict, independently reviewed replicates and the statistician review
(C6) are required; the review has not happened.

## Provenance of the two new arms

- Raw inputs (read-only originals under the harness checkout `~/lightning-dust-mite/cbx-v2-product`,
  `tools/bench/dist/`): `v2-product-path-session-control-rep3[.growth].json` and
  `v2-product-path-session-ext-current-rep3[.growth].json`, copied unmodified (each under 2 MB; no
  `/Users/` path in the copies or in the script output).
- Harness: `tools/chrome-e2e/productPathRun.mjs` at commit `59d67eaf5a6fe637c576b15e210655bdc32ba378`
  in the raw provenance of both new arms, equal to the harness commit of `ext cur` and `ext cur rep2`
  (PASS: identical string in the raw files).
- Extension tree sha256 in the raw provenance of `ext cur rep3`:
  `8703454b6ec330171477e29feefabb532af74dec7326b508d18650f5eefa4095`, equal to `ext cur` and
  `ext cur rep2` (same 10-file tree; build `f001dc57`, see the previous record). That the tree equals
  a fresh build of that commit was not re-verified here (NOT_VERIFIED, as before). The control arm
  loads no extension (`control: true`, no tree sha; lane argv `--no-extension`).
- Lane jobs (`~/.cache/codebax-lane/jobs.json`): weight heavy, status done, `--navigations 100
  --max-minutes 85`; the control job was refused by the disk gate several times before it started
  (lane log), which affects start time only.
- Environment as all arms: Chrome for Testing 143.0.7499.4, macOS 15.7.9 x64 (i7-8850H, 12 cores,
  16 GB), Node v24.20.0, local TLS fixture as github.com, `sampleStorage: false`. Both sessions:
  outcome `complete`, 0 cleanup failures, 0 overlaps, 0 offscreen alive at end, 0 unknown requests.
  `ext cur rep3`: ledger 400 api / 100 tarball / 100 page, 11 deliberate service-worker stops, session
  span 62.0 min (sample clock), browser pid 17347. `control rep3`: ledger 100 page, no stops, span
  60.0 min, browser pid 60194.
- Host load is not logged in the raw files; "unperturbed" is NOT_VERIFIED for these arms too.

## All arms available

Verdicts are the unmodified `growth.json` verdicts. Per-kind figures are mean of navigations 2-11
versus mean of the last 10 of the summed `pre`-sample MB (status `ok`); `tree@pre net` uses the
growth.json window (first 10 including nav 1 versus last 10), so the two windows differ by design.
Reproduced by `v2-product-path-current-build-arms-rep3-2026-12-10/recompute_current_arms_rep3.py`
(output `recompute_output_rep3.txt`).

| Arm | n | growth.json verdict (as printed) | tree@pre net | longest run | browser | gpu | renderer | utility | total |
|---|---|---|---|---|---|---|---|---|---|
| Control | 1 of 3 | printed PASS | +2.5 | 4 | +2.2 | -0.6 | +3.1 | -0.1 | +4.6 |
| Control rep2 | 2 of 3 | printed PASS | +8.1 | 5 | +3.1 | +2.4 | +4.6 | +0.0 | +10.1 |
| Control rep3 (new) | 3 of 3 | printed PASS | +6.4 | 3 | +2.2 | +3.9 | +4.2 | -0.1 | +10.2 |
| Idle | 1 of 2 | printed PASS | +3.7 | 4 | +2.5 | +1.6 | +4.7 | -0.1 | +8.7 |
| Idle rep2 | 2 of 2 | printed PASS | +5.3 | 4 | +2.6 | +2.9 | +4.9 | -0.1 | +10.3 |
| Active, older build, run 1 | 1 of 2 | **FAIL** (18.7 MB exceeds 10 MB) | +18.7 | 6 | +12.2 | +8.1 | +4.4 | -0.1 | +24.6 |
| Active, older build, rep2 | 2 of 2 | **FAIL** (15.6 MB exceeds 10 MB) | +15.6 | 5 | +10.9 | +6.2 | +3.8 | +0.0 | +20.9 |
| Active, current build, `ext cur` | 1 of 3 | printed PASS (+0.1 MB; not a V2 PASS) | +0.1 | 4 | +10.4 | -7.7 | +3.3 | -0.1 | +5.9 |
| Active, current build, `ext cur rep2` | 2 of 3 | **FAIL** (10.4 MB exceeds 10 MB) | +10.4 | 7 | +12.2 | +0.2 | +3.8 | -0.1 | +16.1 |
| Active, current build, `ext cur rep3` (new) | 3 of 3 | **FAIL** (14.0 MB exceeds 10 MB) | +14.0 | 8 | +11.9 | +3.6 | +4.2 | +0.0 | +19.7 |

n per arm: control 3, extension idle 2, active older build 2, active current build 3. `renderer+ext`
growth is +0.0 in every arm.

Group ranges of the per-kind total (descriptive only, no inferential statistic): control +4.6 to
+10.2; idle +8.7 to +10.3; active older build +20.9 to +24.6; active current build +5.9 to +19.7.
Browser kind: control +2.2 to +3.1; idle +2.5 to +2.6; active older build +10.9 to +12.2; active
current build +10.4 to +12.2.

`ext cur rep3` facts: offscreen documents 100 seen, 100/100 released within 30 s, lifetimes median
0.49 s, max 1.2 s (nav 24); process count 8 at `pre` in navs 2-100; no `ok` extension process at
baseline in 99/100 navigations and at +30 s in 100/100 (`ext@pre` and `ext@post_+30s`
NOT_VERIFIED; `ext@post_+0s` printed PASS, net -1.1 MB). `control rep3`: no extension process, no
offscreen document; `ext@*` series NOT_VERIFIED as for the other controls.

## Current build versus control, matched run order (compare outputs)

`node tools/chrome-e2e/productPathCompare.mjs <ext.json> <control.json>` was run again from the
harness checkout for the rep3 pair (output marked PROPOSED / unratified by the tool):

| Pair | browser | gpu-process | renderer | utility | total |
|---|---|---|---|---|---|
| `ext cur` vs control | +10.4 vs +2.2 (+8.2) | -7.7 vs -0.6 | +3.3 vs +3.1 | | +5.9 vs +4.6 (delta +1.3 MB) |
| `ext cur rep2` vs control rep2 | +12.2 vs +3.1 (+9.1) | +0.2 vs +2.4 | +3.8 vs +4.6 | | +16.1 vs +10.1 (delta +6.0 MB) |
| `ext cur rep3` vs control rep3 | +11.9 vs +2.2 (+9.7) | +3.6 vs +3.9 (-0.3) | +4.2 vs +4.2 (+0.0) | +0.0 vs -0.1 | +19.7 vs +10.2 (delta +9.5 MB) |

The first two rows are from the previous record; the third is this record's own compare output
(identical to the recompute script's differences). Cross-pairings (script output): `ext cur` minus
control rep2 total -4.2, `ext cur` minus control rep3 -4.3, `ext cur rep2` minus control +11.5,
`ext cur rep3` minus control +15.1.

## Reading (descriptive; attribution NOT_VERIFIED)

- The browser-kind excess of the extension-active current-build arm is consistent across all three
  replicates: +10.4, +12.2, +11.9 MB, against +2.2 to +3.1 in the three controls and +2.5 to +2.6 in
  the two idle arms (browser-kind deltas against the paired control +8.2, +9.1, +9.7). The older-build
  active arms show the same pattern (+12.2, +10.9). This is a description of the measured pattern.
  **It is not attributed** to the extension or to anything else.
- The total delta against the paired control grew across the three pairs (+1.3, +6.0, +9.5 MB), but
  the gpu-process kind moves a lot between runs in both arms (active current build -7.7, +0.2, +3.6;
  control -0.6, +2.4, +3.9) and drives most of the variation in the totals. The `tree@pre` verdict of
  the active current build printed PASS, FAIL, FAIL (+0.1, +10.4, +14.0): unstable across replicates
  under the same initial parameters.
- Ordering of runs is chronological (ext cur, ext cur rep2, ext cur rep3 and control, control rep2,
  control rep3), so a drift in host state across the day cannot be excluded or confirmed.
- The idle-arm comparison is still n = 2; no idle replicate 3 exists.
- What would separate the candidate causes (none done here): matched-lifecycle no-extension and
  extension-idle controls on the same current build and harness; per-process attribution within the
  browser process kind (which process or component accounts for the excess); longer windows than 100
  navigations; interleaved rather than sequential runs with host load logged; more replicates and an
  independent statistician review (C6) of the method.
- The extension's own process memory is not visible (process absent in 99/100 baselines).
- Sequential runs, not interleaved; host load not logged; one platform, Chrome for Testing 143 only,
  local fixture; 10 MB detection floor over 100 navigations.

## Requirement status

| Requirement | Status |
|---|---|
| 100 navigations, no monotonic growth, product path | NOT_VERIFIED (historical FAILs +18.7, +15.6 preserved; current build printed PASS +0.1, FAIL +10.4, FAIL +14.0; n = 3) |
| Offscreen release within 30 s, product path | current build 100/100 in three runs; older rep2 99/100; no product-level verdict, NOT_VERIFIED |
| Keep-alive literal 10 MB reading, probe | FAIL 0/10 (history, retained verbatim) |
| 30 MiB idle budget per tab on the product | NOT_VERIFIED (whole-browser footprint is not a per-tab measure) |
| Attribution of growth to the product | NOT_VERIFIED |
| Independent review of replicates and parameters (C6) | NOT_RUN |
| Product-level V2 | NOT_VERIFIED |

## Files and integrity

In `v2-product-path-current-build-arms-rep3-2026-12-10/`: the four raw files, `recompute_current_arms_rep3.py`
(stdlib only, read-only), `recompute_output_rep3.txt` and `SHA256SUMS.txt` (verify with
`shasum -a 256 -c SHA256SUMS.txt` there):

```
b984fc65076bcf9d50af9cf8a0e70c7cac79251364553eb4f4c633e30c010678  v2-product-path-session-control-rep3.growth.json
5900b4e6144407d9ba2ee8f0d8593d51f9921351076e843884b796bed1255a79  v2-product-path-session-control-rep3.json
85fb4ce83445c92839063b85531731fd6d9eed21bd8b66c40c05872b7247a4a0  v2-product-path-session-ext-current-rep3.growth.json
1af0582b3f2a38f7eb876022b871e4eee5ae5937721d7c9c97583c3a1c79b52e  v2-product-path-session-ext-current-rep3.json
```

The script reads the eight earlier arms from their sibling evidence directories; run
`python3 -I recompute_current_arms_rep3.py` from its own directory in a copy of the evidence tree.
