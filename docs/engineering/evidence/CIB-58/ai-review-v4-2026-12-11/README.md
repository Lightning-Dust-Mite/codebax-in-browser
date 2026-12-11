# AI-assisted adversarial review and executable validation of the Gate B v4 amendment (CIB-58), 2026-12-11

**HUMAN-UNVERIFIED. An independent human statistician has NOT been engaged. The Codex cross-family run is NOT_RUN (needs an unsandboxed terminal). This document makes NO Gate B accuracy claim about any analyzer.** It is an AI-assisted review for INTERNAL acceptance under the founder decision 2026-12-08b `statistical_review` (independently reviewed AI-assisted verification with executable validation, disclosed HUMAN-UNVERIFIED). Formal labelling stays disabled until a revised protocol passes review. No pre-registered threshold, protocol text, amendment text or scorer code was edited by this review; defects are listed as findings only. Python/other-engine extension and the partial-bucket 8-repository floor stay NOT_VERIFIED founder decisions.

- Reviewed revision (head sha for every command below): `54132a43f270d93ba09f6614b810d9781ba9a43e` (origin/mvp-1.1), clean worktree. Python 3.15.2, Darwin 24.6.0 x86_64, stdlib only.
- Subject: PR #390 (merged) `docs/engineering/GATE-B-V4-AMENDMENT-DESIGN.md` + `tools/scorer/gateb_v4_feasibility.py`; PROTOCOL A11 (`docs/corpus/PROTOCOL.md` line 70-79) and the frozen rule `tools/scorer/corpus_stats.py`; v3 protocol `GATE-B-SAMPLING-PROTOCOL-V3.md`; v3 evidence (#383) and v4 timing pilot (#393).
- Independence caveat: this reviewer is an AI agent of the same model family as the amendment's author sessions; "independent" means a fresh context given the code and tests, not a different model family or a human.
- **Scope fact that bounds everything below: the v4 rule module does not exist.** The amendment is a DRAFT design study; only `gateb_v4_feasibility.py` (a CP-only proxy) and `gateb_v4_timing_pilot.py` exist. So V1c/V2c/V3(b)c/V10 and every "v4 PASS" are NOT_RUN by construction. What can be executed is: the frozen v3/A11 machinery the amendment builds on, the existing validation library, and independent probes of the amendment's numerical claims.

## Verdict (AI-assisted, human-unverified)
1. The frozen A11 arithmetic and the existing validation library behave as documented; every executable check run passed (tables below). No defect that changes a FWER or pass verdict of the frozen rule was found.
2. The amendment's numerical claims that were re-derived (critical values, R_eff caps, zero-error effective n, power n_eff, the 21% / 39% / 7% shares) reproduce.
3. **The amendment's weakest point is the repository-concentration flag (F1).** An independent probe shows the CP component of M1 (an upper bound on the full M1 pass rate) passes up to 0.038 (95 of 2,500; lower99 0.030) at a single-test nominal 0.00833 when one small repository carries all the errors with the frame pooled rate exactly at target. The design makes the concentration check a non-gating FLAG. Recommendation: make it gating, or require the full-rule probe before the founder accepts M1 (F1).
4. v4 as written is not ready to freeze: open findings F1-F6 below. This is not a statistician's sign-off.

## Per-check results
Status vocabulary: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. All commands run from `tools/scorer` unless stated, with `PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=.`, at head `54132a43`.

