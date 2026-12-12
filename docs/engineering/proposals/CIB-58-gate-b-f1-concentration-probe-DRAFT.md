# CIB-58 Gate B: F1 repository-concentration finding, full-rule probe design and decision criteria (DRAFT)

Status: **DRAFT analysis and plan. AI-assisted, HUMAN-UNVERIFIED. Nothing here is frozen or pre-registered, no threshold or protocol text is changed, formal labelling stays disabled, Gate B stays NOT_VERIFIED. No simulation was run for this note** (the heavy lane is held by CIB-20). It does not authorize a protocol amendment of anything FROZEN; the v4 amendment (`docs/engineering/GATE-B-V4-AMENDMENT-DESIGN.md`) is itself a DRAFT and the edits proposed in section 4 are DRAFT text only. Authority: founder authorization 2026-12-12 (CIB-58 / Gate B: investigate and resolve F1 within the approved protocol where possible).

Inputs: `docs/engineering/evidence/CIB-58/ai-review-v4-2026-12-11/README.md` (F1, Appendix B), the v4 design doc, `tools/scorer/gateb_v4_feasibility.py`, the timing pilot README (PR #393), `power_analysis.critical_count`. Base revision for every number below: `05b5fd3a267826f170be79715eb574bc2b0a9d70` (origin/mvp-1.1).

## 1. What the CP-only probe did and did not show

Did (Appendix B of the review, `conc.py`, seed 20261211, 2,500 replicates per frame): on the synthetic 20-repository frame (S = 4,500, N = 170,214, rho_symbol 0.3, f = 0.5) with repository effects fixed and one or two repositories carrying all errors, the frame pooled rate exactly at the 1% target, it counted passes of the CP-on-effective-counts component of M1 (`cond_cp`: symbol linearised deff and Kish term at nominal and stress ICC, no repository terms) against the single-test Bonferroni alpha 0.05/6 = 0.00833. Result: large repositories (ranks 0, 1, 8+9) pass 2 to 8 of 2,500 (not above nominal); small repositories (shares 1.2% to 3.6%, ranks 10 to 18) pass 26 to 95 of 2,500 (0.0104 to 0.0380; rank 12 is 26 of 2,500 and rank 10 is 35, not significant at rank 12), the rate rising as the offending repository shrinks. The v3 proxy (with repository terms) passed 0 of 2,500 on every frame, so the repository terms are what protect against this scenario and M1 removes them.

Did not show: (a) the full M1 rule was not run: the symbol bootstrap (`min(CP, bootstrap)`) can only lower the pass rate, so 0.038 is an upper bound on the full rule, not its rate. (b) Nothing about the six-test Holm family: the figures are single-test rates at the strictest step alpha. (c) Nothing about M2 (the structural cap `n_eff <= R_eff / rho_max` was not applied to these frames). (d) One synthetic frame layout, one rho_symbol, one f. (e) The probe code is not committed (it exists only inside the review's Appendix B).

Conclusion: F1 is a real, unresolved risk, but its size under the full rule is unmeasured. It is neither a demonstrated V1c failure nor cleared. Because the repository terms are deleted by M1 and repositories become fixed strata, "pooled rate at target but concentrated in a small repository" is exactly the case where the pooled claim loses type-I control; leave-one-out disclosure does not restore it.

## 2. Full-rule probe design (NOT_RUN; to be implemented as an additive script and run in the heavy lane)

Rules compared on identical simulated samples (paired):
- **M1**: v3 `evaluate` logic for one metric minus the repository terms: bound = min(CP on effective counts at nominal and stress ICC with deff = max(symbol linearised deff, Kish), symbol cluster bootstrap bound at B = 4,000 (frozen)); decision is `lower_bound >= target` at the single-test alpha 0.05/6.
- **M2**: M1 plus the structural cap n_eff <= R_eff / rho_max with rho_max = 0.01 (R_eff = Kish effective repository count by trials; design doc section 2), at nominal and stress. The cap affects only the CP component, so the bootstrap bound is computed once per replicate and shared (M2 costs about nothing extra).
- **v3 (control)**: the frozen rule with repository terms; expected 0 passes (review: 0 of 2,500 on all 9 CP frames), included so a harness fault is visible.

Frames (fixed repository rates, frame pooled rate exactly the 1% target, rho_symbol 0.3, rho_repo irrelevant because rates are fixed, f = 0.5, S = 4,500, N = 170,214; shares measured at this revision from `sim_population.synthetic_repo_sizes(20)`, ordered by answered sites): 10 frames, the offending repository (or pair) being rank 0 (share 0.176, rate 0.057), rank 1 (0.116, 0.086), ranks 8+9 (0.085), rank 10 (0.036, 0.279), rank 12 (0.028, 0.359), rank 14 (0.024, 0.418), rank 15 (0.020, 0.506; computed here, not in the review table), rank 16 (0.018, 0.559), rank 17 (0.015, 0.671; computed here, not in the review table), rank 18 (0.012, 0.811). Rank 19 (share 0.0077) needs a rate above 1 and is skipped, as in the review. Ranks 0, 1, 8+9 are controls expected to pass (they did on the CP proxy).

Replicates and seeds: R = 2,500 per frame (25,000 single-test replicates), base seed **20261212** (fresh; excludes the exploratory 20261210 and pilot/probe 20261211; any re-run takes a new declared seed; every look at results is recorded with date, seed and revision). Secondary power check on the same paired rules: 3 conditional cells (rho_repo 0, 0.05, 0.2; rho_symbol 0.3; f 0.5; true error one third of permitted), R = 500 each, same seed policy, no concentration.

Planned command (the script `tools/scorer/gateb_v4_concentration_probe.py` does NOT exist yet; it is a Phase 2 additive deliverable, about 100 lines reusing `gateb_v4_feasibility.run_cell` machinery, `sim_validate.grouped_bootstrap_ratios` and `cs.effective_counts/cp_pvalue`, with tests; no frozen module is touched):

```
python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy   # must print ADMIT
cd tools/scorer && PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=. python3 gateb_v4_concentration_probe.py \
  --seed 20261212 --reps 2500 --power-reps 500 --procs 4 --out <evidence dir>/probe.json
```

Runtime estimate: the pilot measured 1.23 CPU s per single-metric replicate on the frozen rule (the repository bootstrap is about 5%, so M1 is about 1.2 s); 25,000 x 1.2 s = about 8.3 CPU h, plus the power cells (1,500 x 1.2 s = 0.5 h) = about 9 CPU h, about 2.3 wall hours at 4 processes, about 3 sixty-minute lane windows. Memory-admission weight: `heavy` (one heavy lane; to be queued behind CIB-20, never run outside the lane). Noise on the 1.23 s figure is tens of percent (10 replicates in the pilot), so the honest range is 6 to 13 CPU h.

## 3. Decision criteria (stated BEFORE any run)

Per-frame test: H0 "pass rate <= nominal 0.05/6 = 0.008333". A frame FAILS iff its pass count reaches `power_analysis.critical_count(2500, 0.05/6, 0.01/10)` = **37** (exact one-sided binomial, family level 0.01 over the 10 frames; value computed at base revision, 37 of 2,500 = 0.0148). Resolution: a true rate of 0.02 fails the frame with probability 0.98, 0.015 with probability 0.56 (so rates between nominal and about 1.8 times nominal can go undetected; this is stated, not hidden). The count is pinned here; any change requires a new DRAFT version before a run.

Rule-level outcomes (O4 is checked first; then O1, O2, O5, O3 in that order; together they are a complete partition of the possible results):
- **O1 (M1 adequate):** no frame reaches 37 under M1 AND the power cells meet the V3(b)c thresholds (lower99 >= 0.70 at rho_symbol 0.3; thresholds unchanged). Then M1 stays the recommendation, and the concentration check is made a gating V1c cell with the pinned count.
- **O2 (M1 does not satisfy O1, M2 does):** M2 reaches 37 on no frame and meets the power thresholds. Select M2 only as a rule; it carries a repository-generalising claim restricted by rho_max, which is a founder claim-scope decision (v4 design section 8), not made here. Report the evidence and the exact decision needed.
- **O3 (concentration failure, no rule rescues it):** neither rule satisfies O1 or O2 AND at least one frame reaches 37 under both M1 and M2: the pre-declared hard consequence C1 applies (raise the stress ICC to the smallest of {0.5, 1.0} for which every gating cell passes, recompute S); the probe is repeated at the raised ICC with a NEW seed. If 1.0 fails, v4 stays DRAFT and the rule is redesigned (for example a per-repository ceiling, listed as a possible later option in the v4 design, not adopted here), which would need a genuine amendment decision.
- **O5 (power shortfall without concentration failure):** neither rule satisfies O1 or O2 but at least one rule reaches 37 on no frame, so the failure is power only: C5 (pure power shortfall, S scaling capped at 2 S) applies, not C1; power stays a gate, no threshold is lowered, and no rule is selected on this evidence.
- **O4 (harness fault):** the v3 control passes any replicate, or the paired M1 pass count exceeds the CP-proxy count of the same frame and seed family by more than binomial noise. Discard and debug, no outcome drawn.

Selection rule M1 versus M2 (fixed now): choose M1 if O1; choose the rule that passes every frame and the power thresholds if exactly one does (O2); if both pass, choose M1 (the claim already stated in R4, no draw change); if neither, O3. Power is a gate, never a tiebreaker: a rule that fails a threshold is not selected for being more conservative.

## 4. Recommendation for the v4 draft (DRAFT text only, not applied)

1. Reword V1c row (design doc line 69): the concentration cells become **gating** with a critical value pinned before the run (this note proposes 37 of 2,500 for the single-test form; the six-test form needs its own pinned value), not a FLAG. Rationale: a flag cannot protect a pooled claim, and gating costs nothing if M1 is adequate.
2. Widen the frames: include small repositories (shares 1% to 4%), not only "one or two repositories carry the excess"; large-repository cases pass and give false comfort.
3. Add the full-rule probe above as a prerequisite to the founder's M1 versus M2 claim-scope decision (the review's F1 option (b)), so the founder sees the full-rule rate, not a CP upper bound.
4. State V1c's grid cell count (26 or 28; F6) before critical values are pinned.

I recommend NOT editing the design document in this PR: the proposed rewording is listed here so the decision stays visible; the edit can follow the probe result.

## 5. Blocked

- Probe execution: blocked on the heavy lane (held by CIB-20) and on the Phase 2 script; NOT_RUN.
- Any change to V1c gating status beyond DRAFT text, and any claim-scope selection between M1 and M2 (O2): a founder decision, not authorized here.

## Disclosure
AI-assisted, HUMAN-UNVERIFIED, synthetic only; no label, draw, analyzer output or heldout tree read. No Gate B accuracy claim. Same-family AI author; no cross-family or human statistician review.
