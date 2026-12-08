# Gate B v3 validation: run plan for the FULL V1 to V3, V7 and V8 runs (CIB-58)

Status: **PLAN ONLY. The full runs have NOT been started.** Only a SMOKE run (pipeline proof, `corpus/v3/SIM-SMOKE-SUMMARY.json`, labelled SMOKE, NOT a V1 result) and a timing PILOT have been executed. Everything is synthetic; no label, draw, agreement file, analyzer output or heldout tree is read. Criteria are fixed in `GATE-B-SAMPLING-PROTOCOL-V3.md` section 9.2 and pinned in `power_analysis.validation_critical_values` (V1: 134 of 2,000; V2: 249, 136, 116) and are not changed by this plan. Human-unverified disclosure stands: no human statistician has reviewed anything; no effective-n approximation is an exact clustered interval.

## Measured timing (PILOT, frozen B = 4,000, planned S = 4,500 TypeScript and 4,000 Python, one process, CPU seconds)
| job | measured per replicate | note |
|---|---|---|
| V1 full six-test replicate | 7.7 s (f = 0.2, rho_repo 0) and 8.3 s (f = 0.9, rho_repo 0.05) | about 55% Clopper-Pearson bisection in the frozen `cp_lower`, about 45% grouped bootstrap |
| V2 single-metric replicate (3 alphas) | 2.7 s | one bootstrap pair, three bounds |

## SMOKE (pipeline proof, revision 1c17008a, B = 400, R far below the pre-registered counts; `corpus/v3/SIM-SMOKE-SUMMARY.json`)
Every runner executed end to end in 738 CPU seconds: V1 (2 cells x 30 replicates: FWER counts 0 and 3, critical 7 at R = 30), V2 (120 replicates: 2, 1, 0 miscoverages), V3(b), V3(a), V4 (all four checks pass), V5, V6(b) (exact Holm FWER 0.041, 0.024, 0.036 at n_eff 1,767, 2,000, 4,000), V7 (k = 0 to 10 pass on the dev-mixture spread layout, checks monotone), V8 (0 violations in 8 runs of each control). The `failed` flags in the file are computed at the tiny smoke R and are NOT criterion verdicts (for example the V3(b) power flags are unresolvable at R = 12). One smoke observation, NOT a result and a WARNING SIGN for consequence C2: in the V3(a) smoke cell (rho_symbol 0.3, rho_repo 0.05, f 0.5, 100 replicates) the rule's stress deff reached the simulated deff in only 9 to 42 of 100 replicates across the six tests (TypeScript definition precision 19 of 100). The rule's mean stress deff was about 48 to 72 against a simulated design effect of about 68 to 112 (definition precision: 51.5 and 56.2 against 77.6 and 112.4). If the full V3(a) and V1/V2 repository cells look like this, the pre-declared repository term (C2) will be triggered and S recomputed. The V4 block in the smoke file was computed with the earlier check (bias over the standard error of the mean, threshold 4); it is superseded by the section 9.2 reading (bias over the SD of the estimator, 0.1), recomputed below the smoke summary as `V4_recomputed` (bias/SD about -0.018, passes).

## Projection (honest, larger than the 100 CPU hours estimated in section 9.5)
| check | replicates | est. CPU hours |
|---|---|---|
| V1 (16 cells x 2,000) | 32,000 | about 71 |
| V2 (8 data cells x 10,000, alpha 0.05 and 0.025 use the first 4,000) | 80,000 | about 60 |
| V3(b) (12 cells x 500) | 6,000 | about 13 |
| V8 (4 controls x 1,000) | 4,000 | about 9 |
| V3(a), V4 to V7 | small | under 1 |
| **Total** | | **about 154, say 150 CPU hours** (the protocol's earlier 100 is superseded by this plan) |

The grid was NOT shrunk. If the owner judges 150 CPU hours too large the options are, in this order: (1) a bit-identical caching of the log-gamma constants inside the frozen binomial CDF (same arithmetic order, must be proved bit-identical by test; estimated 20 to 30% saving); (2) numpy (new dependency, owner approval); (3) the pre-declared reduction rule of section 9.5 (drop f = 0.9 cells first, never a rho cell) with the criteria recomputed. One heavy lane only, so wall time is several days.

## How to run (resumable; nothing here is started by this task)
1. `python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy` must print ADMIT (the driver's `--admission` flag retries every 60 s for up to 10 minutes and refuses to start otherwise).
2. `cd tools/scorer && PYTHONPATH=. python3 sim_run.py run --admission --max-minutes 240` repeats safely: the state file (default `~/.cache/codebax-gateb-v3-sim/state.json`, outside git, atomic writes) records finished chunks; a resume with a different seed, resample count or chunk size is refused. The six reported-only V1 cells (rho_symbol 0, 0.5, 1.0 x f 0.2, 0.9) are NOT in the default job table because they are judged by no criterion and cost about 7 CPU hours more; `--informative` adds them at 500 replicates each. State files are pinned to the git revision; `--allow-revision-change` is needed to resume across commits. Chunk sizes: V1 25, V2 250, V3b 25, V8 25 replicates (about 3 to 4 minutes of CPU each). Every seed derives from (base seed 20261208, cell, replicate), so a chunked, resumed or single run gives identical counts (tested).
3. Results go to `corpus/v3/sim-results/results.json` (gitignored). `sim_run.py status` shows progress; partial jobs are labelled `PARTIAL-FULL`.
4. Small checks V3(a), V4, V5, V6, V7 run once through the library functions (`run_neff_sensitivity`, `run_sampling_weights_checks`, `run_label_error`, `holm_exact_fwer`, `run_enumeration`); a driver subcommand for them is a follow-up.
5. On completion a committed summary is written with the criterion verdict of every cell, the exact critical values, and the consequence (C1 to C5) that the pre-declared table assigns to each failure. Criteria and consequences are never edited after a result is seen.

## Assumptions a reviewer must see (all synthetic, none measured)
- Repository sizes are synthetic lognormal-quantile sizes (20 repositories per language), not the heldout per-repository counts; the frame sizes 170,214 and 297,936 are the published aggregates used only to express pi*.
- m per symbol is Binomial(candidates, f x 0.9); the three error channels (definition, reference false positive, recall miss) are independent; repository effects are redrawn each replicate (a superpopulation reading, stricter than the conditional claim).
- V2 uses rho_repo = 0 (the pre-registered grid has no repository term); V1 and V3(b) carry the repository grid.
- V1 with k = 1 places the boundary on `TypeScript:definition_precision`; with TypeScript recall unassessable that test is judged at Holm alpha 0.025 at best, so the V1 FWER criterion against 0.05 is lenient for k = 1 and the marginal counts are reported as diagnostics.
- The grouped bootstrap changes the random stream and decouples the replicates across metrics (the reference couples them through a shared seed); distributional equivalence is tested (exact tiny case, two-sample KS at B = 20,000).

## C5 gap closed
A rho_repo = 0 power failure at S_max is `POWER_SHORTFALL_AT_SMAX` (validity is not reopened, no automatic freeze, founder decision O-G); see the protocol section 9.2.

## Owner actions
- O-F: add `test_power_analysis test_sim_population test_sim_validate test_corpus_v3_draw test_corpus_weighted test_sim_run` to the explicit unittest list in `.github/workflows/ci.yml` (protected path, not edited here). `test_sim_validate` takes about 4 minutes; the owner may prefer to keep it in the discovery command only.
- Admit the full run (about 150 CPU hours, one heavy lane).
