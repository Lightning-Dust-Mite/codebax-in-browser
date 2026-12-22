"""Bounded, authorized disk reclaim for the campaign dispatcher (CIB-153).

A heavy lane job is refused by the host disk gate while free space is under the tier boundary (low tier: under 100 GiB). The campaign
leaves one git worktree per ticket (each with its own, really unshared node_modules); the clean ones whose HEAD is already on a remote
are pure waste. This module classifies the worktrees and removes only the provably safe ones, oldest first, inside a time budget.

    python3 reclaim.py classify [--json]                 read-only (the default)
    python3 reclaim.py retention [--execute] [--min-idle-days D]     idle-based worktree retention, dry-run unless --execute
    python3 reclaim.py host-cache [--execute] [--only NAME]          allowlisted reproducible host caches, dry-run unless --execute
    python3 reclaim.py preview-retention [--execute] [--min-idle-hours H] [--keep-substring S]   idle preview artifacts, dry-run default
    python3 reclaim.py housekeeping [--execute]    below the preventive target only: caches, preview, worktrees; exits 0
    python3 reclaim.py orphans [--execute] [--min-age-hours H] [--grace-s S]   read-only unless --execute (processes, not worktrees)
    python3 reclaim.py apply [--execute] [--target-gib N] [--budget-s S] [--max-removals N]     dry-run unless --execute

Classes: KEEP_ACTIVE (a process cwd inside it, a protected name, locked, a not-done lane job uses it, a `.lane-keep` marker),
KEEP_DIRTY (porcelain status or stash not empty, or an
ignored secret-like file such as .env*, *.pem, *.key, credentials*, secrets*), KEEP_UNPUSHED (HEAD is not an ancestor of any
refs/remotes ref, proven with `git merge-base --is-ancestor`), RECLAIMABLE. A missing directory is reported as MISSING and never
touched. Removal is plain `git worktree remove` (never --force), after re-checking the worktree immediately before: cleanliness, lock,
liveness and the remote-containment proof of the LIVE HEAD (a moved, uncontained HEAD is audited as skipped_head_moved). Freed space is
the MEASURED change of statvfs on the data volume (clones share blocks: sizes are only an estimate). It stops at the target free space,
the time budget or the removal cap. Every decision is appended to a JSONL audit log.

Coverage limit of the ignored-secret scan: `git status --porcelain --ignored` lists an ignored DIRECTORY as one entry, so a sensitive
file inside ANY ignored directory (dist/, .output/, build/, node_modules/) is not scanned and is deleted with the worktree. node_modules
is intentionally exempt, and dist/ and .output/ are regenerable build output. The scan is therefore not exhaustive; full coverage would
need the stricter `git ls-files -oi --exclude-standard` (excluding node_modules).

Lane protection (a lane job is registered long before the lane runner starts it, so `lsof` sees nothing): a worktree is KEEP_ACTIVE
(reason `lane-job`) when it is, or contains, the `cwd` of a job in `jobs.json` of the lane home ($CODEBAX_LANE_HOME, default
~/.cache/codebax-lane) whose `done` is not true (paused, ready, retry, running and failed all count), or when it contains any argv element
or `KEY=VALUE` value of such a job that is an absolute path (for example `EXT_DIR=<worktree>/apps/extension/.output/chrome-mv3`). If
`jobs.json` exists but cannot be read or parsed, EVERY worktree is KEEP_ACTIVE (reason `lane-state-unreadable`) and the run is audited. If
the file does not exist there are no lane jobs and nothing is protected by this rule. A plain file `.lane-keep` at a worktree root marks
it KEEP_ACTIVE (reason `keep-marker`). The lane state and the marker are read again right before each removal.

Scope: only worktrees of the campaign repository whose directory is a direct child of the campaign root (default ~/lightning-dust-mite)
and is named `cbx-*` or `codebax-in-browser-repo-*`. Never touched: the main checkout, chrome profiles, ports, other sessions'
scratchpads, caches, anything outside those worktrees. It does not edit or bypass the disk/memory admission scripts or any threshold.
"""

import argparse
import fnmatch
import json
import math
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import time
from collections.abc import Callable, Iterable, Mapping
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import host_guard

GIB = 1024**3
TIER_BOUNDARY_BYTES = 100 * GIB  # the disk gate's low tier boundary (documentation of the figure; the gate stays authoritative)
HEADROOM_BYTES = 10 * GIB
DEFAULT_TARGET_BYTES = TIER_BOUNDARY_BYTES + HEADROOM_BYTES
# Preventive trigger: when free space on the data volume falls below the floor plus this much, tick runs the same bounded reclaim
# without waiting for a refused heavy job, and that run stops at the trigger level. Admission floors are not changed by it.
PREVENTIVE_HEADROOM_BYTES = 15 * GIB
PREVENTIVE_TRIGGER_BYTES = TIER_BOUNDARY_BYTES + PREVENTIVE_HEADROOM_BYTES
DEFAULT_BUDGET_S = 300.0
DEFAULT_MAX_REMOVALS = 400
DEFAULT_RETENTION_IDLE_DAYS = 7.0
NO_TARGET_BYTES = 1 << 62  # retention is by idleness, not by a free-space target
MIN_INTERVAL_S = 30 * 60.0
BUSY_TTL_S = 10.0
NAME_PREFIXES = ("cbx-", "codebax-in-browser-repo-")
PROTECTED_NAMES = frozenset({"cbx-tick", "cbx-v2-product", "cbx-ext-run3"})
PROTECTED_SUBSTRINGS = ("founder-test",)

KEEP_ACTIVE = "KEEP_ACTIVE"
KEEP_DIRTY = "KEEP_DIRTY"
KEEP_UNPUSHED = "KEEP_UNPUSHED"
RECLAIMABLE = "RECLAIMABLE"
MISSING = "MISSING"

DEFAULT_REPO = Path.home() / "lightning-dust-mite" / "codebax-in-browser-repo"
DEFAULT_ROOT = Path.home() / "lightning-dust-mite"
DEFAULT_HOME = Path.home() / ".cache" / "codebax-lane"


class LaneStateError(Exception):
    """jobs.json exists but cannot be read or understood."""


Git = Callable[[list[str], Path], tuple[int, str]]
Busy = Callable[[], set[str]]
Free = Callable[[], int]


def run_git(args: list[str], cwd: Path) -> tuple[int, str]:
    try:
        r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, timeout=120, check=False)
    except (OSError, subprocess.SubprocessError):
        return 127, ""
    return r.returncode, r.stdout.strip()


def busy_cwds() -> set[str]:
    """Directories that are the cwd of some live process (read-only `lsof`). A failing lsof makes the caller see everything as busy."""
    try:
        r = subprocess.run(["lsof", "-d", "cwd", "-Fn"], capture_output=True, text=True, timeout=60, check=False)
    except (OSError, subprocess.SubprocessError):
        raise OSError("lsof failed") from None
    return {ln[1:] for ln in r.stdout.splitlines() if ln.startswith("n")}


def lane_home_dir() -> Path:
    return Path(os.environ.get("CODEBAX_LANE_HOME") or DEFAULT_HOME).expanduser()


def _norm(p: str) -> str:
    return os.path.realpath(os.path.expanduser(p))


def lane_job_paths() -> list[str]:
    """Normalized absolute paths named by every lane job that is not done: its cwd, each absolute argv element and each absolute
    `KEY=VALUE` value (EXT_DIR=...). A missing jobs.json is no jobs; an unreadable or malformed one raises LaneStateError."""
    path = lane_home_dir() / "jobs.json"
    if not os.path.lexists(path):
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        jobs = raw["jobs"]
        if not isinstance(jobs, dict):
            raise TypeError("jobs is not an object")
        out: list[str] = []
        for job in jobs.values():
            if not isinstance(job, dict):
                raise TypeError("job entry is not an object")
            if job.get("done") is True:
                continue
            cands = [job.get("cwd"), *(job.get("argv") or [])]
            cands += [a.partition("=")[2] for a in cands if isinstance(a, str) and "=" in a]
            out += [_norm(c) for c in cands if isinstance(c, str) and c.startswith(("/", "~"))]
        return out
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
        raise LaneStateError(f"{type(e).__name__}: {e}") from None


def lane_reason(path: str, lane_paths: list[str] | LaneStateError) -> str | None:
    """Why the worktree is protected by lane state or its keep marker, else None."""
    if os.path.lexists(os.path.join(path, ".lane-keep")):
        return "keep-marker"
    if isinstance(lane_paths, LaneStateError):
        return "lane-state-unreadable"
    root = _norm(path)
    if any(c == root or c.startswith(root + "/") for c in lane_paths):
        return "lane-job"
    return None


def read_lane() -> list[str] | LaneStateError:
    try:
        return lane_job_paths()
    except LaneStateError as e:
        return e


