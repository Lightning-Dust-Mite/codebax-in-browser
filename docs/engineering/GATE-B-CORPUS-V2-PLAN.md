# Gate B corpus v2 plan: evidence-based reclassification and complete-bucket expansion (CIB-153 / CIB-23)

Status: **PLAN FROZEN by the commit that adds this file and `corpus/v2/PLAN-MANIFEST.v2.json`. No label, draw or score exists or is produced by this work.** Gate B stays **NOT_VERIFIED** for both buckets. Nothing here is an accuracy claim.
Authority: founder decision of 2026-12-08 (`founder_decisions_2026_12_08.gateB_corpus` in `CAMPAIGN_STATE.json`); recorded in ADR-0005 and ADR-0016 addenda and PROTOCOL amendment A13. Indexer revision used: `bc853d875b8fd32a4184632ec9f9569519051377` (`origin/mvp-1.0` after PR #311). The classification records themselves come from the PR #311 run at `ba653d3`; `git diff ba653d3 bc853d87 -- apps/extension/src/indexer` is empty, so the records are valid for `bc853d87`.

## 1. What did not change (preserved verbatim)
- Corpus version 1 files are untouched: `corpus/split-TypeScript.json`, `admitted-TypeScript.json`, `heldout/*`, `heldout-draw-plan.json`, `partial/*-v1.json`, `eligibility/*`, `candidates/*`. Their sha256 are in `corpus/v2/PLAN-MANIFEST.v2.json` and guarded by a unit test.
- The original assumption ("all 9 stay in the complete bucket") and its failure are kept as recorded: `docs/engineering/evidence/CIB-23/complete-bucket-config-data/` (PR #311: **FAIL**, 0 of 9 complete) and `.../complete-bucket-partial-check/` (PR #295).
- The 4 TypeScript heldout repositories among the nine (Understand-Anything, lerna, lx-music-desktop, socket.io) keep their v1 blind labels unchanged. This work did not open, count or score them.
- Python corpus: unchanged (no Python repository is reclassified). Precision (>= 99%, definition and reference) and recall (>= 95%) requirements, >= 300 independent occurrences per language, clustering, clustered Clopper-Pearson bounds and heldout independence (ADR-0005, PROTOCOL A11) are unchanged.

## 2. Predefined rules (fixed before any v2 classification of a new repository, label or score)
All rules are pure functions of recorded data (`tools/scorer/corpus_v2.py`, tested in `test_corpus_v2.py`). **Classification is a function of the indexer revision**: the same inputs and revision always give the same bucket; a new revision requires a new classification run and a new dated record. No accuracy datum, label or scorer output is an input to any rule (never select or exclude by favourable accuracy).

### 2.1 Complete bucket eligibility
A repository is complete-bucket eligible only if **both** hold:
1. the corpus protocol section 2 eligibility (licence, size, parse rate, activity, not fork, no shared root; `docs/corpus/PROTOCOL.md`), already measured per candidate in `corpus/eligibility/*.json`; and
2. the indexer (`planProjects` over the pinned snapshot with its `package.json`/`pnpm-workspace.yaml` data, no execution) reports `buildPartial = false`: every config of the snapshot is resolvable in-snapshot.
A v1 repository not yet classified by the indexer is `complete_unverified`: it is **not** a v2 complete member for any claim until a record exists (section 6, NOT_RUN).

### 2.2 Partial bucket frame (existing S2 rule, ADR-0016 6.2, S2-PLAN "Gate B partial bucket (S2d)", `corpus_partial_frame.py`, applied literally)
A repository is a frame member only if it is partial **only** because of a package `extends` that no workspace package of the snapshot resolves: the indexer's reasons are exactly `extends-not-relative:<spec>` (no other reason string, no allowance for derived reasons such as `extends-refused` is added), the offline rule `decide()` gives `eligible` or `candidate_unverified`, and its external reasons equal the indexer's (`confirm_with_indexer`). A repository whose package `extends` are all workspace packages the indexer cannot link is `hold_pending_indexer_revision`: neither complete nor a frame member until the indexer revision changes. Everything else is `excluded` with a stable reason code. A repository is never discarded merely because the indexer yields partial.

### 2.3 Exposure and split
- A repository whose snapshot or classification informed a decision (Tier A design: ky, TanStack/query, zustand, ofetch; or the nine, studied by the PR #295/#311 evidence and, for four of them, labelled as v1 heldout) is **development-exposed**: always `dev`, never in an independent heldout set, in either bucket, in any corpus version.
- Complete bucket: every v1 assignment of a retained repository is **frozen** (never re-ranked; `assign_splits` is not re-run on a larger list). Newly admitted repositories are split among themselves: sort by `sha256("gateb-complete-v2|" + lower-cased name)`, the first `ceil(k/2)` are heldout, the rest dev.
- Partial bucket: unchanged rule `gateb-partial-split/v1` (`corpus_partial_split.assign`), now over the extended member list.
- Heldout needs >= 8 repositories and >= 100 symbols per language per bucket (ADR-0005 section 4.5).

### 2.4 Sampling procedure (complete-bucket expansion)
- **Candidate frame**: `corpus/v2/expansion-queue-TypeScript.v2.json`: the PROTOCOL-measured-eligible candidates of `corpus/eligibility/TypeScript-batch{1,2}.json` ranked after the last v1 rank examined (188), in rank order, from the committed 1,000-repository ranking (`stars:>200`, 2026-12-02): 34 candidates (ranks 189 to 299), pinned shas and root commits recorded, none sharing a root commit with any v1 admitted repository (checked against all 40, the nine included). If the queue is exhausted before the target is met, continue down the same ranking in batches of 20 under the unchanged PROTOCOL rules (PROTOCOL step 4); never hand-add.
- **Stop rule (fixed before any queue classification)**: admit the first 9 queue members, in rank order, that the indexer classifies complete, so the complete bucket returns to 40 repositories. The stop point never depends on a label or metric.
- **Repository inclusion probability**: 1 for every queue member up to the stop point, 0 beyond. There is deliberately no random repository sampler (rank-order continuation of a committed ranking is deterministic and cannot be steered).
- **Classification of queue members**: complete -> admitted to the complete bucket; package-extends-only -> partial-frame candidate (a repository present in both lists, such as cheerio, is placed by the indexer, never in both); any other reason -> excluded and logged.
- **Site/symbol draw for new heldout repositories**: the committed A6 budgets of `corpus/heldout-draw-plan.json` apply unchanged, with seed `int(sha256('CIB-23|TypeScript|v2'),16) % 2**32` and its own frame, so each new symbol has its own recorded inclusion probability `pi = m/N`; it is combined with the retained v1 sample by weights, never pooled unweighted. Partial bucket: `corpus_partial_sample.py` unchanged (seed derived from the split digest, `pi = n/N` per repository x kind stratum).
- **Retained v1 heldout sample**: after the 4 repositories leave, the v1 main draw restricted to the 16 retained heldout repositories is a simple random sample of the restricted frame conditional on its size (the draw is a hash-ordered prefix), so its inclusion probability is `pi' = n'/N'` with `n'` and `N'` counted over the retained repositories. This needs the per-repository frame counts and an independent statistical review before use (NOT_RUN, section 6). It is expected to leave fewer than 300 main symbols; the shortfall is filled only by the new-repository draw, and the claim is never upgraded to fit the data (ADR-0005 section 7).

## 3. Reclassification of the nine (rule output at indexer `bc853d87`; evidence PR #311)
Machine-readable: `corpus/v2/reclassification-TypeScript.v2.json`. Complete: **0 of 9**. v1 split in parentheses; every one of the nine is `dev_exposed` in v2.

| Repository (v1 split) | v2 bucket | Reason (PR #311 classification) |
|---|---|---|
| Crosstalk-Solutions/project-nomad (dev) | partial frame member | `@adonisjs/tsconfig/*` external; only `extends-not-relative` reasons |
| Egonex-AI/Understand-Anything (heldout) | partial frame member, dev/exposed | `astro/tsconfigs/strict` external. Its v1 heldout labels are preserved and never enter an independent heldout claim |
| lerna/lerna (heldout) | partial frame member, dev/exposed | `@docusaurus/tsconfig` external. Same label preservation |
| styled-components/styled-components (dev) | partial frame member | `@react-native/typescript-config`, `expo/tsconfig.base` external |
| xyflow/xyflow (dev) | partial frame member | `astro/tsconfigs/strict` and `$app/tsconfig` (a SvelteKit-generated alias counted by the rule as non-relative; adjudication against a real base config may be infeasible, flagged for the label stage); `@xyflow/tsconfig/*` resolved in-snapshot |
| lyswhut/lx-music-desktop (heldout) | excluded: `other-partial-reason` | `extends-refused` in addition to the external root base; the existing rule requires package `extends` as the only reason. May requalify if a later indexer revision stops emitting it for knock-on configs |
| vadimdemedes/ink (dev) | excluded: `other-partial-reason` | `extends-refused` (same) |
| socketio/socket.io (heldout) | excluded: `other-partial-reason` | `extends-refused` and `reference-missing` (4 generated uncommitted `.nuxt/tsconfig.*.json`) |
| yangshun/tech-interview-handbook (dev) | `hold_pending_indexer_revision` | `@tih/tsconfig/nextjs.json` is a workspace package the indexer at `bc853d87` does not link (`workspace:0.0.0`). PR #313 (CIB-143) is now merged (merge commit `5807fa6124c4c93e7c5ed3fd97a859081e79f8bc`; `origin/mvp-1.0` at the follow-up `af3a9a912b2af6e9103e1339ff80c4db04a5684c`) and is evidenced to make it complete (`docs/engineering/evidence/CIB-143/`). The re-classification at that indexer revision is recorded in `corpus/v2/reclassification.indexer-5807fa6.json` and in the addendum at the end of this document; it must be re-run at `5807fa61` or later; if complete it returns to the complete bucket as `dev_exposed` (its v1 split is dev) |

Complete bucket v1 -> v2: 40 -> 31 retained (15 dev, 16 heldout, `corpus/split-TypeScript.v2.json`), all `complete_unverified` pending the classification run, plus expansion to a target of 40 (9 new).
Partial frame: `corpus/v2/partial-frame.v2.json`: 14 members (v1 frame 9, plus 5 entrants); `corpus/v2/partial-split.v2.json`: rule `gateb-partial-split/v1`, **SUFFICIENT** (8 heldout, 6 dev, all 6 exposed repositories forced dev), `labelling_allowed = false` (indexer confirmation of the 8 v1 candidate members and the scans are still outstanding).

## 4. Exclusion log schema (`corpus/v2/exclusion-log-TypeScript.v2.json`)
One entry per excluded or held repository at any stage, never deleted, only appended in a new dated version: `repo`, `sha`, `stage` (`reclassification` | `queue-classification` | `eligibility`), `bucket_excluded_from[]`, `code` (stable: `other-partial-reason`, `workspace-link-unproven`, `frame-rule:<reason>`, `indexer-frame-mismatch`, `shared-root-commit-with-admitted`, `not-reached-by-stop-rule` and the PROTOCOL section 2 reason codes), `detail`, `evidence` (path), `indexer_revision`, `rerun_when`. The expansion queue records repositories not reached because the stop rule fired (`not-reached-by-stop-rule`), so every candidate has exactly one outcome. Current entries: 4 (lx-music-desktop, ink, socket.io, tech-interview-handbook).

## 5. Reporting template (strata never pooled)
| Quantity | Complete bucket | Partial bucket (Tier A served) |
|---|---|---|
| Heldout repositories / symbols / answered occurrences | n, effective n | n, effective n |
| Definition precision, one-sided clustered CP bound | value, bound, errors | value, bound, errors |
| Reference precision / recall | per ADR-0005 | NOT_RUN (nothing served for references) |
| Coverage (answered / eligible sites) | % | % |
| Abstention rate | % | % |
| Exclusion rate (repositories excluded / candidates classified, with codes) | % | % |
| Label error bound, claim scope | "agent-adjudicated static corpus" | same |
| Verdict | PASS / NOT_VERIFIED | PASS / NOT_VERIFIED |
Dev/exposed repositories are reported only as "dev (descriptive)", never as heldout evidence. Every report names the corpus version (v2), the indexer revision and the manifest hash.

## 6. NOT_RUN and ownership
| Step | State | Exact steps |
|---|---|---|
| Indexer classification of the 31 retained v1 repositories | NOT_RUN | Fetch `package.json`/`pnpm-workspace.yaml` config data per `docs/engineering/evidence/CIB-23/complete-bucket-config-data/fetch_config_data.py.txt` (network: codeload tarballs at the pinned shas, token-less), then run the `harness.test.ts.txt` harness (`planProjects`) at the recorded indexer revision, store the per-repo records, and run `corpus_v2.classify`. Any non-complete result is reclassified by the same rule and logged |
| Classification of the 34 expansion candidates and admission of 9 | NOT_RUN | Fetch each tree with `corpus_fetch.py` (network, `$CBX_CORPUS_CACHE`; none is cached), same harness, walk the queue in rank order to the stop rule, then `corpus_v2.split_expansion` on the admitted names. Commit admitted list, split and exclusion entries (Freeze 2) before any label |
| Partial frame growth beyond 14 members and indexer confirmation of v1 candidate members | NOT_RUN | Same harness on the pinned trees; unauthenticated GitHub API budget 60 requests/hour, prefer cached or authenticated data |
| Re-run at a new indexer revision (for example CIB-143 / PR #313 for tech-interview-handbook) | PARTIAL: tech-interview-handbook re-classified at `5807fa61` (addendum below, `corpus/v2/reclassification.indexer-5807fa6.json`); the other 8 and the regenerated v2 outputs and manifest remain NOT_RUN | `python3 corpus_v2_build.py <repo> <indexer sha> <run sha>` after replacing the records; the outputs and manifest are regenerated into a new dated version, v2 files kept |
| Restricted v1 heldout inclusion probabilities and symbol counts of the 4 removed repositories | NOT_RUN | Requires a heldout read first: an entry for it is already planned in `corpus/heldout-reuse-log.md` (appended 2026-12-08); statistical review before use |
| New heldout draws, blind labelling, scoring, human spot-check (CIB-33) | NOT_RUN | Blocked until Freeze 2 and the independent statistical review |
| CI unittest list (`.github/workflows/ci.yml`) must name `test_corpus_v2` and the six partial-bucket modules | owner action | Protected path, not edited here |
Two freezes: **Freeze 1** (this PR): rules, queue, stop rule, salts, seeds, v1 hashes, the nine reclassified. **Freeze 2** (a later PR, before any label): the rule outputs (admitted list, final complete split and digest, final partial frame and split). A change to any rule after Freeze 1 needs a new corpus version and a log entry. Reproduce this PR's data: `cd tools/scorer && python3 corpus_v2_build.py ../.. <indexer sha> <run sha>` (needs the corpus cache for the nine) and `PYTHONPATH=. python3 -m unittest test_corpus_v2`.

## Addendum 2026-12-08 (CIB-153 follow-up): tech-interview-handbook re-classified at the PR #313 indexer revision
Appends to the record; no earlier line is rewritten, the frozen v1 files and the frozen `corpus/v2/*.v2.json` records (including `PLAN-MANIFEST.v2.json` hashes) are unchanged.
- Revisions: PR #313 merge commit `5807fa6124c4c93e7c5ed3fd97a859081e79f8bc`; `origin/mvp-1.0` when run `af3a9a912b2af6e9103e1339ff80c4db04a5684c` (after #314). `apps/extension/src/indexer` is identical between the #313 head `3f35f5fb` and that revision, so the record is valid for both.
- Input: the existing `docs/engineering/evidence/CIB-143/workspace-exact-version/results-after.json` indexer record (`planProjects` over the PR #311 harness data, cached tree and config-data of the pinned sha `e1d28e88`; read-only, nothing executed, no network, no label opened). Rule: `corpus_v2.classify()` unchanged, a pure function of (indexer record, frame record); no accuracy data.
- **Outcome: `complete`, code `indexer-complete`** (`buildPartial = false`, no reasons); v1 split `dev`. Under the plan rule above it therefore returns to the complete bucket as `dev_exposed`. New dated record: `corpus/v2/reclassification.indexer-5807fa6.json` (supersedes the `hold_pending_indexer_revision` classification at `bc853d87` for this repository only).
- Bucket membership files (`corpus/split-TypeScript.v2.json`, `reclassification-TypeScript.v2.json`, `exclusion-log-TypeScript.v2.json`, partial frame and split, manifest) are NOT changed: they are Freeze 1 outputs, and the plan (section 6) says a re-run regenerates them into a new dated version. That regeneration, with the exclusion-log entry closed (`rerun_when` satisfied) and the complete-bucket count 31 -> 32 retained (15 dev -> 16 dev, 16 heldout), is deferred to the Freeze 2 PR; until then this addendum is the log entry. As a dev/exposed repository it never enters a heldout claim, so no heldout file was read and no `corpus/heldout-reuse-log.md` entry is needed.
- Not done here: the other 8 repositories (their records are identical before and after #313, see the CIB-143 README), the expansion and the labelling remain NOT_RUN.

## Addendum 2026-12-08 (CIB-153 Freeze 2): rule outputs at indexer revision `6a7e3bad`
Appends to the record; Freeze 1 files and `PLAN-MANIFEST.v2.json` are unchanged. New dated files: `corpus/v2/freeze2/*.json` with `MANIFEST.freeze2.json`; recorded inputs and the network log: `docs/engineering/evidence/CIB-153/freeze2/`. No label, heldout file or accuracy datum was opened or used; labelling, draws, scoring, the independent statistical review and the human spot-check remain NOT_RUN.
- **Complete bucket**: 38 repositories (20 heldout, 18 dev; status SUFFICIENT on the >= 8 heldout rule). 28 of the 31 retained stay (frozen v1 split); vitejs/vite, ChromeDevTools/chrome-devtools-mcp and pear-devs/pear-desktop classify `other-partial-reason` and leave; tech-interview-handbook returns as dev_exposed; the stop rule admitted 9 new (queue ranks 194 to 239, 5 heldout and 4 dev by `gateb-complete-v2|`). The total is 38, not the 40 of the Freeze 1 arithmetic, because three retained repositories are not complete; the target of 9 new was kept fixed.
- **Partial frame**: 14 -> 13 members (7 heldout, 6 dev), `INSUFFICIENT_FRAME`: heldout 7 < 8 (short by 1). fastify-cli and jest fail indexer confirmation (`extends-refused`); refined-github (rank 198) enters. `labelling_allowed = false`.
- The cheerio queue entry (rank 225, sha `302777b8`) and the v1 frame member (sha `8eaa0ebc`) pin different commits; both classify package-extends-only, cheerio stays one frame member at its frame pin and is never admitted to the complete bucket.
- vue-vben-admin (rank 189) is `hold_pending_indexer_revision` (`workspace-link-unproven`); it may requalify at a later indexer revision.
