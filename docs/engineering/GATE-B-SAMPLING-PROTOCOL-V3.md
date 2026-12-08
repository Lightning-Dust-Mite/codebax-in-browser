# Gate B corpus v3 sampling and statistical protocol (CIB-58 / CIB-23 / CIB-153)

Protocol id: `gateb-sampling/v3` (dated 2026-12-08). Status: **DRAFT_PENDING_VALIDATION. NOT frozen. Labelling and scoring stay disabled.** Machine-readable parameters: `corpus/v3/PROTOCOL-V3-DRAFT.json`. Numbers table: `tools/scorer/power_analysis.py` (deterministic, synthetic counts only; guarded by `test_power_analysis.py`). Gate B stays **NOT_VERIFIED** for both buckets and both languages. Nothing here is an accuracy claim, a draw, a label or a score.

Authority: founder decisions of 2026-12-08, `founder_decisions_2026_12_08b` in `CAMPAIGN_STATE.json` (`gateB_sampling`, `partial_bucket`, `statistical_review`, `corpus_rules`) and `founder_decisions_2026_12_08.gateB_corpus`. They approve an accuracy-blind redesign of the sampling budget before any scoring, prefer a self-weighting design, require the budget, selection rules, stopping rules and statistical method to be frozen before any new accuracy result is read, forbid an adaptive increase "until pass", and keep definition precision >= 99%, reference precision >= 99% and reference recall >= 95%.

## 0. Disclosure (read first)
- **The labels are agent-adjudicated and HUMAN-UNVERIFIED.** Every Gate B number is "agreement with agent-adjudicated labels", never verified ground truth (PROTOCOL A5 item 7, A12). The 20% double labelling gives kappa as an input, never proof of label accuracy.
- **The statistical review is AI-assisted and HUMAN-UNVERIFIED.** This protocol was drafted by an AI agent (Claude Sonnet 5.5) on top of an AI-advisory review (Claude Opus, `founder-test/research/GATEB-STATISTICAL-REVIEW-2026-12-08.md`, outside the repository). Both may share blind spots with the agents that wrote the plan, the scorer and the labels. Independent review by other AI model families, where available and authorised, is a freeze condition (section 9.10). **No human statistician has reviewed, approved or signed this protocol, and no document derived from it may say so.**
- Passing the validation plan and the AI reviews would make the method "independently reviewed AI-assisted verification" for internal engineering acceptance (founder decision), not a human-verified or externally verified result.

## 1. What changes, and what does not
Unchanged and preserved verbatim: corpus v1 and v2 files, labels, splits, exposure records and evidence (`corpus/split-*.json`, `corpus/heldout/*`, `corpus/v2/**`); PROTOCOL A1-A13; the targets; the Holm family of six; the A11 decision rule (minimum of CP on effective n and the two cluster bootstraps, PASS must also hold at stress ICC 0.3); the floors (at least 100 main-sample symbols and 8 repositories per language, section 5 of PROTOCOL); the complete-bucket admission stop rule (first 9, 38 repositories: 20 heldout, 18 dev).

What v3 replaces: the 300-symbol per-language main budget (A6 item 3) and the "never raised" rule, by a pre-registered self-weighting design sized from a power analysis (sections 4 and 5); the partial-bucket 60-sites-per-cell draw by a served-site rule (section 6). A6 item 3 is not edited: v3 is a version bump that supersedes it for corpus v3 only, with the founder's authority above. No v1 or v2 label is discarded.

## 2. Accuracy-blind provenance and exposure accounting
**Inputs used by this protocol:** the committed decision rule (`corpus_stats.py`, `stats.py`); dev-only frame aggregates (`corpus/frame-stats-*-dev.json`, `corpus/candidate-stats-*-dev.json`, dev pilots); the aggregate frame sizes already published in the reuse log (TypeScript 170,214 symbols over 20 repositories, Python 297,936) used only to express inclusion probabilities. **Not opened by this work:** any heldout label, draw, agreement or per-repository frame-count file; any analyzer output; any cached heldout tree. No analyzer has been scored on any heldout. Sizing used no label-derived count: the true-reference share of candidate sites is a swept parameter, not read from heldout labels.

**Exposure accounting for ALL prior heldout reads and label exposure** (`corpus/heldout-reuse-log.md` is the source; this table adds nothing it lacks and changes nothing in it):