def data_volume_free(path: Path) -> int:
    st = os.statvfs(path)
    return st.f_bavail * st.f_frsize


def free_on_data_volume() -> int:
    return data_volume_free(DEFAULT_ROOT)


@dataclass
class Worktree:
    path: str
    branch: str
    head: str
    cls: str = ""
    reason: str = ""
    mtime: float = 0.0
    size_estimate: int = 0


@dataclass
class Report:
    classified: list[Worktree] = field(default_factory=list)

    def counts(self) -> dict[str, int]:
        out: dict[str, int] = {}
        for w in self.classified:
            out[w.cls] = out.get(w.cls, 0) + 1
        return out


def in_scope(path: str, root: Path) -> bool:
    p = Path(path)
    return p.parent == root and p.name.startswith(NAME_PREFIXES)


def is_protected(path: str) -> bool:
    return Path(path).name in PROTECTED_NAMES or any(s in path for s in PROTECTED_SUBSTRINGS)


def list_worktrees(repo: Path, root: Path, git: Git = run_git) -> list[Worktree]:
    rc, out = git(["worktree", "list", "--porcelain"], repo)
    if rc != 0:
        raise OSError("git worktree list failed")
    found: list[Worktree] = []
    cur: dict[str, str] = {}
    for line in [*out.splitlines(), ""]:
        if line:
            k, _, v = line.partition(" ")
            cur[k] = v
            continue
        if cur and "worktree" in cur and in_scope(cur["worktree"], root) and Path(cur["worktree"]) != repo:
            w = Worktree(cur["worktree"], cur.get("branch", "(detached)").removeprefix("refs/heads/"), cur.get("HEAD", ""))
            if "locked" in cur:
                w.reason = "locked"
            found.append(w)
        cur = {}
    return found


SENSITIVE_GLOBS = (".env*", "*.pem", "*.key", "credentials*", "secrets*")


def ignored_sensitive(porcelain: str) -> str | None:
    """The first git-ignored path named like a secret in `status --porcelain --ignored` output, else None. An ignored directory is listed
    as one entry (node_modules/ and its files never match), so third-party package files are not scanned."""
    for ln in porcelain.splitlines():
        if not ln.startswith("!! "):
            continue
        rel = ln[3:].strip('"')
        if any(fnmatch.fnmatch(Path(rel.rstrip("/")).name, g) for g in SENSITIVE_GLOBS):
            return rel
    return None


def is_clean(path: str, git: Git) -> str | None:
    """None when the worktree has no uncommitted change, no stash and no ignored secret-like file (removal would delete it); else the
    reason it is not clean (an unanswerable git is not clean)."""
    p = Path(path)
    rc, st = git(["status", "--porcelain", "--untracked-files=normal", "--ignored"], p)
    if rc != 0:
        return "git status failed"
    changed = [ln for ln in st.splitlines() if not ln.startswith("!! ")]
    if changed:
        return f"{len(changed)} uncommitted path(s)"
    if (secret := ignored_sensitive(st)) is not None:
        return f"ignored-sensitive file would be deleted: {secret}"
    rc, stash = git(["stash", "list"], p)
    if rc != 0:
        return "git stash list failed"
    if stash:
        return "stash is not empty"
    return None


def is_locked(repo: Path, path: str, git: Git) -> bool:
    """True when `git worktree list` shows the worktree locked or cannot answer (fail closed)."""
    rc, out = git(["worktree", "list", "--porcelain"], repo)
    if rc != 0:
        return True
    cur: dict[str, str] = {}
    for line in [*out.splitlines(), ""]:
        if line:
            k, _, v = line.partition(" ")
            cur[k] = v
        else:
            if cur.get("worktree") == path:
                return "locked" in cur
            cur = {}
    return False


def on_a_remote(path: str, head: str, git: Git) -> bool:
    """True only when `git merge-base --is-ancestor HEAD <remote ref>` proves it for some refs/remotes ref."""
    if not head:
        return False
    rc, out = git(["for-each-ref", "--contains", head, "--format=%(refname)", "refs/remotes"], Path(path))
    if rc != 0:
        return False
    for ref in (r for r in out.splitlines() if r and not r.endswith("/HEAD")):
        if git(["merge-base", "--is-ancestor", head, ref], Path(path))[0] == 0:
            return True
    return False


def dir_size_estimate(path: str) -> int:
    total = 0
    for dp, _dn, fns in os.walk(path):
        for fn in fns:
            try:
                total += os.lstat(os.path.join(dp, fn)).st_size
            except OSError:
                continue
    return total


def classify(repo: Path, root: Path, *, git: Git = run_git, busy: Busy = busy_cwds, estimate: bool = False) -> Report:
    """Read-only. An unreadable process table classifies everything KEEP_ACTIVE (fail closed)."""
    try:
        live: set[str] | None = busy()
    except OSError:
        live = None
    lane = read_lane()
    rep = Report()
    for w in list_worktrees(repo, root, git):
        rep.classified.append(w)
        if not os.path.isdir(w.path):
            w.cls, w.reason = MISSING, "directory is missing"
            continue
        try:
            w.mtime = os.stat(w.path).st_mtime
        except OSError:
            w.cls, w.reason = KEEP_ACTIVE, "cannot stat"
            continue
        if (lr := lane_reason(w.path, lane)) is not None:
            w.cls, w.reason = KEEP_ACTIVE, lr
        elif live is None:
            w.cls, w.reason = KEEP_ACTIVE, "process table unreadable"
        elif w.reason == "locked":
            w.cls = KEEP_ACTIVE
        elif is_protected(w.path):
            w.cls, w.reason = KEEP_ACTIVE, "protected name"
        elif any(c == w.path or c.startswith(w.path + "/") for c in live):
            w.cls, w.reason = KEEP_ACTIVE, "a process cwd is inside it"
        elif (dirty := is_clean(w.path, git)) is not None:
            w.cls, w.reason = KEEP_DIRTY, dirty
        elif not on_a_remote(w.path, w.head, git):
            w.cls, w.reason = KEEP_UNPUSHED, "HEAD is not an ancestor of any remote ref"
        else:
            w.cls, w.reason = RECLAIMABLE, "clean and contained in a remote ref"
            if estimate:
                w.size_estimate = dir_size_estimate(w.path)
    return rep


def append_audit(log: Path, record: dict[str, Any]) -> None:
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("a", encoding="utf-8") as f:
        f.write(json.dumps(record, sort_keys=True) + "\n")


def apply(
    repo: Path,
    root: Path,
    *,
    execute: bool,
    target_bytes: int = DEFAULT_TARGET_BYTES,
    budget_s: float = DEFAULT_BUDGET_S,
    max_removals: int = DEFAULT_MAX_REMOVALS,
    min_idle_s: float | None = None,
    audit_log: Path | None = None,
    git: Git = run_git,
    busy: Busy = busy_cwds,
    free: Free | None = None,
    clock: Callable[[], float] = time.time,
) -> dict[str, Any]:
    """Remove reclaimable worktrees oldest first. Dry-run unless `execute`. Returns a summary with the measured freed bytes."""
    if min_idle_s is not None and not min_idle_s > 0:  # also rejects NaN: the retention idle filter is never disabled by accident
        raise ValueError(f"min_idle_s must be > 0 (got {min_idle_s})")
    free_fn: Free = free or (lambda: data_volume_free(root))
    log = audit_log or DEFAULT_HOME / "reclaim-audit.jsonl"
    started = clock()
    free_start = free_fn()
    summary: dict[str, Any] = {
        "executed": execute, "free_start": free_start, "target": target_bytes, "removed": 0, "skipped": 0, "freed_measured": 0,
        "stopped": "", "candidates": 0,
    }  # fmt: skip
    if free_start >= target_bytes:
        summary["stopped"] = "target already met"
        return summary
    rep = classify(repo, root, git=git, busy=busy, estimate=False)
    if any(w.reason == "lane-state-unreadable" for w in rep.classified):
        append_audit(
            log,
            {"ts": clock(), "event": "lane_state_unreadable", "reason": "jobs.json unreadable: every worktree kept", "executed": execute},
        )
        summary["stopped"] = "lane state unreadable"
    # min_idle_s set is the retention policy: only worktrees untouched for that long (directory mtime) are candidates.
    cands = sorted(
        (w for w in rep.classified if w.cls == RECLAIMABLE and (min_idle_s is None or clock() - w.mtime >= min_idle_s)),
        key=lambda w: (w.mtime, w.path),
    )
    summary["candidates"] = len(cands)
    busy_at, live = -1e9, set[str]()
    for w in cands:
        if clock() - started >= budget_s:
            summary["stopped"] = "time budget"
            break
        if summary["removed"] >= max_removals:
            summary["stopped"] = "removal cap"
            break
        before = free_fn()
        if before >= target_bytes:
            summary["stopped"] = "target reached"
            break
        base = {"ts": clock(), "path": w.path, "branch": w.branch, "head": w.head, "executed": execute}
        # immediate re-check: cleanliness, remote containment and liveness are re-read right before the removal
        if clock() - busy_at >= BUSY_TTL_S:
            try:
                live, busy_at = busy(), clock()
            except OSError:
                summary["stopped"] = "process table unreadable"
                break
        event, why = "skip", lane_reason(w.path, read_lane()) or is_clean(w.path, git)
        rc, live_head = git(["rev-parse", "HEAD"], Path(w.path))
        if why is None and (rc != 0 or not live_head):
            why = "live HEAD unreadable"
        elif why is None and not on_a_remote(w.path, live_head, git):  # the proof is for the live HEAD, not the classified one
            if live_head != w.head:
                event, why = "skipped_head_moved", f"HEAD moved from {w.head} to {live_head} and is not on a remote (KEEP_UNPUSHED)"
            else:
                why = "HEAD is not on a remote any more"
        if why is None and is_locked(repo, w.path, git):
            why = "worktree is locked"
        if why is None and any(c == w.path or c.startswith(w.path + "/") for c in live):
            why = "a process cwd is inside it"
        if why is not None:
            summary["skipped"] += 1
            append_audit(log, {**base, "event": event, "reason": why, "live_head": live_head})
            continue
        size = dir_size_estimate(w.path)
        if not execute:
            append_audit(log, {**base, "event": "would_remove", "size_estimate": size})
            summary["removed"] += 1
            continue
        rc, _ = git(["worktree", "remove", w.path], repo)  # never --force
        delta = free_fn() - before
        if rc != 0:
            summary["skipped"] += 1
            append_audit(log, {**base, "event": "remove_refused", "size_estimate": size, "measured_delta": delta})
            continue
        summary["removed"] += 1
        summary["freed_measured"] += delta
        append_audit(log, {**base, "event": "removed", "size_estimate": size, "measured_delta": delta})
    else:
        summary["stopped"] = summary["stopped"] or "no more candidates"
    summary["free_end"] = free_fn()
    if execute:
        summary["freed_measured"] = summary["free_end"] - free_start  # the measured total is the volume's own change
    return summary


