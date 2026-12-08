# ADR-0005: Ground-truth corpus method (status: PROPOSED, CIB-23)

Gate B asks for definition precision >= 99%, reference precision >= 99% and reference recall >= 95% on a "manually validated static
corpus" with >= 300 occurrences per language. This ADR fixes how that corpus is built and what the numbers can honestly claim.
The CIB-11 fixtures (about 20 hand-written symbols) are smoke tests only; no analyzer is selected and no accuracy number is published from them.

## 1. What the numbers can support (decision rule)
The table below uses exact one-sided 95% Clopper-Pearson upper bounds on an error rate under **independent sampling**; the formula (smallest n with `qbeta(0.95, k+1, n-k) <= 0.01`) will be implemented and tested in the scorer task (CIB-23/39) so it is reproducible from the repo. Clustered data (section 4) changes the effective n, see below.

| Errors observed among n answered occurrences | n needed to claim error <= 1% at one-sided 95% confidence |
| --- | --- |
| 0 | 299 |
| 1 | 473 |
| 2 | 628 |
| 3 | 773 |

- With exactly 300 answered occurrences, "precision >= 99%" can be *claimed with 95% confidence* only if there are **zero errors**
  (upper bound 0.994%); 3 errors in 300 (a 99.0% point estimate) has a one-sided upper bound of 2.56%.