| # | Read or exposure (date) | Content seen | Effect on this protocol |
|---|---|---|---|
| 1 | Fetch of all 40 trees per language (2026-12-02) | trees, hashes | none |
| 2 | Extractor validation over all trees, aggregates (2026-12-02) | counts only; influenced extractor and frame rules (logged "yes") | frame rules are inherited unchanged; disclosed in A5 item 9 |
| 3 | Heldout frame counting, `--count-only` (2026-12-02) | frame sizes and strata counts | frame sizes 170,214 and 297,936 only used to express pi |
| 4 | Heldout draw and blind labelling, both languages (2026-12-03) | 300 main + high-fan-out + 100 supplement packets per language, agent labels, 60 double-labelled packets each | the 300 main symbols per language are reused as the first nested prefix (section 5.3) |
| 5 | Retroactive #295/#311 config reads of 4 heldout TypeScript trees (2026-12-05 to 07) | partial reasons (config data) | the 4 repositories are development-exposed; outside every heldout claim (R2) |
| 6 | `corpus_v2.py` hashing of v1 label files (2026-12-08) | hashes only | none |
| 7 | Freeze 2 `planProjects` config reads of the then-retained heldout trees (backfilled) | config data; removed pear-desktop | pear-desktop is development-exposed; outside every heldout claim |
| 8 | A10 label-conversion check (backfilled) | labels read, no analyzer output; produced the `def_alternatives` clash rule | label-informed conversion rule, not an analyzer change; disclosed; does not affect any estimate |
| 9 | Aggregate label counts and agreement figures published in the reuse log and the AI review | counts of target/not_target, kappa | NOT used for sizing here; disclosed because the author read them |
| 10 | Planned, NOT_RUN: restricted v1 read, new-cohort frame counting, served-flag runs (section 6) | structural counts only | each needs its reuse-log row BEFORE it runs (section 9.9) |

Consequence: the reuse of the v1 labelled symbols (section 5.3) is acceptable only because rows 4-9 show labels were read by label-pipeline code and by reviewers, never by an analyzer-development loop, and no analyzer was scored. If any analyzer-development use of a heldout label is later found, the reuse is withdrawn and the v1 symbols revert to the descriptive "dev-exposed" role (the draw then stays valid without them, section 5.3).

## 3. Estimand, family and decision rule (A11 kept)
- Estimand: ratio over answered queries of the main-sample symbols of the union frame (section 5), site-weighted: definition precision (correct over answered definition queries), reference precision (true positives over reported references), reference recall (true positives over true references). Definition queries, reported references and true references all count the `target` sites of a symbol (`score.score_symbol`), so one per-symbol cluster size m drives all three metrics.
- Family: **Holm step-down over 6 tests (3 metrics x 2 languages) at FWER 0.05, kept**. Rationale (accuracy-blind): per-language families would be easier to pass (zero-error effective n 408 against 477 at the strictest step) and a family of 7 that includes the partial bucket would be harder (492); neither change has a statistical justification beyond convenience or cost, the founder pre-registered 6 in A11, and the arithmetic cost of keeping 6 over 3 is 17% of the effective n. No rigorous alternative has been established; it stays at 6. TypeScript recall enters with p = 1 while it is declared unassessable (A6 item 6, A8, A9: only a restricted claim over non-aliased and relative-aliased references can be made, alias tokens neutral). Whether it is declared assessable as that restricted claim is decided at freeze; sizing does not depend on it because it uses the Bonferroni alpha 0.05/6, which no Holm step can be stricter than.
- Partial bucket: a separate single test at alpha 0.05 outside the family (PARTIAL-BUCKET.md), reported separately, never pooled with the complete bucket. This stays as is; the two families are two claims about two populations (O5). The cost of that choice is disclosed, not hidden.
- Decision rule: `PASS` iff the floors hold, the denominator is non-zero and `lower_bound >= target` at the Holm-step alpha, with the bound the minimum of CP on the effective counts and the symbol and repository cluster bootstrap bounds, evaluated at nominal ICC 0.1 and at stress ICC 0.3 (the smaller). Everything except the binomial arithmetic is approximate and is labelled so. **An effective-sample-size approximation is never called an exact clustered interval.**

## 4. Pre-scoring feasibility and power analysis
All numbers are from `power_analysis.py` on synthetic counts (`python3 tools/scorer/power_analysis.py --json`). The effective-n figures reproduce ADR-0005 (299, 473, 628, 773) and the AI review's table; they equal the `cp_pvalue` rule on iid-equivalent counts (tested).

### 4.1 Required effective n (precision >= 99%)
| alpha | 0 errors | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|---|
| 0.05 (single test; ADR-0005) | 299 | 473 | 628 | 773 | 913 | 1,049 |
| 0.025 (best Holm step reachable while TS recall is unassessable) | 368 | 555 | 720 | 874 | 1,022 | 1,164 |
| 0.00833 (Bonferroni, strictest Holm step; **planning alpha**) | 477 | 682 | 861 | 1,026 | 1,183 | 1,335 |

Recall >= 95% (Python, and TypeScript if declared assessable): 0-3 misses need 94, 135, 170, 203 at 0.00833 (59, 93, 124, 153 at 0.05). Recall is never the binding metric.

### 4.2 Why the 300-symbol draw cannot support the claim, and why 800 is not the target
- The Holm step reached is outcome-dependent, so only the Bonferroni alpha can be pre-registered. At that alpha an effective n of 477 tolerates **zero** errors, 682 tolerates one.
- The ADR-0005 / PROTOCOL section 5 target "n_eff >= 800" came from the single-test 3-error row (773) and is not consistent with the A11 family: at alpha 0.00833, n_eff = 800 tolerates one error (682 <= 800 < 861) and has power 0.25 against a true error rate of one third of the permitted rate; at the single-test alpha it would tolerate three. It is neither necessary (a zero-error PASS needs 477) nor sufficient (it gives 25% power).
- **Decision (enforced vs reported): the effective n is NOT an enforced gate and 800 is withdrawn as a target.** The bound already depends on the effective n, so a floor on it can only convert a statistically valid PASS into NOT_VERIFIED: it adds type-II error and no type-I protection. The effective n is REPORTED with every verdict. What replaces the 800 is a **power-based design target** (4.3), enforced as a sizing rule on the draw before any label, not on the verdict. This is evidence from the exact tables above and from the validation plan (V1-V3), not from what passes.

