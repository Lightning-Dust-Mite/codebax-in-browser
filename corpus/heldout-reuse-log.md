# Heldout reuse log (docs/corpus/PROTOCOL.md section 7)

Every read of a heldout repository beyond fetching and splitting, with date, tool, purpose and whether the result influenced a decision.

| date | tool / revision | scope | purpose | influenced a decision? |
|---|---|---|---|---|
| 2026-12-02 | `corpus_fetch.py` (PRs #24, #29) | all 40 admitted repositories per language, heldout included | fetch trees at the pinned SHAs and record `tree_hash` (independent re-fetch reproduced the hashes) | no |
| 2026-12-02 | `corpus_py_facts.py`, `ts_facts.ts`, `corpus_classify.py` (PRs #25, #26, #30, #31) | whole-corpus extractor validation over all fetched trees, heldout included; aggregate counts only (files, declarations, sites, parse failures, stratum sizes) | find extractor bugs on real data (scope handling, strata definitions, parse behaviour, performance) | yes: extractor and stratifier fixes. No repository selection, split, admitted list or label changed; no symbol was drawn or adjudicated |

Rule from A5: any later read of heldout data (including counting the sampling frame) is entered here before its result is used.
