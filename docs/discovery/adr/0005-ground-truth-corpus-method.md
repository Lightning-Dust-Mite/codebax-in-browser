# ADR-0005: Ground-truth corpus method (status: PROPOSED, CIB-23)

Gate B needs definition precision >= 99%, reference precision >= 99% and reference recall >= 95% on a manually validated static
corpus of >= 300 occurrences per language. The existing fixtures (CIB-11) are hand-written and tiny (about 20 symbols); they cannot
support those claims and must not be tuned against. This ADR fixes how the real corpus is built so the claims are defensible.

## Principles
1. **Independence.** Labels must not be copied from the analyzer being scored. A label produced by tool X may only score tools
   other than X, or must pass adjudication (below).
2. **Held-out by repository.** Repositories are split into `dev` and `heldout` before any labelling; `heldout` repositories are not used
   to design conventions, the indexer or the analyzer choice. The split and the repository list are committed before labels exist.
3. **Stratification.** Occurrences are sampled per construct category from ADR-0004 (plain call, method call, import, re-export, alias,
   overload, constructor, shadowing, decorator, dynamic/unresolvable) so one easy category cannot dominate the totals. Report per category.
4. **Pinned and reproducible.** Every repository is pinned by 40-hex SHA; tool versions and the sampling seed are recorded; sampling and
   label export are scripts (typed, tested), not hand edits.
5. **Nothing silently dropped.** Abstentions, unresolved and external targets are reported separately from precision (scorer v3 rules).

## Label sources (each label records `source`)
| Source | How | Trust |
| --- | --- | --- |
| `agreed` | >= 3 independent engines (Python: pyright, ty, pyrefly; TS: tsserver plus a second resolver or the TS compiler API) return the same target for a sampled occurrence | candidate; validated by the audit sample below |
| `adjudicated` | engines disagree or a category needs it; the target is decided by reading the source, with a written rationale in the adjudication log | primary; every disagreement in the sample is adjudicated |
| `trace` | Python only, optional: target observed by executing the repository's own test suite in a sandbox with a call tracer | independent of static analyzers; used to estimate analyzer-agreement bias; never executes repository code outside a disposable sandbox (threat model T1) |

## Validation of the labels themselves
- **Audit sample:** a random >= 15% of `agreed` labels per language is re-checked by reading the source. Report the label error rate with
  a binomial interval; if the upper bound exceeds 1% the `agreed` source is not accepted for Gate B and all labels become `adjudicated`.
- **Correction log:** any label found wrong later is corrected in a new version of the labels file, with the old value, the reason and the
  tool/reviewer, never silently edited. Scores are recomputed and the change in each metric is reported.
- **Size:** >= 300 usage occurrences per language in total, from >= 5 repositories per language, >= 40% from `heldout` repositories,
  >= 20 occurrences in each category that the repositories contain (categories with fewer are reported as under-powered, not hidden).

## Who adjudicates (limitation stated up front)
Adjudication is done by the engineering agents under review by an independent reviewer agent, and the founder may spot-check any
label. This is not independent of the build team in the human sense; the claim is "manually validated static corpus" as defined in
the founder requirements only if the founder accepts agent adjudication with a recorded audit sample. This is raised once as part of
the Gate B packet (CIB-33 family) and does not block building the corpus.

## Consequences
- Scorer: extend labels schema (v2 -> v3) with `source`, `category`, `repo`, `split`; keep v2 files readable; scorer stays the single
  scoring implementation (typed, tested).
- No analyzer is selected, and no accuracy number is published, from the CIB-11 fixtures alone.
- Costs: adjudication effort is bounded by sampling (<= ~400 adjudicated occurrences per language); everything else is scripted.

## Open
Exact engine set for TypeScript second resolver; whether `trace` labels are worth the sandbox cost (decide after the first audit sample).
