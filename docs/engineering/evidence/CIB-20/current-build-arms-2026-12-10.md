# CIB-20 V2: extension-active arms on the current mvp-1.1 build (2026-12-10)

Evidence record. Docs and data only; no source changed. It adds two extension-active product-path
sessions (`ext cur`, `ext cur rep2`) measured on the current `mvp-1.1` build, so the active arm now
has n = 2 on the older build and n = 2 on the current build, next to control (n = 2) and extension
idle (n = 2). Earlier records: `v2-product-path-session-2026-12-09/`,
`v2-product-path-control-replicate-2026-12-10/`, `v2-product-path-idle-arm-2026-12-10/`,
`v2-product-path-replicates-2026-12-10/` (PRs #459, #469).

## Status

- **Verdict on V2: NOT_VERIFIED.** Attribution: **NOT_VERIFIED**. Independent statistician review
  (founder item C6): **NOT_RUN**. n = 2 per arm is too few for a final verdict.
- **No PASS is claimed.** The printed `growth.json` verdict `PASS` of `ext cur` (below) is a
  whole-browser-tree number under unratified initial parameters, not a V2 pass.
- Historical FAILs are preserved verbatim: extension run 1 `FAIL` (net growth 18.7 MB exceeds
  10 MB), extension rep2 `FAIL` (15.6 MB), the keep-alive literal 10 MB reading **FAIL 0/10**
  (probe, history, `../v2-mvp10-head-2026-12-09/README.md`, `../v2-reclaim-2026-12-09/README.md`).
  Nothing here rewrites them.

## Initial operational parameters (subject to independent methodological verification)

These are initial operational acceptance parameters, not final-ratified; `parametersRatified:
false` in every raw growth file is historical and kept as produced:

- 10 MB head/tail growth bound (mean of last 10 minus mean of first 10 navigations).
- Ten-consecutive-increasing-samples rule.
- 30 MiB idle budget per tab (unchanged requirement).
- 30 s offscreen reclamation (unchanged requirement).
- Uninterrupted 100 navigations (unchanged requirement).

Before any final product verdict, independently reviewed replicates and the statistician review
(C6) are required; the review has not happened.

## Provenance of the two new arms

- Extension build: `mvp-1.1` commit `f001dc5717371097174cf2a9d4836a74df591ae3` (an ancestor of
  `origin/mvp-1.1` at the base of this PR), built in the worktree `~/lightning-dust-mite/cbx-ext-run3`.
  `EXT_DIR=~/lightning-dust-mite/cbx-ext-run3/apps/extension/.output/chrome-mv3`.
- Extension tree sha256 (from the raw `provenance`, 10 files, version 0.0.0):
  `8703454b6ec330171477e29feefabb532af74dec7326b508d18650f5eefa4095`. The older-build arms
  (run 1, rep2, idle, idle rep2) loaded `0914187a01e0a0ce49ef240a2bd087608d33950c8ce61ff70e322c01c8a9cae0`,
  so the extension code differs between the older and current active arms. The tree sha was read from the
  raw files; that it equals the tree of `f001dc57` was not independently rebuilt here
  (NOT_VERIFIED beyond the lane job and raw provenance).
- Harness: `tools/chrome-e2e/productPathRun.mjs` at commit `59d67eaf5a6fe637c576b15e210655bdc32ba378`
  (same as control rep2, idle and idle rep2), harness checkout `~/lightning-dust-mite/cbx-v2-product`.
- Lane jobs (`~/.cache/codebax-lane/jobs.json`, lane log `lane.log`; weight heavy, window 85 min,
  both exit 0, status done): argv
  `env EXT_DIR=<above> node tools/chrome-e2e/productPathRun.mjs --navigations 100 --max-minutes 85 --out tools/bench/dist/v2-product-path-session-ext-current[-rep2].json`.
  Lane log: `ext-current` 2026-12-10 12:24:51 to 13:28:09 (63.3 min), `ext-current-rep2` 13:28:19 to
  14:30:09 (61.8 min), run back to back. Browser pids 75267 and 66312.
- Environment as all arms: Chrome for Testing 143.0.7499.4, macOS 15.7.9 x64 (i7-8850H, 12 cores,
  16 GB), Node v24.20.0, local TLS fixture as github.com, `sampleStorage: false`. Both sessions:
  outcome `complete`, 0 cleanup failures, 0 overlaps, 0 offscreen alive at end, 0 unknown
  requests; ledger 400 api / 100 tarball / 100 page; 11 deliberate service-worker stops each.
- Host load is not logged in the raw files, so "unperturbed" is NOT_VERIFIED for these arms too.

## Per-arm results (n = 2 per arm type)

Verdicts are the unmodified `growth.json` verdicts. Per-kind figures are mean of navigations 2-11
versus mean of the last 10 of the summed `pre`-sample MB (status `ok`); `tree@pre net` uses the
growth.json window (first 10 including nav 1 versus last 10), so the two windows differ by design.
All values reproduced by `v2-product-path-current-build-arms-2026-12-10/recompute_current_arms.py`
(output saved as `recompute_output.txt`) and by `node tools/chrome-e2e/productPathCompare.mjs`.

| Arm | n | growth.json verdict | tree@pre net | longest run | browser | gpu | renderer | utility | total (per-kind) |
|---|---|---|---|---|---|---|---|---|---|
| Control | 1 of 2 | printed PASS | +2.5 | 4 | +2.2 | -0.6 | +3.1 | -0.1 | +4.6 |
| Control rep2 | 2 of 2 | printed PASS | +8.1 | 5 | +3.1 | +2.4 | +4.6 | +0.0 | +10.1 |
| Idle | 1 of 2 | printed PASS | +3.7 | 4 | +2.5 | +1.6 | +4.7 | -0.1 | +8.7 |
| Idle rep2 | 2 of 2 | printed PASS | +5.3 | 4 | +2.6 | +2.9 | +4.9 | -0.1 | +10.3 |
| Active, older build, run 1 | 1 of 2 | **FAIL** (18.7 MB exceeds 10 MB) | +18.7 | 6 | +12.2 | +8.1 | +4.4 | -0.1 | +24.6 |
| Active, older build, rep2 | 2 of 2 | **FAIL** (15.6 MB exceeds 10 MB) | +15.6 | 5 | +10.9 | +6.2 | +3.8 | +0.0 | +20.9 |
| Active, current build, `ext cur` | 1 of 2 | printed PASS (+0.1 MB; not a V2 PASS) | +0.1 | 4 | +10.4 | -7.7 | +3.3 | -0.1 | +5.9 |
| Active, current build, `ext cur rep2` | 2 of 2 | **FAIL** (10.4 MB exceeds 10 MB) | +10.4 | 7 | +12.2 | +0.2 | +3.8 | -0.1 | +16.1 |

`renderer+ext` growth is +0.0 in every arm. Group ranges of the per-kind total (n = 2 each, no
inferential statistic): control +4.6 to +10.1; idle +8.7 to +10.3; active older build +20.9 to
+24.6; active current build +5.9 to +16.1.

Current-build facts (both arms): offscreen documents 100 seen, 100/100 released within 30 s, lifetimes
median 0.50 s / 0.49 s, max 1.3 s / 1.2 s; process count 8 at `pre` in navs 2-100; no `ok` extension
process at baseline in 99/100 navigations and at +30 s in 100/100 (extension-process series
`ext@pre` and `ext@post_+30s` NOT_VERIFIED; `ext@post_+0s` printed PASS, net 0 and -1.1 MB). The
older-build rep2 `notReleased` at nav 42 (149.9 s) did not recur on the current build in these two runs.

## Current-build versus control (compare outputs, re-run for this record)

`node tools/chrome-e2e/productPathCompare.mjs <ext.json> <control.json>` (output marked
PROPOSED / unratified by the tool):

| Pair | browser | gpu-process | renderer | total |
|---|---|---|---|---|
| `ext cur` vs control | +10.4 vs +2.2 | -7.7 vs -0.6 | +3.3 vs +3.1 | +5.9 vs +4.6 (delta +1.3 MB) |
| `ext cur rep2` vs control rep2 | +12.2 vs +3.1 | +0.2 vs +2.4 | +3.8 vs +4.6 | +16.1 vs +10.1 (delta +6.0 MB) |

## Honest reading (descriptive; attribution NOT_VERIFIED)

- The current-build total deltas against the matched control run (+1.3 MB and +6.0 MB) are within
  the control's own run-to-run spread (+4.6 versus +10.1, a 5.5 MB range). Cross-pairing makes this
  visible: `ext cur` is below control rep2 (-4.2) and `ext cur rep2` is +11.5 above control. The
  deltas are therefore not distinguishable from noise at n = 2. **This is not an attribution**, in
  either direction: it neither shows the extension adds memory nor shows that it does not.
- The browser kind is higher in both current-build arms (+10.4 and +12.2) than in control, control
  rep2, idle and idle rep2 (+2.2 to +3.1), similar to the older-build active arms (+10.9, +12.2).
  The current-build gpu-process series differs strongly between the two runs (-7.7 versus +0.2) and
  offsets part of the browser difference in the totals. The total therefore hides a consistent
  browser-kind gap with an unstable gpu-process kind; why is unexamined (not investigated).
- The older-build active totals (+20.9, +24.6) are larger than both current-build totals, but the
  extension code, the harness commit and the host moment all differ between those arms; no change
  between builds is claimed as an improvement.
- `tree@pre` of `ext cur` (+0.1) printed PASS and `ext cur rep2` (+10.4) printed FAIL under the same
  initial parameters on the same build: the verdict itself is unstable across two replicates, which
  is further reason for no verdict at n = 2.
- The extension's own process memory is not visible (process absent in 99/100 baselines).
- Sequential runs, not interleaved; host load not logged; one platform, Chrome for Testing 143 only,
  local fixture; 10 MB detection floor over 100 navigations.

## Requirement status

| Requirement | Status |
|---|---|
| 100 navigations, no monotonic growth, product path | NOT_VERIFIED (historical FAILs +18.7, +15.6 preserved; current build +0.1 printed PASS and +10.4 FAIL; n = 2) |
| Offscreen release within 30 s, product path | current build 100/100 in both runs; older rep2 99/100; no product-level verdict, NOT_VERIFIED |
| Keep-alive literal 10 MB reading, probe | FAIL 0/10 (history, retained verbatim) |
| 30 MiB idle budget per tab on the product | NOT_VERIFIED (whole-browser footprint is not a per-tab measure) |
| Attribution of growth to the product | NOT_VERIFIED |
| Independent review of replicates and parameters (C6) | NOT_RUN |
| Product-level V2 | NOT_VERIFIED |

## Files and integrity

Raw files copied unmodified (each under 2 MB; `grep` found no `/Users/` path in the copies or in
this record's script output). Verify with `shasum -a 256` in
`v2-product-path-current-build-arms-2026-12-10/`:

```
c98a30e10ce5c2d6fda7621f86208c2b48ea5ab67fd3f1ed806fbf7ac0e9608a  v2-product-path-session-ext-current.json
179857526df6020812de076fd9b7ae5503dcd44faea9af45ec1548a6fd0bbd1f  v2-product-path-session-ext-current.growth.json
8086abc57ab7a8a99a3db2f6b1a3eff1e7eda750d642a1f04ac57e2e46d4c3df  v2-product-path-session-ext-current-rep2.json
9de7ba71e24991c23b94fb19abc858ff85a83bb4574253de620e681d995bf877  v2-product-path-session-ext-current-rep2.growth.json
```

`recompute_current_arms.py` (stdlib only, read-only) reads all eight arms, the older ones from
their sibling evidence directories. Run `python3 -I recompute_current_arms.py` there.