# ---- orphaned processes -------------------------------------------------------------------------------------------------------------
# A killed e2e run leaves its `Chrome for Testing` (profile `cbx-chrome-profile-*`) and a `node --test` runner behind, re-parented to
# pid 1, sometimes spinning a CPU for hours; they skew every later measurement. This only LISTS them unless --execute, and then ends
# each by its exact PID after re-reading `ps` (start time + command line + ppid must be unchanged: a reused PID is never signalled).
CHROME_PROFILE_MARK = "cbx-chrome-profile-"
PROTECTED_PORTS = frozenset({9333, 9339, 9340, 3333, 9350})
NEVER_MATCH = ("founder-test", "chrome-profile-founder", "Google Chrome.app/", "ms-playwright", "playwright-mcp", "mcp-chrome")
DEFAULT_MIN_AGE_HOURS = 6.0
DEFAULT_GRACE_S = 5.0
_PS_RE = re.compile(r"^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d{1,2} \d{2}:\d{2}:\d{2} \d{4})\s+(.+?)\s*$", re.S)
PsRows = Callable[[], str]
PsOne = Callable[[int], str]
CwdOf = Callable[[int], str | None]


@dataclass
class Proc:
    pid: int
    ppid: int
    started: str  # the C-locale lstart text, the identity of this process incarnation
    started_ts: float
    command: str


@dataclass
class Orphan:
    pid: int
    kind: str  # "chrome-profile" or "node-test"
    started: str
    age_hours: float
    command: str
    cwd: str | None = None


def _c_locale_env() -> dict[str, str]:
    return {**os.environ, "LC_ALL": "C"}


def ps_rows() -> str:
    cmd = ["ps", "-axo", "pid=,ppid=,lstart=,command="]
    r = subprocess.run(cmd, capture_output=True, text=True, env=_c_locale_env(), timeout=60, check=False)
    if r.returncode != 0:
        raise OSError("ps failed")
    return r.stdout


def ps_one(pid: int) -> str:
    cmd = ["ps", "-o", "pid=,ppid=,lstart=,command=", "-p", str(pid)]
    r = subprocess.run(cmd, capture_output=True, text=True, env=_c_locale_env(), timeout=30, check=False)
    return r.stdout if r.returncode == 0 else ""


def parse_proc(line: str) -> Proc | None:
    m = _PS_RE.match(line)
    if m is None:
        return None
    try:
        ts = time.mktime(time.strptime(re.sub(r"\s+", " ", m.group(3)), "%a %b %d %H:%M:%S %Y"))
    except ValueError:
        return None
    return Proc(int(m.group(1)), int(m.group(2)), re.sub(r"\s+", " ", m.group(3)), ts, m.group(4))


def process_cwd(pid: int) -> str | None:
    try:
        cmd = ["lsof", "-a", "-d", "cwd", "-p", str(pid), "-Fn"]
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=30, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    for ln in r.stdout.splitlines():
        if ln.startswith("n"):
            return ln[1:]
    return None


def _debug_port(command: str) -> int | None:
    m = re.search(r"--remote-debugging-port=(\d+)", command)
    return int(m.group(1)) if m else None


def _is_node_test(command: str) -> bool:
    toks = command.split()
    return bool(toks) and Path(toks[0]).name in ("node", "nodejs") and "--test" in toks


def _scope_dirs(root: Path) -> list[str]:
    import tempfile

    tmps = {tempfile.gettempdir(), "/tmp", "/private/tmp", "/var/folders", "/private/var/folders"}
    return [_norm(str(t)) for t in tmps] + [_norm(str(root))]


def cwd_in_campaign_scope(cwd: str | None, root: Path) -> bool:
    """cwd is inside a campaign worktree (a `cbx-*` child of root, never a protected one) or under a tmp dir."""
    if not cwd:
        return False
    c = _norm(cwd)
    r = _norm(str(root))
    if c.startswith(r + "/"):
        top = Path(r) / c[len(r) + 1 :].split("/", 1)[0]
        return in_scope(str(top), Path(r)) and not is_protected(str(top))
    return any(c == t or c.startswith(t + "/") for t in _scope_dirs(root) if t != r)


def classify_orphans(
    ps_text: str,
    root: Path,
    *,
    now: float,
    min_age_hours: float = DEFAULT_MIN_AGE_HOURS,
    cwd_of: CwdOf = process_cwd,
    self_pid: int | None = None,
) -> list[Orphan]:
    found: list[Orphan] = []
    me = os.getpid() if self_pid is None else self_pid
    for line in ps_text.splitlines():
        pr = parse_proc(line)
        if pr is None or pr.ppid != 1 or pr.pid <= 1 or pr.pid == me:
            continue
        age_h = (now - pr.started_ts) / 3600.0
        if age_h < min_age_hours:
            continue
        if any(n in pr.command for n in NEVER_MATCH) or _debug_port(pr.command) in PROTECTED_PORTS:
            continue
        if "--user-data-dir=" in pr.command and re.search(r"--user-data-dir=\S*" + re.escape(CHROME_PROFILE_MARK), pr.command):
            found.append(Orphan(pr.pid, "chrome-profile", pr.started, round(age_h, 2), pr.command))
        elif _is_node_test(pr.command):
            cwd = cwd_of(pr.pid)
            if cwd_in_campaign_scope(cwd, root):
                found.append(Orphan(pr.pid, "node-test", pr.started, round(age_h, 2), pr.command, cwd))
    return found


def reap_orphan(
    o: Orphan,
    *,
    ps_one_fn: PsOne = ps_one,
    kill: Callable[[int, int], None] = os.kill,
    sleep: Callable[[float], None] = time.sleep,
    grace_s: float = DEFAULT_GRACE_S,
    step_s: float = 0.25,
) -> str:
    """End exactly `o.pid`: SIGTERM, then SIGKILL after the grace, each only after `ps` shows the SAME start time, command, ppid 1."""

    def same() -> bool | None:
        pr = parse_proc(ps_one_fn(o.pid).strip())
        if pr is None:
            return None  # gone
        return pr.started == o.started and pr.command == o.command and pr.ppid == 1

    st = same()
    if st is None:
        return "already_gone"
    if not st:
        return "refused_identity_mismatch"
    kill(o.pid, signal.SIGTERM)
    waited = 0.0
    while waited < grace_s:
        sleep(step_s)
        waited += step_s
        if same() is None:
            return "terminated"
    st = same()
    if st is None:
        return "terminated"
    if not st:
        return "refused_identity_mismatch_before_sigkill"
    kill(o.pid, signal.SIGKILL)
    sleep(step_s)
    return "killed" if same() is None else "still_running"


