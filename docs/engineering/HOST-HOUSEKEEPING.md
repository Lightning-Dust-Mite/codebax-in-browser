# Host disk housekeeping (CIB-153)

The campaign host is a single machine whose data volume is shared by the campaign worktrees, the heavy lane and other work. This note states the disk policy and who maintains what.

## Policy

* Floor. The heavy-lane admission gate refuses heavy jobs when free space on the data volume is below 100 GiB. That gate is authoritative and housekeeping never lowers or bypasses it.
* Preventive trigger. On every dispatcher tick, if free space is below 115 GiB (the floor plus 15 GiB of headroom), the same bounded reclaim that serves a refused heavy job runs, whether or not a heavy job is pending. The constant is `PREVENTIVE_TRIGGER_BYTES` in `tools/campaign/reclaim.py`, derived from `TIER_BOUNDARY_BYTES` and `PREVENTIVE_HEADROOM_BYTES`.
* Reactive path. When a heavy job is pending and admission refuses it with the disk gate as the only reason, tick runs reclaim to its default target of 110 GiB and asks admission again. This is unchanged.
* Target. A preventive run stops as soon as free space reaches the trigger (115 GiB). A reactive run stops at 110 GiB.
* Bounds. Both paths share one rate limit (one real run per 30 minutes), the 300 second time budget, the removal cap of 400, and the append-only audit log in the lane home. A tick that already ran the reactive reclaim does not run a second one.

## What is reclaimed

Only worktrees that `tools/campaign/reclaim.py` proves safe (verified merged to a remote): campaign-owned `cbx-*` or `codebax-in-browser-repo-*` worktrees that are clean (no changes, no stash, no ignored secret-like file), unlocked, have a HEAD already contained in a remote ref (proven with `git merge-base --is-ancestor`), are not the cwd of any live process, carry no `.lane-keep` marker, and are not used by a not-done lane job. Removal is a plain `git worktree remove`, never forced. The KEEP classes in `reclaim.py` are the full list of what is kept and why.

## What is not reclaimed (worktrees)

* Other projects' data and anything outside the campaign root.
* Evidence, drafts, browser profiles and anything with ignored or sensitive files.
* Dirty, unpushed, locked or active worktrees.

## Host caches (CIB-158)

`tools/campaign/reclaim.py` also cleans a closed list of reproducible caches (`HOST_CACHES`). Each entry is one exact command, skipped when its tool is absent, run with its own timeout and a shared 900 second budget:

| Category | Command |
|---|---|
| homebrew | `brew cleanup` |
| docker-dangling-images | `docker image prune -f` (dangling images only) |
| docker-build-cache | `docker builder prune -f` |
| go-build-cache | `go clean -cache` |
| uv-cache | `uv cache clean` |
| pre-commit-cache | `pre-commit clean` |
| npm-cache | `npm cache clean --force` |

Anything not on that list is refused before it is spawned. The module never runs `rm`. The tick runs these first (a cache is cheaper to regenerate than a worktree) and only while free space is below the run's target, in the same preventive/reactive run, under the same 30 minute rate limit. A failure or timeout of one category is recorded and never stops the next category, the worktree reclaim or the tick. Each command runs by absolute path with a scrubbed environment (only PATH without relative or empty entries, HOME, TMPDIR and LANG) and each timeout is clamped to what is left of the shared 900 second budget. Cache cleanups (`pre-commit clean`, `brew cleanup`, `docker image prune -f`) can transiently fail another concurrent session mid-run: that is a failure, not data loss. The floor is never lowered or bypassed.

Run by hand (dry-run is the default; `--execute` is what acts, as for `apply`):

    python3 tools/campaign/reclaim.py host-cache                     # list what would run
    python3 tools/campaign/reclaim.py host-cache --execute [--only uv-cache]
    python3 tools/campaign/reclaim.py retention [--min-idle-days 7]  # dry-run; add --execute to remove

## Physical versus logical space

Freed space is always the measured change of `statvfs` on the data volume, taken around each category and each removal, and it is logged per category in the audit log (`host_cache` events). Summed `du` is never used. Measured on 2026-12-16: removing 21 clean worktrees freed only about 1.2 GiB physical, because pnpm hardlinks its store (about 0.5 GiB logical each is not reclaimable), while the reproducible caches freed real space (Homebrew 4.1 GiB, Docker dangling images and build cache 7.2 GiB, go/uv/pre-commit/npm about 4.5 GiB).

## Worktree retention

`retention` removes campaign worktrees that have been idle (directory modification time) for at least `--min-idle-days` (default 7; must be greater than 0), regardless of the free-space target. A candidate must pass every existing check: clean (no tracked change, no unexpected untracked file, no stash, no ignored secret-like file), HEAD contained in a remote ref, no process cwd inside, not used by a not-done lane job, no `.lane-keep` marker, and not `cbx-v2-product`, `cbx-tick` or another protected name. Idleness is the worktree directory's own mtime, which is coarse: editing a file deeper in the tree does not necessarily update it. Expect small physical savings; the command prints the measured figure only after `--execute`, and the `size_estimate` in the audit log is logical size, not space freed.

## Deliberately not touched

* Docker volumes, `docker system prune`, `docker image prune -a`, VirtualBox, MobileSync, Downloads, personal files and credentials.
* Browser profiles, including the founder-test profile, and ports 9333, 9339, 9340, 3333 and 9350.
* Other projects' artifacts and support directories (for example another project's preview-execution output and its application-support directory). They can dominate growth, but they are outside this campaign's ownership: other projects' artifacts are out of scope and are reported, not deleted.

## Evidence: the 2026-12-13 and 2026-12-14 incident

Free space on the data volume fell from 107 GiB to 76 GiB over a few hours. About 30 GiB of the loss was not campaign data. A stale, gitignored Rust build target directory of 37.3 GiB in another checkout was removed, and free space returned to 116 GiB. Nothing reclaimed campaign worktrees proactively and repair began only after a heavy job was blocked, which is the gap the preventive trigger closes for campaign-owned data. It does not cover the non-campaign cause: a build target directory in another project's checkout is outside this campaign's ownership and is reported, not deleted.
