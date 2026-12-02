# Corpus protocol (CIB-23, implements ADR-0005 and ADR-0004)

Version 1. This file must be merged BEFORE any candidate list is committed. A later change to a rule needs a corpus-version bump and a log entry.

## 1. Order of operations (no step may be reordered; nothing is added, removed or re-ranked after step 5 except by a version bump)
1. Merge this protocol and `tools/scorer/corpus_split.py`.
2. Run the fixed candidate query per language (below), commit the ranked result capped at **N = 60 per language**, with query text and date.
3. Decide eligibility for every candidate **mechanically**, in rank order, with a recorded reason per rejection from the rules in section 2. The split is neither computed nor shown in this step.
4. Admit eligible candidates in rank order until **40 eligible repositories per language** are admitted, or the capped list is exhausted. If fewer than 40 are eligible, extend only by continuing down the same query ranking in fixed batches of 20 (never by hand-adding, re-querying with a changed query, or changing any rule). If the ranking is exhausted, the language is reported as "indicative only, gate cannot pass" (ADR-0005 section 4).
5. Freeze the admitted list (commit). Only now compute the split with `assign_splits` and commit it.
6. Only after step 5 may labelling start.

## 2. Eligibility (all must hold; each measured value is recorded per repository)
1. Licence: a LICENSE file exists at the pinned SHA and its SPDX id (determined by GitHub's licence API for that SHA's file, confirmed by reading the file) is MIT, BSD-2-Clause, BSD-3-Clause, Apache-2.0 or ISC (GitHub's `NOASSERTION` or `other` is rejected).
2. Language: GitHub's primary language equals the target language, and the target-language code lines (non-blank, non-comment, measured with `scc` at a recorded version on the pinned SHA, excluding files marked `linguist-vendored` or `linguist-generated` in `.gitattributes` and paths matching `**/vendor/**`, `**/node_modules/**`, `**/dist/**`, `**/*.min.*`, `**/__generated__/**`) are between 5,000 and 150,000. Test code counts toward the bound.
3. Pinned SHA: the default-branch HEAD commit (40-hex) at the selection date, recorded per candidate at step 3 (extension batches pin HEAD on their own recorded date). Archived repositories are allowed.
4. Readable without execution: at least 80% of the target-language files parse at the pinned SHA, checked without running or installing anything. Python: `ast.parse` succeeds (interpreter version recorded). TypeScript: `ts.transpileModule(source, { reportDiagnostics: true })` returns no syntactic diagnostics (TypeScript version recorded); `.d.ts` files are excluded and `.tsx` files count as TypeScript.
5. Not a fork, template or mirror (GitHub API fields), and no shared root commit with an already admitted repository, checked before the split so heldout code cannot appear in dev.
6. Activity: the last push is within 24 months of the selection date (archived repositories are exempt).
7. Identity: the repository's `full_name` and numeric id at selection time are recorded; the split hashes the recorded `full_name`.

## 3. Candidate query
Per language: `language:<lang> stars:>200` via the GitHub search API, sorted by stars descending, run **once** on the selection date. The full returned ranking (up to the API's 1000-result cap, with numeric repository ids and star counts at query time) is committed at step 2; the first N = 60 form the initial candidate list and extension batches read the NEXT entries of that committed ranking, never re-querying (star counts drift).

## 4. Split (`tools/scorer/corpus_split.py`)
`assign_splits(admitted)`: sort the admitted `full_name`s (ASCII lower-case) by `sha256(name)` hex digest and give the first `ceil(len/2)` to `heldout` and the rest to `dev`. This guarantees at least 20 heldout and 20 dev repositories at the minimum list size, cannot be steered because the order is a hash of names fixed at step 5, and is reproducible. The rule, hash and salt never change to obtain a different split. A repository has exactly one split (validated).

## 5. Minimums and claim targets (ADR-0005 sections 1 and 4)
- **Floor** (below it the interval is reported as indicative and the gate cannot pass): heldout >= 8 repositories and >= 100 symbols per language; dev >= 4 repositories.
- **Cluster-adjustment rule:** the design effect used is the maximum of the symbol-level cluster bootstrap, the repository-level cluster bootstrap and the structural Kish value (ADR-0005), never the lenient symbol value alone.
- **Claim target** (precision/recall gates): effective n >= 800 where effective n = raw n / deff. **Cluster unit:** the symbol for definition and reference metrics, the repository for repo-concentration reporting; **initial ICC 0.1** (replaced by the measured ICC before the verdict is read). With about 20 heldout repositories this typically needs 1600-4000 raw occurrences per language; the claim made is whatever the effective n supports (ADR-0005), never upgraded.

## 6. Sampling and labelling rules carried over from ADR-0005
- Symbols sampled per ADR-0004 category with a recorded seed and recorded inclusion probabilities. **Feasibility check:** if the heldout repositories contain fewer than 20 occurrences of a category (for example non-BMP text, path alias, namespace/src layout), that category is reported as an under-powered, descriptive-only stratum.
- Reference candidate sites are enumerated by a lexical/AST scan that uses no scored analyzer.
- Labels are blind adjudications; >= 20% are double-labelled blind; `proposed_agreed` labels are dev-only and excluded from Gate B and heldout claims; disagreements are resolved with written rationale.
- The heldout split carries the Gate B claim; any use of heldout for a selection decision is entered in the reuse log (including the native-navigation comparison).

## 7. Logs (committed)
Candidate query and result; per-candidate eligibility decisions with measured values and tool versions; admitted list; split; seed and inclusion probabilities; adjudication log; correction log; heldout reuse log.

## 8. Amendments (dated; each applies before any split or label exists)
- **2026-12-02, A1 (measurement feasibility).** The eligibility run rejects, without downloading, any repository whose GitHub-reported size exceeds 100,000 KB (`SIZE_CAP_KB` in `corpus_eligibility.py`). Such repositories almost always exceed the 150,000-line bound, and the single Intel Mac host cannot afford to fetch and scan them. Consequence: a large repository whose code lines would in fact be under 150,000 (for example one with big binary assets) is excluded; the rejection is recorded with its reason, so the effect is auditable. The cap is applied identically to every candidate and before any split exists.
- **2026-12-02, A2 (batch size).** Candidates were measured in batches larger than 20 (60, then 200 Python and 240 TypeScript) down the same committed ranking. Admission (`corpus_admit.py`) takes the first 40 eligible in rank order, so the admitted set is the same as with batches of 20; the extra measured records past the 40th admitted repository are kept in the log and not used.
- **2026-12-02, A3 (shared root).** A repository whose root commit equals that of an already admitted, higher-ranked one is skipped (one Python case in this run), implementing the "no shared root commit" rule mechanically.
