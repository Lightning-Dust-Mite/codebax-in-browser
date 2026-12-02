# Heldout reuse log (docs/corpus/PROTOCOL.md section 7)

Every read of a heldout repository beyond fetching and splitting, with date, tool, purpose and whether the result influenced a decision.

| date | tool / revision | scope | purpose | influenced a decision? |
|---|---|---|---|---|
| 2026-12-02 | `corpus_fetch.py` (PRs #24, #29) | all 40 admitted repositories per language, heldout included | fetch trees at the pinned SHAs and record `tree_hash` (independent re-fetch reproduced the hashes) | no |
| 2026-12-02 | `corpus_py_facts.py`, `ts_facts.ts`, `corpus_classify.py` (PRs #25, #26, #30, #31) | whole-corpus extractor validation over all fetched trees, heldout included; aggregate counts only (files, declarations, sites, parse failures, stratum sizes) | find extractor bugs on real data (scope handling, strata definitions, parse behaviour, performance) | yes: extractor and stratifier fixes. No repository selection, split, admitted list or label changed; no symbol was drawn or adjudicated |
| 2026-12-02 (planned; to run only after PROTOCOL.md A6 is merged) | `corpus_pipeline.py --count-only --authorised-by A6` at the merged revision (SHA recorded in the result column), with the A6 `FRAME_EXCLUDED_STRATA`: one run per language on the heldout split (`TS_MODULE_DIR` for TypeScript) | heldout repositories: frame counting only (symbols per stratum, excluded shares, high-fan-out site share, per-repository entry counts). No symbol is drawn, listed, packeted or labelled by this run | measure the heldout excluded shares and stratum sizes that A6 items 1 and 3 say can only shrink budgets, and check the section 5 floors (at least 100 heldout symbols and 8 heldout repositories per language) and the per-stratum 20-occurrence rule | to be filled after the run: the counts, the revision, and whether any budget was lowered. Only A6 items 1 and 3 may be decided from these counts (lowering a budget before the first label); no rule, exclusion or cap changes |

Rule from A5: any later read of heldout data (including counting the sampling frame) is entered here before its result is used.
