"""Host-local campaign continuation (CIB-57, founder decision 2026-12-03 item 11).

A background benchmark that finishes while no agent session is alive would otherwise sit unprocessed. This launcher is started by an
event, never by a polling loop: launchd `WatchPaths` fires it when a completion marker appears in `<campaign>/.claude/completions/`.
It then decides, from durable files only, whether to start ONE headless Claude Code session that continues the campaign:

* a marker that nobody has consumed exists (the trigger; no marker, no run);
* no STOP file, and `campaign_status` is `active` or `waiting` (a founder stop or a finished campaign is respected);
* no other Claude session works in the campaign directory (an interactive session sees the marker through the Stop hook instead);
* the launch ledger allows it: at most MAX_PER_DAY runs per 24 h, at least MIN_GAP_S between runs, never a marker twice, and the
  breaker is open after MAX_CONSECUTIVE_FAILURES failed runs until a person resets it by deleting the ledger's `failures` count;
* an exclusive file lock is free (two launchd firings never run two sessions).

It never touches resource admission: the resumed session runs heavy steps through `memory-admission.py` like any session, and this
launcher starts nothing heavy itself. It never kills a process except its direct `claude` child past RUN_TIMEOUT_S
(its own children are orphaned, not killed). Every decision is appended to `completions.log`.
"""

import argparse
import contextlib
import fcntl
import json
import math
import os
import re
import shlex
import signal
import stat
import subprocess
import sys
import tempfile
import time
import uuid
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

MAX_PER_DAY = 6
MIN_GAP_S = 900
MAX_CONSECUTIVE_FAILURES = 3
RUN_TIMEOUT_S = 6 * 3600
DAY_S = 86400
RESUMABLE = ("active", "waiting")
LSOF_FAILED = "LSOF_FAILED"
SESSION_ID = re.compile(r"[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}")  # a UUID: never starts with "-", so never a flag
SAFE_ID = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*")


@dataclass(frozen=True)
class Decision:
    action: str  # "run" | "skip"
    reason: str
    markers: tuple[str, ...] = ()


@dataclass
class Ledger:
    runs: list[float] = field(default_factory=list)
    consumed: list[str] = field(default_factory=list)
    failures: int = 0

    @staticmethod
    def from_json(raw: object) -> "Ledger":
        if not isinstance(raw, dict):
            return Ledger()
        runs = [float(x) for x in raw.get("runs", []) if isinstance(x, (int, float))]
        consumed = [x for x in raw.get("consumed", []) if isinstance(x, str)]
        failures = raw.get("failures", 0)
        return Ledger(runs, consumed, failures if isinstance(failures, int) and failures >= 0 else 0)

    def to_json(self) -> dict[str, Any]:
        return {"runs": self.runs[-200:], "consumed": self.consumed[-500:], "failures": self.failures}


def decide(
    now: float,
    campaign_status: str | None,
    stop_present: bool,
    markers: Sequence[str],
    session_alive: bool,
    ledger: Ledger,
) -> Decision:
    """Pure launch decision. `markers` are the ids of completion markers currently in the directory."""
    if stop_present:
        return Decision("skip", "STOP file present")
    if campaign_status not in RESUMABLE:
        return Decision("skip", f"campaign_status={campaign_status!r} is not resumable")
    fresh = tuple(m for m in markers if m not in ledger.consumed)
    if not fresh:
        return Decision("skip", "no unconsumed completion marker")
    if ledger.failures >= MAX_CONSECUTIVE_FAILURES:
        return Decision("skip", f"breaker open after {ledger.failures} consecutive failed runs")
    if session_alive:
        return Decision("skip", "a Claude session is already working in the campaign directory")
    recent = [t for t in ledger.runs if now - t < DAY_S]
    if len(recent) >= MAX_PER_DAY:
        return Decision("skip", f"{len(recent)} runs in the last 24 h (limit {MAX_PER_DAY})")
    if ledger.runs and now - max(ledger.runs) < MIN_GAP_S:
        return Decision("skip", f"last run was {int(now - max(ledger.runs))} s ago (minimum {MIN_GAP_S})")
    return Decision("run", "unconsumed marker, no live session, budget available", fresh)


def resume_prompt(markers: Sequence[str], campaign_dir: Path | None = None, plan_path: Path | None = None) -> str:
    ids = ", ".join(markers)
    where = str(campaign_dir.resolve()) if campaign_dir is not None else "."
    consume_cmd = f"python3 {shlex.quote(str(Path(__file__).resolve()))} consume {shlex.quote(where)} <marker>"
    dispatch_cmd = f"python3 {shlex.quote(str(Path(__file__).resolve().parent / 'dispatch.py'))} --campaign {shlex.quote(where)}"
    plan = (
        f" The dispatcher wrote an advisory plan to {plan_path} (next light/medium tasks, heavy workloads to register, derived campaign "
        "status; see tools/campaign/dispatch.py). Verify it against CAMPAIGN_STATE.json, then run the listed tasks in parallel slots; "
        "an empty PR queue is never a reason to stop while the plan names executable or blocked work. When a task or marker is fully "
        f"processed run `{dispatch_cmd} consume` (each completion event counts once); claim tasks you start with "
        f"`{dispatch_cmd} next-tasks --slots <N> --claim`; review `{dispatch_cmd} sync` (a dry run) and, if it is right, register "
        f"the listed heavy workloads with `{dispatch_cmd} sync --apply`."
        if plan_path is not None
        else ""
    )
    return (
        "Resume the CIB campaign (host-local continuation, marker(s): "
        f"{ids}). Read CAMPAIGN_STATE.json, HANDOFF.md and .claude/completions/<marker>.json in the campaign directory, process "
        "the completed evidence it names, update Jira and the state file, do the required independent review and merge workflow, then "
        "continue the next actionable task. Respect resource admission, the founder-decision boundaries recorded in "
        f"CAMPAIGN_STATE.json and the STOP file. When a marker is fully processed, run `{consume_cmd}` "
        "for it (never move the file by hand: that leaves a stale job record). "
        "Do not start a second heavy job while admission refuses." + plan
    )


