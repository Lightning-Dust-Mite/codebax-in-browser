# Gate B v4 timing pilot (CIB-58), 2026-12-09

**TIMING ONLY. Not a validation result, no type-I or power estimate.** AI-assisted, human-unverified, synthetic only. It measures CPU seconds per replicate of the EXISTING frozen v3 rule on the fast engine (PR #345, bit-identical to the reference) at v4-shaped cells, to replace extrapolation in the v4 design doc (PR #390) before lane registration.

## Provenance
- Command (one process, run by this agent after `memory-admission.py check --weight heavy` returned ADMIT, one heavy lane, 196 CPU s): `cd tools/scorer && PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=. python3 gateb_v4_timing_pilot.py --reps 2 --v2-reps 10 --max-cpu-seconds 240`
- Revision: `b219c271179ad47fe86ad41dc0a1ff5173740bc3` (mvp-1.1) plus the new script `tools/scorer/gateb_v4_timing_pilot.py` (this PR). Host: Intel i7-8850H, x86_64 Darwin 24.6.0, Python 3.15.2. Pilot seed 20261211 (excluded from every confirmatory seed). Raw output: `pilot.json`.
- B = 4,000 (frozen), planned S 4,500 / 4,000, grouped bootstrap, six-test family, k = 5. Only 2 replicates per cell (population build excluded): per-cell numbers are noisy, the first two cells include interpreter warm-up and cache fill and look inflated.

## Measured (CPU seconds per six-test replicate)
| rho_symbol | rho_repo | f = 0.2 | f = 0.9 |
|---|---|---|---|
| 0.1 | 0 | 12.6 | 13.9 |
| 0.1 | 0.05 | 2.4 | 5.8 |
| 0.1 | 0.2 | 2.8 | 5.7 |
| 0.3 | 0 | 4.6 | 8.8 |
| 0.3 | 0.05 | 2.7 | 4.9 |
| 0.3 | 0.2 | 3.2 | 4.2 |
| 1.0 | 0 | 2.2 | 4.5 |
| 1.0 | 0.05 | 2.1 | 3.8 |
| 1.0 | 0.2 | 2.3 | 4.5 |

Mean over the 18 cells 5.05 s (f = 0.2: 3.9 s; f = 0.9: 6.2 s). Single-metric V2 replicate: 1.23 s (10 replicates). The repository bootstrap costs about 0.25 s of each replicate (about 5%), so dropping it (design M1) saves little; the symbol bootstrap is 25% to 75% and CP bisection plus simulation the rest. Low rho_symbol and rho_repo 0 cells are the slowest (large effective counts make the CP bisection costly).

## Reconciling the two ranges in the design doc
The doc's table (about 70 to 235 CPU h) and the review's lean range (about 35 to 150): the pilot rules out the low ends. The 1.9 s per replicate that gave 70 and 35 is a mixed average over mostly single-metric replicates; a six-test replicate costs 2 to 14 s, mean about 5 s, and a single-metric replicate about 1.2 s.

| job (v4 grid of the design doc) | replicates | pilot-based CPU h |
|---|---|---|
| V1c: 24 cells x 2,000 (k 5 and 1 taken equal) + 2 rho_symbol 1.0 cells + 8 concentration frames x 1,000 | 60,000 six-test | about 91 |
| V1s: rho_repo 0.01 and 0.05, 16 cells x 500 | 8,000 six-test | about 8 |
| V2c | about 80,000 single-metric | about 27 |
| V3(b)c: 12 cells x 500 | 6,000 six-test | about 8 (assumes about 5 s) |
| V8 incl. (f) | 5,000 | about 4 (assumes about 3 s, not measured) |
| small checks | - | < 2 |
| **Total** | about 160,000 | **about 140 (central)** |

Weighting used in this reconciliation: V1s is priced at the mean of the rho_repo > 0 cells (about 3.7 s per replicate) and V1c at about 5.5 s per replicate (its cell mix, including the slow rho_repo 0 cells), against the 5.05 s overall mean of the 18 cells, a difference within the noise of 2 replicates per cell.

Lean variant (drop f = 0.9 cells first, criteria recomputed): about 90 to 100 CPU h. So the honest planning range is **about 90 (lean) to about 140 (full), upper risk about 200** if the unmeasured k = 1 and V8 costs are higher, which sits inside the doc's 70 to 235 and at the top of the review's 35 to 150; 35 and 70 are not supported. At 4 processes, 140 CPU h is about 35 wall hours, about 35 sixty-minute lane windows. Caveats: 2 replicates per cell (noise of tens of percent), k = 1 and V3(b)/V8 timings extrapolated, and the v4 rule module does not exist yet, so the real cost must be re-measured on it before registration (this pilot's script is reusable for that).

## Lane use
Proposal entry for `tools/campaign/workloads.json` (not applied here; owner or a follow-up PR): `docs/engineering/proposals/gateb-v4-timing-pilot.workload.json`. Run only through `tools/campaign/lane.py` after ADMIT.
