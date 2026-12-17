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

Anything not on that list is refused before it is spawned. The module never runs `rm`. The tick runs these first (a cache is cheaper to regenerate than a worktree) and only while free space is below the run's target, in the same preventive/reactive run, under the same 30 minute rate limit. A failure or timeout of one category is recorded and never stops the next category, the worktree reclaim or the tick. Each command runs by absolute path with a scrubbed environment (only PATH without relative or empty entries, HOME, TMPDIR and LANG) and each timeout is clamped to what is left of the shared 900 second budget. The scrubbed environment also means custom cache locations (`HOMEBREW_CACHE`, `GOCACHE`, `UV_CACHE_DIR`, `XDG_CACHE_HOME`, `npm_config_cache`, `PRE_COMMIT_HOME`) are ignored, so a cleanup may act on the tool's default location rather than the one a session uses. Cache cleanups (`pre-commit clean`, `brew cleanup`, `docker image prune -f`) can transiently fail another concurrent session mid-run: that is a failure, not data loss. The floor is never lowered or bypassed.

Run by hand (dry-run is the default; `--execute` is what acts, as for `apply`):

    python3 tools/campaign/reclaim.py host-cache                     # list what would run
    python3 tools/campaign/reclaim.py host-cache --execute [--only uv-cache]
    python3 tools/campaign/reclaim.py retention [--min-idle-days 7]  # dry-run; add --execute to remove

## Physical versus logical space

Freed space is always the measured change of `statvfs` on the data volume, taken around each category and each removal, and it is logged per category in the audit log (`host_cache` events). Summed `du` is never used. Measured on 2026-12-16: removing 21 clean worktrees freed only about 1.2 GiB physical, because pnpm hardlinks its store (about 0.5 GiB logical each is not reclaimable), while the reproducible caches freed real space (Homebrew 4.1 GiB, Docker dangling images and build cache 7.2 GiB, go/uv/pre-commit/npm about 4.5 GiB).

## Worktree retention

`retention` removes campaign worktrees that have been idle (directory modification time) for at least `--min-idle-days` (default 7; must be greater than 0), regardless of the free-space target. A candidate must pass every existing check: clean (no tracked change, no unexpected untracked file, no stash, no ignored secret-like file), HEAD contained in a remote ref, no process cwd inside, not used by a not-done lane job, no `.lane-keep` marker, and not `cbx-v2-product`, `cbx-tick` or another protected name. Idleness is the worktree directory's own mtime, which is coarse: editing a file deeper in the tree does not necessarily update it. Expect small physical savings; the command prints the measured figure only after `--execute`, and the `size_estimate` in the audit log is logical size, not space freed.

## Preview artifact retention (CIB-158 follow-up)