def orphans(
    root: Path,
    *,
    execute: bool = False,
    min_age_hours: float = DEFAULT_MIN_AGE_HOURS,
    grace_s: float = DEFAULT_GRACE_S,
    audit_log: Path | None = None,
    ps_rows_fn: PsRows = ps_rows,
    now: float | None = None,
    cwd_of: CwdOf = process_cwd,
    host_check: host_guard.HostCheck | None = None,
    **reap_kw: Any,
) -> dict[str, Any]:
    t = time.time() if now is None else now
    found = classify_orphans(ps_rows_fn(), root, now=t, min_age_hours=min_age_hours, cwd_of=cwd_of)
    out: dict[str, Any] = {"execute": execute, "min_age_hours": min_age_hours, "orphans": [asdict(o) for o in found], "results": {}}
    if execute and host_check is not None and not (v := host_check("process", None)).ok:
        out["results"] = {str(o.pid): host_guard.NOT_ACKNOWLEDGED for o in found}  # process ids are meaningful on one machine only
        out["host"] = v.as_json()
    elif execute:
        for o in found:
            res = reap_orphan(o, grace_s=grace_s, **reap_kw)
            out["results"][str(o.pid)] = res
            if audit_log is not None:
                append_audit(audit_log, {"event": "orphan_" + res, "pid": o.pid, "kind": o.kind, "started": o.started, "ts": t})
    return out


# ---- host caches (CIB-158) ----------------------------------------------------------------------------------------------------------
# Reproducible, regenerable package-manager and image caches. Deleting one costs only a later re-download or rebuild. The set is a closed
# allowlist of exact argv tuples: nothing else is ever executed here, and this module never runs `rm`. Freed space is the measured
# change of statvfs around each category (hardlinked or shared blocks make summed `du` figures meaningless).
# Deliberately absent: `docker volume *`, `docker system prune`, `docker image prune -a`, VirtualBox, MobileSync, Downloads, anything
# of another project (its preview artifacts, support directories), browser profiles, credentials, ports 9333/9339/9340/3333/9350.
Runner = Callable[[list[str], float], tuple[int, str]]
Which = Callable[[str], str | None]


@dataclass(frozen=True)
class HostCache:
    name: str
    argv: tuple[str, ...]
    timeout_s: float

    @property
    def tool(self) -> str:
        return self.argv[0]


HOST_CACHES: tuple[HostCache, ...] = (
    HostCache("homebrew", ("brew", "cleanup"), 600.0),
    HostCache("docker-dangling-images", ("docker", "image", "prune", "-f"), 300.0),
    HostCache("docker-build-cache", ("docker", "builder", "prune", "-f"), 300.0),
    HostCache("go-build-cache", ("go", "clean", "-cache"), 300.0),
    HostCache("uv-cache", ("uv", "cache", "clean"), 300.0),
    HostCache("pre-commit-cache", ("pre-commit", "clean"), 120.0),
    HostCache("npm-cache", ("npm", "cache", "clean", "--force"), 300.0),
)
ALLOWED_ARGV = frozenset(c.argv for c in HOST_CACHES)
FORBIDDEN_TOKENS = frozenset({"volume", "system", "rm", "-a", "--all", "-af", "-fa"})
DEFAULT_CACHE_BUDGET_S = 900.0


def check_allowed(argv: Iterable[str]) -> tuple[str, ...]:
    """The argv as a tuple when it is exactly an allowlisted host-cache command, else ValueError (nothing is run)."""
    t = tuple(argv)
    if t not in ALLOWED_ARGV or FORBIDDEN_TOKENS.intersection(t):
        raise ValueError(f"command is not an allowlisted host-cache command: {' '.join(t)}")
    return t


CACHE_ENV_KEEP = ("PATH", "HOME", "TMPDIR", "LANG")


def scrubbed_cache_env(env: Mapping[str, str] | None = None) -> dict[str, str]:
    """Only PATH, HOME, TMPDIR and LANG survive: DOCKER_HOST/CONTEXT/CONFIG, GOCACHE, UV_CACHE_DIR, *_PROXY and the rest are dropped.
    PATH keeps only absolute entries (no empty or relative one, which would resolve a tool from the current directory)."""
    src = os.environ if env is None else env
    out = {k: src[k] for k in CACHE_ENV_KEEP if k in src}
    if "PATH" in out:
        out["PATH"] = os.pathsep.join(p for p in out["PATH"].split(os.pathsep) if p and os.path.isabs(p))
    return out


def safe_which(tool: str, env: Mapping[str, str] | None = None) -> str | None:
    """Absolute path of `tool` found only on the absolute entries of PATH, else None."""
    path = scrubbed_cache_env(env).get("PATH", "")
    found = shutil.which(tool, path=path) if path else None
    return found if found and os.path.isabs(found) else None


def run_cache_command(argv: list[str], timeout_s: float) -> tuple[int, str]:
    """Run one allowlisted command (re-checked here) by absolute path with a scrubbed environment and a timeout; raises
    subprocess.TimeoutExpired or OSError (FileNotFoundError when the tool is not on the safe PATH)."""
    cmd = check_allowed(argv)
    exe = safe_which(cmd[0])
    if exe is None:
        raise FileNotFoundError(f"{cmd[0]} not found on an absolute PATH entry")
    r = subprocess.run([exe, *cmd[1:]], capture_output=True, text=True, timeout=timeout_s, check=False, env=scrubbed_cache_env())
    return r.returncode, (r.stdout or "")[-300:]


def clean_host_caches(
    *,
    execute: bool = False,
    audit_log: Path | None = None,
    runner: Runner = run_cache_command,
    which: Which = safe_which,
    free: Free | None = None,
    clock: Callable[[], float] = time.time,
    budget_s: float = DEFAULT_CACHE_BUDGET_S,
    only: Iterable[str] | None = None,
    host_check: host_guard.HostCheck | None = None,
) -> dict[str, Any]:
    """Run each allowlisted cache cleaner whose tool exists. Dry-run unless `execute`. A failure or timeout of one category is recorded
    and never stops the next one. Returns per-category status and the MEASURED physical delta, plus their sum."""
    free_fn: Free = free or (lambda: data_volume_free(DEFAULT_ROOT))
    log = audit_log or DEFAULT_HOME / "reclaim-audit.jsonl"
    wanted = None if only is None else set(only)
    started = clock()
    cats: dict[str, dict[str, Any]] = {}
    total = 0
    for c in HOST_CACHES:
        if wanted is not None and c.name not in wanted:
            continue
        rec: dict[str, Any] = {"command": " ".join(c.argv), "status": ""}
        docker_refused = host_check is not None and execute and c.tool == "docker" and not host_check("docker", None).ok
        if which(c.tool) is None:
            rec["status"] = "skipped_tool_absent"
        elif docker_refused:
            rec["status"] = host_guard.NOT_ACKNOWLEDGED  # the daemon is not shown to be this machine's own: never prune it
        elif (remaining := budget_s - (clock() - started)) <= 0:
            rec["status"] = "skipped_budget"
        elif not execute:
            rec["status"] = "would_run"
        else:
            before = free_fn()
            try:
                rc, _out = runner(list(check_allowed(c.argv)), max(min(c.timeout_s, remaining), 0.0))
                rec["status"] = "ok" if rc == 0 else "failed"
                rec["returncode"] = rc
            except subprocess.TimeoutExpired:
                rec["status"] = "timeout"
            except (OSError, subprocess.SubprocessError, ValueError) as e:
                rec["status"] = "error"
                rec["error"] = f"{type(e).__name__}: {e}"
            rec["measured_delta"] = free_fn() - before
            total += rec["measured_delta"]
        cats[c.name] = rec
        append_audit(log, {"ts": clock(), "event": "host_cache", "category": c.name, "executed": execute, **rec})
    return {"executed": execute, "categories": cats, "freed_measured": total}


# ---- preview-execution retention (CIB-158) -------------------------------------------------------------------------------------------
# Another project's per-run artifacts can dominate disk growth: a per-run `node_modules` (next to a lockfile) and a per-run
# `.terraform/providers` (next to `.terraform.lock.hcl`) are both reproducible by an install / `terraform init`. Only those two kinds of
# directory, found strictly below the root (never the root's own top-level directories), are ever removed, and only when idle, not used
# by any process, not on a keep list and not reached through a symlink. Nothing else under the root is touched. Accounting is the
# measured statvfs delta around each removal.
PREVIEW_DEFAULT_ROOT = DEFAULT_ROOT / "preview-execution"
PREVIEW_LOCKFILES = ("package-lock.json", "pnpm-lock.yaml", "yarn.lock", "npm-shrinkwrap.json")
PREVIEW_TERRAFORM_LOCK = ".terraform.lock.hcl"
PREVIEW_PROTECTED_TOP = frozenset({"infra", "browser", "evidence"})  # the root's own top-level directories: never a run dir
PREVIEW_NEVER_SUBSTRINGS = ("ridge-foundation-aM3vK8fI",)  # LDM evidence: never under such a directory
DEFAULT_PREVIEW_IDLE_HOURS = 12.0
DEFAULT_PREVIEW_BUDGET_S = 900.0
PREVIEW_MAX_DEPTH = 8
PREVIEW_SCAN_DEPTH = 6  # levels below the first-level directory whose entries count as activity
PREVIEW_SCAN_ENTRIES = 5000
PREVIEW_KEEP_ENV = "CBX_PREVIEW_KEEP"
PREVIEW_KEEP_FILE = "preview-keep.txt"
Procs = Callable[[], tuple[set[str], list[str]]]