def session_alive_in(campaign_dir: Path, lsof: Callable[[], str] | None = None) -> bool:
    """True when a `claude` process other than this one has its working directory inside the campaign directory."""
    text = lsof() if lsof is not None else _lsof_claude()
    if text == LSOF_FAILED:
        return True  # cannot tell: fail closed, never start a second session beside a possibly live one
    root = str(campaign_dir.resolve())
    for line in text.splitlines():
        parts = line.split(None, 8)
        if len(parts) < 9 or not parts[0].startswith("claude"):
            continue
        if parts[1] == str(os.getpid()):
            continue
        cwd = parts[8].strip()
        if cwd == root or cwd.startswith(root + "/"):
            return True
    return False


def _lsof_claude() -> str:
    try:
        return subprocess.run(["lsof", "-a", "-d", "cwd", "-c", "claude"], capture_output=True, text=True, timeout=20).stdout
    except (OSError, subprocess.SubprocessError):
        return LSOF_FAILED


def _save(path: Path, ledger: Ledger) -> None:
    tmp = path.with_suffix(".tmp")  # temp file then rename: a crash never leaves a half-written ledger
    tmp.write_text(json.dumps(ledger.to_json()), encoding="utf-8")
    tmp.replace(path)


def _log(campaign_dir: Path, message: str) -> None:
    try:
        with (campaign_dir / ".claude" / "completions.log").open("a", encoding="utf-8") as f:
            f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} {message}\n")
    except OSError:
        pass


def run(
    campaign_dir: Path,
    *,
    now: float | None = None,
    dry_run: bool = False,
    command: Sequence[str] | None = None,
    lsof: Callable[[], str] | None = None,
    plan_hook: Callable[[Path, float], Path | None] | None = None,
) -> Decision:
    """One launch attempt. `command` overrides the claude invocation (tests); `lsof` overrides session detection. `plan_hook(campaign
    dir, now)` writes the dispatcher's advisory plan and returns its path; by default it runs only for a real launch (no `command`
    override). It is called only when a session is about to start, and a failure in it never blocks the launch."""
    t = time.time() if now is None else now
    claude_dir = campaign_dir / ".claude"
    comp = claude_dir / "completions"
    comp.mkdir(parents=True, exist_ok=True)
    lock_path = claude_dir / "completions.lock"
    with lock_path.open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            _log(campaign_dir, "skip: another launcher holds the lock")
            return Decision("skip", "lock held")
        ledger_path = claude_dir / "completions-ledger.json"
        try:
            ledger = Ledger.from_json(json.loads(ledger_path.read_text(encoding="utf-8")))
        except FileNotFoundError:
            ledger = Ledger()
        except (OSError, ValueError):
            # An unreadable ledger would silently reset the breaker, the daily cap and the consumed markers: refuse instead.
            _log(campaign_dir, "skip: launch ledger exists but cannot be read")
            return Decision("skip", "ledger unreadable")
        session_id: str | None = None
        try:
            state = json.loads((campaign_dir / "CAMPAIGN_STATE.json").read_text(encoding="utf-8"))
            status = state.get("campaign_status")
            candidate = state.get("resume_session_id")
            session_id = candidate if isinstance(candidate, str) and SESSION_ID.fullmatch(candidate) else None
        except (OSError, ValueError, AttributeError):
            status = None
        markers = sorted(p.stem for p in comp.glob("*.json") if SAFE_ID.fullmatch(p.stem))  # the id goes into the prompt
        decision = decide(t, status, (campaign_dir / "STOP").exists(), markers, session_alive_in(campaign_dir, lsof), ledger)
        _log(campaign_dir, f"{decision.action}: {decision.reason} markers={list(markers)}")
        if decision.action != "run" or dry_run:
            return decision
        hook = plan_hook if plan_hook is not None else default_plan_hook if command is None else None
        plan_path: Path | None = None
        if hook is not None:
            try:
                plan_path = hook(campaign_dir, t)
            except Exception as e:  # planning is advisory: whatever fails, the continuation itself must still start
                _log(campaign_dir, f"dispatch plan not written: {type(e).__name__}")
        ledger.runs.append(t)
        _save(ledger_path, ledger)
        # An explicit session id (CAMPAIGN_STATE.json `resume_session_id`) is exact; `--continue` takes the most recent conversation
        # in the directory, which may not be the campaign session (NOT_VERIFIED, see the continuation doc).
        pick = [f"--resume={session_id}"] if session_id else ["--continue"]
        cmd = list(command) if command is not None else [
            "claude", "-p", resume_prompt(decision.markers, campaign_dir, plan_path), *pick, "--permission-mode", "auto",
        ]  # fmt: skip
        out = claude_dir / "resume-runs"
        out.mkdir(exist_ok=True)
        log_file = out / f"resume-{int(t)}.log"
        try:
            with log_file.open("w", encoding="utf-8") as lf:
                proc = subprocess.run(cmd, cwd=campaign_dir, stdout=lf, stderr=subprocess.STDOUT, timeout=RUN_TIMEOUT_S, check=False)
            ok = proc.returncode == 0
        except (OSError, subprocess.SubprocessError) as e:
            _log(campaign_dir, f"run failed to complete: {type(e).__name__}")
            ok = False
        ledger.failures = 0 if ok else ledger.failures + 1
        if ok:
            ledger.consumed.extend(decision.markers)
        _save(ledger_path, ledger)
        _log(campaign_dir, f"run finished ok={ok} failures={ledger.failures} log={log_file.name}")
        return decision


def default_plan_hook(campaign_dir: Path, now: float) -> Path | None:
    """The dispatcher's plan next to (not inside) the completion markers: `.claude/dispatch/plan.json`. Imported here because
    dispatch imports lane, which imports this module."""
    import dispatch

    return dispatch.write_plan(campaign_dir, now)


