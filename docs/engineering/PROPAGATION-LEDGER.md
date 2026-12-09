# Propagation ledger

Status: schema recorded 2026-12-08; first row PL-0001 (checkpoint mvp-1.1) added 2026-12-08. Companion to `VERSION-DAG.md` (section 7). Documentation only.

Every time a version branch is created from an upstream checkpoint, brought up to date from its upstream, or receives a fix that originated elsewhere, one row is added in the same PR (or the immediately following docs PR). A row is a record of what happened; it is never edited to change history, only superseded by a new row.

## Schema

| Field | Meaning |
|---|---|
| `id` | Sequential `PL-0001`, `PL-0002`, ... |
| `date` | UTC date the destination change merged |
| `kind` | `checkpoint` (branch created from upstream), `sync` (merge of upstream SHA), `cherry-pick` (single fix), `reconcile` (stacked-PR fix-up after a squash, see below) |
| `source_branch` | Upstream branch |
| `source_pr` | Source PR number(s), or `n/a` |
| `source_commit` | Exact upstream commit SHA (40 hex) used. A moving ref is not a valid value |
| `dest_branch` | Downstream version branch |
| `dest_pr` | Destination PR number |
| `dest_commit` | Resulting commit SHA on the destination (merge commit, or the cherry-pick commit) |
| `versions` | Versions affected, e.g. `1.0 -> 1.1` |
| `jira` | Jira key(s); verified against the live summary (`TICKET-ID-VERIFICATION.md`) |
| `provenance` | For `cherry-pick`: the `(cherry picked from commit <sha>)` line produced by `git cherry-pick -x`. For `sync`: the exact merge command base, `<downstream head before>` |
| `review_ci` | Exact-head review and CI evidence ids for the source SHA and for the destination head |
| `revalidation` | Result per item of `VERSION-DAG.md` 7.5: PASS, FAIL, BLOCKED, NOT_RUN, NOT_VERIFIED |
| `result` | `MERGED`, `CONFLICT_RESOLVED`, `ABANDONED`, or `BLOCKED` plus a one-line reason |

Rules:
- A row never records unfinished downstream work moved upward; such a change is refused, not logged.
- No row may claim `PASS` for a revalidation item that was not run on the exact destination head.
- Squash identifiers apply only after the shared squash mechanism is verified; until then the source commit is the merge commit or the individual commit being propagated.

## Ledger