### 4.3 Design alternative and the effective-n target
Power is the probability that the PASS rule holds when the analyzer's true error rate is the design alternative (one test, Bonferroni alpha, independent-trial equivalent). The true error rate is unknown and must not be taken from any analyzer output; the alternative is therefore pre-registered as a fraction of the permitted rate and the whole sweep is published.

| true error rate (precision) | fraction of permitted | n_eff, 80% power, Bonferroni (robust) | n_eff, same, best Holm 0.025 |
|---|---|---|---|
| 0.20% (99.80%) | 1/5 | 1,183 | 874 |
| 0.25% (99.75%) | 1/4 | 1,335 | 1,022 |
| **0.333% (99.667%)** | **1/3** | **1,767** | 1,439 |
| 0.50% (99.50%) | 1/2 | 3,472 | 2,717 |

"Robust" is the smallest n from which the power holds for every larger n (power is a sawtooth in n; a first-reach value is also in the JSON). **Pre-registered target: n_eff* = 1,767 (80% power at one third of the permitted error rate, Bonferroni).** This is a design target for the draw; if the true error rate is above one third of the permitted rate the power is lower, as the table says, and nothing is relaxed. Recall: n_eff 350 reaches 80% power at a miss rate of one third of 5%. At n_eff* = 1,767 the maximum tolerated effective errors are 8 at the Bonferroni alpha and 9 at 0.025.

**Joint power is lower than per-test power.** Gate B passes only if every assessable test passes (five while TS recall is unassessable). The joint probability is at most 0.80 and at least the Frechet bound 1 - 5 x 0.2 = 0 (the metrics share symbols, so the independence product 0.33 is neither a bound nor an estimate). Tests judged at later Holm steps use a looser alpha, so the figures above are conservative for them. This is stated so the founder is not told that "80% power" means an 80% chance that Gate B passes.

### 4.4 Clustering: symbol and repository
- **Symbol level (in the rule).** deff = 1 + (m* - 1) x rho with m* the size-weighted cluster size (sum m^2 / sum m) of answered queries per symbol, rho = 0.1 nominal and 0.3 stress; PASS must survive both. Sizing uses **rho = 0.3** (the binding case), and the sweep adds 0.2, 0.5 and 1.0. At rho = 1 every symbol is one trial and the effective n is the size-weighted count of symbols; it is shown because errors on the sites of one symbol (one wrongly resolved declaration) can be nearly perfectly correlated. **There is no evidence for any rho:** 0.1 is nominal, 0.3 a stress value, neither has been measured, and the heldout cannot supply one before scoring. The type-I simulation (V1) decides whether 0.3 is adequate and its consequence is pre-declared (section 9, C1).
- **Repository level.** The A11 rule has no structural repository term: repositories enter through the linearised deff and the repository bootstrap, which have no information with fewer than about 5 errors. Under conditional inference ("among the named heldout repositories", R4) repositories are fixed strata, not sampled clusters, so between-repository error variation is not sampling variance for that claim; A11 nevertheless treats them as clusters, which is conservative. For any reading that generalises to repositories not in the corpus, the effective n is capped at about R / rho_repo for R = 20 repositories: 4,000 at rho_repo = 0.005, 2,000 at 0.01, 1,000 at 0.02, 400 at 0.05 (`repository_correlation_cap`). The protocol therefore (i) keeps the claim conditional on the named repositories, (ii) reports the repository-level sensitivity, (iii) pre-declares a structural repository term as a validation consequence (C2) instead of inventing a default now.

### 4.5 Cluster size m* and the answered-query volume
m* cannot be measured before labels. Planning uses dev aggregates only: a lognormal fit to the dev p50/p90 candidate-site counts per stratum (capped at the A5 150), mixed by the dev frame strata (`FRAME_PROFILES`), with a swept true-reference share f (dev pilots: 93% of sites in a local-heavy TypeScript pilot, 19.5% of non-import sites in the Python pilot, so 0.2 to 0.9 is swept) and a swept tail multiplier (0.75 to 1.25). This is an illustration from dev aggregates, not a heldout measurement. Planning values at tail 1.0:

| language | f | mean candidate sites c | mean answered-eligible sites m per symbol | m* |
|---|---|---|---|---|
| TypeScript | 0.2 / 0.5 / 0.9 | 9.56 | 1.91 / 4.78 / 8.60 | 11.2 / 27.9 / 50.2 |
| Python | 0.2 / 0.5 / 0.9 | 11.31 | 2.26 / 5.66 / 10.18 | 9.9 / 24.8 / 44.7 |