| # | check | command | exit | status | notes |
|---|---|---|---|---|---|
| 1 | A11 scorer unit tests (CP, deff, bootstrap, Holm, evaluate, labels) | `python3 -m unittest test_corpus_stats` | 0 | PASS | 34 tests, 17 s |
| 2 | Legacy stats module (cross-check of CP) | `python3 -m unittest test_stats` | 0 | PASS | 25 tests |
| 3 | Full CI scorer module list (as in `.github/workflows/ci.yml` line 54) | `python3 -m unittest test_score test_stats ... test_corpus_stats test_sdk_fixture test_report` (24 modules) | 0 | PASS | 456 tests, 3 skipped, 44 s; skips are pre-existing, not investigated |
| 4 | Sizing / critical values / effective-n arithmetic | `python3 -m unittest test_power_analysis` | 0 | PASS | 41 tests |
| 5 | Weighted estimator (V4 library) | `python3 -m unittest test_corpus_weighted` | 0 | PASS | 10 tests |
| 6 | Synthetic population generator | `python3 -m unittest test_sim_population` | 0 | PASS | 15 tests |
| 7 | Fast engine bit-identical to reference | `python3 -m unittest test_sim_fast` | 0 | PASS | 15 tests, 37 s |
| 8 | Chunked resumable driver | `python3 -m unittest test_sim_run` | 0 | PASS | 24 tests, 26 s |
| 9 | Draw independence / v3 draw | `python3 -m unittest test_corpus_independence test_corpus_v3_draw test_report` | 0 | PASS | 8 + 12 + 14 tests |
| 10 | Validation library: type-I runner, coverage, power, n_eff sensitivity (V3(a)), weights (V4), Holm (V6), label-error (V5), enumeration (V7), negative controls (V8), pilot helper | `python3 -m unittest -v test_sim_validate` (heavy; `memory-admission.py check --weight heavy` printed ADMIT, `lane.py status` showed "lock free; running nothing" first) | 0 | PASS | 40 tests, 167.6 s. These are unit-level proofs that the runners work and the criteria separate calibrated from anti-conservative rules, NOT full-R validation results |
| 11 | V4 sampling-weights check (direct call) | `python3 -c "import sim_validate as sv; print(dict(sv.run_sampling_weights_checks()))"` | 0 | PASS | `passed: True`; mean inclusion 0.013429 vs pi* 0.013426; equal-weight point/deff/Kish differences 0.0; bias over sd -0.0175; 400 replications |
| 12 | V6 exact Holm FWER (direct call) | `sv.holm_exact_fwer(n)` for n = 1767, 2000, 4000 | 0 | PASS | 0.0409, 0.0240, 0.0361, all below 0.05 (exact, independent nulls, 5 of 6 true; not a dependence test, Holm validity under dependence is theory not checked here) |
| 13 | Independent probe P1: `holm_adjust` vs `holm_step_alphas` equivalence (p <= step alpha iff adjusted p <= 0.05), 20,000 random families incl. ties, m in {1,2,3,6} | probe script, Appendix A | 0 | PASS | 0 mismatches |
| 14 | Probe P2: `cp_lower` against exact rational tail sum, n in {5,20,60}, all k, alpha in {0.05, 0.0083333, 0.01} | Appendix A | 0 | PASS | max abs tail error 4.5e-14 |
| 15 | Probe P3: critical values and zero-error n_eff | Appendix A | 0 | PASS | zero-error effective n 477 (Bonferroni 0.05/6) and 299 (single test) as the protocol states; `critical_count(2000, 0.05, 0.01/16)` = 134 as pinned for v3 |
| 16 | Probe P4: bound monotone non-increasing in deff (effective-count rounding never optimistic) | Appendix A | 0 | PASS | 0 violations over 3 n x 4 error counts x 6 deff |
| 17 | Amendment numbers re-derived: R_eff = 12.009, largest repository 17.9%, cap R_eff/rho = 6005 / 2402 / 1201 / 600 / 240 for rho_repo 0.002 / 0.005 / 0.01 / 0.02 / 0.05; `n_for_power(0.99, 0.05/6, 0.01/3, 0.85)` = 1767; within-symbol correlation 0.3 + 0.05 x 0.7 = 0.335 | inline python, Appendix A | 0 | PASS | all match the design doc section 1 and 4 |
| 18 | Amendment section 7 feasibility probe (21% below half target; M1 vs v3 proxy) | `python3 gateb_v4_feasibility.py --reps 120` (default seed 20261210) | not run in this review | NOT_RUN | the amendment's own figures were not re-executed; instead the independent shares were reproduced via checks 17 and F1 probes. Re-running costs about 17 CPU s and is recommended to the successor |
| 19 | Type-I / CI-coverage at full R (V1, V2 pre-registered counts) on the v4 rule | none exists | n/a | NOT_RUN | v4 module does not exist; v3 result stands: V1 FAIL (8 of 16 cells), V3(b) FAIL (36 of 60), V2 PASS, V8(a)-(d) PASS (#383). Not re-run (about 63 CPU h) and not needed to review the amendment |
| 20 | V1c (conditional type-I), V2c, V3(a)c, V3(b)c, V10 (v3 bit-identity with repository terms on), V8(f) | none | n/a | NOT_RUN | no module, no run |
| 21 | Concentration probe (F1): CP-only proxy of M1 on fixed frames, one repository carrying all errors, pooled rate = target | Appendix B, 2,500 replicates per frame, seed 20261211 (a pilot-excluded seed) | 0 | FAIL | proxy significantly above nominal on 4 of 9 frames (median, rank 14, 16, 18; rank 12 above nominal but not significant); see F1. Proxy only; the full rule (symbol bootstrap) was NOT run, so this is evidence of risk, not of a failed V1c |
| 22 | Linter / type checker (`ruff`, `pyright`) | not installed on this host | n/a | NOT_RUN | docs-only change; CI covers it |
| 23 | Codex cross-family review | `qa-handoff.py` | n/a | NOT_RUN | requires an unsandboxed terminal |
| 24 | Human statistician review | none | n/a | NOT_VERIFIED | not engaged |
| 25 | Python / other-engine extension; partial-bucket 8-repository floor; 1/3 vs 1/4 design alternative; claim scope M1 vs M2 | n/a | n/a | DEFERRED | founder decisions, untouched; no threshold lowered or changed |

## Findings (defects and risks; nothing was edited)
Severity is this reviewer's AI-assisted judgement.

**F1 (HIGH, design, executable evidence). The M1 concentration check is non-gating, yet an independent probe shows the rule it would validate is anti-conservative for concentrated errors.** Source: `GATE-B-V4-AMENDMENT-DESIGN.md` line 69 (V1c row: "The concentration check is a FLAG ... not a fail criterion"). Probe (Appendix B): the synthetic 20-repository frame (`sim_population.synthetic_repo_sizes(20)`, S = 4,500, N = 170,214, rho_symbol 0.3, f = 0.5), repository effects FIXED (not drawn) with one repository carrying all errors at the rate that puts the frame pooled rate exactly at the 1% target, M1 CP-component pass rate versus the single-test Bonferroni nominal 0.00833 (2,500 replicates each):

| repository | share of frame | its error rate | passes | rate | lower99 | upper99 | exact p(count at least this, nominal 0.00833) |
|---|---|---|---|---|---|---|---|
| rank 0 (largest) | 0.176 | 0.057 | 2 | 0.0008 | 0.0001 | 0.0034 | 1.0 |
| rank 1 | 0.116 | 0.086 | 4 | 0.0016 | 0.0003 | 0.0046 | 1.0 |
| ranks 0+1 | 0.293 | 0.034 | 6 | 0.0024 | 0.0007 | 0.0058 | 1.0 |
| ranks 8+9 | 0.085 | 0.117 | 8 | 0.0032 | 0.0012 | 0.0069 | 1.0 |
| rank 10 (median) | 0.036 | 0.279 | 35 | 0.0140 | 0.0091 | 0.0205 | 0.0027 |
| rank 12 | 0.028 | 0.359 | 26 | 0.0104 | 0.0063 | 0.0162 | 0.152 |
| rank 14 | 0.024 | 0.418 | 37 | 0.0148 | 0.0098 | 0.0214 | 0.0008 |
| rank 16 | 0.018 | 0.559 | 47 | 0.0188 | 0.0130 | 0.0261 | < 1e-4 |
| rank 18 | 0.012 | 0.811 | 95 | 0.0380 | 0.0296 | 0.0479 | < 1e-4 |

(rank 19, the smallest, would need an error rate above 1 and was skipped.) The v3 CP proxy (with the repository terms) passed 0 of 2,500 on all nine frames, i.e. the repository terms are what protects against this scenario and M1 removes them. The proxy omits the symbol bootstrap, so its pass rate is an upper bound for the full M1 rule; the full rule was not run. These are single-test rates at the Bonferroni alpha, not the Holm family rate. Reading: the smaller the offending repository, the worse the proxy, up to 4.6 times nominal (lower99 3.6 times); this agrees with, and extends, the amendment's own reviewer probe (0.020 from 8 frames). Because M1 deletes the repository terms and treats repositories as fixed strata, a small bad repository is exactly the case the leave-one-out disclosure was meant to cover, and a disclosure does not restore type-I control for the pooled claim. Recommendation: (a) make V1c's concentration cells gating with a pre-pinned critical value, or (b) require the full-rule concentration probe (symbol bootstrap included) and report it to the founder before M1 is chosen; (c) include small-repository concentration (share 1% to 4%), not only "one or two repositories carry the excess" as large ones, since the large-repository cases pass.

**F2 (MEDIUM, protocol/code, `corpus_stats.py` line 451-476, A11 item 4).** `evaluate` does not enforce the family of six. Passing a single language silently makes the family 3 tests (probe P5: zero-error Holm step alphas 0.0167 / 0.025 / 0.05 instead of 0.00833 / ... / 0.05), contradicting A11 item 4 ("The family stays at 6"). Only a caller convention protects it; no production caller of `evaluate` exists yet (only tests and simulators), so there is no live exposure. Recommendation: require both languages (or an explicit `family_size` argument that errors if the family would shrink) in the v4 module, with a regression test.

**F3 (MEDIUM, scope, A11 item 7 / v3 V5).** Label-error sensitivity is weak: `sim_validate.apply_label_noise` (line 707-720) flips only the precision channels; for recall it moves `ref_tp` (via `flip_tp`/`flip_fp`) but leaves `ref_fn` unchanged, which is not a coherent noise model for recall (a mislabelled true reference moves between tp and fn, not tp and fp). So the V5 recall sensitivity is not a valid label-noise result. V5 was NOT_RUN in #383 and remains a library function. Recommendation: define recall label noise as tp-to-fn / fn-to-tp before V5 is run, and keep the claim "agreement with labels, never true precision".

**F4 (MEDIUM, estimand, amendment lines 22-26 and 133).** The "conditional truth" fixes repository rates but still draws the symbol-level effect (rho_symbol) per sampled symbol, so the realised frame pooled rate is not exactly the target in a finite frame; the doc itself asks a reviewer to confirm this reading (open item line 133). Reviewer reading: acceptable for a hierarchical model where the frame itself is a draw, but then "conditional on the named repositories" is conditional on repository effects only, and the frame's symbol-level realisation is part of the sampling randomness; this is a weaker claim than "the pooled rate of these 20 repositories' symbols" and the verdict line should say so. Not a defect in code; a wording and claim-scope finding for the founder packet.

**F5 (LOW, doc consistency, amendment lines 85-99).** Section 5 states two incompatible measured figures: "six-test replicate mean 5.05 s over 18 cells ... single-metric 1.23 s" (line 85, matches the pilot's `pilot.json` and README) and "The pilot measured 7.7 to 8.3 s per full six-test replicate (about 8 s)" with V2c "2.7 s pilot" (line 87 and table). The pilot README states 5.05 s and 1.23 s; the "7.7 to 8.3 s" and "2.7 s" figures are not in the pilot artifacts and appear to come from an earlier unrecorded measurement. The doc keeps a superseded table beside the corrected line, so the budget range (about 70 to 235 versus about 90 to 140 CPU h) is stated three ways. Also the pilot README says dropping the repository bootstrap saves little (about 5%), while the design says it "may cut this by an unknown amount". Recommendation: delete the superseded table and quote the pilot only. No effect on any statistical claim.

**F6 (LOW, grid arithmetic, amendment line 69).** The V1c grid is described as "24 cells" (2 rho_symbol x 3 rho_repo x 2 f = 12, doubled by k in {5, 1}) plus "added cells rho_symbol 1.0 x rho_repo {0, 0.05} x f 0.2, so 26 gating cells". That is 2 added cells only if k is not crossed for them (the pilot README also says 2). The critical value depends on the cell count: `critical_count(2000, 0.05, 0.01/26)` = 135 (v3 with 16 cells: 134); for R = 1,000 it is 76 and for R = 500 it is 44. State whether k crosses the added cells (4 cells would change level to 0.01/28) before the values are pinned.

**Observations that are NOT defects** (examined, no counterexample found): the nominal-only p-value in `_pvalue` (line 418-426) versus the bound taken as the minimum over nominal and stress ICC (line 481-486): in principle A11 item 4's "bound at the Holm-step alpha is >= target exactly when Holm rejects" can fail when only the stress bound binds (the verdict is then NOT_VERIFIED while Holm counts a rejection, which is the conservative direction for the pass set). A search over 15 constructed cases found no case where the stress bound bound; the equivalence statement should be qualified in the v4 text. Probe P1 shows `holm_adjust` and `holm_step_alphas` agree.

**CI gap (owner action, protected path):** `.github/workflows/ci.yml` line 54 does not list `test_power_analysis`, `test_sim_population`, `test_sim_fast`, `test_sim_run`, `test_sim_validate`, `test_corpus_weighted`, `test_corpus_v3_draw` (the amendment notes this for the feasibility script only). These modules are green here but are not regression-protected on every PR. Proposal only; this review did not edit the workflow.

## Disclosure
AI-assisted, HUMAN-UNVERIFIED, synthetic only. No label, draw, agreement file, analyzer output or heldout tree was read. No Gate B accuracy claim. Same-family AI reviewer; Codex cross-family NOT_RUN; independent human statistician not engaged. A passing check here shows the machinery matches its documentation; it does not validate the v4 rule, which does not exist yet.

## Appendix A: independent probes (verbatim summary of the script run from the repository root with `python3 -I`)
Run at head `54132a43`; stdout dictionary reported P1 mismatches 0, P2 max tail error 4.48e-14, P3 zero-error n_eff 477 / 299 and critical 134, P4 violations 0, P5 family alphas as in F2, P5/P6 verdicts PASS for 2,500 and 900 symbols at zero errors. The probes use only `corpus_stats` and `power_analysis` public functions:

```python
# P1: for random p-vectors incl. ties, (p_i <= holm_step_alphas[i]) == (holm_adjust[i] <= 0.05)
# P2: cp_lower(k, n, a) -> exact Fraction tail sum_{i>=k} C(n,i) L^i (1-L)^(n-i); compare to a
# P3: first n with cp_lower(n, n, 0.05/6) >= 0.99 -> 477; with 0.05 -> 299; pa.critical_count(2000, 0.05, 0.01/16) -> 134
# P4: for n in (200,1000,5000), s in (n, n-1, n-3, n-10), deff increasing: cp_lower on effective_counts non-increasing
# P5: evaluate({lang: outcomes}) with 2 languages vs 1 language; compare alpha_used sets
```

## Appendix B: concentration probe (F1), reproducible
Place next to `tools/scorer`, run from the repository root as `PYTHONDONTWRITEBYTECODE=1 python3 -I conc.py 2500` (about 6 CPU minutes, single process, light; not a heavy-lane job). It reuses `gateb_v4_feasibility.run_cell` with its repository-rate generator replaced by fixed rates; the frame-share ordering is by answered sites.

```python
import sys, json
sys.path.insert(0, "tools/scorer")
import gateb_v4_feasibility as g, corpus_stats as cs, sim_population as sp
REPS = int(sys.argv[1])
spec = sp.PopulationSpec("TypeScript", tuple(sp.synthetic_repo_sizes(g.N_REPOS)), g.N_FRAME, "dev_mixture", 0.5, 1.0,
                         {m: 0.0 for m in cs.METRICS}, 0.0, 0.0, 1)
pop = sp.build_population(spec)
fm = [0] * g.N_REPOS
for r, m in zip(pop.repo_of, pop.answered): fm[r] += m
w = [m / sum(fm) for m in fm]
order = sorted(range(g.N_REPOS), key=lambda i: -w[i])
orig = g._repo_rates
for label, idxs in (("largest", [order[0]]), ("2nd", [order[1]]), ("median", [order[10]]), ("top2", order[:2]),
                    ("mid2", order[8:10]), ("rank12", [order[12]]), ("rank14", [order[14]]), ("rank16", [order[16]]),
                    ("rank18", [order[18]])):
    share = sum(w[i] for i in idxs); rate = g.TARGET_ERR / share
    if rate > 1: continue
    def fixed(rng, mean, rho_repo, mode, fw, idxs=idxs, rate=rate):
        r = [0.0] * g.N_REPOS
        for i in idxs: r[i] = rate
        return r
    g._repo_rates = fixed
    res = g.run_cell(g.Cell("cond", "null", 0.3, 0.05, 0.5), REPS, 20261211)
    k = round(res["cond_cp"] * REPS)   # M1 CP-component pass count
    print(label, round(share, 3), round(rate, 3), k, REPS, round(cs.cp_lower(k, REPS, 0.01), 4) if k else 0,
          round(cs.cp_upper(k, REPS, 0.01), 4))
    g._repo_rates = orig
```
