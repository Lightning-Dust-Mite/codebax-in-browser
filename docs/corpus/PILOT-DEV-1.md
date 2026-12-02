# Dev pilot 1: Python, 20 symbols, two blind agent adjudicators (CIB-23)

Evidence for amendment A6. DEV split only; no heldout repository was read or labelled. Data: `corpus/pilot/dev-1/` (20 packets, 20 responses per adjudicator, `draw.json` with the strata and inclusion probabilities that the adjudicators never saw, `report.json` from `corpus_labels.pilot_report`). Code: merged `main` at the time (PRs #32-#43), seed 3125878781, `python3 tools/scorer/corpus_pipeline.py corpus/split-Python.json corpus/fetch-Python.json OUT --size 20`.

## What was done
- The frame (287,145 Python dev symbols with 1 to 150 candidate sites) was drawn with the committed seed, the first 20 symbols of the main order became packets (pi = 20 / 287,145 for every symbol).
- Two independent agents (A and B), each given only the Part A text of `docs/corpus/ADJUDICATION.md`, the 20 packets and the pinned read-only snapshots, labelled every candidate site. They were told not to read any other directory; this is an instruction, not an enforced sandbox (NOT_VERIFIED that neither looked elsewhere).
- All 40 responses parsed with `load_response` and passed `corpus_labels.validated` on the first try (no resubmission).

## Result (342 sites in 20 packets, both adjudicators labelled all of them)
| quantity | value |
| --- | --- |
| labels of the first adjudicator | 33 `target`, 302 `not_target`, 7 `optional` |
| true-reference rate (`target` / sites) | 9.6% (33/342). Four import-binding packets hold 193 of the 342 sites and 4 of the 33 targets; without them 29/149 = 19.5% |
| undecidable sites (first adjudicator) | 6 (1.8%), all in one symbol (`generate_batch`, runtime registry dispatch) |
| raw per-site agreement | 99.4% (340 of 342) |
| Cohen's kappa | 0.973 |
| disagreements | 2, both in `generate_batch` (sibling classes' implementations: `not_target` vs `optional`) |
| wall time per adjudicator for 20 packets | about 2.3 min (A) and 3.0 min (B); about 106k and 116k model tokens (coordinator-reported from the agent run notifications; NOT_VERIFIED from the repository) |

## How to read this (limits, not hedging)
- n = 20 symbols, 342 sites. The kappa is inflated by easy packets: 13 of 20 packets have at most 3 sites and no disagreement is possible on most of them; the two disagreements sit in one symbol. It shows the protocol is executable and unambiguous on typical cases, not that the labels are correct.
- Agreement between two agents of the same model family measures consistency, not truth. Both can be wrong the same way (shared reading of a rule). Only the human spot-check (CIB-33, pending) and a comparison with the existing hand-labelled fixtures can bound label error.
- The adjudicators' `minutes` self-estimates (40 minutes in total) are not measurements; the wall times above are coordinator-reported, not reproducible from the repository. Decisions per hour for a HUMAN adjudicator is not measured at all.
- Every candidate list is the scanner's superset; the pilot cannot show missed references (the scanner would have to be audited against a text search per symbol).

## Findings that change the plan (inputs for A6)
1. **Import-binding declarations are a noise stratum.** 4 of the 20 packets (20%), holding 193 of the 342 sites, were declarations that are `from m import X` bindings (`imported` stratum, 11.7% of the frame). Under ADR-0004 a go-to-definition from a usage goes to the defining module, not to the import line, so the references of such a declaration are only the uses in the same file; both adjudicators treated other files' imports and the class itself as different symbols. Labelling these tests nothing about an analyzer's cross-file behaviour. Recommended A6 rule: keep `imported` declarations out of the pooled frame and report them descriptively (the references of the original symbol are labelled through the original declaration's packet).
2. **Runtime-registry dispatch is undecidable by rule.** `generate_batch` call sites go through a decorator-registered registry; both adjudicators marked all 6 call sites `optional` + `undecidable`. The rate (1.8% overall, but 100% in that symbol) must be reported per stratum; an engine that resolves them is neither rewarded nor penalised.
3. **One rule gap:** an abstract base method and its sibling classes' same-named methods: A labelled the siblings `not_target`, B `optional`. The rule "an override or implementation declaration of the member is optional" applies only to subclasses of the declaring class; siblings are other symbols. The same wording also does not cover the overridden abstract base declaration itself (both adjudicators used `optional`). Clarify in ADJUDICATION.md (follow-up).

Note: `report.json` is `pilot_report` output plus a `disagreement_count` key added by the coordinator. The packets embed about five verbatim source lines per site from third-party repositories, attributed by `repo` and `sha`; their licences were not checked.
4. **High-fan-out symbols hold 89% of the candidate sites** among symbols with candidates (first measured on the Python dev split): the frame, and therefore every claim from the main sample, covers symbols with at most 150 candidate sites, not the usage mass.

## Not done
No TypeScript pilot (the TypeScript frame and the alias closure are not implemented), no adjudication of the descriptive high-fan-out stratum, no comparison with `tests/fixtures/semantic` labels, no human adjudicator.
