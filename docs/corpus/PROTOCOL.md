# Corpus protocol (CIB-23, implements ADR-0005)

Written BEFORE repositories are selected. Changing a rule after labelling starts requires a corpus-version bump and an entry in the log.

## Repository eligibility (all must hold, recorded per repository)
1. Public GitHub repository with an OSI-approved permissive licence (MIT, BSD-2/3, Apache-2.0, ISC) detected by the GitHub API.
2. Primary language Python or TypeScript; at least 5,000 and at most 150,000 lines of that language (excluding vendored, generated and test fixtures).
3. Pinned by a 40-hex commit SHA that is reachable from the default branch at selection time; archived repositories are allowed only if pinned.
4. The repository must be analyzable without executing its code or installing its dependencies (no build step required to read definitions).
5. Selection draws from a written candidate list assembled by a fixed query (stars descending within a language and size band), not by hand-picking; the query, date and result list are committed.

## Split (deterministic, not chosen by hand)
`split(repo) = "heldout"` if the first byte of `sha256("<owner>/<repo>".lower())` is odd, else `"dev"` (`tools/scorer/corpus_split.py`). The rule is fixed before any candidate list exists, so
the split cannot be steered. A repository has exactly one split.

## Minimums per language (ADR-0005 section 4)
Heldout: >= 8 repositories and >= 100 symbols; effective n >= 800 for precision claims. Dev has no minimum beyond usefulness.

## Sampling
Symbols are sampled per ADR-0004 category with a recorded seed and recorded inclusion probabilities; reference candidate sites are enumerated by a lexical/AST scan that does not use any scored analyzer.

## Logs (committed)
Candidate list and query; selection decisions; seed; adjudication log (blind label, second labeller, resolution); correction log; heldout reuse log.