def process_snapshot(run: Callable[..., Any] = subprocess.run, ps: Callable[[], str] = ps_rows) -> tuple[set[str], list[str]]:
    """(cwd of every live process, every process command line) of THIS user (lsof and ps show only what this user may see, so a process of
    another user is invisible). Fail closed: OSError (so nothing is removed) on a failing or timed-out `ps` or `lsof`, or on a non-zero
    `lsof` exit status, with exactly one benign exception: status 1 with empty stdout while `ps` lists at least one process."""
    try:
        r = run(["lsof", "-d", "cwd", "-Fn"], capture_output=True, text=True, timeout=60, check=False)
        cmds = [pr.command for line in ps().splitlines() if (pr := parse_proc(line)) is not None]
    except (OSError, subprocess.SubprocessError):
        raise OSError("process table unreadable") from None
    out = r.stdout or ""
    if r.returncode != 0 and not (r.returncode == 1 and not out.strip() and cmds):
        raise OSError(f"lsof exited {r.returncode}")
    return {ln[1:] for ln in out.splitlines() if ln.startswith("n")}, cmds


@dataclass
class PreviewCandidate:
    artifact: str  # absolute path of the node_modules or .terraform/providers directory
    run_dir: str
    kind: str  # "node_modules" or "terraform-providers"
    mtime: float  # newest activity, see preview_activity
    scope: str = ""  # the directory whose whole tree counts as activity: the lockfile dir's parent when that is below the root
    ancestors: tuple[str, ...] = ()  # the lockfile dir and every directory above it that is strictly below the root


def _preview_lockfile_ok(run_dir: str, kind: str) -> bool:
    names = PREVIEW_LOCKFILES if kind == "node_modules" else (PREVIEW_TERRAFORM_LOCK,)
    for n in names:
        try:
            if stat.S_ISREG(os.lstat(os.path.join(run_dir, n)).st_mode):
                return True
        except OSError:
            continue
    return False


def preview_activity(scope: str, run_dir: str, artifact: str) -> float | None:
    """Newest mtime of `scope` (the whole first-level directory under the root that contains the candidate), the lockfile dir `run_dir`,
    the artifact dir, `node_modules/.package-lock.json`, the artifact's own top two levels (`node_modules/*` and
    `node_modules/*/*`) and every entry of a bounded recursive scan of `scope` that skips every `node_modules` and
    `.terraform/providers` subtree (symlinks are lstat'd, never followed). Because `scope` is the first-level directory, a fresh
    file anywhere in it (for example `run1/src/live.log` for `run1/apps/web/node_modules`) counts; a big shared first-level
    directory usually hits the entry bound and is kept. None means "treat as active": a bound (entries or depth) was hit, or any
    error."""
    try:
        newest = max(os.lstat(scope).st_mtime, os.lstat(run_dir).st_mtime, os.lstat(artifact).st_mtime)
        try:
            newest = max(newest, os.lstat(os.path.join(run_dir, "node_modules", ".package-lock.json")).st_mtime)
        except FileNotFoundError:
            pass
        seen = 0
        with os.scandir(artifact) as top:  # the artifact's own top two levels: a fresh install or update touches these
            for e in top:
                seen += 1
                st = e.stat(follow_symlinks=False)
                newest = max(newest, st.st_mtime)
                if stat.S_ISDIR(st.st_mode):
                    with os.scandir(e.path) as sub:
                        for e2 in sub:
                            seen += 1
                            if seen > PREVIEW_SCAN_ENTRIES:
                                return None
                            newest = max(newest, e2.stat(follow_symlinks=False).st_mtime)
                if seen > PREVIEW_SCAN_ENTRIES:
                    return None
        stack = [(scope, 0)]
        tf_providers = os.path.join(".terraform", "providers")
        while stack:
            d, depth = stack.pop()
            with os.scandir(d) as it:
                for e in it:
                    seen += 1
                    if seen > PREVIEW_SCAN_ENTRIES:
                        return None
                    if e.name == "node_modules" or e.path == artifact or e.path.endswith(os.sep + tf_providers):
                        continue
                    st = e.stat(follow_symlinks=False)
                    newest = max(newest, st.st_mtime)
                    if stat.S_ISDIR(st.st_mode):
                        if depth + 1 >= PREVIEW_SCAN_DEPTH:
                            with os.scandir(e.path) as sub:
                                if next(sub, None) is not None:
                                    return None  # unscanned content below the depth bound
                        else:
                            stack.append((e.path, depth + 1))
        return newest
    except OSError:
        return None


def check_preview_root(root: Path | str, home: Path | None = None) -> str:
    """The real path of `root`, which must be absolute, non-empty and strictly under the home directory (never `/`, never home itself)."""
    raw = str(root)
    expanded = os.path.expanduser(raw)
    if not raw.strip() or not os.path.isabs(expanded):
        raise ValueError(f"preview root must be a non-empty absolute path (got {raw!r})")
    real = os.path.realpath(expanded)
    h = os.path.realpath(home if home is not None else Path.home())
    if real in ("/", h) or not real.startswith(h + os.sep):
        raise ValueError(f"preview root must be strictly under the home directory (got {real})")
    return real


def preview_keep_sources(env: Mapping[str, str] | None = None, file: Path | None = None) -> list[str]:
    """Keep substrings from $CBX_PREVIEW_KEEP (comma separated) and from the lane home's `preview-keep.txt` (one per line, blanks and
    `#` comments ignored). A missing file is none; an unreadable one raises (the run then removes nothing)."""
    e = os.environ if env is None else env
    out = [x.strip() for x in e.get(PREVIEW_KEEP_ENV, "").split(",") if x.strip()]
    try:
        lines = (file or lane_home_dir() / PREVIEW_KEEP_FILE).read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        lines = []
    return out + [x.strip() for x in lines if x.strip() and not x.strip().startswith("#")]


def _never(path: str, keep: Iterable[str]) -> bool:
    return any(s in path for s in (*PREVIEW_NEVER_SUBSTRINGS, *keep) if s)


def find_preview_candidates(root: Path, keep: Iterable[str] = (), skipped: dict[str, int] | None = None) -> list[PreviewCandidate]:
    """Read-only walk under the real root, never following a symlink, never descending into an artifact. A candidate is a `node_modules`
    whose parent holds a lockfile, or a `.terraform/providers` whose run dir holds `.terraform.lock.hcl`; the run dir is never the root."""
    keep = tuple(keep)
    skip = skipped if skipped is not None else {}
    real_root = os.path.realpath(root)
    found: list[PreviewCandidate] = []

    def note(why: str) -> None:
        skip[why] = skip.get(why, 0) + 1

    for dp, dns, _fns in os.walk(real_root, followlinks=False):
        depth = 0 if dp == real_root else dp[len(real_root) + 1 :].count(os.sep) + 1
        keepers: list[str] = []
        for d in sorted(dns):
            if dp == real_root and d in PREVIEW_PROTECTED_TOP:
                note("protected-top-level")
                continue
            full = os.path.join(dp, d)
            is_nm, is_tf = d == "node_modules", d == ".terraform"
            if (is_nm or is_tf) and dp == real_root:
                note("root-level-artifact")  # never a candidate and never descended into
                continue
            if is_nm or is_tf:
                if os.path.islink(full):
                    note("symlink")
                    continue
                kind = "node_modules" if is_nm else "terraform-providers"
                art = full if is_nm else os.path.join(full, "providers")
                if not is_nm and (os.path.islink(art) or not os.path.isdir(art)):
                    note("symlink" if os.path.islink(art) else "no-providers-dir")
                    continue
                if not _preview_lockfile_ok(dp, kind):
                    note("no-lockfile")
                elif _never(art, keep):
                    note("keep-list")
                elif os.path.realpath(art) != art or not art.startswith(real_root + os.sep):
                    note("outside-root")
                else:
                    anc: list[str] = []
                    a = dp
                    while a != real_root and a.startswith(real_root + os.sep):
                        anc.append(a)
                        a = os.path.dirname(a)
                    scope = anc[-1]  # the whole first-level directory under the root that contains the candidate
                    m = preview_activity(scope, dp, art)
                    if m is None:
                        note("active-or-unscannable")
                        continue
                    found.append(PreviewCandidate(art, dp, kind, m, scope, tuple(anc)))
                continue  # an artifact directory (or `.terraform`) is never descended into
            if os.path.islink(full) or _never(full, keep) or depth + 1 >= PREVIEW_MAX_DEPTH:
                if _never(full, keep):
                    note("keep-list")
                continue
            keepers.append(d)
        dns[:] = keepers
    return sorted(found, key=lambda c: (c.mtime, c.artifact))


