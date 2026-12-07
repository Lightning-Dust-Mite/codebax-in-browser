# Gate B partial bucket (S2d, first slice): frame, split, sampling, labels and scorer (CIB-153)

Status: **Gate B partial bucket = NOT_VERIFIED.** No label exists. Nothing here is an accuracy result. The synthetic dry run is constructed data and supports no claim. Context: ADR-0016 section 6.2 (conditions before any release claim), ADR-0005 (Gate B method; amendment of 2026-12-07 puts partial outcomes in their own bucket), `founder-test/research/partial-config/REPORT.md` (sample measurements, not Gate B).

## What is measured
SERVED (Tier A) definition precision of repositories whose ONLY partial reason is a package `extends` (`extends-not-relative:<spec>`) that no workspace package inside the snapshot resolves. Abstentions are coverage, never errors and never pooled with the complete bucket. Reference precision and reference recall: **NOT_RUN** (the partial tier serves no references).

## Artifacts
| Artifact | Purpose | State |
|---|---|---|
| `corpus/partial/frame-input-v1.json` | config facts (tsconfig `extends`, workspace package names) for 41 repositories, copied from the research run; no analyser output | committed |
| `tools/scorer/corpus_partial_frame.py` -> `corpus/partial/frame-v1.json` | eligibility filter and frame builder (offline, pure) | 9 members: 1 `eligible`, 8 `candidate_unverified` |
| `tools/scorer/corpus_partial_scan.py` -> `corpus/partial/cache-scan-complete-corpus-v1.json` | offline scan of the 40 cached complete-corpus TypeScript trees for package `extends` (JSONC parsed as data) | committed |
| `tools/scorer/corpus_partial_split.py` -> `corpus/partial/split-v1.json` | split rule and digest, committed before any label | `INSUFFICIENT_FRAME`, provisional |
| `tools/scorer/corpus_partial_sample.py` | site sampling with recorded inclusion probabilities; blind label schema | code and tests; no real draw |
| `tools/scorer/corpus_partial_score.py` | served-precision scorer; synthetic fixture stratum summary | code and tests; no real input |
| `tools/scorer/corpus_partial_dryrun.py` -> `corpus/partial/synthetic-dry-run.json` | SYNTHETIC end-to-end exercise | committed, labelled |

Run: `cd tools/scorer && python3 corpus_partial_frame.py ../../corpus/partial/frame-input-v1.json ../../corpus/split-TypeScript.json` (frame), `python3 corpus_partial_split.py ../../corpus/partial/frame-v1.json` (split), tests `PYTHONPATH=. python3 -m unittest test_corpus_partial_frame test_corpus_partial_split test_corpus_partial_sample test_corpus_partial_score test_corpus_partial_dryrun test_corpus_partial_scan`. Follow-up: the label schema has no `def_alternatives` (overloads, declaration merging) as the complete-bucket schema does; that can only add false errors (conservative). The CI unittest list in `.github/workflows/ci.yml` does not yet name these six modules (workflow files are outside this slice; owner action).

## Eligibility (frame)
A repository enters the frame if some scanned tsconfig has a package `extends` whose package name is not a workspace package of the snapshot (those leave the bucket after S2a). `.` and `..` are relative. Excluded with a stable reason: `in-complete-corpus` (overlap with `corpus/split-TypeScript.json`, for independence), `no-tsconfig-observed`, `config-parse-failure`, `no-package-extends-observed`, `workspace-resolved-only`. `eligible` needs a complete tsconfig scan and a workspace check; otherwise `candidate_unverified` (the research scan is a lower bound, at most 12 tsconfigs per repository, and workspace names were checked for 7 repositories only). Offline facts cannot prove "only partial reason": every member must show exactly its listed `partialReasons` in the indexer (S2b1) before any label (`confirm_with_indexer`).

Result on the research facts: members cheeriojs/cheerio (eligible), fastify/fastify-cli, jestjs/jest, reduxjs/redux-toolkit, shadcn-ui/ui, sindresorhus/got, sindresorhus/ky, sindresorhus/type-fest, typeorm/typeorm (unverified). Difference from the REPORT's list of 8 (needs confirmation, the REPORT's independent review counted shadcn-ui as workspace-only): shadcn-ui/ui is a member because `templates/astro-app` extends `astro/tsconfigs/strict`, which no workspace package of that snapshot provides. Excluded after S2a: date-fns, docusaurus, prisma, astro (workspace-resolved only). zustand and vite and vuejs/core are in the complete corpus; zod too.