def write_marker(
    campaign_dir: Path, marker_id: str, rc: int, results: Sequence[str] = (), note: str = "", now: float | None = None
) -> Path:
    """Record that a background job finished. Atomic (temp file then rename) so the launcher never reads half a marker."""
    if not SAFE_ID.fullmatch(marker_id):
        raise ValueError(f"unsafe marker id {marker_id!r}")
    comp = campaign_dir / ".claude" / "completions"
    comp.mkdir(parents=True, exist_ok=True)
    final = comp / f"{marker_id}.json"
    body = {"id": marker_id, "finished_at": time.time() if now is None else now, "rc": rc, "results": list(results), "note": note}
    _atomic_write(final, json.dumps(body))
    return final


# --- Job registry (CIB-57): one stable id per logical job, one waiter, idempotent consume ------------------------------------------
MAX_PID = 2**22  # Linux pid_max ceiling (macOS is lower); anything above is not a real pid
MAX_AWAIT_S = 6 * 3600  # hard ceiling on any `await`, whatever the caller asks for
AWAIT_POLL_S = 1.0
EXIT_TIMEOUT, EXIT_STOP, EXIT_OTHER_WAITER, EXIT_ORPHANED, EXIT_UNKNOWN_JOB, EXIT_DUPLICATE = 3, 4, 5, 6, 7, 75