def _preview_busy_reason(c: PreviewCandidate, snap: tuple[set[str], list[str]]) -> str | None:
    """Busy when a process cwd lies inside, or a command line names, the artifact or ANY ancestor of the lockfile dir that is strictly
    below the root (whole path components: `/run1` is not `/run1-b`)."""
    cwds, cmds = snap
    dirs = c.ancestors or (c.run_dir,)
    if any(w == a or w.startswith(a + "/") for a in dirs for w in cwds):
        return "a process cwd is inside the run dir or one of its ancestors"
    names = re.compile("(?:" + "|".join(re.escape(x) for x in (*dirs, c.artifact)) + r")(?![\w.-])")
    if any(names.search(cmd) for cmd in cmds):
        return "a process command line names the run dir or one of its ancestors"
    return None


def preview_recheck(c: PreviewCandidate, real_root: str, min_idle_s: float, now: float) -> str | None:
    """Right before removal: why the walk's decision no longer holds (a reason key), else None. Each guard has its own key."""
    try:
        if not stat.S_ISDIR(os.lstat(c.artifact).st_mode):
            return "changed-type"
        if os.path.realpath(c.artifact) != c.artifact or not c.artifact.startswith(real_root + os.sep):
            return "outside-root"
        if not _preview_lockfile_ok(c.run_dir, c.kind):
            return "no-lockfile-now"
        m = preview_activity(c.scope or c.run_dir, c.run_dir, c.artifact)
        if m is None or now - m < min_idle_s:
            return "touched-since-walk"
    except OSError:
        return "unreadable"
    return None


def clean_preview_retention(
    root: Path | None = None, *, take_lock: bool = True, lock_path: Path | None = None, **kw: Any
) -> dict[str, Any]:
    """`_clean_preview_retention` under the housekeeping lock (non-blocking: held means this run does nothing). The housekeeping entry
    holds that lock itself and passes `take_lock=False`. Residual race: two runs that both find a dead holder's lock can both unlink and
    one of them may then create the file first; the loser's O_EXCL create fails, but a lock freshly created by the winner can be unlinked
    by a slower loser that read the old content, so in that window two runs can overlap. Removal of an already-removed directory is
    then skipped by the pre-removal recheck, so the overlap cannot double-delete or delete something else."""
    clock: Callable[[], float] = kw.get("clock") or time.time
    if not take_lock:
        return _clean_preview_retention(root, **kw)
    lock = lock_path or lane_home_dir() / "housekeeping.lock"
    if not acquire_lock(lock, now=clock()):
        return {"executed": kw.get("execute", False), "category": "preview-retention", "removed": [], "stopped": "lock held"}
    try:
        return _clean_preview_retention(root, **kw)
    finally:
        release_lock(lock)


def _clean_preview_retention(
    root: Path | None = None,
    *,
    execute: bool = False,
    min_idle_hours: float = DEFAULT_PREVIEW_IDLE_HOURS,
    keep: Iterable[str] = (),
    target_bytes: int = NO_TARGET_BYTES,
    budget_s: float = DEFAULT_PREVIEW_BUDGET_S,
    max_removals: int = DEFAULT_MAX_REMOVALS,
    audit_log: Path | None = None,
    procs: Procs = process_snapshot,
    free: Free | None = None,
    clock: Callable[[], float] = time.time,
    home: Path | None = None,
    keep_env: Mapping[str, str] | None = None,
    keep_file: Path | None = None,
) -> dict[str, Any]:
    """Remove idle, unused, reproducible per-run artifacts under the preview root (see the section comment). Dry-run unless `execute`.
    An unreadable process table removes nothing. Returns the removed relative paths with sizes and the MEASURED physical delta."""
    if not min_idle_hours > 0:  # also rejects NaN: the idle filter is never disabled by accident
        raise ValueError(f"min_idle_hours must be > 0 (got {min_idle_hours})")
    real_root = check_preview_root(root or PREVIEW_DEFAULT_ROOT, home)
    base = Path(real_root)
    free_fn: Free = free or (lambda: data_volume_free(DEFAULT_ROOT))
    log = audit_log or DEFAULT_HOME / "reclaim-audit.jsonl"
    keep = (*keep, *preview_keep_sources(keep_env, keep_file))
    started = clock()
    skipped: dict[str, int] = {}
    out: dict[str, Any] = {
        "executed": execute, "category": "preview-retention", "candidates": 0, "removed": [], "skipped": skipped, "freed_measured": 0,
        "stopped": "",
    }  # fmt: skip
    if not os.path.isdir(real_root):
        out["stopped"] = "root missing"
        return out
    found = find_preview_candidates(base, keep, skipped)
    cands = [c for c in found if clock() - c.mtime >= min_idle_hours * 3600.0]
    if len(found) > len(cands):
        skipped["not-idle"] = len(found) - len(cands)
    out["candidates"] = len(cands)
    snap: tuple[set[str], list[str]] | None = None
    snap_at = -1e9
    free_start = free_fn()
    for c in cands:
        rel = os.path.relpath(c.artifact, real_root)
        if clock() - started >= budget_s:
            out["stopped"] = "time budget"
            break
        if len(out["removed"]) >= max_removals:
            out["stopped"] = "removal cap"
            break
        before = free_fn()
        if before >= target_bytes:
            out["stopped"] = "target reached"
            break
        if snap is None or clock() - snap_at >= BUSY_TTL_S:
            try:
                snap, snap_at = procs(), clock()
            except (OSError, subprocess.SubprocessError):
                out["stopped"] = "process table unreadable"
                break
        if _preview_busy_reason(c, snap) is not None:
            skipped["process-attached"] = skipped.get("process-attached", 0) + 1
            continue
        # immediate re-check of everything the walk decided: type, containment, lockfile, idleness
        if (why := preview_recheck(c, real_root, min_idle_hours * 3600.0, clock())) is not None:
            skipped[why] = skipped.get(why, 0) + 1
            continue
        size = dir_size_estimate(c.artifact)
        rec: dict[str, Any] = {"path": rel, "kind": c.kind, "size_estimate": size}
        if execute:
            try:
                shutil.rmtree(c.artifact)
            except OSError as e:
                skipped["remove_failed"] = skipped.get("remove_failed", 0) + 1
                append_audit(log, {"ts": clock(), "event": "preview_retention_error", "path": rel, "error": f"{type(e).__name__}: {e}"})
                continue
            rec["measured_delta"] = free_fn() - before
        out["removed"].append(rec)
        append_audit(log, {"ts": clock(), "event": "preview_retention" if execute else "preview_retention_would_remove",
                           "executed": execute, **rec})  # fmt: skip
    else:
        out["stopped"] = "no more candidates"
    if execute:
        out["freed_measured"] = free_fn() - free_start  # the volume's own change, not a sum of sizes
    append_audit(log, {"ts": clock(), "event": "preview_retention_summary", "executed": execute, "candidates": out["candidates"],
                       "removed": len(out["removed"]), "freed_measured": out["freed_measured"], "stopped": out["stopped"]})  # fmt: skip
    return out


# ---- housekeeping (CIB-158): one guarded entry for a scheduler ---------------------------------------------------------------------
LOCK_STALE_S = 3 * 3600.0
DEFAULT_HOUSEKEEPING_BUDGET_S = 1500.0  # under the 30 minute launchd interval


LOCK_LIVE_STALE_S = 6 * 3600.0


def pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except OSError:
        return True  # exists, owned by someone else
    return True


