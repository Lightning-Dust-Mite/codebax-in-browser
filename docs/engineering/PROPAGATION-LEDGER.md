# Propagation ledger

Status: schema recorded 2026-12-08; ledger is empty. Companion to `VERSION-DAG.md` (section 7). Documentation only.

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
| (no entries) | | | | | | | | | | | | | | |

No version branch other than `mvp-1.0` exists on the remote as of 2026-12-08, and `mvp-1.0` was created from `main@5ff3d2b33175e8b7cf47d7da15bca154e7a60b29` (2026-12-07, `VERSIONING-AND-RELEASE.md`) before this ledger existed. That creation is not back-filled as a row because its review and CI evidence for that SHA was not captured in this schema (NOT_VERIFIED).

## Stacked PRs after a squash (applies after shared squash adoption verified)

Nothing in this section applies while merge commits are the workflow. It applies only after the shared squash-aware gate, runner and verification owned by "New Config Common" are installed and verified (NOT_VERIFIED as of 2026-12-08).

When a parent PR is squash-merged, a child PR stacked on the parent's branch still contains the parent's original commits, which are no longer on the base with the same SHAs:
1. Do not force-push a shared branch. Reconcile with a new commit or a new PR.
2. Retarget the child to the base. Merge the updated base (which now holds the squash commit) into the child branch with a merge commit; git then sees the parent's changes as already applied, or reports conflicts to resolve in a reviewed commit.
3. If the child cannot be reconciled cleanly, open a new PR from a fresh branch off the base and `git cherry-pick -x` only the child's own commits; the old PR is closed with a link, not deleted.
4. Record a `reconcile` row: parent PR and its squash commit as source, child PR, resulting commit.
5. Re-run the revalidation list (`VERSION-DAG.md` 7.5) on the reconciled head; earlier review and CI do not carry over.

Propagation unit after adoption: the squash commit on the upstream (one coherent logical change per PR). Use `git cherry-pick -x <squash sha>` to move it to a downstream and record both commits.
