# ADR-0005: Ground-truth corpus method (status: PROPOSED, CIB-23)

Gate B asks for definition precision >= 99%, reference precision >= 99% and reference recall >= 95% on a "manually validated static
corpus" with >= 300 occurrences per language. This ADR fixes how that corpus is built and what the numbers can honestly claim.
The CIB-11 fixtures (about 20 hand-written symbols) are smoke tests only; no analyzer is selected and no accuracy number is published from them.

## 1. What the numbers can support (decision rule)
Sample sizes below are exact one-sided 95% Clopper-Pearson upper bounds on the error rate (computed in the PR #14 review).

| Errors observed among n answered occurrences | n needed to claim error <= 1% at one-sided 95% confidence |
| --- | --- |
| 0 | 299 |
| 1 | 473 |
| 2 | 628 |
| 3 | 773 |

- With exactly 300 answered occurrences, "precision >= 99%" can be *claimed with 95% confidence* only if there are **zero errors**
  (upper bound 0.994%); 3 errors in 300 (a 99.0% point estimate) has a one-sided upper bound of 2.56%.
- **Decision rule proposed (needs founder acceptance, raised once in the Gate B packet):** a precision gate passes only if the
  one-sided 95% Clopper-Pearson (cluster-adjusted, section 4) upper bound on the error rate is <= 1%. To tolerate up to 3 errors the
  corpus needs **>= 800 answered occurrences per language per metric**; the founder's "300 per language" is therefore a *minimum for MVP1
  smoke*, and the corpus target is 800.
- Alternative the founder may choose instead: a point-estimate gate with the interval reported. A point-estimate pass is then reported
  as "estimated precision X% (95% interval a-b%)", never as "99% precision"; at exactly the threshold it passes only about 65% of the time.
- Recall (>= 95%): zero misses needs n >= 59 references for a one-sided 95% bound; the binding constraint is symbol-level clustering (section 4).
- Per-category results with n ~ 20 (0 errors gives a ~14% upper bound) are descriptive only and never pass/fail evidence.

## 2. Principles
1. **Independence.** Gate B labels are *blind adjudications*: the adjudicator reads the pinned source and decides the target/reference
   set **without seeing any engine's output**. Engine output is used only to *propose* candidate occurrences/targets after the blind label
   exists (to measure agreement) and to prioritise sampling, never as a label source. Hence no scored analyzer helped produce its own answer key.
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

## 3. Label sources
| Source | How | Used for |
| --- | --- | --- |
| `adjudicated` | blind reading of the source by an agent adjudicator; second agent adjudicates a >= 20% random subset blind to the first; inter-adjudicator agreement (Cohen's kappa and raw rate) reported; every disagreement resolved by written rationale | all Gate B labels |
| `proposed_agreed` | engines propose a target and the adjudicator confirms (adjudicator still sees the source first) | efficiency only: not accepted as Gate B evidence on its own |
| `trace` | **removed from this ADR.** Executing repository tests needs its own corpus-time threat entry (network off, no host mounts, no secrets, resource caps, pinned dependencies, VM/container) and cannot serve TypeScript; revisit only with that entry and measured need. The ADR-0002 rule "never execute repository code" stands | n/a |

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
5. Multiple comparisons (2 languages x 3 metrics x several analyzers, selection on dev) are stated; the heldout verdict is evaluated once per frozen candidate.

## 5. Label validation
- Blind labels have an inter-adjudicator agreement report (above) and a **correction log**: a wrong label is fixed in a new corpus version with
  old value, reason and reviewer, never edited in place; all metrics are recomputed and the delta reported. Trigger: any confirmed label error
  in the heldout split forces re-adjudication of that symbol's cluster.
- The old "15% audit of agreed labels" is dropped: at n=45 it cannot show a 1% label error rate (upper bound 6.4%, power to see a 1% rate 36%).
- Engine disagreement and shared blind spots are reported as an *analysis* (per agreement stratum all-agree / split / abstain), not used as labels.

## 6. Schema and scorer consequences
- New labels file format `corpus-labels` v1 (distinct from labels.json v2 and from scorer v3) adds per symbol: `repo`, `sha`, `split`, `category`;
  per label: `source`, adjudication ids; validation enforces one split per repo, disjoint dev/heldout, pinned SHAs and per-repo roots (the corpus has many roots).
- Expected-abstention category (`dynamic/unresolvable`): represented explicitly as "no in-repo target"; an answer is wrong, an abstention is correct.
  Overload groups accept any non-empty subset (ADR-0004), so the overload stratum cannot test binding and does not contribute to precision claims.
- Scorer gains typed, tested confidence-interval and per-category/per-source reporting (Clopper-Pearson, cluster bootstrap), as its own task under CIB-39/CIB-23.
- Constructor policy follows ADR-0004 (UNDECIDED, default class): such occurrences are adjudicated under both readings and reported separately until CIB-31 decides.
- Category list = ADR-0004 rows (import, re-export, path alias, namespace/src layout, overload, constructor, method override/interface, decorated,
  shadowing, missing dependency, dynamic access, non-BMP text) plus plain function and method call.

## 7. Cost model and stop rule
Per language: >= 800 heldout occurrences x blind label (+ symbol-level candidate enumeration for references) + 20% double labelling.
Estimate 1000-1500 label decisions per language beyond the scripted candidate enumeration. If the agent adjudication budget cannot reach 800,
the packet to the founder states the achievable n and the resulting weaker claim (for example n=300 supports only the zero-error claim); the claim
is never upgraded to fit the data.

## 8. Relationship to other records
Serves ADR-0001 falsifier 1 (300 independent occurrences per language) with the same repositories and labels; GitHub-native navigation is
scored against the same heldout labels, which are independent of it by construction (blind source reading). ADR-0003 (analyzer choice) must
not use the heldout split to select.

## Open
Exact TypeScript second candidate-proposal engine (only for `proposed_agreed`); repository selection list and criteria (next task); sandbox
design if `trace` is ever revisited.