def pid_command(pid: int) -> str | None:
    """The command line of `pid` from `ps`, None when it cannot be read."""
    try:
        r = subprocess.run(["ps", "-o", "command=", "-p", str(pid)], capture_output=True, text=True, timeout=30, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    return r.stdout.strip() or None if r.returncode == 0 else None


def acquire_lock(
    path: Path,
    *,
    now: float,
    pid: int | None = None,
    alive: Callable[[int], bool] = pid_alive,
    command: Callable[[int], str | None] = pid_command,
    stale_s: float = LOCK_STALE_S,
    live_stale_s: float = LOCK_LIVE_STALE_S,
) -> bool:
    """Create `path` exclusively with this PID. An existing lock is replaced when its PID is gone, or when the PID is alive but the
    lock is older than `live_stale_s` and that PID's command line no longer contains `reclaim.py` (PID reuse); a live PID whose
    command line still contains `reclaim.py` keeps blocking however old the lock is; a garbage lock (not JSON, a PID that is not
    a positive int or is out of range, a timestamp that is missing, NaN, infinite or in the future) only once it is older than
    `stale_s` by mtime, so it never blocks forever. False means another run holds it and the caller does nothing."""
    me = os.getpid() if pid is None else pid
    path.parent.mkdir(parents=True, exist_ok=True)
    for _ in range(2):
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            try:
                held = json.loads(path.read_text(encoding="utf-8"))
                hpid, ts = held["pid"], float(held["ts"])
                if not math.isfinite(ts) or ts > now + 60.0:
                    raise ValueError("garbage timestamp")  # NaN, infinite or in the future
                if isinstance(hpid, bool) or not isinstance(hpid, int) or hpid <= 0:
                    raise ValueError("garbage pid")
                if not alive(hpid):
                    stale = True
                else:
                    cmd = command(hpid)
                    stale = now - ts >= live_stale_s and cmd is not None and "reclaim.py" not in cmd
            except (OSError, ValueError, KeyError, TypeError, OverflowError):
                try:
                    stale = now - path.stat().st_mtime >= stale_s
                except OSError:
                    stale = True
            if not stale:
                return False
            try:
                path.unlink()
            except FileNotFoundError:
                pass
            except OSError:
                return False
            continue
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(json.dumps({"pid": me, "ts": now}))
        return True
    return False


def release_lock(path: Path, *, pid: int | None = None) -> None:
    me = os.getpid() if pid is None else pid
    try:
        if json.loads(path.read_text(encoding="utf-8")).get("pid") == me:
            path.unlink()
    except (OSError, ValueError, AttributeError):
        pass


def housekeeping(
    repo: Path,
    root: Path,
    *,
    execute: bool = False,
    target_bytes: int = PREVENTIVE_TRIGGER_BYTES,
    budget_s: float = DEFAULT_HOUSEKEEPING_BUDGET_S,
    home: Path = DEFAULT_HOME,
    audit_log: Path | None = None,
    lock_path: Path | None = None,
    free: Free | None = None,
    clock: Callable[[], float] = time.time,
    cache_kw: dict[str, Any] | None = None,
    preview_kw: dict[str, Any] | None = None,
    worktree_kw: dict[str, Any] | None = None,
    min_idle_days: float = DEFAULT_RETENTION_IDLE_DAYS,
) -> dict[str, Any]:
    """Only while free space is under `target_bytes`: host caches, then preview retention, then worktree retention, sharing one time
    budget and stopping early once the target is met. One run at a time (lock file). A failing step is logged and never stops the next.
    Dry-run unless `execute`. Preview retention (CIB-158) only removes an artifact when its WHOLE first-level directory under the
    preview root shows no activity in a bounded recursive scan (a bound hit or error counts as
    active), no process cwd or command line lies inside or names any ancestor of the lockfile dir below the root, and no keep
    substring matches any part of its path."""
    free_fn: Free = free or (lambda: data_volume_free(root))
    log = audit_log or home / "reclaim-audit.jsonl"
    lock = lock_path or home / "housekeeping.lock"
    start_free = free_fn()
    if start_free >= target_bytes:
        return {"ran": False, "reason": "free space is at or above the target", "free": start_free, "target": target_bytes}
    started = clock()
    if not acquire_lock(lock, now=started):
        return {"ran": False, "reason": "another housekeeping run holds the lock", "free": start_free}
    out: dict[str, Any] = {"ran": True, "executed": execute, "free_start": start_free, "target": target_bytes, "steps": {}}
    pkw: dict[str, Any] = {
        "execute": execute, "audit_log": log, "free": free_fn, "clock": clock, "target_bytes": target_bytes, "take_lock": False,
        **(preview_kw or {}),
    }  # fmt: skip
    try:
        steps: list[tuple[str, Callable[[float], dict[str, Any]]]] = [
            ("host_caches", lambda b: clean_host_caches(execute=execute, audit_log=log, free=free_fn, clock=clock, budget_s=min(
                DEFAULT_CACHE_BUDGET_S, b), **(cache_kw or {}))),
            ("preview_retention", lambda b: clean_preview_retention(**{**pkw, "budget_s": b})),
            ("worktrees", lambda b: apply(repo, root, execute=execute, target_bytes=target_bytes, budget_s=b, audit_log=log,
                                          free=free_fn, clock=clock, min_idle_s=min_idle_days * 86400.0, **(worktree_kw or {}))),
        ]  # fmt: skip
        for name, step in steps:
            remaining = budget_s - (clock() - started)
            if remaining <= 0:
                out["steps"][name] = {"skipped": "time budget"}
                continue
            if name != "host_caches" and free_fn() >= target_bytes:
                out["steps"][name] = {"skipped": "target reached"}
                continue
            try:
                out["steps"][name] = step(remaining)
            except Exception as e:  # noqa: BLE001 - housekeeping must never fail the scheduler
                out["steps"][name] = {"error": f"{type(e).__name__}: {e}"}
                append_audit(log, {"ts": clock(), "event": "housekeeping_error", "step": name, "error": f"{type(e).__name__}: {e}"})
        out["free_end"] = free_fn()
        if execute:
            out["freed_measured"] = out["free_end"] - start_free
        append_audit(log, {"ts": clock(), "event": "housekeeping", "executed": execute, "free_start": start_free,
                           "free_end": out["free_end"], "steps": {k: sorted(v) for k, v in out["steps"].items()}})  # fmt: skip
    finally:
        release_lock(lock)
    return out


def due(state: Path, now: float, min_interval_s: float = MIN_INTERVAL_S) -> bool:
    try:
        last = float(json.loads(state.read_text(encoding="utf-8")).get("last_run", 0))
    except (OSError, ValueError, AttributeError, TypeError):
        return True
    return now - last >= min_interval_s


def reclaim_once(
    repo: Path = DEFAULT_REPO,
    root: Path = DEFAULT_ROOT,
    *,
    home: Path = DEFAULT_HOME,
    now: float | None = None,
    min_interval_s: float = MIN_INTERVAL_S,
    host_caches: bool = False,
    cache_kw: dict[str, Any] | None = None,
    preview_retention: bool = False,
    preview_kw: dict[str, Any] | None = None,
    host_check: host_guard.HostCheck | None = None,
    **kw: Any,
) -> dict[str, Any]:
    """The tick entry point: at most one real `apply --execute` per `min_interval_s`, recorded in a state file before it starts. With
    `host_caches`, regenerable host caches are cleaned first (only while free space is under the target; a failure there is recorded and
    never stops the worktree reclaim). With `preview_retention`, idle reproducible preview artifacts are then removed under the same
    condition and error handling (CIB-158). Preview retention only removes an artifact when its WHOLE first-level directory under
    the preview root shows no activity in a bounded recursive scan (a bound hit or error counts as
    active), no process cwd or command line lies inside or names any ancestor of the lockfile dir below the root, and no keep
    substring matches any part of its path."""
    if host_check is not None and not (v := host_check("disk", None)).ok:  # before the rate-limit state is written: a refusal costs no slot
        return host_guard.refusal(v)
    t = time.time() if now is None else now
    state = home / "reclaim-state.json"
    if not due(state, t, min_interval_s):
        return {"ran": False, "reason": f"rate limited ({min_interval_s:.0f} s)"}
    home.mkdir(parents=True, exist_ok=True)
    state.write_text(json.dumps({"last_run": t}), encoding="utf-8")
    kw.setdefault("audit_log", home / "reclaim-audit.jsonl")
    out: dict[str, Any] = {"ran": True}
    if host_caches:
        ckw = {
            "free": kw.get("free") or (lambda: data_volume_free(root)),
            "audit_log": kw["audit_log"],
            "host_check": host_check,
            **(cache_kw or {}),
        }
        try:
            if ckw["free"]() < kw.get("target_bytes", DEFAULT_TARGET_BYTES):
                out["host_caches"] = clean_host_caches(execute=True, **ckw)
        except Exception as e:  # noqa: BLE001 - housekeeping must never break the tick
            out["host_caches"] = {"error": f"{type(e).__name__}: {e}"}
    if preview_retention:
        pkw = {
            "free": kw.get("free") or (lambda: data_volume_free(root)),
            "audit_log": kw["audit_log"],
            "lock_path": home / "housekeeping.lock",
            **(preview_kw or {}),
        }
        try:
            target = kw.get("target_bytes", DEFAULT_TARGET_BYTES)
            if pkw["free"]() < target:  # re-read after the host caches: they may already have met the target
                out["preview_retention"] = clean_preview_retention(execute=True, target_bytes=target, **pkw)
        except Exception as e:  # noqa: BLE001 - housekeeping must never break the tick
            out["preview_retention"] = {"error": f"{type(e).__name__}: {e}"}
    try:
        return {**out, **apply(repo, root, execute=True, **kw)}
    except OSError as e:
        return {**out, "error": f"{type(e).__name__}: {e}"}


def disk_gate_is_only_blocker(detail: str) -> bool:
    """`detail` is the admission output. True when it refuses and every `reason:` names the disk gate."""
    if "disk gate" not in detail:
        return False
    reasons = [r for r in detail.split("reason:")[1:] if r.strip()]
    return bool(reasons) and all("disk gate" in r for r in reasons)


def _positive_days(text: str) -> float:
    try:
        v = float(text)
    except ValueError:
        raise argparse.ArgumentTypeError(f"not a number: {text!r}") from None
    if not v > 0 or v == float("inf"):
        raise argparse.ArgumentTypeError(f"must be a finite number > 0 (got {text})")
    return v


def _preview_root_arg(text: str) -> str:
    if not text.strip():
        raise argparse.ArgumentTypeError("preview root must not be empty")
    return text


def main(argv: Iterable[str] | None = None, *, host_check: host_guard.HostCheck | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0] if __doc__ else "")
    p.add_argument("--repo", default=str(DEFAULT_REPO))
    p.add_argument("--root", default=str(DEFAULT_ROOT))
    sub = p.add_subparsers(dest="cmd")
    c = sub.add_parser("classify", help="read-only (default)")
    c.add_argument("--json", action="store_true")
    a = sub.add_parser("apply", help="dry-run unless --execute")
    a.add_argument("--execute", action="store_true")
    a.add_argument("--target-gib", type=float, default=DEFAULT_TARGET_BYTES / GIB)
    a.add_argument("--budget-s", type=float, default=DEFAULT_BUDGET_S)
    a.add_argument("--max-removals", type=int, default=DEFAULT_MAX_REMOVALS)
    a.add_argument("--audit-log", default=str(DEFAULT_HOME / "reclaim-audit.jsonl"))
    r = sub.add_parser("retention", help="remove clean, remote-contained worktrees idle for N days; dry-run unless --execute")
    r.add_argument("--execute", action="store_true")
    r.add_argument("--min-idle-days", type=_positive_days, default=DEFAULT_RETENTION_IDLE_DAYS)
    r.add_argument("--budget-s", type=float, default=DEFAULT_BUDGET_S)
    r.add_argument("--max-removals", type=int, default=DEFAULT_MAX_REMOVALS)
    r.add_argument("--audit-log", default=str(DEFAULT_HOME / "reclaim-audit.jsonl"))
    h = sub.add_parser("host-cache", help="allowlisted reproducible host caches; dry-run unless --execute")
    h.add_argument("--execute", action="store_true")
    h.add_argument("--only", action="append", choices=[c.name for c in HOST_CACHES])
    h.add_argument("--audit-log", default=str(DEFAULT_HOME / "reclaim-audit.jsonl"))
    pr = sub.add_parser("preview-retention", help="idle reproducible per-run node_modules / .terraform/providers; dry-run unless --execute")
    pr.add_argument("--execute", action="store_true")
    pr.add_argument("--preview-root", type=_preview_root_arg, default=str(PREVIEW_DEFAULT_ROOT))
    pr.add_argument("--min-idle-hours", type=_positive_days, default=DEFAULT_PREVIEW_IDLE_HOURS)
    pr.add_argument(
        "--keep-substring", action="append", default=[], help="never touch a path containing this (repeatable; name the active run)"
    )
    pr.add_argument("--budget-s", type=float, default=DEFAULT_PREVIEW_BUDGET_S)
    pr.add_argument("--audit-log", default=str(DEFAULT_HOME / "reclaim-audit.jsonl"))
    hk = sub.add_parser("housekeeping", help="below the preventive target only: host-cache, preview-retention, worktrees; always exits 0")
    hk.add_argument("--execute", action="store_true")
    hk.add_argument("--preview-root", type=_preview_root_arg, default=str(PREVIEW_DEFAULT_ROOT))
    hk.add_argument("--min-idle-hours", type=_positive_days, default=DEFAULT_PREVIEW_IDLE_HOURS)
    hk.add_argument("--min-idle-days", type=_positive_days, default=DEFAULT_RETENTION_IDLE_DAYS)
    hk.add_argument(
        "--keep-substring", action="append", default=[], help="never touch a path containing this (repeatable; name the active run)"
    )
    hk.add_argument("--budget-s", type=float, default=DEFAULT_HOUSEKEEPING_BUDGET_S)
    hk.add_argument("--lock-file", default=str(DEFAULT_HOME / "housekeeping.lock"))
    hk.add_argument("--audit-log", default=str(DEFAULT_HOME / "reclaim-audit.jsonl"))
    o = sub.add_parser("orphans", help="orphaned e2e Chrome / node --test processes; read-only unless --execute")
    o.add_argument("--execute", action="store_true")
    o.add_argument("--min-age-hours", type=float, default=DEFAULT_MIN_AGE_HOURS)
    o.add_argument("--grace-s", type=float, default=DEFAULT_GRACE_S)
    o.add_argument("--audit-log", default=str(DEFAULT_HOME / "reclaim-audit.jsonl"))
    args = p.parse_args(list(argv) if argv is not None else None)
    repo, root = Path(args.repo).expanduser(), Path(args.root).expanduser()
    executes = bool(getattr(args, "execute", False))
    check: host_guard.HostCheck | None = None
    if executes:  # every destructive path is gated; the read-only and dry-run forms never need an acknowledgement
        check = host_check or host_guard.HostGuard(lane_home_dir())
        verdict = check("disk", None)
        if not verdict.ok:
            print(json.dumps(host_guard.refusal(verdict), indent=1, sort_keys=True))
            return 3
    try:
        if args.cmd == "orphans":
            out = orphans(
                root, execute=args.execute, min_age_hours=args.min_age_hours, grace_s=args.grace_s,
                audit_log=Path(args.audit_log).expanduser(), host_check=check,
            )  # fmt: skip
            print(json.dumps(out, indent=1, sort_keys=True))
            return 0
        if args.cmd == "preview-retention":
            out = clean_preview_retention(
                Path(args.preview_root), execute=args.execute, min_idle_hours=args.min_idle_hours, keep=args.keep_substring,
                budget_s=args.budget_s, audit_log=Path(args.audit_log).expanduser(),
            )  # fmt: skip
            print(json.dumps(out, indent=1, sort_keys=True))
            return 0
        if args.cmd == "housekeeping":
            try:
                out = housekeeping(
                    repo, root, execute=args.execute, budget_s=args.budget_s, audit_log=Path(args.audit_log).expanduser(),
                    lock_path=Path(args.lock_file).expanduser(), min_idle_days=args.min_idle_days,
                    preview_kw={"root": Path(args.preview_root), "min_idle_hours": args.min_idle_hours, "keep": args.keep_substring},
                    cache_kw={"host_check": check},
                )  # fmt: skip
            except Exception as e:  # noqa: BLE001 - a scheduler-run housekeeping failure is logged, never a non-zero exit
                out = {"ran": False, "error": f"{type(e).__name__}: {e}"}
            print(json.dumps(out, indent=1, sort_keys=True))
            return 0
        if args.cmd == "host-cache":
            out = clean_host_caches(execute=args.execute, audit_log=Path(args.audit_log).expanduser(), only=args.only, host_check=check)
            print(json.dumps(out, indent=1, sort_keys=True))
            return 0
        if args.cmd == "retention":
            out = apply(
                repo, root, execute=args.execute, target_bytes=NO_TARGET_BYTES, budget_s=args.budget_s, max_removals=args.max_removals,
                min_idle_s=args.min_idle_days * 86400.0, audit_log=Path(args.audit_log).expanduser(),
            )  # fmt: skip
            out["note"] = (
                "physical savings are usually small: worktrees share hardlinked package-store files; only freed_measured "
                "(statvfs delta, --execute) is real, size_estimate in the audit log is logical size"
            )
            print(json.dumps(out, indent=1, sort_keys=True))
            return 0
        if args.cmd == "apply":
            out = apply(
                repo, root, execute=args.execute, target_bytes=int(args.target_gib * GIB), budget_s=args.budget_s,
                max_removals=args.max_removals, audit_log=Path(args.audit_log).expanduser(),
            )  # fmt: skip
            print(json.dumps(out, indent=1, sort_keys=True))
            return 0
        rep = classify(repo, root)
        if getattr(args, "json", False):
            print(json.dumps([asdict(w) for w in rep.classified], indent=1))
        else:
            print(json.dumps(rep.counts(), sort_keys=True))
        return 0
    except (OSError, ValueError) as e:
        print(f"reclaim: {type(e).__name__}: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