The skew of the per-symbol query counts, not their total, drives the cost (the review's stylised case of 30 large symbols among 300 already fails a zero-error PASS). Symbols needed at n_eff* = 1,767, coverage 0.9, TypeScript, tail 1.0 (raw answered queries in brackets):

| f | rho 0.1 | rho 0.3 | rho 1.0 |
|---|---|---|---|
| 0.2 | 2,071 (3,562) | 4,158 (7,152) | 11,461 (19,716) |
| 0.5 | 1,517 (6,520) | 3,726 (16,024) | 11,461 (49,290) |
| 0.9 | 1,352 (10,463) | 3,599 (27,854) | 11,461 (88,721) |

Python at the same settings: rho 0.3 needs 3,192 / 2,827 / 2,719 symbols. Because a high rho makes the count of symbols, not of queries, the limiting resource, the symbol count is almost independent of f at rho 0.3; the 300-symbol v1 draw is a factor 10 to 15 short for the 80%-power target and a factor 4 short even for a zero-error PASS (477 effective, 1,250 symbols).

**Pre-registered main-sample size (per language)** = the maximum of the symbols needed over the whole (f, tail) sweep at rho 0.3 and coverage 0.9, rounded up to a multiple of 250:

| language | S (symbols) | answered queries at S (f = 0.2 / 0.5 / 0.9) | candidate sites to label at S | S for zero-error PASS only | S at nominal rho 0.1 |
|---|---|---|---|---|---|
| TypeScript | **4,500** | 7.7k / 19.4k / 34.8k | about 43,000 | 1,250 | 2,250 |
| Python | **4,000** | 8.1k / 20.4k / 36.7k | about 45,200 | 1,250 | 2,250 |

Sensitivity to the assumed answered share (coverage 0.7 / 0.8 / 0.9 / 1.0): TypeScript 5,750 / 5,000 / 4,500 / 4,000, Python 5,000 / 4,500 / 4,000 / 3,500. Alternative design alternatives (n_eff 1,183 / 1,335 / 3,472) need TypeScript 3,000 / 3,500 / 8,750 and Python 2,750 / 3,000 / 7,750 symbols. These are the choices a reviewer can reprice; the draft fixes the 1/3 row. The draw is large: the labelling cost is roughly 5 times the v1 total (about 18,000 labelled sites over both languages) and is a resource decision to be admitted before labelling (section 9.9).

### 4.6 Feasibility verdict, stated plainly
The 300-symbol draw cannot support the 99% claim under the frozen A11 method even with zero errors. The design above can, if the realised m* and rho are no worse than the sweep. If the pre-label structural check (5.7) shows an in-domain frame too small for the pre-registered rate, the honest outputs are "NOT_VERIFIED expected, narrower claim reported" or a founder decision; the targets are never lowered.

## 5. Sampling design (self-weighting)
### 5.1 One equal-probability draw over the union frame
**Frame (TypeScript)**: the union U of the in-domain complete-bucket heldout repositories: the 15 retained v1 heldout repositories plus the 5 new Freeze 2 heldout repositories (`corpus/v2/freeze2/complete-split.freeze2.json`), with the A5/A6 frame rules unchanged (TypeScript 5.9.3 parse via `TS_MODULE_DIR`, `1..150` candidate sites, imported names, object properties, type-level declarations and bodyless parameters outside). **Frame (Python)**: the 20 v1 Python heldout repositories, unchanged.

**Rule**: for every symbol i of the frame compute the committed key `key_i = sha256(f"{seed}|main|{sym_id}")` with the v1 seed of the language (`3025989073` TypeScript, `3125878781` Python; `corpus_sample._key`), map it to `u_i = int(key_i, 16) / 2^256`, and select i iff `u_i <= pi*`. Every symbol of the union frame therefore has the **same** inclusion probability pi* by construction, including symbols of repositories that were not in the v1 frame (their `sym_id` is repository-prefixed, so keys are unique): the draw is a single equal-probability draw, not a pooled combination of two. `pi* = S / N_U` with S from 4.5 and N_U the union frame size, obtained by the logged structural count read (5.7). The realised sample size M = #{i : u_i <= pi*} is random with standard deviation about sqrt(S) (about 66 for S = 4,500); it is a deterministic function of the frame and the committed seed and is recorded in the freeze manifest before any label. S is fixed in this protocol (4,500 and 4,000), and only pi* depends on the frame count.

Why a threshold and not a count: a threshold on a hash key is the same rule for every cohort, nests the v1 prefix, needs no per-repository allocation and cannot be steered (the keys are fixed by the committed seed and the symbol ids). Conditional on M it is a simple random sample of the frame; the finite-population correction is below 5% and is ignored, which is slightly conservative.

Planning table of pi* for the TypeScript union frame (the union size is an unknown that only the logged count read can fix; the v1 20-repository frame was 170,214 and 15 of 20 repositories remain):

| N_U | 100,000 | 130,000 | 170,000 | 220,000 |
|---|---|---|---|---|
| pi* at S = 4,500 | 4.50% | 3.46% | 2.65% | 2.05% |

Python: pi* = 4,000 / 297,936 = 1.34% (v1 main pi was 0.1007%).

### 5.2 Stopping rule (no adaptive increase)
S, pi*, the seed, the domain list and the realised sample list are frozen in a manifest before any new label is written, and before any analyzer is scored. Labelling continues until the whole list is labelled; nothing depends on any label, agreement, metric or partial result. **No top-up, extension, replacement or change of pi* is permitted after the freeze under v3, whatever the verdict.** A NOT_VERIFIED verdict stays NOT_VERIFIED and reports the strongest narrower claim; any later draw would be a new protocol version whose data are descriptive and are not pooled with this verdict (sequential testing without a penalty would break the CP bound). The only legitimate pre-freeze changes are those made by the validation consequences C1-C3 (section 9), which come from simulation and structural counts, never from accuracy. Because pi* is a function of S and N_U only, a smaller or larger in-domain frame changes the rate, never the realised count in expectation.

### 5.3 The v1 labelled symbols
The v1 main sample was the first 300 symbols of the hash order of the whole 20-repository frame. Each v1 order position corresponds to a key rank, so the 300 labelled symbols are exactly the symbols with `u <= u_300` (u_300 = the 300th smallest key of the v1 frame, about 0.176% for TypeScript and 0.101% for Python), a subset of `{u <= pi*}` because pi* is 10 to 25 times larger. **Decision: REUSE them as an already-drawn equal-probability subsample.** Their existing blind labels enter the primary analysis with the same weight as every other selected symbol; no re-labelling. Conditions: (a) nesting `u_300 <= pi*` is asserted by the draw tool before freeze; (b) the exposure table (section 2) shows no analyzer-development read of those labels, and this is re-confirmed at freeze; (c) a pre-registered **robustness analysis** reports the verdict also on the new-only symbols (selected, not v1-labelled), as a sensitivity, never as the verdict. If (b) fails, the v1 symbols are excluded and the draw remains valid on the others. For TypeScript the v1 main symbols that lie in the 5 repositories that left the complete bucket (4 of the nine plus pear-desktop) are out of domain: they stay descriptive, and the expected number of in-domain v1 symbols is about 225 (conditional counts need the logged read, 5.7).

Other v1 exposure inside the new selection: (i) **v1 supplement symbols** (blindly labelled in the descriptive supplement) that fall in `{u <= pi*}` keep their existing blind labels and are used as ordinary selected symbols: selection into the supplement does not depend on the key threshold, so inclusion by the threshold is unaffected; their number and the reuse are logged. (ii) **High-fan-out symbols** (more than 150 candidates) are outside the frame and are not drawn. (iii) **Removed repositories**: symbols of the 5 repositories outside the domain are skipped by repository membership before any labelling and recorded.

### 5.4 Weights and the estimator
Every selected symbol has the same inclusion probability, so **no weights are used and `corpus_stats.evaluate` applies unchanged**: point estimate = ratio estimator sum(num) / sum(den) over the selected symbols; bound = the A11 minimum of CP on the effective counts (deff = max of the linearised symbol and repository deff and the Kish term at rho 0.1 and 0.3) and the two cluster bootstraps. Shrinking the domain by rule (R1 flips) keeps the probabilities equal. **A weighted estimator is specified only for designs with unequal probabilities (the partial-bucket repository-floor census, section 6) and for any future change of rule:**
- point estimate R = sum(w_i u_i) / sum(w_i d_i), w_i = 1 / pi_i;
- linearisation: z_i = w_i (u_i - R d_i) per cluster (symbol or repository), V(R) = n / (n - 1) x sum((z_i - z_bar)^2) / (sum(w_i d_i))^2, and the design effect over the same binomial reference variance R (1 - R) / n_eff_w;
- sampling-weight deff = n sum(w_i^2) / (sum(w_i))^2 (Kish), multiplied with the cluster deff;
- effective counts and CP on them exactly as in `effective_counts`; the label stays "approximate"; `require_honest_label` still refuses "exact".
Its interface and tests are in section 9.

### 5.5 Python
The Python frame, repositories and v1 prefix are unchanged; Python receives the same rule (threshold on the v1 key, S = 4,000, pi* = 1.34%). Without it Python has the same shortfall (pi = 0.1007%, 300 symbols) and the Holm family could not pass. If the founder prefers to declare Python NOT_VERIFIED as expected instead, that is an explicit decision recorded before freeze; the default here is to extend.

### 5.6 What is not changed
The high-fan-out and supplement strata stay descriptive and unpooled. The adjudication text (ADJUDICATION Part A), the 20% blind double-labelling and kappa per cohort are unchanged; the adjudicator model or version is recorded per cohort (v1, v3 new). Constructor sites stay neutral (A10, A12).

### 5.7 Outcome-blind structural checks before the freeze (each needs its reuse-log row first)
1. Union frame count: compute N_U, the per-repository frame sizes and the per-symbol candidate-site counts of the new 5 repositories with the unchanged frame code (counts only; no label).
2. Compute pi* = S / N_U, the realised M and the number of v1 labelled symbols in the domain (keys only; no label content).
3. Feasibility from candidate-site counts: the size-weighted site count `sum c^2 / sum c` of the selected symbols as a frame-only upper bound on m*, recorded with the pre-registered statement of whether the zero-error and the n_eff* targets are reachable. This is frame data, never label-derived counts.
4. Assert nesting `u_300 <= pi*`, the minimum selected symbols per repository, and the floors (at least 100 symbols, 8 repositories).

## 6. Partial bucket
Requirements, **not lowered**: 300 served labelled sites, 100 distinct served targets, 8 heldout repositories with served sites (`corpus_partial_score.py`). One heldout repository with zero served sites blocks the verdict.

**Feasibility of the current draw.** The v1 rule draws at most 60 sites per (repository, kind) cell, served or not: at most 8 repositories x 3 groups x 60 = 1,440 sites. Tier A coverage measured 8.6% to 85.9% (ADR-0016 6.4). The 300-site floor needs an average served share of at least 20.8% over the draw, so the floor may fail; and the floors are necessary, not sufficient: the power-based size for the single test at alpha 0.05 is n_eff 913 (first reach) or **1,182 (robust)** for 80% power at one third of the permitted error rate, and 299 for a zero-error PASS (`partial_bucket` in the numbers). The Kish factor over served-target clusters (m*_t = 1, 2, 3, 5, 10; rho 0.3) multiplies it:

| m*_t (sites per served target, size-weighted) | 1 | 2 | 3 | 5 | 10 |
|---|---|---|---|---|---|
| deff | 1.0 | 1.3 | 1.6 | 2.2 | 3.7 |
| served labelled sites, zero-error PASS | 299 | 389 | 479 | 658 | 1,107 |
| served labelled sites, 80% power | 1,182 | 1,537 | 1,892 | 2,601 | 4,374 |

The 1,440-site ceiling therefore cannot support the 80%-power claim even at 100% coverage, and cannot reach the floors below 20.8% coverage. A larger pre-registered draw is specified:

**Rule P (served-site draw), pre-registered:**
1. Fix the scored engine revision R_p (coupled to R1). Run it once over all identifier sites of the heldout partial repositories to obtain the **served flag and served target only** (no correctness, no label). This is a heldout read (reuse-log row first); it yields N_served per repository.
2. Label **only served sites** (the claim is "among served"; coverage and abstention come from the unlabelled engine counts of all sites and need no label). Budget B_p = **2,750** served sites (the smallest multiple of 250 at or above the 80%-power size at m*_t = 5).
3. If total served <= B_p: **census** (label all, pi = 1). Otherwise an equal-probability Bernoulli sample at pi_p = B_p / total served by the same key-threshold rule (seed from the split digest as in `corpus_partial_sample.seed_for`).
4. **Repository floor:** any heldout repository whose expected labelled served sites are below 10 is labelled as a census (pi_r = 1); the weighted estimator of section 5.4 then applies and the sampling-weight deff of the existing scorer is kept.
5. **Outcome-blind feasibility check, before labelling** (served flags and targets only): feasible iff total served >= 300; expected distinct served targets in the labelled set >= 125 (100 plus a 25% margin, computed from the served-target multiplicities); every one of 8 heldout repositories has expected labelled served sites >= 10 (or is a census with at least one served site). If any condition fails the partial gate is reported INFEASIBLE_AT_PREREGISTERED_DRAW with the counts; the requirements are not lowered. A larger B_p is only a consequence of an infeasible power size, not of the floors: ladder 2,750 -> 5,500 -> 11,000 fixed here, chosen before labelling from the served counts alone and never from correctness.
6. Frame growth: the 7 heldout against 8 shortage is addressed by the founder-approved continuation (A15 below, `partial_bucket`): classify the 19 pinned queue repositories (ranks 240 to 299) with the existing eligibility rules, then predefined batches of 20, outcome-blind, stopping on repository count alone and never on served coverage.
All partial-bucket verdicts remain a separate single test at alpha 0.05, reported separately.

## 7. Conservative rules R1 to R4 (adopted subject to the independent validation of this protocol)
- **R1, indexer-revision coupling.** The scored indexer revision is fixed per frozen candidate. Classification is a function of the revision: either the scored revision is `6a7e3bad`, or classification is re-run at the scored revision before scoring. A complete-bucket heldout repository that flips leaves the complete heldout by rule, with a logged reason, decided from classification only and before any score is read; the domain is restated and pi stays equal (5.4). ADR-0005 forbids pooling partial outcomes into the complete bucket. One scored revision per frozen candidate: scoring several revisions and reporting the best is selection by accuracy.
- **R2, re-qualification.** A repository removed on classification grounds (vitejs/vite, ChromeDevTools/chrome-devtools-mcp, pear-devs/pear-desktop, any other) that later classifies complete returns as `dev_exposed` and **never** to heldout. **Exposed repositories are never heldout** in either bucket in any corpus version.
- **R3, heldout-motivated indexer changes are logged.** Any indexer or analyzer change whose motivating evidence includes a heldout repository (its config, tree or labels) is logged in `corpus/heldout-reuse-log.md` before its result is used, and the repository's exposure is assessed before scoring (it becomes development-exposed). This is a record and a review duty; there is no technical control that prevents an unlogged read, and that is stated.
- **R4, exact claim scope and non-claims.** Claim: "TypeScript repositories that indexer revision X classifies complete, among the named heldout repositories of corpus v3; definition precision among answered queries (reference precision among reported references; reference recall over true references, restricted as per A9) for main-sample symbols of the A6 frame, meaning symbols with 1 to 150 candidate sites, excluding imported names, object-literal properties, type-level declarations and bodyless parameters; agreement with agent-adjudicated labels; approximate, site-weighted, conditional on the structural ICC and on these repositories." **30.9% of the 55 classified candidate repositories (17 of 55) were not complete and are outside the claim**; the direction is probably optimistic (the excluded repositories have complex or refused configurations). Not claimed: the v1 population; partial or refused-config repositories; other indexer revisions; repositories over about 100 MB (A1, A12 item 3); high-fan-out or usage-weighted accuracy (A6 item 1); any repository-level generalisation; verified labels. The 30.9% is from the committed classification records and is not independently re-verified by this document.

## 8. Required disclosure language (verbatim in every result)
"These results are agreement with agent-adjudicated labels. The labels are HUMAN-UNVERIFIED: no human has verified them and their error rate is not independently bounded. The statistical method was reviewed with AI assistance and independently reviewed by other AI model families; it was NOT reviewed or approved by a human statistician. Intervals for clustered data are approximate (minimum of an effective-sample-size Clopper-Pearson bound and cluster bootstraps) and are never exact. Scope: the named heldout repositories that indexer revision X classifies complete; 30.9% of classified candidates were outside it."
Statements that must never appear: that a human statistician reviewed, approved or signed; "exact" for any clustered or weighted interval; "verified ground truth"; a precision, recall or Gate B claim before the verdict exists.

## 9. Validation plan (executable; pass criteria fixed BEFORE running)
The simulators and the weighted estimator are implemented in a SEPARATE follow-up PR; this section fixes their interfaces and criteria. Running them is heavy: `python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy` must ADMIT first, one heavy lane at a time, and nothing is run against any heldout file.

### 9.1 Interfaces
- `tools/scorer/sim_population.py`: `PopulationSpec(language, repo_sizes: Sequence[int], frame_symbols: int, size_model: "dev_mixture" | "stylised", target_share: float, tail: float, error_rate: Mapping[str, float], rho_symbol: float, rho_repo: float, seed: int)`; `build_population(spec) -> Population`; `draw_sample(pop, pi_star: float, seed: int) -> list[SymbolOutcome]` (the section 5.1 threshold rule on a seeded uniform key); `realise(sample, spec, seed) -> list[SymbolOutcome]` (hierarchical beta-binomial: repository effect, symbol effect with intra-symbol correlation `rho_symbol`, site errors).
- `tools/scorer/sim_validate.py`: `run_type1(grid, replications: int, resamples: int, seed: int) -> list[CellResult]` (calls `corpus_stats.evaluate` on the full six-test family, `resamples` independent of `replications`); `run_coverage(...)`, `run_power(...)`, `run_neff_sensitivity(...)`, `run_label_error(...)`, `run_enumeration(...)`, `run_negative_controls(...)`; every `CellResult` carries counts, the estimate, the one-sided 99% Clopper-Pearson `upper99` and `lower99` (`corpus_stats.cp_upper/cp_lower`), the seed and the git revision.
- `corpus_stats.evaluate_weighted(outcomes_by_language, weights, ...)` (section 5.4), only for unequal-probability designs; and `tools/scorer/corpus_v3_draw.py`: `select(frame_entries, seed, pi_star, domain_repos) -> list[FrameEntry]`, `nesting_ok(frame_entries, seed, n_prefix, pi_star) -> bool`.
- All randomness is seeded and recorded. Monte Carlo (MC) comparisons use `upper99` / `lower99`, never a bare estimate.

### 9.2 Checks, criteria and consequences
| id | Check | Pass criterion (fixed now) | Consequence of failure (fixed now) |
|---|---|---|---|
| V1 | **Type-I error of the full decision rule.** Six-test family under Holm, simulated union-frame samples at the planned S, true metric exactly at the target for k = 5 (global null), 3 and 1 assessable tests (others at the design alternative); grid rho_symbol in {0, 0.1, 0.3} x rho_repo in {0, 0.01, 0.05} x f in {0.2, 0.9} x tail in {0.75, 1.25}; R = 5,000 replications per cell, B = 1,999 bootstrap resamples; also rho_symbol in {0.5, 1.0} reported as informative | in every cell with rho_symbol <= 0.3: FWER (any boundary test passes) `upper99` <= 0.060, and each boundary test's marginal pass rate `upper99` <= 0.060 | **C1:** raise the stress ICC to the smallest of {0.5, 1.0} for which every such cell passes, recompute S from `planned_symbols`, restate the claim; if 1.0 fails the rule is redesigned (new amendment) and the protocol stays DRAFT. **C2:** if only cells with rho_repo > 0 fail, add a structural repository term `two_level_deff` with rho_repo,min = the smallest of {0.002, 0.005, 0.01} that restores the criterion, recompute S |
| V2 | **Coverage of the lower bound under clustering.** One metric, alpha in {0.05, 0.025, 0.00833}, true value at the target and at 0.995, same populations; R = 20,000 | miscoverage `upper99` <= alpha + 0.01 for alpha >= 0.025 and <= 1.5 x alpha for alpha = 0.00833, in every cell with rho_symbol <= 0.3 | C1 / C2 as above |
| V3 | **Effective-n sensitivity and power.** (a) The deff the rule uses (stress) versus the simulated true design effect of the ratio estimator; (b) simulated PASS probability at the design alternative at the planned S | (a) the rule's stress deff >= the simulated deff in at least 95% of replications when rho_true <= 0.3; (b) simulated power >= 0.75 per assessable test at rho_true = 0.3 and >= 0.90 at rho_true = 0.1 | **C3:** S := S x (simulated realised deff / planned deff), rounded up to a multiple of 250, recorded in the freeze manifest from simulation only; the unenforced-800 decision of 4.2 is confirmed by the same curves (it stays unenforced regardless) |
| V4 | **Sampling weights.** (a) the threshold rule gives the same pi for all symbols (identity); mean inclusion = pi* within 4 sigma over 200 seeds; (b) weighted estimator equals the unweighted one when weights are equal (1e-12); (c) weighted estimator unbiased in a simulated unequal-pi design (bias / SE < 0.1); (d) Kish weight deff matches the closed form | all four exact or within the stated tolerance | the weighted path is not used until fixed; the complete bucket (equal pi) is unaffected |
| V5 | **Label-error sensitivity.** Symmetric label noise epsilon in {0, 0.1%, 0.25%, 0.5%, 1%}: a correct answer labelled wrong (epsilon_1) and a wrong answer labelled right (epsilon_2) | the table of PASS probability and of the ADR-0005 section 5 sum rule (true-error upper bound <= measured error upper bound + epsilon_2) is produced; a unit test proves that no result string asserts true precision; the claim stays "agreement" | none numerical: the table is disclosure (label error is not independently bounded) |
| V6 | **Holm correction.** (a) hand-computed `holm_adjust` / `holm_step_alphas` cases including p = 1 for an unassessable test; (b) exact FWER of the procedure on exact binomial p-values at the planned n | (a) exact; (b) FWER <= 0.05 | block |
| V7 | **Small-error-count behaviour.** Deterministic enumeration at the planned S: k = 0..15 errors placed (i) one per symbol and repository, (ii) all in one symbol, (iii) all in one repository, on the dev-mixture and a stylised layout | verdict is monotone non-increasing in k; clustered placements never PASS when the spread placement of the same k fails; the spread placement passes for k <= the tolerated count at the rule's own n_eff; the "fewer than 5 errors" caveat is present when k < 5; k = 0 passes at the planned S for the dev-mixture layout | C1 |
| V8 | **Negative controls.** (a) true precision 0.98 never passes; (b) shuffled labels never pass; (c) an always-abstaining analyzer has no denominator and never passes; (d) a constant wrong analyzer never passes; (e) a high-fan-out or supplement symbol passed to `evaluate` raises; N = 1,000 randomised runs each | 100% NOT_VERIFIED (or ValueError for e) | block |
| V9 | **Scorer unit tests and review.** Tests for every new or changed function (draw, weights, simulators, `power_analysis`); the 558 existing scorer tests stay green | all tests pass; tests and code reviewed by at least two independent AI reviewers of different model families where available and authorised, who receive the code and tests, not these conclusions; findings resolved or recorded in `docs/engineering/evidence/CIB-58/review-ledger.md` | block |

### 9.3 Freeze conditions (all required)
V1-V9 pass at the pre-declared criteria with the recorded consequences applied; the independent AI reviews are recorded (reviewer family, date, findings, resolution); the structural checks of 5.7 and the served-flag runs of section 6 are done with their reuse-log rows written BEFORE each read; the founder is shown S, pi*, the labelling volume and the claim wording; then a **freeze commit** records S, pi*, the seed, the domain list, the realised sample list, the scored indexer revision, the estimator version and the manifest hashes. Until then `status` stays `DRAFT_PENDING_VALIDATION` and `labelling_allowed` stays false.

### 9.4 Reuse-log rows to write first
Union frame count and per-repository counts (5.7 items 1-2); served-flag run over the partial heldout trees (section 6); nesting assertion (keys only). Each row precedes the read, as A5 requires.

## 10. Open items (NOT decided here)
- **O-A, Python:** extend (default here) or declare NOT_VERIFIED as expected.
- **O-B, TS recall:** declare assessable as the restricted A9 claim, or stay unassessable (sizing unaffected).
- **O-C, design alternative and cost:** the 1/3 row (S = 4,500 and 4,000) is the draft; 1/4 would save about 1,000 symbols, 1/2 would need about 8,000. The labelling volume (about 43,000 and 45,000 candidate sites) is a resource decision.
- **O-D, rho:** the stress ICC and any structural repository term are decided by V1 and V2, not by this draft.
- **O-E, partial continuation (O2):** adopted by the founder (A15); the batch is not yet classified (NOT_RUN).
- **O-F, CI list:** `.github/workflows/ci.yml` is a protected path and names unittest modules explicitly: `test_power_analysis` (and the follow-up modules) need the owner to add them. Until then they run in the scorer discovery command only.
