# Proposal: a bounded disk-reclaim step for the shared agent environment (for New Config Common)

Status: proposal to the owner of the shared `coding-agent-environment`. Origin: CIB-153 (campaign infra). Nothing here changes
`memory-admission.py`, `disk-admission.py` or any threshold.

## Problem (measured 2026-12-10)

Heavy admission was refused for hours because free space on the data volume was 98.2 GiB against the 100 GiB `low` tier boundary of the
disk gate. The campaign had left about 359 git worktrees under `~/lightning-dust-mite` (`cbx-*` and `codebax-in-browser-repo-*`), each
with roughly 50 MiB of really unshared `node_modules`. Removing 295 clean, remote-contained worktrees with `git worktree remove`
(no `--force`) freed 11.7 GiB, measured by `statvfs`, after which the heavy lane resumed by itself. Until then only a human freeing space
could unblock the campaign.

## Proposal

Adopt the workflow implemented in the codebax repo (`tools/campaign/reclaim.py`, wired into the existing `tick.py`) as a shared, reusable
step. The step is invoked by an existing dispatcher tick; it adds no watcher, daemon or scheduler.

1. Trigger. Only when a heavy job is pending and the admission answer is a refusal whose every `reason:` names the disk gate. Any other
   reason (memory pressure, swap, lane cap) means no reclaim. After a reclaim, admission is asked again and the existing lane runner
   resumes the job; admission itself is unchanged and stays authoritative.
2. Classification of each worktree of the repository (read-only):
   - `KEEP_ACTIVE`: a live process has its cwd inside it (`lsof -d cwd`), it is `git worktree lock`ed, or it has a protected name
     (`cbx-tick`, `cbx-v2-product`, `cbx-ext-run3`, anything containing `founder-test`). An unreadable process table keeps everything.
   - `KEEP_ACTIVE` also covers lane jobs (CIB-153 follow-up). A lane job is registered in the lane registry
     (`$CODEBAX_LANE_HOME/jobs.json`, default `~/.cache/codebax-lane/jobs.json`) long before the lane runner starts it, so `lsof` sees
     nothing while it is paused, ready or waiting for a retry. A worktree is kept (reason `lane-job`) when it is, or contains, the `cwd` of a
     job whose `done` is not true (paused, ready, retry, running and failed all count), or when it contains any absolute argv element or
     `KEY=VALUE` value of such a job; a deep value such as `EXT_DIR=<worktree>/apps/extension/.output/chrome-mv3` protects the whole
     worktree. If `jobs.json` exists but cannot be read or parsed, EVERY worktree is kept (reason `lane-state-unreadable`) and the run is
     audited as `lane_state_unreadable`. If the file does not exist there are no lane jobs and this rule protects nothing (a fresh machine
     has none). A plain file `.lane-keep` at a worktree root keeps that worktree (reason `keep-marker`), for a human who wants a worktree
     kept without a registered job. The lane state and the marker are read again immediately before each removal, so a job registered
     between classification and removal skips the worktree.
     Incident that motivated it: during the 2026-12-10 manual cleanup, which used the same classification rules, the worktree
     `cbx-dispatch-live`, the cwd of the paused lane job `golden-python-g1`, was removed because no process had it as cwd; it was restored
     by hand.
   - `KEEP_DIRTY`: `git status --porcelain --untracked-files=normal` is non-empty, or `git stash list` is non-empty (the stash is
     shared by all worktrees of a repository, so any stash keeps all of them), or `git status --porcelain --ignored` lists an ignored
     file named `.env*`, `*.pem`, `*.key`, `credentials*` or `secrets*` (reason `ignored-sensitive`). Removing a worktree also deletes
     its ignored files, so a local `.env` would be lost; the tool refuses rather than deletes them. Coverage limit: an ignored
     directory is listed as one entry, so an ignored sensitive file inside ANY ignored directory (`dist/`, `.output/`, `build/`,
     `node_modules/`) is not scanned and is deleted with the worktree. `node_modules/` is intentionally exempt, and `dist/` and
     `.output/` are regenerable build output. The scan is not exhaustive; a team that wants full coverage can use the stricter
     `git ls-files -oi --exclude-standard` (excluding `node_modules/`).
   - `KEEP_UNPUSHED`: HEAD is not an ancestor of any `refs/remotes/*` ref, proven with `git merge-base --is-ancestor`.
   - `RECLAIMABLE`: none of the above. A missing directory is `MISSING` and is not touched.
3. Removal: `git worktree remove <path>` only, never `--force`, oldest first by worktree directory mtime. Cleanliness (including the
   ignored-secret scan), the lock, liveness and remote containment of the live `git rev-parse HEAD` (not the HEAD recorded at
   classification) are re-checked immediately before each removal; a changed answer skips that worktree and is audited, and a moved,
   uncontained HEAD is audited as `skipped_head_moved` (KEEP_UNPUSHED).
4. Measured-delta rule: freed space is the change of `os.statvfs` on the data volume taken around each removal. Sizes (`du`-style sums)
   are recorded only as an estimate, because APFS clones share blocks and a sum overstates what is freed. Stop at the target free space
   (default: tier boundary plus 10 GiB headroom, 110 GiB), at the time budget (default 300 s), or at a removal cap (default 400).
5. Audit log: append-only JSONL at `~/.cache/codebax-lane/reclaim-audit.jsonl` with timestamp, path, branch, head, size estimate,
   measured delta, event (`removed`, `skip`, `remove_refused`, `would_remove`).
6. Bounds: dry-run unless `--execute`; at most one execute per 30 minutes (state file `reclaim-state.json`, written before the run);
   scope limited to direct children of the campaign root with the campaign naming.
7. Never touched: the main checkout, other repositories, chrome profiles, ports 9333/9339/9340/3333/9350, any process, other
   sessions' scratchpads, caches, and any worktree outside the scope above.

For central adoption: lift the classifier and remover into a shared script parameterised by repository, root, name prefixes, protected
names and audit path; keep the tick call site thin (`admit` then `reclaim` then `admit`).

## Other reclaimable categories measured but NOT touched

| Location | Size | Decision |
|---|---|---|
| `~/.cache` | 9.7 GiB | keep: codebax-toolchain browsers and lane state |
| `~/Library/Caches` | 8.8 GiB | not touched; owner decision |
| `/private/tmp/claude-501` | 9.7 GiB | session scratchpads of this and other sessions: only the owning session may prune |
| 44 dirty worktrees | n/a | some hold staged or modified tracked files: never auto-removed |

## Verification in the codebax repo

`python3 -m unittest test_reclaim` and `test_tick` in `tools/campaign` (throwaway git repository fixture; each guard mutation-checked,
see the PR body). CI does not yet run `test_reclaim`: see `ci-unittest-additions-reclaim.md`.
