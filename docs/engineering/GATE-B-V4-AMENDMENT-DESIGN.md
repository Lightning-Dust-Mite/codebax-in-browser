# Gate B v4 statistical amendment: design study (CIB-58) - DRAFT

Status: **DRAFT design study. AI-assisted, HUMAN-UNVERIFIED. Nothing is frozen, nothing is pre-registered yet, labelling and scoring stay disabled, Gate B stays NOT_VERIFIED.** No human statistician has reviewed, approved or signed any part of this. The cross-family (Codex) review is NOT_RUN (owner-run). The v3 protocol (`GATE-B-SAMPLING-PROTOCOL-V3.md`) and the v3 validation evidence (`evidence/CIB-58/gateb-v3-validation-2026-12-09/`, PR #383) are **not edited** and their verdict stands: **V1 FAIL (8 of 16 cells), V3(b) FAIL (36 of 60 per-test cells), V2 PASS, V8(a)-(d) PASS, the rest NOT_RUN.** This document proposes a NEW version (`gateb-sampling/v4`) to be pre-registered separately. It does not reinterpret any FAIL as PASS, lowers no threshold and changes no accuracy target (definition precision >= 99%, reference precision >= 99%, reference recall >= 95%).

Inputs read: the v3 protocol (sections 3, 4.4, 5, 7 R1-R4, 9), the #383 README and `summary.json`, `tools/scorer/{corpus_stats,sim_population,sim_validate}.py`, `HEAVY-LANE-SCHEDULING.md`, `tools/campaign/workloads.json`, and the AI statistical review memo of 2026-12-08. No label, draw, agreement file, analyzer output or heldout tree was read.

## 1. Diagnosis (numbers from #383)

**What failed.** V1 (type-I of the full rule): all 8 failing cells have rho_repo = 0.05; all 8 cells with rho_repo = 0 pass (0 to 16 of 2,000 against the critical value 134). Observed FWER 0.328 to 0.348 for k = 5 and 0.101 to 0.109 for k = 1, against nominal 0.05; the lowest failing count (202 of 2,000) has a one-sided 99% CP lower bound of 0.0859, so it is not borderline. V3(b) (power): 20 of 20 per-test cells pass at rho_repo = 0, 16 of 20 fail at 0.01 (only Python recall passes), 20 of 20 fail at 0.05 (power 0.48 to 0.76 against 0.70 / 0.85 required).

**Mechanism (consistent with the independent review of #383, which found no engine or evaluator bug).**
1. *No structural repository-variance term.* The v3 rule sees repositories only through the linearised repository deff and the repository bootstrap. With about 12 effective repositories (the synthetic 20-repository layout has Kish R_eff = 12.0; largest repository 17.9% of the frame) and few errors, neither can see a repository-level tail. The CP component uses the symbol-level deff alone.
2. *Superpopulation truth.* `sim_population.realise` redraws repository effects each replicate (Beta with ICC rho_repo, mean = target). At rho_repo = 0.05 and target error 0.01 the repository rate is Beta(0.19, 18.81): most repositories are near zero and a few carry the errors. **The realised frame pooled error rate is below half the target in about 21% of replicates** (reproduced here: 21.3% of 150, see section 7). In those replicates the analyzer is far better than the "truth" the V1 criterion calls "at the target", and the rule passes tests whose data really are good. The V1 criterion counts such a pass as a type-I error against the superpopulation mean, so part of the 0.33 FWER is a mismatch between the simulated estimand (repository-generalising) and the protocol's own claim (R4: conditional on the named repositories). **The mirror side is equally real and means the failure is NOT only an estimand mismatch:** at rho_repo 0.05 and target error 0.01, about 39% of null replicates have a realised frame pooled rate ABOVE the target and about 7% above twice the target (independent review of #390; reproduced here with the frozen repository-size layout: 0.396 and 0.071, 20,000 draws; the below-half share reproduced as 0.212, the review's 0.211). A pass in those replicates is a genuine false pass even for a conditional claim about the named repositories. The v3 verdict stands, and the heterogeneity risk must be tested directly in v4 (V1c worst-case concentration cell, section 4).
3. *Why the mismatch cannot be fully dismissed.* With R_eff = 12 the n_eff available to any repository-generalising claim is capped near R_eff / rho_repo: **6,005 / 2,402 / 1,201 / 600 / 240 at rho_repo = 0.002 / 0.005 / 0.01 / 0.02 / 0.05** (`power_analysis.effective_cap_from_repositories` gives 400 for the nominal R = 20 at 0.05; the Kish R_eff lowers it to 240). A zero-error PASS at the Bonferroni alpha needs n_eff 477 and the power target n_eff* is 1,767, so a repository-generalising 99% claim is **unreachable for rho_repo >= about 0.025 (zero-error) and >= about 0.007 (power target)** with this draw. This is arithmetic about the draw, not a rule defect.

**Qualification.** The mechanism statements are the AI-assisted reading of the evidence. The 21% figure and the type-I direction were reproduced with the frozen arithmetic (section 7); the full-rule failure itself is measured only by #383.

## 2. Candidate amended methods

All three keep the targets, Holm over the six tests, one-sided bounds, the self-weighting equal-probability draw (S, pi*, seed, frame as in v3), the A9 treatment of TypeScript recall and the disclosure language (claim wording updated per method). All are NEW pre-registered rules in a NEW module (frozen `corpus_stats.py` untouched); each needs its own validation.

### M1 (recommended): conditional-claim estimand, repositories as fixed strata

*Claim and verdict token.* The pooled site-weighted rate over the symbol frame of the named heldout repositories (exactly R4). The verdict is never a bare PASS: it is **`PASS_NAMED_REPOS_CONDITIONAL`**, and every report states in the verdict line itself: "these 20 named heldout repositories, indexer revision X; agreement with agent-adjudicated labels; human-unverified". Two non-claims appear in the verdict, not in a footnote: (a) no rate for repositories outside the corpus (no repository-level generalisation); (b) the larger scope limit, that 30.9% of classified candidate repositories (17 of 55) were not complete and are outside the claim, direction probably optimistic. v4 is frozen (rule, grids, thresholds, critical values, seed policy) before any v4 run, and the v3 FAIL stays final and cited next to the v4 result.

*Rule.* v3 minus the repository terms: delete the repository linearised deff and the repository bootstrap from the bound and the Holm p-value (repositories are fixed strata under R4, so between-repository error variation is not sampling variance for this estimand; the symbol-level sample is an equal-probability SRS of the frame, so between-repository heterogeneity is already inside the symbol-level linearised deff and bootstrap). Keep the symbol linearised deff, the structural Kish term at the nominal and stress ICC, CP on effective counts and the symbol bootstrap. The stress ICC is re-validated: the within-symbol site correlation in the v3 simulator is rho_symbol + rho_repo (1 - rho_symbol) (0.335 at 0.3 / 0.05), slightly above the stress 0.3; V1c decides whether 0.3 is adequate and the pre-declared consequence is C1 (raise it to 0.5, then 1.0).
*Reported, not gating (disclosure that replaces the lost protection):* per-repository error counts, a leave-one-repository-out table (PASS / NOT_VERIFIED when each repository is dropped, with the restated domain), and the structural cap table R_eff / rho_repo for rho_repo in {0.005, 0.01, 0.02, 0.05}, stating plainly that no repository-level generalisation is supported.
*Draw requirements.* None: same frame, S, pi* and seed; no new heldout read and no new repositories, so heldout independence and the exposure accounting are untouched. The only change is the estimand and the rule.
*Power.* Exploratory (section 7, proxy, low resolution): at rho_repo = 0.05 and the design alternative the CP-only proxy of M1 passes 0.77 of 150 replicates against 0.19 for the same proxy of the v3 rule. The v3 full rule at rho_repo = 0 passed V3(b) everywhere (lowest lower99 0.742), which is the best-case reference for M1; the full M1 rule (with the symbol bootstrap) will be lower than the proxy.
*Risks.* (i) It supports a claim about 20 named repositories only; the founder must accept that this is the claim (it is already the R4 wording). (ii) It looks like tuning the estimand after a FAIL: mitigated by recording the v3 FAIL as final, defining V1c/V2c/V3c before any v4 run, and keeping a report-only V1s on the v3 estimand that is expected to FAIL and is disclosed. (iii) Pooling hides a single bad repository: handled by the leave-one-out disclosure, and a per-repository ceiling is a possible later option, not adopted here.

### M2: structural two-level term, repository-generalising claim restricted by a declared rho_repo,max

*Claim.* "Population repository mean rate, valid if rho_repo <= rho_max" (the v3 C2/C5 route, with a number the v3 C2 grid cannot reach).
*Rule.* M1 plus a structural cap n_eff <= R_eff / rho_max (R_eff = Kish effective number of repositories by trials), applied at nominal and stress.
*Power.* Cap 1,201 at rho_max = 0.01, 600 at 0.02, 240 at 0.05 (R_eff = 12). Exploratory: 0.47 (conditional alternative) and 0.58 (superpopulation alternative) at rho_max = 0.01 versus M1 0.77 and 0.71. The n_eff* = 1,767 target needs rho_max <= 0.0068.
*Draw requirements.* Raising R_eff is the only lever: equal allocation over the 20 repositories gives R_eff = 20 (cap 2,000 at 0.01), which needs an unequal-probability design and the weighted estimator (`corpus_weighted`, section 5.4 of v3, V4); or more heldout repositories, which are not available without breaking R2 (exposed repositories never return) and the 30.9% non-complete rate.
*Validation additions.* V1/V2/V3 on the superpopulation estimand at rho_repo in {0.005, 0.01, 0.02, 0.05}.
*Verdict.* Only worth running if the founder wants a repository-generalising claim; the arithmetic says it is unsupported at rho_repo >= 0.01 and only marginal below.

### M3 (not recommended): Bayesian hierarchical model with an honest effective repository count

*Claim.* Posterior credible bound on the pooled rate, either estimand.
*Rule.* Beta-binomial hierarchy (repository, symbol, site) with a pre-declared prior on rho_repo and rho_symbol; lower credible bound at the Holm step alpha; the effective repository count emerges from the posterior.
*Why not.* (i) Prior choice for rho_repo is the unmeasured quantity and cannot be settled from data before scoring; any prior is a decision, not a validation. (ii) Validating a Bayesian rule against the simulator that generated the model is circular; it needs misspecified generators (one bad repository, heavy-tailed effects). (iii) Stdlib-only inference (no numpy; new dependencies need an owner decision) would make each replicate far costlier than the 2 to 8 s of v3, so the full validation would exceed the lane budget several times over. (iv) It re-opens the whole frozen method rather than amending it. Kept as a possible disclosed sensitivity analysis, not a gate.

### Sample allocation (cross-cutting)
No allocation change is needed for M1. Reducing skew (cap the largest repository's share) raises R_eff and helps M2 only; it breaks self-weighting and needs the weighted estimator and V4. Not recommended unless M2 is chosen.

## 3. Comparison and recommendation

| | M1 conditional strata | M2 structural cap | M3 Bayesian |
|---|---|---|---|
| Claim | named repositories (= R4) | repository-generalising, rho <= rho_max | either, prior-dependent |
| Change to draw | none | allocation or more repositories | none |
| Power at rho_repo 0.05 (exploratory proxy, alt) | 0.77 | 0.47 (rho_max 0.01) | not measured |
| Fixes V1 at rho_repo 0.05 | by estimand (V1c) | by cap, claim restricted | by prior |
| Validation cost | about 70 to 235 CPU h (pilot required) | about 90 CPU h plus a draw redesign | several hundred, undefined |
| Heldout independence | preserved | at risk if repositories added | preserved |

**Recommendation: M1 plus the M2 cap table as a reported (non-gating) sensitivity; M3 rejected. M1 versus M2 remains a founder claim-scope decision.** Reasons: it is the claim the protocol already makes (R4); it needs nothing from the draw, so the S, pi*, frame and independence work already done is preserved; it removes the part of the failure that is an estimand mismatch without hiding the part that is real (repository-generalisation is explicitly disclaimed and quantified); it is the only candidate whose cost plausibly fits the lane (to be confirmed by the pilot). The honest cost: the v4 PASS says nothing about unseen repositories, and the founder should decide whether that is the intended product claim. M2 should be pursued only if a repository-generalising claim is wanted, with the expectation that rho_repo >= 0.01 is not supportable at R = 20.

## 4. V-checks that need NEW definitions in v4 (not edits to frozen v3)

Registered as a new version with its own critical values pinned before any run (`power_analysis.validation_critical_values` extended in a NEW function; v3 values and results untouched).

| v4 id | replaces / adds | New definition | Criterion |
|---|---|---|---|
| V1c | replaces V1 for v4 | Type-I of the full M1 rule against the **conditional** truth: repository effects drawn as in v3, then rescaled so the realised frame pooled rate equals the target exactly (null) before the sample is drawn. Same 6-test Holm family, k in {5, 1}. Grid rho_symbol {0.1, 0.3} x rho_repo {0, 0.05, 0.2} x f {0.2, 0.9} = 24 cells, R = 2,000; rho_symbol 1.0 is GATING (added cells rho_symbol 1.0 x rho_repo {0, 0.05} x f 0.2, so 26 gating cells, level 0.01 / 26); rho_repo 0.5 and rho_symbol {0, 0.5} informative. **Worst-case-concentration check (fixed frames):** at least 8 distinct frames with the repository errors concentrated (one or two repositories carry the excess, pooled rate exactly at target), rho_symbol 0.3 x rho_repo 0.2, R >= 1,000 each; the reviewer's CP-only fixed-frame probe gave 0.020 (about 2.4 times nominal, from 8 frames, noisy) | per-cell exact binomial at level 0.01 / 26, critical value computed and pinned first; a cell fails iff its count reaches it. The concentration check is a FLAG (reported with its upper99, never silently dropped), not a fail criterion, because its resolution is limited; a flag goes to the founder with the C1 option |
| V1s | new, report-only (not the verdict token) | The v4 rule on the v3 (superpopulation) estimand at rho_repo 0.01 AND 0.05, R = 500 each | not a pass/fail gate; expected FAIL, reported next to the claim as the repository-generalisation non-claim. The verdict token and the non-claims live in the verdict line, not in V1s |
| V2c | replaces V2 | Coverage of the lower bound against the conditional truth, rho_repo in {0, 0.05}; alpha as v3 | exact binomial, critical values pinned for the chosen R |
| V3(a)c | replaces V3(a) (was NOT_RUN) | Rule deff versus simulated deff of the ratio estimator under conditional truth; `lower99 >= 0.95` as v3 | unchanged threshold |
| V3(b)c | replaces V3(b) | Power at the design alternative (1/3 of permitted), conditional truth, rho_repo {0, 0.05, 0.2}, R = 500 | **thresholds unchanged**: lower99 >= 0.70 (rho_symbol 0.3), >= 0.85 (0.1) |
| V4-V7 | unchanged definitions, re-run on the v4 module | V6 Holm, V7 enumeration (adds a repository-concentrated placement and a leave-one-out table check) | as v3 |
| V8 | v3 (a)-(e) + new (f) | (f) one bad repository: pooled rate 0.98 hidden among otherwise perfect repositories never passes | 100% NOT_VERIFIED |
| V10 | new | Regression: the v4 module with the repository terms switched ON reproduces v3 `evaluate` outputs bit-identically on fixed seeds; v4 rule fast engine == reference engine | exact equality |
| V9 | as v3 | unit tests and independent AI reviews | as v3 |

Consequences carry over with the repository branch removed: **C1 is a hard consequence** (if any gating V1c cell fails, the stress ICC is raised to the smallest of {0.5, 1.0} for which every gating cell passes, S is recomputed, and if 1.0 fails the rule is redesigned and v4 stays DRAFT); C1 (stress ICC), C3 (S scaling, capped at 2 S), C4 (effective-n floor), C5 only for a pure power shortfall. C2 is not used under M1 (no repository term to calibrate). A v4 failure is reported, not reinterpreted.

## 5. Numerical validation plan

*Reuse.* `sim_population` (existing functions unchanged), `sim_validate` runners and `sim_run.py` driver (resumable, seeded, bit-identical fast engine of PR #345). New code, additive only: a `calibrate_repo_rates` function (rescale to the conditional truth), a v4 decision module wrapping `corpus_stats` arithmetic with the repository terms optional, and v4 grids/critical values. Existing v3 paths must stay bit-identical (V10).

**Measured pilot (PR #393, `docs/engineering/evidence/CIB-58/gateb-v4-timing-pilot-2026-12-09/`):** six-test replicate mean 5.05 s over 18 cells (2 to 14 s), single-metric 1.23 s; full v4 validation about 140 CPU h central, range about 90 (lean) to 200; the lower figures below (about 35 and 70 CPU h) are not supported. The table below is the pre-pilot estimate, superseded by this line.

*Budget (corrected after review).* The pilot measured 7.7 to 8.3 s per full six-test replicate (about 8 s). The 1.87 s per replicate average of #383 (63.4 CPU h for 122,000 replicates, coordinator-reported) mixes in cheaper single-metric V2 replicates, so it is NOT a basis for V1c, which needs six-test replicates. At about 8 s, V1c alone (48,000 six-test replicates for the original 24 cells, 60,000 with the added gating and concentration cells) is about 107 to 133 CPU h. Dropping the repository bootstrap and caching CP may cut this by an unknown amount, so a range is stated, not a point.

| job | replicates | CPU h, low (1.9 s each) | CPU h, high (about 8 s, six-test) |
|---|---|---|---|
| V1c (26 gating cells x 2,000 + 8 concentration frames x 1,000) | 60,000 six-test | 32 | 133 |
| V1s (rho_repo 0.01 and 0.05, 8 cells each x 500) | 8,000 six-test | 4 | 18 |
| V2c | about 80,000 single-metric (2.7 s pilot) | 25 | 60 |
| V3(b)c | 6,000 six-test | 3 | 13 |
| V8 incl. (f) | 5,000 | 3 | 9 |
| V3(a)c, V4-V7, V10 | small | < 2 | < 2 |
| **Total** | about 160,000 | **about 70** | **about 235** |

The review's real range of about 35 to 150 CPU h corresponds to the lean variant (pre-declared rule "drop f = 0.9 cells first, never a rho cell", criteria recomputed) and a measured cost between the two columns. **No figure here is a commitment: a timing pilot of the v4 module (a few hundred six-test and single-metric replicates, run in the lane) is REQUIRED before the lane registration, and the registration states the pilot-based estimate.**

*Lane fit.* One heavy lane, `memory-admission.py check --weight heavy` must ADMIT before every window; the registered sim job uses `--procs 4` and 60-minute windows with a 15-minute grace (`tools/campaign/workloads.json`, `gateb-sim`). Each 60 CPU h at 4 processes is about 15 wall-hours of lane, about one 60-minute window per hour (the pilot fixes the count), interleaved fairly with other heavy jobs by `lane.py` (starvation bound 3 windows). The v4 job is registered through a `workloads.json` PR (a follow-up, not in this PR) and never run outside the lane. This design PR runs nothing heavy: the only execution is the exploratory script below (about 17 CPU seconds).

*Pre-registration order (no result may precede it).* 1. Founder picks the claim scope (M1 plus the M2 cap table as a reported sensitivity, or M2). 1b. Timing pilot in the lane. 2. Write v4 protocol text, grids, thresholds, critical values (computed with `power_analysis.critical_count` before any run) and commit. 3. Implement the additive code with tests; V10 passes. 4. Independent AI review of code and tests. 5. Register and run the lane job; no peeking-based changes. **Seed policy:** a fresh base seed declared in the freeze commit for every confirmatory run and a NEW fresh base seed for every re-run; every look at results is recorded (date, seed, revision, what was read); the exploratory probe seed 20261210 and any pilot seed are excluded from confirmatory seeds; no seed is reused to tune. 6. Evaluate, report PASS/FAIL per check with the same evidence format as #383.

## 6. Review plan

1. **Independent AI review (pre-run):** a fresh reviewer receives the v4 code and tests, not this document's conclusions; findings go to `docs/engineering/evidence/CIB-58/review-ledger.md`. A second pass after results, reproducing at least two failing or borderline cells with the reference (non-fast) engine.
2. **Executable checks:** V10 bit-identity (v3 reproduction, fast == reference); an exact enumeration of the conditional type-I on a toy frame (3 repositories, a handful of symbols) compared with the simulator; property tests (repository relabelling invariance, monotonicity in errors, repository terms ON reproduces v3); negative control (f).
3. **Cross-family Codex review: NOT_RUN, owner-run** via the traceable `qa-handoff.py` dispatch; recorded when done, never claimed before.
4. **Human statistician: absent.** The disclosure language stays: AI-assisted, human-unverified; "not reviewed or approved by a human statistician"; "approximate, never exact".
5. Freeze conditions as v3 section 9.3, with V1c / V2c / V3(b)c replacing V1 / V2 / V3(b).

## 7. Exploratory feasibility probe (NOT validation)

`tools/scorer/gateb_v4_feasibility.py` (stdlib, about 17 CPU seconds at 150 replicates; reuses `sim_population`, `corpus_stats` and `power_analysis`). One test (TypeScript definition precision) at the Bonferroni alpha 0.05 / 6 = 0.00833, S = 4,500, N = 170,214, 20 repositories, rho_symbol 0.3, rho_repo 0.05, f = 0.5. The CP-on-effective-counts component only: the two bootstraps are omitted, so every PASS rate below is an **upper bound** for the corresponding full rule. 150 replicates per cell (seed 20261210, base revision `ec190fda` plus this script); a count of 0 of 150 has a one-sided 99% CP upper bound of 0.030, so this resolves nothing near the nominal 0.0083.

| truth | v3 proxy | M1 proxy | M2 proxy (rho_max 0.01) |
|---|---|---|---|
| superpopulation mean at target (v3 V1 reading) | 0.080 | 0.153 | 0.087 |
| superpopulation mean at 1/3 target | 0.413 | 0.713 | 0.580 |
| frame pooled rate at target (conditional; UNINFORMATIVE, 0/150 has CP upper 0.030) | 0.000 | 0.000 | 0.000 |
| frame pooled rate at 1/3 target (conditional) | 0.193 | 0.767 | 0.467 |

Share of replicates whose realised frame pooled error rate is below half the target error: 0.213 (superpopulation at target; the review's 21%), 0 (conditional at target, by construction). At the 1/3 alternatives it is 0.793 (superpopulation) and 1.0 (conditional), as expected.

Reading: (i) the v3 proxy passes 8% of null replicates against a nominal 0.83% for one test, the direction and rough size of the #383 failure, and the 21% figure of the review is reproduced; (ii) the conditional-at-target rate 0.000 is UNINFORMATIVE and is not evidence of type-I control: 0 of 150 has a one-sided 99% CP upper bound of 0.030 against a nominal 0.0083; (iii) on the superpopulation truth the v3 proxy is already about 10 times the nominal 0.0083 (0.080) and M1 about 18 times (0.153); M1 is anti-conservative there, which is exactly why M1 must not be offered as a repository-generalising rule and why V1s is report-only; (iv) the repository terms of the v3 rule cost power badly under the conditional alternative (0.19 vs 0.77). Everything here needs the pre-registered full-rule validation; none of it is evidence that M1 passes V1c.

## 8. Open items and decisions needed

- **Founder: which claim.** M1 (named repositories; recommended; no draw change) or M2 (repository-generalising; arithmetic says not supportable at rho_repo >= 0.01 with this draw). Level 2 product-guarantee decision; this document does not decide it.
- Founder items still open from v3 and untouched: O-A (Python), O-B (TypeScript recall), O-C (1/3 versus 1/4), O-E (partial-bucket 8-repository floor).
- The compute range (about 70 to 235 CPU h by the table; about 35 to 150 for the lean variant) is an extrapolation; a timing pilot of the v4 module is required before registration.
- The conditional truth in the simulator uses the expected symbol effect (the frame pooled rate); the symbol draw is the sampling randomness. A reviewer should confirm that this is the right finite-population reading.
- A protected-path note: CI lists unittest modules explicitly in `.github/workflows/ci.yml` (owner edit); the feasibility script has no tests and is not in CI discovery beyond ruff and pyright.
