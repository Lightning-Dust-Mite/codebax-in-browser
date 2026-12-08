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

## Optimization (2026-12-08; CIB-58, `sim_fast`, `sim_run --procs`)

Nothing below changes a criterion, a critical value (134, 249, 136, 116), the protocol text, a seed, a random stream or a count. Every optimization is bit-identical to the merged #329 code; the frozen `corpus_stats.py` and `stats.py` are not edited. The in-flight campaign (state `~/.cache/codebax-gateb-v3-sim/state.json`, revision 9934acf1) was neither stopped nor touched; only read-only copies of its state were used.

### Measured profile (cProfile, stdlib, one process, B = 4,000, planned S; shares of the replicate time)
| job (2 replicates) | path | Clopper-Pearson `cp_lower` (bisection on `binom_cdf`, lgamma) | grouped bootstrap | simulate (draw + realise) | Holm | p-values |
|---|---|---|---|---|---|---|
| V1 k5 rs0.1 rr0 f0.2 | reference | 61.2% | 36.9% | 1.4% | < 0.01% | 0.2% |
| V1 k5 rs0.3 rr0 f0.9 | reference | 39.4% | 59.2% | 1.1% | < 0.01% | 0.1% |
| V2 rs0.1 f0.9 err0.01 | reference | 53.2% | 44.6% | 2.1% | < 0.01% | < 0.1% |
| V1 k5 rs0.1 rr0 f0.2 | fast | 6.5% | 88.5% | 3.6% | < 0.01% | 0.5% |
| V1 k5 rs0.3 rr0 f0.9 | fast | 2.2% | 95.1% | 2.2% | < 0.01% | 0.1% |

Population generation (`build_population`) is about 2.5 s once per (language, f) per process (cached), not per replicate. On the reference path one V1 replicate makes 24 `cp_lower` calls of 100 bisection steps, each summing about n log-gamma triples; after the fast path the cost is the bootstrap's sequential binomial draws (Python-level `random()`, `log2`, `floor` per drawn cluster), which consume the random stream and cannot be reduced without changing it.

### What was changed (all bit-identical, `tools/scorer/sim_fast.py`, installed by `sim_validate.use_fast()` from the simulator side)
1. `binom_cdf`: the p-independent part `(lgamma(n + 1) - lgamma(i + 1)) - lgamma(n - i + 1)` of the frozen term is cached per n (same operations, same order, same double); `exp(t - top)` is skipped only where it is exactly 0.0 (t < top - 800), and adding 0.0 leaves the float sum unchanged.
2. `cp_lower`: the frozen bisection stops early only at a fixed point of (lo, hi) (every later iteration would repeat it); results are memoised on (successes, n, alpha) (pure function: nominal and stress deff with equal effective counts, Holm step alpha equal to the Bonferroni alpha).
3. Grouped bootstrap: `binomialvariate` is inlined for its n = 1 and geometric (n p < 10) branches with log2(1 - p) computed once per cluster type; the BTRS branch is delegated to `binomialvariate` (it draws nothing before choosing that branch). A self-check against this interpreter's `binomialvariate` (values and generator state) runs on first use; on any disagreement the code falls back to `binomialvariate` and `run` prints `bootstrap fast-cp, bootstrap fallback ...` instead of `fast-inline`.
4. Deterministic multiprocessing: `sim_run.py run --procs N` (1 to 6, default 1) runs chunks of up to N jobs at once in a spawn process pool, ONE chunk in flight per job, so `done` stays a contiguous prefix and the state schema is the #329 one (the old driver can still read it). Only the parent writes the state, atomically, after each finished chunk; a worker crash or a chunk error saves every finished chunk, stops starting new ones and exits 4 (rerun to resume). `--procs` above 1 always asks memory admission before spawning and spawns nothing if refused. CPU per engine (`cpu_by_engine`, work done before it existed is recorded as `reference`) and each run (revision, engine, bootstrap path, procs, wall and CPU seconds) are recorded OUTSIDE the configuration, so `--allow-revision-change` still applies. `status` is read-only, never refuses a revision difference (it reports it), and prints per-job completion, s/rep per engine, the measured speedup per check, the runs with replicates per wall hour, and the remaining CPU hours.