def _atomic_write(final: Path, text: str) -> None:
    """Write to a unique temp file in the same directory, then rename: readers never see half a file, a crash leaves no fixed-name temp."""
    fd, tmp = tempfile.mkstemp(dir=final.parent, prefix=f".{final.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, final)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def pid_alive(pid: int) -> bool:
    if pid <= 0 or pid > MAX_PID:
        return False
    try:
        os.kill(pid, 0)
    except (ProcessLookupError, OverflowError, ValueError):
        return False
    except PermissionError:
        return True  # exists, owned by someone else
    return True


def _jobs_dir(campaign_dir: Path) -> Path:
    return campaign_dir / ".claude" / "jobs"


def _marker_path(campaign_dir: Path, job_id: str) -> Path:
    return campaign_dir / ".claude" / "completions" / f"{job_id}.json"


def register_job(
    campaign_dir: Path,
    job_id: str,
    *,
    pid: int,
    command: str = "",
    owner: str = "",
    ticket: str = "",
    expected: str = "",
    timeout_s: int = RUN_TIMEOUT_S,
    now: float | None = None,
) -> tuple[dict[str, Any], bool]:
    """Register a logical job. Returns (record, created). A second registration of the same id returns the first record unchanged:
    the record is written complete to a temp file and hard-linked into place, which fails atomically if the id already exists."""
    if not SAFE_ID.fullmatch(job_id):
        raise ValueError(f"unsafe job id {job_id!r}")
    if not 0 < pid <= MAX_PID:
        raise ValueError(f"pid {pid} out of range 1..{MAX_PID}")
    jobs = _jobs_dir(campaign_dir)
    jobs.mkdir(parents=True, exist_ok=True)
    with _registry_lock(jobs):  # heal, clash check and create are one step: no other register or heal can interleave
        return _register_locked(campaign_dir, job_id, jobs, pid, command, owner, ticket, expected, timeout_s, now)


@contextlib.contextmanager
def _registry_lock(jobs: Path) -> Iterator[None]:
    with (jobs / ".registry.lock").open("a+", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)  # released by the kernel when the holder exits
        yield


def _delete_if_same(campaign_dir: Path, job_id: str, judged: dict[str, Any]) -> bool:
    """Compare-and-delete (caller holds the registry lock): remove the record only if it is still the one that was judged.
    Returns True when the judged record is gone, False when a different record is now in place (left untouched)."""
    current = read_job(campaign_dir, job_id)
    if current is None:
        return True
    if current.get("started") != judged.get("started") or current.get("pid") != judged.get("pid"):
        return False
    (_jobs_dir(campaign_dir) / f"{job_id}.json").unlink(missing_ok=True)
    return True


def _heal_consumed(campaign_dir: Path, job_id: str, judged: dict[str, Any], before_delete: Callable[[], None] | None = None) -> bool:
    """Self-heal a record judged DONE_CONSUMED. `before_delete` is a test seam between the judgement and the delete."""
    if before_delete is not None:
        before_delete()
    jobs = _jobs_dir(campaign_dir)
    with _registry_lock(jobs):
        return _delete_if_same(campaign_dir, job_id, judged)


def _register_locked(
    campaign_dir: Path,
    job_id: str,
    jobs: Path,
    pid: int,
    command: str,
    owner: str,
    ticket: str,
    expected: str,
    timeout_s: int,
    now: float | None,
) -> tuple[dict[str, Any], bool]:
    existing = read_job(campaign_dir, job_id)
    if existing is not None and job_status(campaign_dir, job_id, now) == "DONE_CONSUMED":
        _delete_if_same(campaign_dir, job_id, existing)  # self-heal: a hand-moved marker left a stale record
    clash = [p.stem for p in jobs.glob("*.json") if p.stem.lower() == job_id.lower() and p.stem != job_id]
    if clash:
        raise ValueError(f"job id {job_id!r} differs only by case from registered {clash[0]!r}")
    final = jobs / f"{job_id}.json"
    record: dict[str, Any] = {
        "id": job_id, "pid": pid, "command": command[:500], "owner_worktree": owner, "ticket": ticket,
        "expected_output": expected, "timeout_s": min(max(timeout_s, 1), MAX_AWAIT_S * 4), "started": time.time() if now is None else now,
    }  # fmt: skip
    fd, tmp = tempfile.mkstemp(dir=jobs, prefix=f".{job_id}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(json.dumps(record))
        try:
            os.link(tmp, final)
        except FileExistsError:
            return read_job(campaign_dir, job_id) or record, False
        return record, True
    finally:
        Path(tmp).unlink(missing_ok=True)


def read_job(campaign_dir: Path, job_id: str) -> dict[str, Any] | None:
    try:
        raw = json.loads((_jobs_dir(campaign_dir) / f"{job_id}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return raw if isinstance(raw, dict) else None


def _consumed_since(campaign_dir: Path, job_id: str, started: object) -> bool:
    """True when processed/<id>.json exists and was finished at or after this job started (so an older, reused id does not count)."""
    path = _marker_path(campaign_dir, job_id).parent / "processed" / f"{job_id}.json"
    try:
        finished = json.loads(path.read_text(encoding="utf-8")).get("finished_at")
    except (OSError, ValueError, AttributeError):
        return False
    return isinstance(finished, (int, float)) and isinstance(started, (int, float)) and finished >= started


def job_status(campaign_dir: Path, job_id: str, now: float | None = None) -> str:
    """DONE (marker present), DONE_CONSUMED (marker already in processed/, record left behind), RUNNING, OVERDUE (alive past its
    timeout), ORPHANED_PRODUCER (pid gone, no marker), UNKNOWN (no record)."""
    t = time.time() if now is None else now
    if _marker_path(campaign_dir, job_id).exists():
        return "DONE" if read_job(campaign_dir, job_id) else "ORPHANED_MARKER"
    job = read_job(campaign_dir, job_id)
    if job is None:
        return "UNKNOWN"
    if _consumed_since(campaign_dir, job_id, job.get("started")):
        return "DONE_CONSUMED"
    pid = job.get("pid")
    if not isinstance(pid, int) or not pid_alive(pid):
        return "ORPHANED_PRODUCER"
    started, limit = job.get("started"), job.get("timeout_s")
    if isinstance(started, (int, float)) and isinstance(limit, (int, float)) and t - started > limit:
        return "OVERDUE"
    return "RUNNING"


def list_jobs(campaign_dir: Path, now: float | None = None) -> list[dict[str, Any]]:
    """Every registered job and every unprocessed marker with its status; ORPHANED_* rows need a person or the owning session."""
    ids = {p.stem for p in _jobs_dir(campaign_dir).glob("*.json") if SAFE_ID.fullmatch(p.stem)}
    ids |= {p.stem for p in (campaign_dir / ".claude" / "completions").glob("*.json") if SAFE_ID.fullmatch(p.stem)}
    rows = []
    for job_id in sorted(ids):
        job = read_job(campaign_dir, job_id) or {}
        status = job_status(campaign_dir, job_id, now)
        if status == "DONE_CONSUMED" and not _heal_consumed(campaign_dir, job_id, job):
            status = job_status(campaign_dir, job_id, now)  # a fresh record replaced it meanwhile: report that one, delete nothing
        rows.append({
            "id": job_id, "status": status, "pid": job.get("pid"), "ticket": job.get("ticket", ""),
            "owner_worktree": job.get("owner_worktree", ""), "marker": _marker_path(campaign_dir, job_id).exists(),
        })  # fmt: skip
    return rows


def consume(campaign_dir: Path, job_id: str) -> bool:
    """Idempotent: move the marker to processed/, drop the job record. The `.wait` lock file is left (harmless: flock dies with
    its holder). Returns False when there was nothing to do."""
    if not SAFE_ID.fullmatch(job_id):
        raise ValueError(f"unsafe job id {job_id!r}")
    moved = False
    marker = _marker_path(campaign_dir, job_id)
    processed = marker.parent / "processed"
    try:
        processed.mkdir(parents=True, exist_ok=True)
        os.replace(marker, processed / marker.name)
        moved = True
    except FileNotFoundError:
        pass
    for p in (_jobs_dir(campaign_dir) / f"{job_id}.json",):
        try:
            p.unlink()
            moved = True
        except FileNotFoundError:
            pass
    return moved


def await_marker(
    campaign_dir: Path,
    job_id: str,
    timeout_s: float,
    *,
    poll_s: float = AWAIT_POLL_S,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> int:
    """Bounded wait for a job's marker; returns 0 at once if it exists. One waiter per job id (flock; the kernel drops it with the
    process, so a dead waiter's lock file never blocks). Refuses to wait on a job nobody registered or whose producer is gone."""
    if not SAFE_ID.fullmatch(job_id):
        raise ValueError(f"unsafe job id {job_id!r}")
    if not math.isfinite(timeout_s):
        raise ValueError(f"timeout must be finite, got {timeout_s!r}")
    timeout_s = min(max(timeout_s, 0.0), float(MAX_AWAIT_S))
    if _marker_path(campaign_dir, job_id).exists():
        return 0
    if (campaign_dir / "STOP").exists():
        return EXIT_STOP
    status = job_status(campaign_dir, job_id)
    if status == "DONE_CONSUMED":
        return 0
    if status == "UNKNOWN":
        return EXIT_UNKNOWN_JOB
    if status == "ORPHANED_PRODUCER":
        return EXIT_ORPHANED
    _jobs_dir(campaign_dir).mkdir(parents=True, exist_ok=True)
    with (_jobs_dir(campaign_dir) / f"{job_id}.wait").open("a+", encoding="utf-8") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return EXIT_OTHER_WAITER
        lock.seek(0)
        lock.truncate()
        lock.write(str(os.getpid()))
        lock.flush()
        deadline = clock() + timeout_s
        while True:
            if _marker_path(campaign_dir, job_id).exists():
                return 0
            if (campaign_dir / "STOP").exists():
                return EXIT_STOP
            if job_status(campaign_dir, job_id) == "ORPHANED_PRODUCER":
                return EXIT_ORPHANED
            if clock() >= deadline:
                return EXIT_TIMEOUT
            sleep(poll_s)


def _finite_seconds(raw: str) -> float:
    try:
        value = float(raw)
    except ValueError:
        raise argparse.ArgumentTypeError(f"not a number: {raw!r}") from None
    if not math.isfinite(value):
        raise argparse.ArgumentTypeError(f"timeout must be finite, got {raw!r}")
    return value


def _job_cli(args: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="campaign_resume.py")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("jobs").add_argument("dir")
    reg = sub.add_parser("register")
    reg.add_argument("dir")
    reg.add_argument("id")
    reg.add_argument("--pid", type=int, required=True)
    reg.add_argument("--command", default="")
    reg.add_argument("--owner", default="")
    reg.add_argument("--ticket", default="")
    reg.add_argument("--expected", default="")
    reg.add_argument("--timeout", type=int, default=RUN_TIMEOUT_S)
    wait = sub.add_parser("await")
    wait.add_argument("dir")
    wait.add_argument("id")
    wait.add_argument("--timeout", type=_finite_seconds, required=True)
    con = sub.add_parser("consume")
    con.add_argument("dir")
    con.add_argument("id")
    ns = parser.parse_args(args)
    camp = Path(ns.dir)
    if ns.cmd == "jobs":
        rows = list_jobs(camp)
        print(json.dumps(rows, indent=1))
        return 1 if any(r["status"].startswith("ORPHANED") for r in rows) else 0
    if not SAFE_ID.fullmatch(ns.id):
        print(f"unsafe job id {ns.id!r}", file=sys.stderr)
        return 2
    if ns.cmd == "register":
        try:
            record, created = register_job(
                camp, ns.id, pid=ns.pid, command=ns.command, owner=ns.owner, ticket=ns.ticket, expected=ns.expected, timeout_s=ns.timeout
            )
        except ValueError as e:
            print(f"register: {e}", file=sys.stderr)
            return 2
        print(json.dumps({"created": created, "record": record}))
        return 0
    if ns.cmd == "consume":
        print(json.dumps({"consumed": consume(camp, ns.id)}))
        return 0
    code = await_marker(camp, ns.id, ns.timeout)
    print(json.dumps({"id": ns.id, "exit": code}))
    return code


# --- Admission-recovery watcher (CIB-57): one bounded waiter per admission condition, dispatch through the existing marker path ---------
# The watcher only asks the real checker (`memory-admission.py check --weight W`) whether it admits; the checker owns the thresholds
# (16 MiB/s swap I/O) and the 3-good-checks-30-s-apart hysteresis, which are NOT reimplemented here. It runs no heavy work, holds no
# reservation and calls no LLM: when the checker admits, it writes ONE completion marker for the pending jobs, and the existing
# LaunchAgent / resume launcher (STOP, breaker, 6-per-day, 15-minute gap, live-session checks) decides whether a session starts.
ADMISSION_MIN_INTERVAL_S = 60.0  # the checker asks for >= 30 s between checks; stay well above it
ADMISSION_MAX_INTERVAL_S = 300.0
ADMISSION_DEFAULT_WINDOW_S = 6 * 3600
ADMISSION_MAX_WINDOW_S = 24 * 3600  # hard ceiling, whatever the caller asks for
ADMISSION_CHECK_TIMEOUT_S = 60.0
ADMISSION_MAX_UNPARSEABLE = 3  # consecutive unusable checker answers before the watcher gives up (never grants on them)
ADMISSION_HEARTBEAT_S = 3600.0  # at most one "still refused" log line per hour when nothing changed
ADMISSION_REFUSE_RC = 77  # memory-admission.py REFUSE_RC
EXIT_UNPARSEABLE = 8
ADMISSION_WEIGHTS = ("heavy", "light")
MAX_DESCRIPTION = 4096
MAX_COND_LEN = 64  # marker file `admission-<cond>-<epoch>-<8 hex>.json` stays far below the 255-byte file name limit
MAX_JOB_ID_LEN = 100  # `.<id>.<random>.tmp` temp names stay below 255 too
LOCK_RETRIES = 5  # a status probe holds watch.lock for microseconds; a starting watcher retries instead of exiting 5 at once
LOCK_RETRY_S = 0.1


def default_admission_command(weight: str) -> list[str]:
    checker = Path.home() / "coding-agent-environment" / "scripts" / "memory-admission.py"
    return ["python3", str(checker), "check", "--weight", weight]


def parse_check(rc: int, stdout: str) -> tuple[str, str]:
    """Classify one checker answer as ("ADMIT"|"REFUSE"|"UNPARSEABLE", first line). Strict on purpose: only exit 0 with an `ADMIT`
    head, or exit 77 with a `REFUSE` head, count; an exit code and a head that disagree, or anything else, is UNPARSEABLE."""
    lines = stdout.strip().splitlines()
    head = lines[0].strip() if lines else ""
    if rc == 0 and re.match(r"ADMIT\b", head):
        return "ADMIT", head
    if rc == ADMISSION_REFUSE_RC and re.match(r"REFUSE\b", head):
        return "REFUSE", " ".join(ln.strip() for ln in lines)[:300]
    return "UNPARSEABLE", f"rc={rc} head={head[:120]!r}"


def _run_check(command: Sequence[str], timeout_s: float = ADMISSION_CHECK_TIMEOUT_S) -> tuple[str, str]:
    try:
        proc = subprocess.run(list(command), capture_output=True, text=True, timeout=timeout_s, check=False)
    except (OSError, subprocess.SubprocessError) as e:
        return "UNPARSEABLE", f"checker failed: {type(e).__name__}"
    return parse_check(proc.returncode, proc.stdout)


def _admission_dir(campaign_dir: Path, cond: str) -> Path:
    return campaign_dir / ".claude" / "admission" / cond


def _check_ids(cond: str, job_id: str | None = None) -> None:
    for name, limit, is_cond in ((cond, MAX_COND_LEN, True), (job_id, MAX_JOB_ID_LEN, False)):
        if name is None:
            continue
        if not SAFE_ID.fullmatch(name):
            raise ValueError(f"unsafe id {name!r}")
        if is_cond and name != name.lower():
            # macOS file systems are case-insensitive: `Light` and `light` would share one directory and one watch.lock
            raise ValueError(f"condition id {name!r} must be lower case")
        if len(name) > limit:
            raise ValueError(f"id too long ({len(name)} > {limit}): {name[:20]!r}...")


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return raw if isinstance(raw, dict) else None


def enqueue_job(
    campaign_dir: Path, cond: str, job_id: str, *, description: str = "", command: str = "", now: float | None = None
) -> tuple[dict[str, Any], bool]:
    """Register a pending job under an admission condition. Atomic create (hard link): a second enqueue of the same id returns the
    first record unchanged; an id that was already dispatched is a duplicate too (use a fresh id per attempt)."""
    _check_ids(cond, job_id)
    base = _admission_dir(campaign_dir, cond)
    (base / "pending").mkdir(parents=True, exist_ok=True)
    (base / "dispatched").mkdir(exist_ok=True)
    with (base / "dispatch.lock").open("a+", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)  # a dispatch moves jobs pending/ -> dispatched/: never look in between
        return _enqueue_locked(base, cond, job_id, description, command, now)


def _enqueue_locked(base: Path, cond: str, job_id: str, description: str, command: str, now: float | None) -> tuple[dict[str, Any], bool]:
    clash = [
        p.stem
        for sub in ("pending", "dispatched")
        for p in (base / sub).glob("*.json")
        if p.stem.lower() == job_id.lower() and p.stem != job_id
    ]
    if clash:
        raise ValueError(f"job id {job_id!r} differs only by case from {clash[0]!r}")
    for sub in ("dispatched", "pending"):
        existing = _read_json(base / sub / f"{job_id}.json")
        if existing is not None:
            return existing, False
    record: dict[str, Any] = {
        "id": job_id, "condition": cond, "command": command[:500], "description": description[:MAX_DESCRIPTION],
        "enqueued_at": time.time() if now is None else now,
    }  # fmt: skip
    final = base / "pending" / f"{job_id}.json"
    fd, tmp = tempfile.mkstemp(dir=base / "pending", prefix=f".{job_id}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(json.dumps(record))
        try:
            os.link(tmp, final)
        except FileExistsError:
            return _read_json(final) or record, False
        return record, True
    finally:
        Path(tmp).unlink(missing_ok=True)


def pending_jobs(campaign_dir: Path, cond: str) -> list[str]:
    return sorted(p.stem for p in (_admission_dir(campaign_dir, cond) / "pending").glob("*.json") if SAFE_ID.fullmatch(p.stem))


def dispatch_pending(campaign_dir: Path, cond: str, *, now: float | None = None) -> str | None:
    """Exactly-once hand-off of the pending jobs to the existing resume mechanism; returns the marker id (None: nothing to do).

    Under an exclusive lock: (1) a batch record is created atomically (the jobs and the marker id), (2) the jobs are moved from
    pending/ to dispatched/, (3) the completion marker is written unless that marker id already exists or was already consumed,
    (4) the batch record is removed. A crash anywhere leaves the batch record, and the next call finishes the same batch with the
    same marker id instead of starting another one; jobs enqueued meanwhile stay pending for the next grant."""
    _check_ids(cond)
    base = _admission_dir(campaign_dir, cond)
    base.mkdir(parents=True, exist_ok=True)
    t = time.time() if now is None else now
    with (base / "dispatch.lock").open("a+", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        batch_path = base / "batch.json"
        batch = _read_json(batch_path)
        if batch is None:
            jobs = pending_jobs(campaign_dir, cond)
            if not jobs:
                return None
            batch = {"marker": f"admission-{cond}-{int(t)}-{uuid.uuid4().hex[:8]}", "jobs": jobs, "created_at": t}
            _atomic_write(batch_path, json.dumps(batch))
        marker = str(batch["marker"])
        jobs = [j for j in batch.get("jobs", []) if isinstance(j, str) and SAFE_ID.fullmatch(j)]
        (base / "dispatched").mkdir(exist_ok=True)
        notes: list[str] = []
        results: list[str] = []
        for job in jobs:
            src, dst = base / "pending" / f"{job}.json", base / "dispatched" / f"{job}.json"
            if src.exists():
                os.replace(src, dst)  # idempotent: a replay finds the source gone and the destination in place
            rec = _read_json(dst) or {}
            results.append(str(dst))
            notes.append(f"{job}: {str(rec.get('description', ''))[:200]}")
        comp = campaign_dir / ".claude" / "completions"
        if not (comp / f"{marker}.json").exists() and not (comp / "processed" / f"{marker}.json").exists():
            write_marker(campaign_dir, marker, 0, results, note=f"admission '{cond}' granted; run these jobs: " + " | ".join(notes), now=t)
        batch_path.unlink(missing_ok=True)
        return marker


def _write_watcher_state(base: Path, state: dict[str, Any]) -> None:
    _atomic_write(base / "watcher.json", json.dumps(state))


def _stop_or_unresumable(campaign_dir: Path) -> str | None:
    if (campaign_dir / "STOP").exists():
        return "STOP file present"
    try:
        status = json.loads((campaign_dir / "CAMPAIGN_STATE.json").read_text(encoding="utf-8")).get("campaign_status")
    except (OSError, ValueError, AttributeError):
        return None  # no state file: the launcher decides; a missing file is not a stop
    return None if status in RESUMABLE else f"campaign_status={status!r} is not resumable"


def watch_admission(
    campaign_dir: Path,
    cond: str,
    *,
    weight: str | None = None,
    interval_s: float = ADMISSION_MIN_INTERVAL_S,
    max_interval_s: float = ADMISSION_MAX_INTERVAL_S,
    window_s: float = ADMISSION_DEFAULT_WINDOW_S,
    command: Sequence[str] | None = None,
    check: Callable[[], tuple[str, str]] | None = None,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
    wall: Callable[[], float] = time.time,
) -> tuple[int, str]:
    """The single bounded waiter of one admission condition. Returns (exit code, outcome). One waiter per condition (flock, dropped
    by the kernel with the process, so a stale lock or a stale watcher.json never blocks or lies). Exits when: the jobs were
    dispatched (0), nothing is pending (0), the window ends (3), STOP or an unresumable campaign (4), another waiter exists (5),
    or the checker is unusable 3 times in a row (8). It never grants on a refusal or on an unparseable answer."""
    _check_ids(cond)
    # The weight is bound to the condition: only a condition literally named `light` may be watched with the light weight; every
    # other condition id (`heavy` or a task-specific id) is gated as heavy and refuses any other --weight.
    required = "light" if cond == "light" else "heavy"
    if weight not in (None, required):
        raise ValueError(f"condition {cond!r} is watched with weight {required!r}, not {weight!r}")
    weight = required
    if weight not in ADMISSION_WEIGHTS:
        raise ValueError(f"weight must be one of {ADMISSION_WEIGHTS}")
    if not (math.isfinite(interval_s) and math.isfinite(max_interval_s) and math.isfinite(window_s)):
        raise ValueError("interval, max interval and window must be finite")
    interval = max(interval_s, ADMISSION_MIN_INTERVAL_S)
    ceiling = max(max_interval_s, interval)
    window = min(max(window_s, 0.0), float(ADMISSION_MAX_WINDOW_S))
    asker = check if check is not None else (lambda: _run_check(command if command is not None else default_admission_command(weight)))
    base = _admission_dir(campaign_dir, cond)
    base.mkdir(parents=True, exist_ok=True)
    with (base / "watch.lock").open("a+", encoding="utf-8") as lock:
        for attempt in range(LOCK_RETRIES):
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if attempt == LOCK_RETRIES - 1:
                    return EXIT_OTHER_WAITER, "another waiter holds this condition"
                time.sleep(LOCK_RETRY_S)  # real sleep on purpose: this is about a concurrent process, not about the check cadence
        deadline = clock() + window
        started = wall()
        state: dict[str, Any] = {"pid": os.getpid(), "condition": cond, "weight": weight, "started": started, "window_s": window}
        _log(campaign_dir, f"admission[{cond}]: watching weight={weight} window={int(window)}s interval={int(interval)}-{int(ceiling)}s")
        wait, unusable, last_sig, last_log = interval, 0, "", clock()
        outcome = (EXIT_TIMEOUT, "window ended without a grant")
        try:
            while True:
                if not pending_jobs(campaign_dir, cond) and not (base / "batch.json").exists():
                    outcome = (0, "nothing pending")
                    break
                stop = _stop_or_unresumable(campaign_dir)
                if stop is not None:
                    outcome = (EXIT_STOP, stop)
                    break
                verdict, text = asker()
                _write_watcher_state(base, {**state, "last_check": wall(), "last_verdict": verdict})
                if verdict == "ADMIT":
                    stop = _stop_or_unresumable(campaign_dir)  # a STOP created while the checker ran still wins
                    if stop is not None:
                        outcome = (EXIT_STOP, stop)
                        break
                    marker = dispatch_pending(campaign_dir, cond)
                    _log(campaign_dir, f"admission[{cond}]: ADMIT; dispatched marker={marker}")
                    if not pending_jobs(campaign_dir, cond):
                        outcome = (0, f"dispatched marker={marker}")
                        break
                    wait, unusable = interval, 0  # jobs enqueued during the dispatch: ask again, never re-dispatch without a fresh ADMIT
                else:
                    unusable = unusable + 1 if verdict == "UNPARSEABLE" else 0
                    sig = re.sub(r"[\d.]+", "#", f"{verdict} {text}")
                    if sig != last_sig or clock() - last_log >= ADMISSION_HEARTBEAT_S:
                        _log(campaign_dir, f"admission[{cond}]: {verdict} {text[:200]}")
                        last_sig, last_log = sig, clock()
                    if unusable >= ADMISSION_MAX_UNPARSEABLE:
                        outcome = (EXIT_UNPARSEABLE, f"checker unusable {unusable} times in a row; failed closed")
                        break
                # The checker's own hysteresis needs several good checks; do not stretch the gap while it is making progress.
                recovering = verdict == "REFUSE" and "hysteresis: recovering" in text
                delay = interval if recovering else wait
                wait = interval if recovering else min(wait * 2, ceiling)
                if clock() + delay >= deadline:
                    break
                sleep(delay)
        except (SystemExit, KeyboardInterrupt):
            outcome = (EXIT_STOP, "terminated by signal")  # logged below; the jobs stay pending for the next watcher
            raise
        finally:
            (base / "watcher.json").unlink(missing_ok=True)
            _log(campaign_dir, f"admission[{cond}]: exit {outcome[0]} {outcome[1]}")
    return outcome


def admission_status(campaign_dir: Path, cond: str) -> dict[str, Any]:
    """WATCHING (the lock is held), DISPATCH_INCOMPLETE (a batch record from a crash: the next watcher or dispatch finishes it),
    ORPHANED (jobs pending, nobody watching), IDLE (nothing pending). The lock, not watcher.json, is the truth."""
    _check_ids(cond)
    base = _admission_dir(campaign_dir, cond)
    pend = pending_jobs(campaign_dir, cond)
    held = False
    if (base / "watch.lock").exists():
        with (base / "watch.lock").open("a+", encoding="utf-8") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                held = True
    info = _read_json(base / "watcher.json") if held else None
    if held:
        status = "WATCHING"
    elif (base / "batch.json").exists():
        status = "DISPATCH_INCOMPLETE"
    elif pend:
        status = "ORPHANED"
    else:
        status = "IDLE"
    return {"condition": cond, "status": status, "pending": pend, "watcher": info}


def spawn_watcher(campaign_dir: Path, cond: str, extra: Sequence[str] = ()) -> int:
    """Start a detached watcher (own session: it survives the agent session that enqueued the job, not a reboot). It refuses by
    itself (exit 5) when one is already running, so a spawn can never create a second waiter."""
    proc = subprocess.Popen(
        [sys.executable, str(Path(__file__).resolve()), "admission-watch", str(campaign_dir), cond, *extra],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
    )  # fmt: skip
    return proc.pid


def _read_description(path: Path) -> str:
    """At most MAX_DESCRIPTION characters of a regular UTF-8 file; never reads the whole file, never follows a FIFO or device."""
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)  # O_NONBLOCK: opening a FIFO with no writer must not hang
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError("not a regular file")
    except BaseException:
        os.close(fd)
        raise
    with os.fdopen(fd, "r", encoding="utf-8") as f:
        return f.read(MAX_DESCRIPTION)


def _admission_cli(args: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="campaign_resume.py")
    sub = parser.add_subparsers(dest="cmd", required=True)
    enq = sub.add_parser("admission-enqueue")
    enq.add_argument("dir")
    enq.add_argument("cond")
    enq.add_argument("id")
    enq.add_argument("--description-file")
    enq.add_argument("--command", default="", help="informational note stored in the job record; the watcher never runs it")
    enq.add_argument("--start", action="store_true", help="also start a detached watcher if none is running")
    for name in ("admission-watch", "admission-status"):
        p = sub.add_parser(name)
        p.add_argument("dir")
        p.add_argument("cond")
        if name == "admission-watch":
            p.add_argument(
                "--weight",
                choices=ADMISSION_WEIGHTS,
                default=None,
                help="default and only allowed value: heavy, except for the condition named light",
            )
            p.add_argument("--interval", type=_finite_seconds, default=ADMISSION_MIN_INTERVAL_S)
            p.add_argument("--max-interval", type=_finite_seconds, default=ADMISSION_MAX_INTERVAL_S)
            p.add_argument("--window", type=_finite_seconds, default=float(ADMISSION_DEFAULT_WINDOW_S))
        else:
            p.add_argument("--restart", action="store_true", help="start a watcher when the status is ORPHANED")
    ns = parser.parse_args(args)
    camp = Path(ns.dir)
    try:
        _check_ids(ns.cond, getattr(ns, "id", None))
    except ValueError as e:
        print(f"{ns.cmd}: {e}", file=sys.stderr)
        return 2
    if ns.cmd == "admission-enqueue":
        description = ""
        if ns.description_file:
            try:
                description = _read_description(Path(ns.description_file))
            except (OSError, ValueError) as e:  # UnicodeDecodeError is a ValueError
                print(f"admission-enqueue: cannot read description file: {e}", file=sys.stderr)
                return 2
        try:
            record, created = enqueue_job(camp, ns.cond, ns.id, description=description, command=ns.command)
        except ValueError as e:
            print(f"admission-enqueue: {e}", file=sys.stderr)
            return 2
        spawned = spawn_watcher(camp, ns.cond) if ns.start and created else None
        print(json.dumps({"created": created, "record": record, "watcher_pid": spawned}))
        return 0 if created else EXIT_DUPLICATE
    if ns.cmd == "admission-status":
        info = admission_status(camp, ns.cond)
        if ns.restart and info["status"] in ("ORPHANED", "DISPATCH_INCOMPLETE"):
            info["watcher_pid"] = spawn_watcher(camp, ns.cond)
        print(json.dumps(info))
        return 1 if info["status"] in ("ORPHANED", "DISPATCH_INCOMPLETE") and not ns.restart else 0

    def _terminate(_sig: int, _frame: object) -> None:
        raise SystemExit(EXIT_STOP)  # the `finally` in watch_admission removes watcher.json; the kernel drops the lock

    signal.signal(signal.SIGTERM, _terminate)
    try:
        code, why = watch_admission(
            camp, ns.cond, weight=ns.weight, interval_s=ns.interval, max_interval_s=ns.max_interval, window_s=ns.window
        )
    except ValueError as e:
        print(f"admission-watch: {e}", file=sys.stderr)
        return 2
    print(json.dumps({"condition": ns.cond, "exit": code, "outcome": why}))
    return code


def main(argv: Sequence[str]) -> int:
    args = list(argv[1:])
    if args[:1] == ["run-marked"]:
        rest = args[1:]
        if "--" not in rest or rest.index("--") != 2 or len(rest) < 4:
            print("usage: campaign_resume.py run-marked <campaign dir> <id> -- <command ...>", file=sys.stderr)
            return 2
        cmd = rest[3:]
        if not SAFE_ID.fullmatch(rest[1]):
            print(f"run-marked: unsafe marker id {rest[1]!r}", file=sys.stderr)
            return 2
        camp = Path(rest[0])
        if _marker_path(camp, rest[1]).exists():
            print(f"run-marked: job {rest[1]!r} already has a marker; not starting a duplicate", file=sys.stderr)
            return EXIT_DUPLICATE
        try:
            _, created = register_job(camp, rest[1], pid=os.getpid(), command=" ".join(cmd))
        except ValueError as e:
            print(f"run-marked: {e}", file=sys.stderr)
            return 2
        if not created:
            print(f"run-marked: job {rest[1]!r} is already registered; not starting a duplicate (see `jobs`)", file=sys.stderr)
            return EXIT_DUPLICATE
        try:
            rc = subprocess.run(cmd, check=False).returncode
        except OSError as e:
            print(f"run-marked: cannot start {cmd[0]!r}: {e}", file=sys.stderr)
            rc = 127
        write_marker(Path(rest[0]), rest[1], rc, note=f"run-marked: {' '.join(cmd)[:200]}")
        return rc
    if args[:1] == ["mark-done"]:
        rest = args[1:]
        if len(rest) < 3:
            print("usage: campaign_resume.py mark-done <campaign dir> <id> <rc> [result path ...]", file=sys.stderr)
            return 2
        if not re.fullmatch(r"-?\d{1,4}", rest[2]):
            print("mark-done: rc must be an integer", file=sys.stderr)
            return 2
        if not SAFE_ID.fullmatch(rest[1]):
            print(f"mark-done: unsafe marker id {rest[1]!r}", file=sys.stderr)
            return 2
        print(write_marker(Path(rest[0]), rest[1], int(rest[2]), rest[3:]))
        return 0
    if args[:1] in (["jobs"], ["await"], ["consume"], ["register"]):
        return _job_cli(args)
    if args[:1] in (["admission-enqueue"], ["admission-watch"], ["admission-status"]):
        return _admission_cli(args)
    dry = "--dry-run" in args
    dirs = [a for a in args if not a.startswith("--")]
    if len(dirs) != 1:
        print("usage: campaign_resume.py [--dry-run] <campaign dir>", file=sys.stderr)
        return 2
    decision = run(Path(dirs[0]), dry_run=dry)
    print(json.dumps({"action": decision.action, "reason": decision.reason, "markers": list(decision.markers)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