| id | date | kind | source_branch | source_pr | source_commit | dest_branch | dest_pr | dest_commit | versions | jira | provenance | review_ci | revalidation | result |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| PL-0001 | 2026-12-08 | checkpoint | mvp-1.0 | 55 PRs merged into mvp-1.0 (#236 to #330; head merge is #330) | 8a0f01559c547eee370d25b13690f40d916777d7 | mvp-1.1 | n/a (branch created by the coding agent, not the founder, via `git push`, no PR) | 8a0f01559c547eee370d25b13690f40d916777d7 | 1.0 -> 1.1 | CIB-153 (record), CIB-156 (DAG) | checkpoint: `git push origin 8a0f01559c547eee370d25b13690f40d916777d7:refs/heads/mvp-1.1` (new branch, no force); `git ls-remote` shows mvp-1.1 and mvp-1.0 both at this SHA at creation | source: all 55 PRs merged into mvp-1.0 have an exact-head `OWNER-MERGE-REVIEW head=<PR head> verdict=PASS` record, re-verified 2026-12-08 against each PR's final head; 54 were reviewed before merge, #278 (head `2069aa0131a1e37844f7c9c1f511422aefa4c7be`) was reviewed AFTER merge (retroactive review `retro-review-278`, https://github.com/Lightning-Dust-Mite/codebax-in-browser/pull/278#issuecomment-7507785889), which is not a pre-merge review. PR-head CI of the last merged PR #330 (head `d01ca320cdc565ca57c959166eac371244f5ded2`): 7 of 7 checks SUCCESS. Caveat: no push CI exists on mvp-1.0 (`ci.yml` triggers only on pull_request and push to main), so CI on the exact checkpoint commit `8a0f01559c547eee370d25b13690f40d916777d7` (the merge commit) was NOT_RUN; the evidence is PR-head CI. Destination head equals source (no merge). | revalidation: regression NOT_RUN, golden journeys NOT_RUN, review and CI refresh on mvp-1.1 head NOT_RUN (no downstream change yet) | MERGED: branch created from reviewed checkpoint under founder dev-ahead authorization (`CAMPAIGN_STATE.json` `founder_decisions_2026_12_08b` `dev_ahead` and `founder_decisions_2026_12_08` `dev_ahead_sequential_release`, coordinator workspace, outside this repository); this is a recorded exception to the DAG text that the founder creates the branch and that an agent must not (VERSION-DAG sections 4.3 and 6): the branch was created by the coding agent, not by the founder, under the founder's explicit dev-ahead authorization; the founder has not separately ratified this row (NOT_VERIFIED). READY_FOR_RELEASE false. |
| PL-0003 | 2026-12-09 | cherry-pick | mvp-1.1 | #372, #375 (CIB-25), #373 (CIB-26), merge commits b881acfc, 5371831b, b647f776 (mvp-1.1 head at selection 5a5bf683) | commits 9d9ea51c, ffe21239, c14cb290, 4d09be44, 515f9503 | mvp-1.0 | this PR (working branch `mvp1.0/CIB-25/fix/propagate_wrong_commit_negatives`) | fef4d082044e3b2a98189de91a68583ddbec55c3 (merge commit of #392) | 1.1 -> 1.0 (a 1.0-owned fix and its negatives first merged on mvp-1.1) | CIB-25, CIB-26 (both `[MVP1]`) | `git cherry-pick -x` of the five source commits, listed in order in this PR's commit bodies (`(cherry picked from commit <sha>)`); base `origin/mvp-1.0` 297684b0 | source: all three source PRs merged into mvp-1.1 after exact-head review per the mvp-1.1 merge record (not re-read here: NOT_VERIFIED). Destination: this PR gets its own exact-head review and PR-head CI | revalidation: tsc, biome and vitest results are in the PR body; golden journeys NOT_RUN, hosted push CI on mvp-1.0 head NOT_RUN | MERGED (#392). Completed when PL-0004 was written; no other field changed. Founder direction 2026-12-09 authorizes this 1.0-owned back-port; a later 1.0 to 1.1 sync must reconcile it cleanly. Id PL-0002 (sync) exists only on mvp-1.1 until the next sync; resolve the one-line ledger conflict then. READY_FOR_RELEASE false. |
| PL-0004 | 2026-12-09 | cherry-pick | mvp-1.1 | #363 (CIB-32), #364 (CIB-38), merge commits 2facf945, cc74fe5f (mvp-1.1 head at selection 2d22c6bf) | commits 41fd8477, 0a59061d, 0bc9da96, e563157e, c8ada3ae, 606a6cf0, 81d9e583, 510b93a9, 6ddf8b7f | mvp-1.0 | this PR (working branch `mvp1.0/CIB-32/test/propagate_forged_msgs_yield_budget`) | d9ef5931b3d6eed2a12ae308252264ee39142f4f (merge commit of #394) | 1.1 -> 1.0 (1.0-owned security tests and a test-budget fix first merged on mvp-1.1) | CIB-32, CIB-38 (both `[MVP1]`) | `git cherry-pick -x` of the nine source commits, in order; base `origin/mvp-1.0` fef4d082 | source: merged into mvp-1.1 after exact-head review per the mvp-1.1 merge record (not re-read here: NOT_VERIFIED). Destination: own exact-head review and PR-head CI | revalidation: tsc, biome and vitest results are in the PR body; golden journeys NOT_RUN | MERGED (#394). Completed when PL-0005 was written; no other field changed. Founder direction 2026-12-09. READY_FOR_RELEASE false. |
| PL-0005 | 2026-12-09 | cherry-pick | mvp-1.1 | #362 (CIB-30), merge commit 1ad5b712, plus one commit of #353 (CIB-42, 1.1 ticket): the behaviour-neutral `onPutPhase` test seam | commits 10b9ffd1 (from #353, seam only), 847acf4c, ec0f88b2, 7d423381, f069d3e3 (mvp-1.1 head at selection 8b108b2f) | mvp-1.0 | this PR (working branch `mvp1.0/CIB-30/fix/propagate_superseded_put`) | de420e63401f9f2773e7d4ed05dbad5a99627ba5 (merge commit of #395) | 1.1 -> 1.0 (1.0-owned CIB-30 fix whose superseded-put tests need a phase hook) | CIB-30 (`[MVP1]`); CIB-42 (`[MVP1.1]`) for the seam only | `git cherry-pick -x` of the five commits, in order; base `origin/mvp-1.0` d9ef5931. Decision: only 10b9ffd1 of #353 is taken (29 added lines in shardStore.ts, optional hook, no behaviour without it, byte-identical to mvp-1.1 so the later sync merges it cleanly); #353's tests, ADR-0007 edits and recovery decision are not brought | source: merged into mvp-1.1 after exact-head review per the mvp-1.1 merge record (not re-read here: NOT_VERIFIED). Destination: own exact-head review and PR-head CI | revalidation: tsc, biome, store tests, full suite in the PR body; mutation check: removing the superseded recheck fails 2 of 6 tests in shardStore.tabs.test.ts; golden journeys NOT_RUN | MERGED (#395). Completed when PL-0006 was written; no other field changed. Founder direction 2026-12-09. READY_FOR_RELEASE false. |
| PL-0006 | 2026-12-09 | cherry-pick | mvp-1.1 | #359 (CIB-40), merge commit ee927875 (mvp-1.1 head at selection f6ec1297) | commits 62cbc040, e5706b5f, fbb724d2 (adapted), 1ce99929, plus a local adaptation commit | mvp-1.0 | this PR (working branch `mvp1.0/CIB-40/test/propagate_bundle_isolation`) | 1fba9c76c05c60ee8eb9fb9a6af4230a75c164db (merge commit of #398) | 1.1 -> 1.0 (1.0-owned ADR-0020 bundle-isolation gate first merged on mvp-1.1) | CIB-40 (`[MVP1]`) | `git cherry-pick -x` of four commits, base `origin/mvp-1.0` de420e63. Adapted: (1) fbb724d2 conflicted in `check-built.ts` with 1.1 target-profile and analyzer-host lines; only the isolation block and import were applied (documented in that commit body); (2) `firefox-e2e` removed from `TOOLING_NAMES` because `tools/firefox-e2e` exists only on mvp-1.1 (its in-step test failed otherwise). The sync will conflict on those two spots; resolution is to take the mvp-1.1 side | source: merged into mvp-1.1 after exact-head review per the mvp-1.1 merge record (not re-read here: NOT_VERIFIED). Destination: own exact-head review and PR-head CI | revalidation: lint, tsc, `pnpm build` including check-built (`bundle isolation: 10 files scanned, 0 problem(s)`), bundle-isolation tests, 3 mutants killed, full suite: in the PR body; golden journeys NOT_RUN | MERGED (#398). Completed when PL-0007 was written; no other field changed. Founder direction 2026-12-09. READY_FOR_RELEASE false. |

As of PL-0001 (2026-12-08) the remote version branches are `mvp-1.0` and `mvp-1.1`. `mvp-1.0` was created from `main@5ff3d2b33175e8b7cf47d7da15bca154e7a60b29` (2026-12-07, `VERSIONING-AND-RELEASE.md`) before this ledger existed. Its creation is not back-filled as a row because its review and CI evidence for that SHA was not captured in this schema (NOT_VERIFIED).

## Stacked PRs after a squash (applies after shared squash adoption verified)

Nothing in this section applies while merge commits are the workflow. It applies only after the shared squash-aware gate, runner and verification owned by "New Config Common" are installed and verified (NOT_VERIFIED as of 2026-12-08).

When a parent PR is squash-merged, a child PR stacked on the parent's branch still contains the parent's original commits, which are no longer on the base with the same SHAs:
1. Do not force-push a shared branch. Reconcile with a new commit or a new PR.
2. Retarget the child to the base. Merge the updated base (which now holds the squash commit) into the child branch with a merge commit; git then sees the parent's changes as already applied, or reports conflicts to resolve in a reviewed commit.
3. If the child cannot be reconciled cleanly, open a new PR from a fresh branch off the base and `git cherry-pick -x` only the child's own commits; the old PR is closed with a link, not deleted.
4. Record a `reconcile` row: parent PR and its squash commit as source, child PR, resulting commit.
5. Re-run the revalidation list (`VERSION-DAG.md` 7.5) on the reconciled head; earlier review and CI do not carry over.

Propagation unit after adoption: the squash commit on the upstream (one coherent logical change per PR). Use `git cherry-pick -x <squash sha>` to move it to a downstream and record both commits.

## Sync rule for mvp-1.1

- Merge `origin/mvp-1.0` into `mvp-1.1` regularly through reviewed merge commits on a working branch (never use `mvp-1.1` itself as a PR head), one ledger row per sync recording the exact upstream SHA.
- Never force-push `mvp-1.1`. Never propagate unfinished `mvp-1.1` work into `mvp-1.0`.
- Direction: release-first, merge-back-second (unchanged). Release of 1.1 still needs the founder's separate authorization.
- A sync PR into a non-default version base is NOT_VERIFIED against the owner gate; the owner policy file lists `mvp-1.1` (version `1.1`).