Not adopted: (d) a closed-form or continued-fraction CP bound (not bit-identical; after 1 and 2 the CP share is 2 to 7%, so the gain cannot justify a decision-identity proof); numpy (owner approval needed and NOT evaluated in a venv: it cannot reproduce the `random.Random` bootstrap stream, so it could only replace the CP part, now at most about 7% of the time). Reusing bootstrap draws across the six tests is impossible without changing the stream (each test resamples different units); V2 already shares one bootstrap pair across its three alphas.

### Equivalence evidence
- Unit tests (`test_sim_fast`, 14 tests): `binom_cdf` and `cp_lower` bit for bit (`float.hex`) on random inputs, every guard, and near-boundary inputs (few failures in n = 150 to 1,767 at the six Holm alphas), plus decision identity at 0.99 and 0.95 on a grid that straddles both; inlined draws against `binomialvariate` (values and `getstate()`); the self-check is asserted True; per-replicate fingerprints of every `evaluate` field (verdict, lower bound, p-value, alpha used, deff, effective n, claim text) and counts identical on both paths for V1 (k5, k1), V2 (bounds and counts), V3(a), V3(b) (both verdicts occur) and V8 (all four controls). `test_sim_run` (8 new tests): 1, 4 and 6 processes give the same per-job counts as the in-process REFERENCE run; a killed worker keeps every finished chunk and the job resumes to the single-run counts; admission gates spawning; `status` is read-only and reports a 4.00x speedup on a constructed state.
- Mutation probes (each reverted): skipping non-zero exp terms (`ZERO_EXP_BELOW = -30`), a wrong fixed-point test (`new_hi == hi` only), and an off-by-one in the inlined geometric loop (`y >= left`) are each caught (4, 2 and 2 failing tests). The third is masked at count level by the fallback, which is why the self-check itself is asserted.
- Real size, in-flight seeds (base 20261208, B = 4,000, planned S), reference vs fast, full `evaluate` fingerprints: V1 `k5|rs0.1|rr0|f0.2` replicates 0, 24, 337, 777, 1149 (five different chunks of the in-flight job) and `k1|rs0.3|rr0.05|f0.9` replicates 0 and 1; V2 bounds at replicates 0, 1, 4,500, 9,999 of two cells and counts of replicates 0 to 2; V3(b) two cells (replicates 0 to 2 and 100 to 101; both verdicts seen); V8 all four controls (replicates 0 and 1); V3(a) eight replications: ALL IDENTICAL. Rep 0 of every one of the 40 jobs: counts identical.
- In-flight reproduction: the 1,350 replicates the in-flight job had completed at a read-only snapshot of its state (17:52) were recomputed with the fast code (54 chunks, 5 processes, revision 3bcae679): counts identical to the snapshot. After window 1 ended its `results.json` (1,475 replications, written by 9934acf1) was copied read-only, replicates 1,350 to 1,474 were recomputed the same way, and the fast counts over 0 to 1,474 equal it (FWER count 0, every marginal 0). All those counts are zero, so this check alone is weak; the per-replicate fingerprints above carry the proof.
- Real size, 1 vs 4 vs 6 processes (driver, `--check V3b`, scratch state): the jobs that reached the same `done` in different process counts have identical counts.

### Speed (single process, CPU s per replicate, population build excluded; mean over the jobs of each check, 1 reference and 2 fast replicates per job, so noisy per job)
| check | jobs x replicates | reference s/rep (min to max) | fast s/rep (min to max) | reference CPU h | fast CPU h | speedup |
|---|---|---|---|---|---|---|
| V1 | 16 x 2,000 | 9.02 (3.64 to 16.65) | 4.07 (2.05 to 6.71) | 80.1 | 36.2 | 2.21x |
| V2 | 8 x 10,000 | 2.04 (1.41 to 3.12) | 0.78 (0.48 to 1.13) | 45.4 | 17.2 | 2.63x |
| V3(b) | 12 x 500 | 7.54 (3.42 to 12.94) | 3.39 (1.65 to 5.22) | 12.6 | 5.7 | 2.22x |
| V8 | 4 x 1,000 | 5.12 (0.57 to 8.70) | 3.07 (0.52 to 5.34) | 5.7 | 3.4 | 1.67x |
| **Total** | 122,000 | | | **143.8** | **62.5** | **2.30x** |