Measured 2026-12-17: the merged mechanism worked (the tick's preventive run executed and `brew cleanup` freed 1.07 GiB) but then stopped at "no more candidates". The remaining growth was in another project's preview-execution directory under the campaign root (about 12 GiB of per-run `node_modules` over roughly 226 run directories and about 1.4 GiB of `.terraform/providers`, growing about 5 GiB per hour while that project was active), which the host-cache allowlist does not cover. Housekeeping also ran only when someone invoked `tick.py`, and free space moves by about 2 GiB through lazy APFS reclamation, so 98 to 100 GiB is unstable against the 100 GiB floor and the 115 GiB target was never reached.

`preview-retention` removes only two reproducible kinds of directory under the preview root (default `~/lightning-dust-mite/preview-execution`, `--preview-root`):

* a `node_modules` directory whose parent directory holds `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock` or `npm-shrinkwrap.json`;
* a `.terraform/providers` directory whose run directory holds `.terraform.lock.hcl` (only `providers`, not `.terraform`).

Every candidate must satisfy all of:

* Idle for at least `--min-idle-hours` (default 12, must be greater than 0 and not NaN). Activity is the newest modification time over the lockfile directory, the artifact directory, `node_modules/.package-lock.json`, the artifact's own top two levels (`node_modules/*` and `node_modules/*/*`, since an install or update touches them) and a bounded recursive scan (6 levels below the first-level directory, 5000 entries in total) that skips every `node_modules` and `.terraform/providers` subtree and never follows a symlink. The scan root is the whole first-level directory under the preview root that contains the candidate, so for `run1/apps/web/node_modules` a fresh `run1/src/live.log` counts (deliberately conservative: a big shared first-level directory such as `pf` usually hits the bound and is kept). A scan that hits either bound, or an error, counts as active (nothing is removed). A single directory mtime is not used: editing a file deeper in the run (`src/*`, a log) counts. The same function runs when the candidate is found and again right before removal.
* No process has its cwd inside, and no process command line names, the artifact or ANY ancestor directory of the lockfile directory that is strictly below the root (whole path components, so `run1` does not match `run1-b`). `lsof` and `ps` only see this user's processes, so a process of another user is invisible. The process table fails closed: a non-zero `lsof` exit status, a timeout or a failing `ps` means nothing is removed, with exactly one benign exception, `lsof` status 1 with empty stdout while `ps` lists at least one process.
* Not under any directory whose name contains `ridge-foundation-aM3vK8fI` (LDM evidence) and no path containing a keep substring (the artifact path contains every ancestor, so a substring on any ancestor protects it). Keep substrings are merged from the built-in constant, `--keep-substring` (repeatable), the `CBX_PREVIEW_KEEP` environment variable (comma separated) and the file `~/.cache/codebax-lane/preview-keep.txt` (the lane home; one substring per line, blank lines and `#` comments ignored). The tick passes no CLI flag, so put the active run's name in that file or the variable for the tick path to honour it. A keep file that exists but cannot be read removes nothing.
* Never reached through a symlink (candidates are checked with `lstat`, symlinks are skipped, the real path must stay inside the real root, and a candidate swapped for a symlink or a file before removal is skipped).
* The root itself must be an absolute path strictly under the home directory (never empty, `/` or the home directory; `--preview-root ""` is an error). A `node_modules` or `.terraform` directly under the root is never a candidate and is not descended into, and the root's own top-level directories (`infra`, `browser`, `evidence`) and everything else (sources, lockfiles, logs, evidence, any other file) are never touched.

Removal is `shutil.rmtree` of that one directory, in oldest-first order, within a time budget (900 seconds) and the removal cap; each removal is audited with the path relative to the root, its logical size, and the measured `statvfs` delta. If `rmtree` fails part way (for example a permission error), the artifact is left partially deleted: it is reproducible by a reinstall, the failure is audited as `preview_retention_error`, and the next run retries it. Physical `statvfs` deltas are the accounting, never `du` sizes. A run takes the same lock file as `housekeeping` (non-blocking: if it is held, the run does nothing), so the tick and the scheduled job cannot double-delete; the lock is replaced only when its PID is dead, or when the PID is alive but the lock is older than 6 hours and that PID's command line no longer contains `reclaim.py` (PID reuse); a live PID whose command line still contains `reclaim.py` keeps blocking however old the lock is; a garbage lock (not JSON, a non-positive or out-of-range PID, a timestamp that is missing, NaN, infinite or in the future) is replaced once older than 3 hours by mtime, so it never blocks forever; and a narrow race between two runs replacing a dead holder's lock remains (the pre-removal recheck makes an overlap harmless).

Never touched by any of this: the EngineeringSupervisor application-support directory, Docker volumes, VirtualBox, MobileSync, Downloads.

The tick turns it on (`host_cache_reclaim` passes `preview_retention=True`): in a preventive or reactive run it follows the host caches and precedes the worktree reclaim, only while free space is still below the run's target, under the same rate limit, and a failure is recorded and never stops the tick.

## Scheduled housekeeping (host-local, Intel Mac only)

    python3 tools/campaign/reclaim.py housekeeping [--execute] [--keep-substring RUN]...

Only when free space is below the preventive target (115 GiB, `PREVENTIVE_TRIGGER_BYTES`) it runs host caches, then preview retention, then worktree retention (idle at least 7 days), sharing one time budget (1500 seconds) and stopping as soon as the target is met. It is dry-run unless `--execute`, appends audit records to the lane home's `reclaim-audit.jsonl`, and always exits 0 (a failure is logged and printed). A lock file (`housekeeping.lock` in the lane home, holding the PID and a timestamp) makes a concurrent run or a duplicate launchd firing do nothing; a valid lock whose PID is gone is replaced; a valid lock whose PID is alive and whose command line still contains `reclaim.py` blocks however old it is (a live PID whose lock is at least 6 hours old is replaced only when its command line can be read through `ps` and does not contain `reclaim.py`, which is treated as PID reuse; if `ps` cannot read the command line, or prints nothing, the lock is kept); only a garbage lock (not JSON, a bad PID, or a missing, NaN or future timestamp) is replaced by the 3 hour rule, by mtime. The `npm cache clean --force` category failed with return code -6 (SIGABRT) on the first scheduled run (2026-12-17). Root cause, verified on the host: it is not a `reclaim.py` defect. Under the agent PATH (`/usr/local/bin` first) `node` resolved to a Homebrew node whose dynamic library load failed (`Library not loaded: .../simdjson/lib/libsimdjson.33.dylib`; Homebrew had a newer simdjson with a different soname), while interactive shells use a version-manager node that works. Reproduced under the old PATH: `sh -c 'npm cache clean --force'` exits 134. Fix: the installed plist PATH must begin with the directory of a working node/npm (the `__NODE_BIN__` placeholder in the template; this was applied host-locally). A failing category stays non-fatal and logged. NOT_VERIFIED: the next scheduled run after the host fix has not yet been observed. The installed host agent runs this command with the execute flag every 30 minutes, and it does anything only when free space is below the 115 GiB target.

The agent template is `docs/engineering/launchd/com.codebax.host-housekeeping.plist.template` (every 1800 seconds, not at load, `Nice` 10, background process type, logs in `~/.cache/codebax-lane/logs`). It is host-local and meant for the campaign's Intel Mac only: it is not part of the product and nothing in the repository installs it. To install, copy the template, replace `__HOME__`, `__PYTHON__`, `__SCRIPT__` and `__NODE_BIN__` (the directory of a working node/npm, placed first in the plist PATH) with absolute paths, replace `__KEEP_SUBSTRING__` with the active preview run (add more `--keep-substring` pairs as needed; the installed job is live, it passes `--execute`), run `plutil -lint` on it, verify node/npm under the plist PATH (below), put it at `~/Library/LaunchAgents/com.codebax.host-housekeeping.plist` and run:

Verify before loading the agent: with the plist PATH value substituted for `<plist PATH>`, this must print the node and npm paths and end with `rc=0`:

    env -i HOME="$HOME" PATH="<plist PATH>" /bin/sh -c 'command -v node npm; npm cache clean --force; echo rc=$?'

A non-zero rc (134 means the node aborted, for example a dyld library error) means the PATH still resolves a broken node: fix the PATH first. Then:

    mkdir -p ~/.cache/codebax-lane/logs
    launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.codebax.host-housekeeping.plist

To uninstall:

    launchctl bootout gui/$(id -u)/com.codebax.host-housekeeping
    rm ~/Library/LaunchAgents/com.codebax.host-housekeeping.plist

## Deliberately not touched

* Docker volumes, `docker system prune`, `docker image prune -a`, VirtualBox, MobileSync, Downloads, personal files and credentials.
* Browser profiles, including the founder-test profile, and ports 9333, 9339, 9340, 3333 and 9350.
* Other projects' artifacts and support directories (for example another project's preview-execution output and its application-support directory). They can dominate growth, but they are outside this campaign's ownership: other projects' artifacts are out of scope and are reported, not deleted.

## Evidence: the 2026-12-13 and 2026-12-14 incident

Free space on the data volume fell from 107 GiB to 76 GiB over a few hours. About 30 GiB of the loss was not campaign data. A stale, gitignored Rust build target directory of 37.3 GiB in another checkout was removed, and free space returned to 116 GiB. Nothing reclaimed campaign worktrees proactively and repair began only after a heavy job was blocked, which is the gap the preventive trigger closes for campaign-owned data. It does not cover the non-campaign cause: a build target directory in another project's checkout is outside this campaign's ownership and is reported, not deleted.
