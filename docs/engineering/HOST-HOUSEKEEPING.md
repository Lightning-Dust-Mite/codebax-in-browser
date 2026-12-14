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

## What is not reclaimed

* Other projects' data and anything outside the campaign root.
* Evidence, drafts, browser profiles and anything with ignored or sensitive files.
* Dirty, unpushed, locked or active worktrees.

## Operator-maintained caches

Host-wide disposable data is outside the dispatcher's authority and is maintained by the operator session on the host: package-manager and browser caches, and stale generated build output of other checkouts. Review it by size when free space trends down and the campaign worktrees are not the cause.

## Evidence: the 2026-12-13 and 2026-12-14 incident

Free space on the data volume fell from 107 GiB to 76 GiB over a few hours. About 30 GiB of the loss was not campaign data. A stale, gitignored Rust build target directory of 37.3 GiB in another checkout was removed, and free space returned to 116 GiB. Nothing reclaimed campaign worktrees proactively and repair began only after a heavy job was blocked, which is the gap the preventive trigger closes for campaign-owned data. It does not cover the non-campaign cause, which is why the operator-maintained caches above are named here.