Parallel (driver, fast, `--check V3b`, 7-minute windows, the in-flight single-process run sharing the machine; i7-8850H, 6 physical cores, 12 threads): 1 process 1,405 replicates per wall hour; 4 processes 2,280; 6 processes 2,541 (different job mixes; weighted by each job's single-process fast cost the throughput is 1.95x the single-process rate at 4 processes and 2.27x at 6). Per-process CPU per replicate rises from 2.55 s to 5.94 s (4) and 7.47 s (6): the laptop's cores share turbo, thermals and hyper-threads, so scaling is far from linear. CPU hours recorded under `--procs` above 1 are therefore inflated; plan with replicates per wall hour.

### Reconciling 150 vs 284 CPU hours, and the revised projection
The 284 h figure is 122,000 replicates x 8.37 s, the in-flight V1 job's CPU per replicate applied to EVERY replicate, including the 80,000 V2 replicates that cost about 2 s on the reference path. Per check, the reference path measures about 144 CPU hours (table above), consistent with this plan's earlier 150. The in-flight V1 job runs at 8.4 s per replicate, near its sampled 9.7 s; V1 f = 0.9 cells cost about twice the f = 0.2 cells.

Revised: about **62 CPU hours single-process on the fast path** (2.3x). Wall clock for the whole campaign from zero: about 62 h at `--procs 1`, about 32 h at `--procs 4`, about 27 h at `--procs 6` (the measured 1.95x and 2.27x), against about 144 h on the reference path at one process. Subtract the replicates the in-flight run completes before cutover (it finished 1,350 of the 122,000 by 17:52). Tail: with one chunk in flight per job, the last hours can run fewer than N processes; the longest single job is a V2 f = 0.9 cell (10,000 x about 1.1 s, about 3 CPU hours).

### Lane sharing
One heavy lane. Run in windows: `--max-minutes M` stops starting chunks after M minutes and finishes the running ones (each chunk is a few minutes); `--procs N` sets the width. Use `--procs 1` when another heavy job needs the machine, and up to 6 only when memory admission admits and nothing else heavy runs. Every window is resumable, and the result does not depend on window lengths or N.

### Cutover of the in-flight campaign (at a chunk boundary, without losing anything)
1. Do NOT stop the running reference-driver window. Window 1 (pid 42778, 240 minutes) exited by itself at 18:28 after 59 chunks (1,475 V1 replicates done; its `results.json` says 1,475 replications, FWER count 0, PARTIAL-FULL) and wrote `results.json`; a chained 60-minute window of the same 9934acf1 code (pid 78788) started after it. Each window exits by itself at the first chunk boundary after its limit, after saving the state and writing `corpus/v3/sim-results/results.json` in its worktree. Do not chain another reference window; wait until `pgrep -f 'sim_run.py run'` shows nothing before going on.
2. Back up the state: `cp ~/.cache/codebax-gateb-v3-sim/state.json ~/.cache/codebax-gateb-v3-sim/state.before-fast.json`.
3. From a worktree at the merged revision of this change: `cd tools/scorer && PYTHONPATH=. python3 sim_run.py status` (read-only: it shows the state revision 9934acf1, the per-job completion and the reference s/rep).
4. Resume: `PYTHONPATH=. python3 sim_run.py run --admission --allow-revision-change --procs 4 --max-minutes 240 --results-dir <explicit path>`. The revision change 9934acf1 -> new is recorded in `revision_changes`; seed, B and chunk sizes are unchanged so the configuration check still guards against mixing runs. The completed chunks are reused as they are (the fast path reproduces them bit for bit). The first line printed must say `engine fast, bootstrap fast-inline`.
5. Repeat step 4 (without `--allow-revision-change` once the state carries the new revision) per window; `status` reports the speedup per check once both engines have run on it, and the remaining CPU hours.

Owner action O-F now also covers `test_sim_fast` (about 1 minute) in the explicit unittest list.