- **Decision rule proposed (needs founder acceptance, raised once in the Gate B packet):** a precision gate passes only if the one-sided 95%
  upper bound on the error rate is <= 1%, where the bound is the **exact Clopper-Pearson bound computed on the effective sample**: effective n =
  n / deff and effective errors = errors / deff, with deff = max(cluster-bootstrap estimate over symbols within repositories, structural Kish value 1 + (mean cluster size - 1) x ICC). The structural term is
  always applied because the bootstrap degenerates to 1 at zero errors (the gate's best case); ICC is a stated conservative value (initially 0.1) replaced by a measured one
  once the corpus exists and **before the verdict is read** (systematic analyzer bugs within one repository can have a higher ICC). The unit of the Kish mean cluster size is the **symbol** for definition metrics and reference recall, and the **repository** for any claim that errors concentrate by repository; the choice changes gate difficulty roughly eightfold (8 repos x 100 occurrences at ICC 0.1 gives deff about 10.9, 160 symbols x 5 gives about 1.4), so it is fixed in the corpus protocol before labelling, not after. Effective errors may be fractional (errors / deff); the Clopper-Pearson bound is defined for fractional counts through the beta quantile, and the
  implementation (`tools/scorer/stats.py`, PR #15) rounds events up so the bound is never optimistic.
  The 800 target is **iid-equivalent: the corpus must reach an effective n >= 800** (so n_raw = 800 x deff; with deff 2-5 that is 1600-4000 answered
  occurrences per language), or the claim is limited to what the effective n supports (n_eff 300 -> zero-error claim only). The founder's
  "300 per language" is therefore a *minimum for MVP1 smoke*, not enough for the Gate B claim.
- Alternative the founder may choose instead: a point-estimate gate with the interval reported. A point-estimate pass is then reported
  as "estimated precision X% (95% interval a-b%)", never as "99% precision"; at exactly the threshold it passes only about 65% of the time.
- Recall (>= 95%) uses the same bound on the miss rate with threshold 5%: zero misses needs n_eff >= 59, 1 miss 93, 2 misses 124, 3 misses 153 true references (one-sided 95% CP, iid-equivalent); clustering (section 4) inflates the raw n by deff.
- Per-category results with n ~ 20 (0 errors gives a ~14% upper bound) are descriptive only and never pass/fail evidence.

## 2. Principles
1. **Independence.** Gate B labels are *blind adjudications*: the adjudicator reads the pinned source and decides the target/reference
   set **without seeing any engine's output**. Engine output is used only to *propose* candidate occurrences/targets after the blind label
   exists (to measure agreement) and for sampling priority only if the inclusion probabilities are recorded per occurrence (so weights can undo the bias); never as a label source. Hence no scored analyzer helped produce its own answer key.
   (The earlier "3 analyzers agree" source is dropped: it is derived from the very analyzers being chosen, it biases towards easy cases, and it
   contradicts the labels file header "Never derive from analyzer output".)
2. **Held-out by repository.** Repositories are split into `dev` and `heldout` and the split plus the repository list are committed
   before any label exists. A repository has exactly one split (validated). The Gate B claim is carried by the `heldout` split alone
   (so the 800 target applies to heldout; dev is for development and may be smaller). No convention, indexer or analyzer-selection
   change after heldout labelling begins without a recorded corpus-version bump; each reuse of heldout for a selection decision degrades it
   and is logged.
3. **Stratification without hiding weights.** Occurrences are drawn per ADR-0004 category; pooled metrics use the sampling weights (or are
   reported only on the stratified set and labelled so); per-category results are descriptive.
4. **Reproducible.** Repository selection criteria (popularity, size, licence, activity; written before selection), pinned 40-hex SHAs,
   sampling frame, seed, tool versions and the engines used for proposals are recorded; sampling and label export are typed, tested scripts.
5. **Nothing silently dropped.** Abstentions, unresolved and external targets are separate from precision (scorer v3 rules).
6. **Partial outcomes are a separate bucket (amended 2026-12-07, CIB-89).** Gate B scores complete outcomes only. Outcomes from an explicitly marked partial index (ADR-0007 addendum of 2026-12-07) are a separate bucket, never pooled with complete outcomes and never presented as meeting the gate. The precision and recall requirements of this ADR are not relaxed for either bucket.

## 3. Label sources
| Source | How | Used for |
| --- | --- | --- |
| `adjudicated` | blind reading of the source by an agent adjudicator; second agent adjudicates a >= 20% random subset blind to the first; inter-adjudicator agreement (Cohen's kappa and raw rate) reported; every disagreement resolved by written rationale | all Gate B labels |
| `proposed_agreed` | engines propose a target and the adjudicator confirms; anchoring cannot be excluded | **dev split only, excluded from Gate B and from every heldout claim** |
| `trace` | **removed from this ADR.** Executing repository tests needs its own corpus-time threat entry (network off, no host mounts, no secrets, resource caps, pinned dependencies, VM/container) and cannot serve TypeScript; revisit only with that entry and measured need. The threat-model rule T1 "never execute repo code, scripts, plugins, build hooks" stands | n/a |

Adjudication is performed by agents. The Gate B result must be labelled **"agent-adjudicated static corpus"**; the phrase "manually
validated" is used only if the founder accepts agent adjudication with the recorded agreement statistics. The founder may spot-check any
label. This acceptance question is the first item of the Gate B packet.

## 4. Reference recall without circularity
Recall needs a complete reference set per sampled symbol, not references some engine happened to return.
1. The unit of sampling for reference metrics is the **symbol** (clustered), not the occurrence.
2. Candidate sites are enumerated **analyzer-independently**: every token (and `__all__`, string, re-export and import-specifier site per
   ADR-0004) matching the symbol's name across the pinned repository, by a plain AST/lexical scan.
3. The adjudicator labels every candidate site as target / not target for that symbol, blind to engines. A symbol with k candidates costs k decisions.
4. Intervals use a **cluster bootstrap by symbol (and repository)**; the design effect is reported. Denominators are stated per metric
   after abstention: definition precision n = answered usages; reference precision n = predicted references; reference recall n = true references.
5. Cluster minimums (a cluster bootstrap by repository is unreliable with few clusters): heldout needs **>= 8 repositories and >= 100 symbols per language**; below that the interval is reported as indicative only and the gate cannot pass.
6. Multiple comparisons (2 languages x 3 metrics x several analyzers, selection on dev) are stated; the heldout verdict is evaluated once per frozen candidate.

## 5. Label validation
- **Label noise is not bounded by agreement statistics.** Double adjudication and kappa measure consistency, not accuracy, and two agents of the same model family share blind spots. Precision measured against labels with error rate e is biased by up to e, so the 1% gate consumes its whole budget unless label error is far below 1%. Therefore the Gate B claim is **conditional on the label error rate**, stated as an explicit assumption and, if the founder agrees, backed by a **human spot-check sample** (founder or delegate) reported with its own interval. A 0-error check of 149 labels bounds label error to <= 2% only, which is looser than the 1% gate; 299 labels are needed for <= 1%. The packet states which size is chosen; with the smaller sample the claim stays explicitly conditional. Combination rule: the reported worst case is the analyzer bound plus the label-error bound (a sum, since label error can mask or add analyzer errors). Agreement statistics are consistency evidence, not accuracy evidence; adjudicator disagreements are treated as a lower bound on independent errors. Without a spot check the report says plainly: "label error not independently bounded".
- Blind labels have an inter-adjudicator agreement report (above) and a **correction log**: a wrong label is fixed in a new corpus version with
  old value, reason and reviewer, never edited in place; all metrics are recomputed and the delta reported. Trigger: any confirmed label error
  in the heldout split forces re-adjudication of that symbol's cluster.
- The old "15% audit of agreed labels" is dropped: at n=45 it cannot show a 1% label error rate (upper bound 6.4%, power to see a 1% rate 36%).
- Engine disagreement and shared blind spots are reported as an *analysis* (per agreement stratum all-agree / split / abstain), not used as labels.

## 6. Schema and scorer consequences
- New labels file format `corpus-labels` v1 (distinct from labels.json v2 and from scorer v3) adds per symbol: `repo`, `sha`, `split`, `category`;
  per label: `source`, adjudication ids; validation enforces one split per repo, disjoint dev/heldout, pinned SHAs and per-repo roots (the corpus has many roots).
- Expected-abstention category (`dynamic/unresolvable`): represented explicitly as "no in-repo target" and scored with its own **abstain-correct rate** (answer = wrong), which is excluded from definition precision so correct abstentions cannot inflate `def_precision` (the scorer rule that abstention lowers coverage but never precision stays unchanged).
  Overload groups accept any non-empty subset (ADR-0004), so the overload stratum cannot test binding and does not contribute to precision claims.
- Scorer gains typed, tested confidence-interval and per-category/per-source reporting (Clopper-Pearson, cluster bootstrap), as its own task under CIB-39/CIB-23.
- Constructor policy follows ADR-0004 (UNDECIDED, default class): such occurrences are adjudicated under both readings and reported separately until CIB-31 decides.
- Category list = ADR-0004 rows (import, re-export, path alias, namespace/src layout, overload, constructor, method override/interface, decorated,
  shadowing, missing dependency, dynamic access, non-BMP text) plus plain function and method call.

## 7. Cost model and stop rule
Per language, raw n = effective n x deff: with deff 2-5 and a target effective n of 800, that is 1600-4000 answered heldout occurrences, each a blind label,
plus candidate-site decisions for reference metrics (k per symbol, so roughly 3-10 decisions per symbol for 100-400 symbols) and 20% double labelling:
order of 3000-8000 label decisions per language. That is large; if the agent adjudication budget cannot reach it, the packet to the founder states the achievable
*effective* n and the resulting weaker claim (for example effective n 300 supports only the zero-error claim); the claim is never upgraded to fit the data.

## 8. Relationship to other records
Serves ADR-0001 falsifier 1 (300 independent occurrences per language) with the same repositories and labels (an effective n of 300 supports only a zero-error claim, per section 1; the native-navigation comparison counts as a use of the heldout split and is entered in the reuse log); GitHub-native navigation is
scored against the same heldout labels, which are independent of it by construction (blind source reading). ADR-0003 (analyzer choice) must
not use the heldout split to select.

## Open
Exact TypeScript second candidate-proposal engine (only for `proposed_agreed`); repository selection list and criteria (next task); sandbox
design if `trace` is ever revisited.

## Addendum 2026-12-08 (CIB-153, founder decision): corpus version 2, reclassification and expansion
This appends to the record; nothing above is rewritten.
- **Evidence.** PR #311 (`docs/engineering/evidence/CIB-23/complete-bucket-config-data/`) tested the assumption that the 9 repositories with a package `extends` stay in the complete bucket: **FAIL, 0 of 9 complete** at indexer `ba653d3` (unchanged at `bc853d87`). The assumption and the evidence are preserved verbatim.
- **Decision.** (1) The 9 are reclassified by the existing eligibility rules (not by accuracy): 5 enter the partial frame, 3 are excluded for reasons other than a package `extends` (`extends-refused`, `reference-missing`), 1 is held until the indexer links exact workspace versions (CIB-143). (2) They are development-exposed: dev data in either bucket, never moved into an independent heldout set; the v1 heldout labels of the four that were heldout are preserved and excluded from any complete-bucket heldout claim. (3) The complete bucket is expanded with predefined objective eligibility (indexer classification, no accuracy data) and the rank-order sampling and stop rule of the plan; every excluded repository is logged with its reason. (4) Required sample sizes (>= 300 independent occurrences per language, clustering, clustered Clopper-Pearson bounds, heldout independence), precision and recall requirements are unchanged; no repository is selected or excluded by favourable accuracy. (5) Complete and partial accuracy, coverage, abstention and exclusion rates are reported separately.
- **Version and freeze.** Corpus version 2 is the plan `docs/engineering/GATE-B-CORPUS-V2-PLAN.md` with `corpus/split-TypeScript.v2.json` and `corpus/v2/`, frozen with sha256 hashes before any label or score (PROTOCOL A13). Version 1 files are unchanged. Status of the Gate B claim: NOT_VERIFIED for both buckets.

## Addendum 2026-12-08 (CIB-58, founder decision): corpus v3 sampling and statistical protocol
This appends to the record; nothing above is rewritten.
- **Decision.** The founder approved an accuracy-blind redesign of the Gate B sampling budget before any scoring: do not keep 300 symbols because it was recorded; prefer a self-weighting design; do a pre-scoring feasibility and power analysis of raw and effective n; allow a new corpus version with a larger pre-registered draw; preserve the original corpus, labels, splits, exposure records and evidence; account for every prior heldout read and label exposure; freeze budget, selection rules, stopping rules and statistical method before any new accuracy result is read; no adaptive increase until pass; keep precision >= 99% (definition and reference) and reference recall >= 95%.
- **Consequence for section 1.** The table above is exact for ONE one-sided 95% test on independent trials. Under the A11 Holm family of 6 the strictest step needs an effective n of 477 for zero errors, 682 for one, 861 for two and 1,026 for three; the "n_eff 300 supports a zero-error claim" statement therefore holds only at a single 95% test. The effective-n target of 800 is withdrawn: at the strictest step it tolerates one error and gives 25% power at a true error rate of one third of the permitted rate. The effective n is reported with each verdict, not enforced; a power-based sizing rule for the draw replaces it (target 1,767, 80% power at one third of the permitted error rate, Bonferroni alpha). Section 5's statement that the bound is an exact Clopper-Pearson bound on the effective sample is read as approximate for clustered data (A11 item 3); an effective-sample-size approximation is never called an exact clustered interval.
- **Protocol.** `docs/engineering/GATE-B-SAMPLING-PROTOCOL-V3.md` (PROTOCOL A15), parameters `corpus/v3/PROTOCOL-V3-DRAFT.json`, status `DRAFT_PENDING_VALIDATION`: not frozen, labelling and scoring disabled, Gate B NOT_VERIFIED. It reuses the v1 labelled symbols as a nested equal-probability prefix and adopts rules R1 to R4 (revision coupling, exposed repositories never heldout, heldout-motivated indexer changes logged, exact claim scope and the 30.9% non-complete disclosure).
- **Review status.** Labels are agent-adjudicated and HUMAN-UNVERIFIED. The statistical review is AI-assisted and is to be independently reviewed by other AI model families where available and authorised (NOT_RUN; a freeze condition); it replaces the mandatory human-statistician dependency for internal engineering acceptance only. No human statistician has reviewed or approved this.