## Cached complete-corpus scan (finding for CIB-23, needs indexer confirmation)
All 40 cached trees of `corpus/admitted-TypeScript.json` were scanned offline (`tsconfig*.json` only). 9 show a package `extends` somewhere: Crosstalk-Solutions/project-nomad, Egonex-AI/Understand-Anything, lerna/lerna, lyswhut/lx-music-desktop, socketio/socket.io, styled-components/styled-components, vadimdemedes/ink, xyflow/xyflow, yangshun/tech-interview-handbook. `package.json` is not cached, so workspace-resolved specifiers (for example `@xyflow/tsconfig`, `@tih/tsconfig`) cannot be told apart: all are `candidate_unverified`. If the indexer marks any of them partial, its outcomes cannot stay in the complete bucket (ADR-0005 amendment of 2026-12-07) and the complete-bucket corpus (CIB-23) must be reconciled. They stay excluded from this frame as `in-complete-corpus` (independence); using them would be a separate owner decision.

## Split (ADR-0005 item 2: fixed before any label)
Rule `gateb-partial-split/v1` in `corpus_partial_split.py`: design-exposed repositories (ky, TanStack/query, zustand, ofetch informed the Tier A rule) are always dev; the rest are ranked by sha256 of `gateb-partial-v1|<lower-cased name>`; heldout = the first max(8, ceil(pool / 2)); dev = the rest. SUFFICIENT needs at least 8 heldout and 2 dev repositories. `split_digest` binds rule, members and assignments; labels and samples carry it and the scorer refuses a mismatch.

Current frame: **INSUFFICIENT_FRAME** (8 heldout, 1 dev as computed, assignments provisional, `labelling_allowed` false). Growing the frame changes the rank prefix, so the split is recomputed before any label and frozen when labelling starts.

## Sampling plan
All identifier sites (`ident`, `import_spec`/`export_spec`, `attr` from `ts_facts.ts`) of a split member, served or not. Stratum = repository x kind group (`ident`, `import_spec`, `member`). Within a stratum, a seeded hash order (seed derived from the split digest) gives a simple random sample of `min(N, 60)` sites; `pi = n/N` is stored on each site. A real draw is refused unless the split is final. Real site enumeration needs the pinned trees of the frame members (`corpus_fetch`, cache `$CBX_CORPUS_CACHE`); none of the frame members is cached today, so site frames are NOT_RUN.

## Labels (blind, outside the extension)
Adjudicator packets carry only the site locator and the instruction to resolve against the real base config of the `extends` chain at the pinned sha (no engine answer, tier, `pi` or stratum). A label records `truth` in `definition | external | no_definition | ambiguous`, `def_file/def_line/def_col_cp` for a definition, the split digest, and provenance `{method: blind_adjudication, passes >= 1, blind: true, real_base_config: true}`. Analyser-derived or non-blind labels are rejected.

## Scorer
Join of sampled sites, engine outcomes (`served`, `target`) and labels. Per site: `correct`, `wrong` (wrong target, or a definition served where the real config gives an external or no definition), `unadjudicable` (counted as an error in the bound), `unlabelled` (blocks any bound), `abstained` (coverage). Bound: minimum of Clopper-Pearson on an effective sample size (served-target (repo-qualified) and repository cluster design effect, Kish term, sampling-weight term from the recorded `pi`; also at ICC 0.3), the same Clopper-Pearson centred on the `1/pi`-weighted estimate, and the two cluster-bootstrap percentile bounds, reusing `corpus_stats`; approximate and labelled so. Floors: 300 served labelled sites, 100 distinct served targets, 8 heldout repositories with served sites. Target 0.99, one test at alpha 0.05. Verdict is PASS or NOT_VERIFIED, and the claim scope is "agreement with agent-adjudicated labels". Sites outside the partial heldout split are rejected, which is what prevents pooling with the complete bucket.

## Synthetic fixture stratum (descriptive)
Families `moduleSuffixes`, `rootDirs`, `allowJs`, `sibling_candidates` (ADR-0016 6.2.1). `describe_fixture_stratum` returns counts per family: no bound, no verdict, never fed to the bound. Synthetic repositories (`synthetic/` prefix) and synthetic labels are rejected by the heldout scorer. The fixtures themselves are not authored in this slice (NOT_RUN).

## NOT_RUN / DEFERRED
- Frame expansion beyond the 41 research repositories: NOT_RUN. Budget if done: one unauthenticated GitHub tree API request per candidate against the shared 60/hour core limit (so at most about 60 candidates per hour, minus other users of that limit), file contents from the raw host, from the 1,000-repository `corpus/candidates/ranking-TypeScript.json`; prefer authenticated or cached data. Analysed repository code is never executed.
- Indexer confirmation of `partialReasons` (S2b1): NOT_RUN. Tier A engine outcomes: NOT_RUN. Real site frames, draw, labels, scoring: NOT_RUN.
- Reference precision and recall: NOT_RUN. Synthetic fixtures: not authored.
