"""Fair, resource-aware time slicing of the campaign's heavy lane (CIB-153). Policy: docs/engineering/HEAVY-LANE-SCHEDULING.md.

A single long job (the Gate B simulation, about 150 CPU hours) must not hold the heavy lane for days while short jobs (cold-click
batches, browser end-to-end runs, the Python golden journeys) wait. Every job registered here is RESUMABLE through its own flag
(`sim_run.py run --max-minutes N`, `coldClickRunner.mjs --resume --stop-after K`, ...); this scheduler only decides WHICH job gets the
next bounded window and starts it, one slice at a time:

* a job of the `interactive` class runs before a `batch` job; inside a class the job with the least virtual run time goes first
  (deficit style: every slice charges its measured minutes), so two equal jobs alternate windows;
* starvation bound: a ready job that was passed over `--starvation-windows` times (default 3) runs next, whatever its class;
* `memory-admission.py check --weight <job weight>` runs before EVERY slice. A refusal (or an unparseable answer: fail closed) starts
  nothing and backs off (60 s doubling to 15 min) for that weight; pressure is never overridden;
* a job whose `blocked_by` process (pid AND start time) is alive is not started: that is how a run started outside the scheduler
  (for example a sim run in another worktree that shares the state file) keeps its lane without being signalled;
* a crashed slice keeps the job's own state (the scheduler never touches it), marks the job `retry` and gives up after
  `max_failures` consecutive failures (`failed`, reset by `resume`);
* the only process it ever signals is a child it started itself, verified by pid AND start time just before `os.kill`: SIGTERM when a
  slice overruns its window plus grace, or on a second stop signal. Never SIGKILL, never a process group, never a foreign process.

It is a FOREGROUND command (`python3 tools/campaign/lane.py run`): no daemon, no launchd, no cron. It runs only while its shell lives;
nothing resumes it automatically. A child is started in its own session, so it finishes its window even if the shell dies; a later
`run` waits for such a survivor (never relaunches or signals it). State lives outside git in `~/.cache/codebax-lane/` (override with
`--home` or CODEBAX_LANE_HOME).
"""

import argparse
import contextlib
import fcntl
import json
import os
import re
import shlex
import signal
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable, Iterator, Sequence
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path
from typing import Any, Protocol

import host_guard
from campaign_resume import ADMISSION_MIN_INTERVAL_S, default_admission_command, parse_check

HOME_ENV = "CODEBAX_LANE_HOME"
DEFAULT_HOME = Path.home() / ".cache" / "codebax-lane"
REGISTRY_VERSION = 1
CLASS_RANK = {"interactive": 0, "batch": 1}
WEIGHTS = ("heavy", "light")
DEFAULT_STARVATION_WINDOWS = 3
DEFAULT_MAX_FAILURES = 3
DEFAULT_GRACE_MIN = 10.0
BACKOFF_MIN_S = 60.0
BACKOFF_MAX_S = 900.0
RETRY_BASE_S = 300.0  # a crashed job waits failures x this before its next try
POLL_S = 5.0  # child wait granularity
IDLE_S = 60.0  # sleep when nothing can run yet
ADMISSION_TIMEOUT_S = 60.0
EXIT_LOCKED = 75
EXIT_NOT_ACKNOWLEDGED = 74  # `run` refused: this machine is not the one the lane state is bound to (host_guard)
PS = "/bin/ps"  # absolute: PATH is not trusted (the admission command, inherited from campaign_resume, runs `python3` from PATH)
JOB_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")  # also a file name under <home>/logs: no separator, no "..", no leading dot
UNKNOWN_START = "?"  # `ps` could not be run: the process identity is unknown, which counts as ALIVE (never as gone)
ASSIGNMENT = re.compile(r"([A-Za-z_][A-Za-z0-9_]*)=.*", re.DOTALL)


class Clock(Protocol):
    def now(self) -> float: ...
    def sleep(self, seconds: float) -> None: ...


class Child(Protocol):
    pid: int
    start: str

    def wait(self, timeout: float) -> int | None: ...
    def terminate(self) -> bool: ...


class Launcher(Protocol):
    def start(self, argv: Sequence[str], cwd: str, log: Path) -> Child: ...


class SystemClock:
    def now(self) -> float:
        return time.time()

    def sleep(self, seconds: float) -> None:
        time.sleep(seconds)


def process_start(pid: int) -> str | None:
    """The kernel's start time of `pid` (`ps -o lstart=`), None when no such process, UNKNOWN_START when `ps` itself failed. Together
    with the pid it identifies one process across pid reuse; command lines are never read (they may carry secrets) and `pgrep -f` is
    never used."""
    if pid <= 0:
        return None
    try:
        out = subprocess.run([PS, "-o", "lstart=", "-p", str(pid)], capture_output=True, text=True, timeout=10, env={"LC_ALL": "C"})
    except (OSError, subprocess.SubprocessError):
        return UNKNOWN_START
    text = out.stdout.strip()
    return text if out.returncode == 0 and text else None


def same_process(identity: Callable[[int], str | None], pid: int, start: str) -> bool:
    """Is the process recorded as (pid, start) still alive? Fail closed: an unknown identity (now or at record time) of an existing
    pid counts as alive, so a survivor is waited for and a lock is respected rather than replaced. Never used to permit a signal."""
    now = identity(pid)
    if now is None:
        return False
    return now == start or UNKNOWN_START in (now, start) or not start


def check_name(name: object) -> str:
    if not isinstance(name, str) or not JOB_NAME.fullmatch(name):
        raise ValueError(f"unsafe job name {name!r} (allowed: {JOB_NAME.pattern})")
    return name


def job_log(home: Path, name: str) -> Path:
    return home / "logs" / f"{check_name(name)}.log"


def redact(argv: Sequence[str]) -> list[str]:
    """For display only: `KEY=value` arguments (an `env` prefix, `--token=...` is not matched) print as `KEY=***`."""
    return [f"{m.group(1)}=***" if (m := ASSIGNMENT.fullmatch(a)) else a for a in argv]


class PopenChild:
    def __init__(self, proc: "subprocess.Popen[bytes]", start: str, identity: Callable[[int], str | None]) -> None:
        self.proc = proc
        self.pid = proc.pid
        self.start = start
        self._identity = identity

    def wait(self, timeout: float) -> int | None:
        try:
            return self.proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            return None

    def terminate(self) -> bool:
        """SIGTERM to this child only, after re-verifying pid AND start time; False (nothing sent) when it is not provably the same
        process (an unknown start time never permits a signal)."""
        if self.proc.poll() is not None or self.start == UNKNOWN_START or self._identity(self.pid) != self.start:
            return False
        os.kill(self.pid, signal.SIGTERM)
        return True


class PopenLauncher:
    def __init__(self, identity: Callable[[int], str | None] = process_start) -> None:
        self._identity = identity

    def start(self, argv: Sequence[str], cwd: str, log: Path) -> Child:
        log.parent.mkdir(parents=True, exist_ok=True)
        with log.open("ab") as out:
            proc = subprocess.Popen(
                list(argv), cwd=cwd, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT, start_new_session=True
            )
        return PopenChild(proc, self._identity(proc.pid) or UNKNOWN_START, self._identity)


def system_admission(weight: str) -> tuple[str, str]:
    try:
        proc = subprocess.run(default_admission_command(weight), capture_output=True, text=True, timeout=ADMISSION_TIMEOUT_S, check=False)
    except (OSError, subprocess.SubprocessError) as e:
        return "UNPARSEABLE", f"checker failed: {type(e).__name__}"
    return parse_check(proc.returncode, proc.stdout)


@dataclass
class Job:
    name: str
    argv: list[str]
    cwd: str
    weight: str = "heavy"
    priority: str = "batch"
    window_min: float = 30.0
    grace_min: float = DEFAULT_GRACE_MIN
    units: int = 0  # substituted for `{units}` (for example cold-click runs per slice)
    est_remaining_min: float | None = None
    refused_rcs: list[int] = field(default_factory=list)  # exit codes that mean "the job's own admission refused": not a crash
    blocked_by: list[dict[str, Any]] = field(default_factory=list)  # [{"pid": int, "start": str}] foreign processes to wait for
    done_check: list[str] | None = None  # argv; exit 0 after a slice means the job is finished
    max_failures: int = DEFAULT_MAX_FAILURES
    paused: bool = False
    done: bool = False
    status: str = "ready"  # ready | retry | failed | done
    failures: int = 0
    retry_after: float = 0.0
    vruntime: float = 0.0  # minutes charged so far (the fairness clock)
    waited: int = 0  # slices given to other jobs while this one was ready
    slices: int = 0
    last_start: float | None = None
    last_end: float | None = None
    last_rc: int | None = None

    @staticmethod
    def from_json(raw: dict[str, Any]) -> "Job":
        known = {f.name for f in fields(Job)}
        check_name(raw.get("name"))
        return Job(**{k: v for k, v in raw.items() if k in known})

    def rendered_argv(self) -> list[str]:
        minutes = f"{self.window_min:g}"
        return [a.replace("{minutes}", minutes).replace("{units}", str(self.units)) for a in self.argv]


def lane_home(explicit: str | None = None) -> Path:
    return Path(explicit or os.environ.get(HOME_ENV) or DEFAULT_HOME)


def _empty() -> dict[str, Any]:
    return {"version": REGISTRY_VERSION, "jobs": {}, "running": None, "backoff": {}, "last_check": 0.0}


def load(home: Path) -> dict[str, Any]:
    path = home / "jobs.json"
    if not path.exists():
        return _empty()
    raw = json.loads(path.read_text())
    if not isinstance(raw, dict) or raw.get("version") != REGISTRY_VERSION:
        raise ValueError(f"{path}: unknown registry format")
    reg = _empty()
    reg.update(raw)
    return reg


def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


@contextlib.contextmanager
def registry(home: Path) -> Iterator[dict[str, Any]]:
    """Read-modify-write of the registry under an exclusive flock. Every writer (the runner and every CLI command) goes through here,
    so a `pause` typed in another shell is never overwritten by a stale copy held by the runner."""
    home.mkdir(parents=True, exist_ok=True)
    with (home / ".registry.lock").open("a") as lk:
        fcntl.flock(lk, fcntl.LOCK_EX)
        try:
            reg = load(home)
            yield reg
            _atomic_write(home / "jobs.json", json.dumps(reg, indent=1, sort_keys=True) + "\n")
        finally:
            fcntl.flock(lk, fcntl.LOCK_UN)


def jobs_of(reg: dict[str, Any]) -> list[Job]:
    """The valid jobs. An entry whose key or name is unsafe, or whose key and name differ (a hand-edited registry), is refused: never
    run, never used to build a path. `invalid_entries` names them."""
    out = []
    for key, raw in sorted(reg["jobs"].items()):
        with contextlib.suppress(ValueError, TypeError, AttributeError):
            if check_name(key) == raw.get("name"):
                out.append(Job.from_json(raw))
    return out


def invalid_entries(reg: dict[str, Any]) -> list[str]:
    valid = {j.name for j in jobs_of(reg)}
    return [repr(k) for k in sorted(reg["jobs"]) if k not in valid]


def put(reg: dict[str, Any], job: Job) -> None:
    reg["jobs"][job.name] = asdict(job)


def blocked(job: Job, identity: Callable[[int], str | None]) -> bool:
    return any(same_process(identity, int(b["pid"]), str(b["start"])) for b in job.blocked_by)


def ready(job: Job, now: float, backoff: dict[str, Any], identity: Callable[[int], str | None]) -> bool:
    if job.paused or job.done or job.status == "failed" or job.retry_after > now:
        return False
    if float(backoff.get(job.weight, {}).get("until", 0.0)) > now:
        return False
    return not blocked(job, identity)


def pick(candidates: Sequence[Job], starvation_windows: int) -> Job | None:
    """The fair choice among READY jobs: a starving job first (most passed over), else class, then least virtual run time, then the
    longest since its last slice. Pure."""
    if not candidates:
        return None
    starving = [j for j in candidates if j.waited >= starvation_windows]
    if starving:
        return min(starving, key=lambda j: (-j.waited, CLASS_RANK[j.priority], j.name))
    return min(candidates, key=lambda j: (CLASS_RANK[j.priority], j.vruntime, j.last_end or 0.0, j.name))


def fair_start(reg: dict[str, Any], exclude: str) -> float:
    """Virtual run time for a job that (re)joins: the least of the active jobs, so it neither monopolises nor starts last."""
    others = [j.vruntime for j in jobs_of(reg) if j.name != exclude and not j.done and not j.paused and j.status != "failed"]
    return min(others) if others else 0.0


def log_line(home: Path, clock: Clock, message: str) -> None:
    line = f"{time.strftime('%Y-%m-%dT%H:%M:%S', time.localtime(clock.now()))} {message}"
    print(line, flush=True)
    with contextlib.suppress(OSError), (home / "lane.log").open("a") as f:
        f.write(line + "\n")


# ---------------------------------------------------------------- single-runner lock


def acquire_lock(home: Path, identity: Callable[[int], str | None], pid: int | None = None) -> tuple[bool, str]:
    """One runner per home. The lock records pid AND start time; a record whose process is gone, or whose pid now belongs to another
    process (a different start time), is stale and replaced."""
    me = os.getpid() if pid is None else pid
    mine = identity(me)
    if mine is None:
        return False, "cannot read this process's start time"
    with registry(home):  # serialise the check-and-write with every registry writer
        path = home / "lane.lock"
        if path.exists():
            try:
                rec = json.loads(path.read_text())
                holder, start = int(rec["pid"]), str(rec["start"])
            except (ValueError, KeyError, TypeError):
                holder, start = 0, ""
            if holder and holder != me and same_process(identity, holder, start):
                return False, f"another runner holds the lane lock (pid {holder}, started {start})"
        _atomic_write(path, json.dumps({"pid": me, "start": mine}) + "\n")
    return True, "acquired"


def release_lock(home: Path, pid: int | None = None) -> None:
    me = os.getpid() if pid is None else pid
    path = home / "lane.lock"
    with contextlib.suppress(OSError, ValueError, KeyError, TypeError):
        if int(json.loads(path.read_text())["pid"]) == me:
            path.unlink()


# ---------------------------------------------------------------- the runner


@dataclass
class StopFlag:
    """First SIGTERM/SIGINT: start no new slice, let the current one reach its window end. Second: SIGTERM our own child."""

    count: int = 0

    def handle(self, _signum: int, _frame: object) -> None:
        self.count += 1


def _note_backoff(reg: dict[str, Any], weight: str, now: float) -> float:
    prev = float(reg["backoff"].get(weight, {}).get("delay", 0.0))
    delay = min(max(prev * 2, BACKOFF_MIN_S), BACKOFF_MAX_S)
    reg["backoff"][weight] = {"delay": delay, "until": now + delay}
    return delay


def _wait_survivor(home: Path, clock: Clock, identity: Callable[[int], str | None], stop: StopFlag) -> bool:
    """A slice started by an earlier runner may still be alive (its child has its own session). Wait for it; never signal it, never
    start a second one beside it. Returns False when a stop was requested meanwhile."""
    with registry(home) as reg:
        run = reg.get("running")
    if not run:
        return True
    if same_process(identity, int(run["pid"]), str(run["start"])):
        log_line(home, clock, f"slice of {run['job']} (pid {run['pid']}) from an earlier runner is still alive; waiting, not signalling")
        while same_process(identity, int(run["pid"]), str(run["start"])):
            if stop.count:
                return False
            clock.sleep(IDLE_S)
    with registry(home) as reg:
        reg["running"] = None
        job = reg["jobs"].get(run["job"])
        if job is not None:
            job["last_end"] = clock.now()
    log_line(home, clock, f"earlier slice of {run['job']} ended unobserved (exit code unknown; the job's own state is authoritative)")
    return True


def run_slice(home: Path, job: Job, clock: Clock, launcher: Launcher, stop: StopFlag) -> tuple[int | None, float, bool]:
    """Start one window of `job`, wait for its end; returns (exit code, elapsed seconds, terminated by us)."""
    t0 = clock.now()
    child = launcher.start(job.rendered_argv(), job.cwd, job_log(home, job.name))
    with registry(home) as reg:
        reg["running"] = {"job": job.name, "pid": child.pid, "start": child.start, "started_at": t0}
    log_line(home, clock, f"slice of {job.name} started (pid {child.pid}, window {job.window_min:g} min)")
    deadline = t0 + (job.window_min + job.grace_min) * 60
    terminated = False
    while True:
        rc = child.wait(POLL_S)
        if rc is not None:
            break
        clock.sleep(0)  # lets a mock clock observe the poll; real time already passed in wait()
        overrun = clock.now() >= deadline
        if not terminated and (overrun or stop.count >= 2):
            terminated = child.terminate()
            why = "overran its window plus grace" if overrun else "second stop signal"
            log_line(home, clock, f"{job.name} {why}: SIGTERM {'sent to own child' if terminated else 'not sent (child already gone)'}")
    return rc, clock.now() - t0, terminated


def _record_outcome(reg: dict[str, Any], job_name: str, passed_over: Sequence[str], rc: int | None, elapsed: float, now: float) -> str:
    reg["running"] = None
    raw = reg["jobs"].get(job_name)
    if raw is None:  # removed by hand while running: nothing to update
        return "gone"
    job = Job.from_json(raw)
    job.last_end, job.last_rc = now, rc
    if rc is not None and rc in job.refused_rcs:
        delay = _note_backoff(reg, job.weight, now)
        put(reg, job)
        return f"refused by its own admission (rc {rc}); {job.weight} backoff {delay:.0f} s"
    job.vruntime += elapsed / 60.0
    job.waited = 0
    job.slices += 1
    for name in passed_over:
        if name in reg["jobs"]:
            reg["jobs"][name]["waited"] = int(reg["jobs"][name].get("waited", 0)) + 1
    if rc == 0:
        job.failures, job.status, job.retry_after = 0, "ready", 0.0
        if job.est_remaining_min is not None:
            job.est_remaining_min = max(0.0, job.est_remaining_min - elapsed / 60.0)
        put(reg, job)
        return "ok"
    job.failures += 1
    if job.failures >= job.max_failures:
        job.status = "failed"
        put(reg, job)
        return f"failed (rc {rc}); {job.failures} consecutive failures: job marked failed, `resume {job.name}` resets it"
    job.status, job.retry_after = "retry", now + RETRY_BASE_S * job.failures
    put(reg, job)
    return f"failed (rc {rc}); retry {job.failures}/{job.max_failures} after {RETRY_BASE_S * job.failures:.0f} s"


def run_loop(
    home: Path,
    *,
    clock: Clock,
    launcher: Launcher,
    admit: Callable[[str], tuple[str, str]],
    identity: Callable[[int], str | None],
    probe: Callable[[Sequence[str], str], int],
    stop: StopFlag,
    starvation_windows: int = DEFAULT_STARVATION_WINDOWS,
    max_slices: int | None = None,
    pid: int | None = None,
) -> int:
    ok, why = acquire_lock(home, identity, pid)
    if not ok:
        print(f"lane: {why}", file=sys.stderr)
        return EXIT_LOCKED
    slices = 0
    try:
        if not _wait_survivor(home, clock, identity, stop):
            return 0
        while not stop.count and (max_slices is None or slices < max_slices):
            now = clock.now()
            with registry(home) as reg:
                jobs = jobs_of(reg)
                backoff = dict(reg["backoff"])
                last_check = float(reg.get("last_check", 0.0))
            pending = [j for j in jobs if not j.done and not j.paused and j.status != "failed"]
            if not pending:
                log_line(home, clock, "nothing left to run (every job is done, paused or failed)")
                return 0
            candidates = [j for j in pending if ready(j, now, backoff, identity)]
            job = pick(candidates, starvation_windows)
            if job is None:
                clock.sleep(IDLE_S)
                continue
            if now - last_check < ADMISSION_MIN_INTERVAL_S:
                clock.sleep(ADMISSION_MIN_INTERVAL_S - (now - last_check))
                continue
            verdict, detail = admit(job.weight)
            delay = 0.0
            with registry(home) as reg:
                reg["last_check"] = clock.now()
                if verdict != "ADMIT":
                    delay = _note_backoff(reg, job.weight, clock.now())
                else:
                    reg["backoff"].pop(job.weight, None)
            if verdict != "ADMIT":
                log_line(
                    home, clock, f"admission {verdict} for {job.name} ({job.weight}): {detail}; nothing started, retry in {delay:.0f} s"
                )
                continue
            rc, elapsed, _ = run_slice(home, job, clock, launcher, stop)
            passed_over = [j.name for j in candidates if j.name != job.name]
            with registry(home) as reg:
                outcome = _record_outcome(reg, job.name, passed_over, rc, elapsed, clock.now())
            slices += 1
            log_line(home, clock, f"slice of {job.name} ended after {elapsed / 60:.1f} min: {outcome}")
            if outcome == "ok" and job.done_check and probe(job.done_check, job.cwd) == 0:
                with registry(home) as reg:
                    if job.name in reg["jobs"]:
                        reg["jobs"][job.name].update(done=True, status="done")
                log_line(home, clock, f"{job.name}: done check passed; job finished")
        return 0
    finally:
        release_lock(home, pid)


def system_probe(argv: Sequence[str], cwd: str) -> int:
    try:
        return subprocess.run(list(argv), cwd=cwd, capture_output=True, timeout=300, check=False).returncode
    except (OSError, subprocess.SubprocessError):
        return 1


# ---------------------------------------------------------------- CLI


def _fmt_time(t: float | None) -> str:
    return time.strftime("%m-%d %H:%M", time.localtime(t)) if t else "-"


def describe(home: Path, identity: Callable[[int], str | None]) -> dict[str, Any]:
    with registry(home) as reg:
        snapshot = json.loads(json.dumps(reg))
    lock: dict[str, Any] | None = None
    path = home / "lane.lock"
    if path.exists():
        try:
            rec = json.loads(path.read_text())
            lock = {"pid": rec["pid"], "start": rec["start"], "alive": same_process(identity, int(rec["pid"]), str(rec["start"]))}
        except (ValueError, KeyError, TypeError):
            lock = {"corrupt": True}
    running = snapshot.get("running")
    if running:
        running["alive"] = same_process(identity, int(running["pid"]), str(running["start"]))
    jobs = {}
    for j in jobs_of(snapshot):
        shown = asdict(j)
        shown["argv"] = redact(j.argv)
        shown["done_check"] = redact(j.done_check) if j.done_check else None
        jobs[j.name] = shown
    return {
        "home": str(home),
        "lock": lock,
        "running": running,
        "backoff": snapshot["backoff"],
        "jobs": jobs,
        "refused_entries": invalid_entries(snapshot),
    }


def _state_word(j: Job, identity: Callable[[int], str | None]) -> str:
    if j.done:
        return "done"
    if j.paused:
        return "paused"
    if blocked(j, identity):
        return "blocked"
    return j.status


def main(argv: Sequence[str] | None = None, *, host_check: host_guard.HostCheck | None = None) -> int:
    p = argparse.ArgumentParser(
        prog="lane.py",
        description="Fair time-sliced heavy lane for the campaign (foreground; no daemon).",
        epilog="add NAME ... -- COMMAND [ARG...]",
    )
    p.add_argument("--home", help=f"state directory (default ${HOME_ENV} or {DEFAULT_HOME})")
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("add", help="register (or replace) a resumable job; ARGV may use {minutes} and {units}")
    a.add_argument("name")
    a.add_argument("--cwd", required=True)
    a.add_argument("--weight", choices=WEIGHTS, default="heavy")
    a.add_argument("--priority", choices=tuple(CLASS_RANK), default="batch")
    a.add_argument("--window-min", type=float, default=30.0)
    a.add_argument("--grace-min", type=float, default=DEFAULT_GRACE_MIN)
    a.add_argument("--units", type=int, default=0)
    a.add_argument("--est-remaining-min", type=float)
    a.add_argument("--refused-rc", type=int, action="append", default=[])
    a.add_argument("--blocked-by", type=int, action="append", default=[], help="pid of a foreign process to wait for (start time recorded)")
    a.add_argument("--done-check", help="shell-quoted command; exit 0 after a slice marks the job done")
    a.add_argument("--max-failures", type=int, default=DEFAULT_MAX_FAILURES)
    a.add_argument("--paused", action="store_true")
    sub.add_parser("list", help="one line per job")
    st = sub.add_parser("status", help="lock holder, running slice, backoff and jobs")
    st.add_argument("--json", action="store_true")
    for name in ("pause", "resume"):
        sub.add_parser(name, help=f"{name} a job (resume also clears a failed state)").add_argument("name")
    r = sub.add_parser("run", help="foreground scheduler; SIGTERM/SIGINT once = finish the current window, twice = SIGTERM own child")
    r.add_argument("--starvation-windows", type=int, default=DEFAULT_STARVATION_WINDOWS)
    r.add_argument("--max-slices", type=int)
    words = list(sys.argv[1:] if argv is None else argv)
    job_cmd = words[words.index("--") + 1 :] if "--" in words else []
    args = p.parse_args(words[: words.index("--")] if "--" in words else words)
    home = lane_home(args.home)
    clock = SystemClock()

    if args.cmd == "add":
        cmd = job_cmd
        try:
            check_name(args.name)
        except ValueError as e:
            print(f"add: {e}", file=sys.stderr)
            return 2
        if not cmd or args.window_min <= 0 or args.grace_min < 0 or args.max_failures < 1:
            print("add: need -- COMMAND, a positive window and at least one allowed failure", file=sys.stderr)
            return 2
        blockers = []
        for bpid in args.blocked_by:
            start = process_start(bpid)
            if start is None:
                print(f"add: --blocked-by {bpid}: no such process (nothing to wait for)", file=sys.stderr)
                return 2
            blockers.append({"pid": bpid, "start": start})
        job = Job(
            name=args.name,
            argv=cmd,
            cwd=str(Path(args.cwd).expanduser().resolve()),
            weight=args.weight,
            priority=args.priority,
            window_min=args.window_min,
            grace_min=args.grace_min,
            units=args.units,
            est_remaining_min=args.est_remaining_min,
            refused_rcs=args.refused_rc,
            blocked_by=blockers,
            done_check=shlex.split(args.done_check) if args.done_check else None,
            max_failures=args.max_failures,
            paused=args.paused,
        )
        with registry(home) as reg:
            job.vruntime = fair_start(reg, job.name)
            put(reg, job)
        print(f"registered {job.name}: {shlex.join(redact(job.rendered_argv()))} (cwd {job.cwd})")
        if job.done_check is None:
            print(
                f"add: warning: {job.name} has no --done-check; a resumable job keeps getting slices after its work is finished "
                "(pause it, or re-add it with a done check)",
                file=sys.stderr,
            )
        return 0
    if args.cmd in ("pause", "resume"):
        try:
            check_name(args.name)
        except ValueError as e:
            print(f"{args.cmd}: {e}", file=sys.stderr)
            return 2
        with registry(home) as reg:
            raw = reg["jobs"].get(args.name)
            if raw is None:
                print(f"{args.cmd}: no job {args.name!r}", file=sys.stderr)
                return 2
            if args.cmd == "pause":
                raw["paused"] = True
            else:
                raw.update(paused=False, failures=0, retry_after=0.0, status="ready" if not raw.get("done") else "done")
                raw["vruntime"] = max(float(raw.get("vruntime", 0.0)), fair_start(reg, args.name))
        print(f"{args.name}: {args.cmd}d")
        return 0
    if args.cmd in ("list", "status"):
        info = describe(home, process_start)
        if args.cmd == "status" and args.json:
            print(json.dumps(info, indent=1, sort_keys=True))
            return 0
        if args.cmd == "status":
            print(
                f"home {info['home']}; lock {info['lock'] or 'free'}; running {info['running'] or 'nothing'}; "
                f"backoff {info['backoff'] or 'none'}"
            )
        if info["refused_entries"]:
            print(f"refused registry entries (unsafe or mismatched names; never run): {', '.join(info['refused_entries'])}")
        for raw in info["jobs"].values():
            j = Job.from_json(raw)
            est = "-" if j.est_remaining_min is None else f"{j.est_remaining_min:.0f}m"
            print(
                f"{j.name:<20} {_state_word(j, process_start):<8} {j.priority:<11} {j.weight:<5} window {j.window_min:g}m "
                f"slices {j.slices} vrt {j.vruntime:.1f}m waited {j.waited} fails {j.failures} est {est} last {_fmt_time(j.last_end)}"
            )
        return 0
    check = host_check or host_guard.HostGuard(home)  # the runner starts host-local processes: it must know which machine it is on
    first = check("process", None)
    if not first.ok:
        print(f"lane: {host_guard.NOT_ACKNOWLEDGED}: {first.reason}; no job is started", file=sys.stderr)
        return EXIT_NOT_ACKNOWLEDGED
    stop = StopFlag()
    signal.signal(signal.SIGTERM, stop.handle)
    signal.signal(signal.SIGINT, stop.handle)
    return run_loop(
        home,
        clock=clock,
        launcher=PopenLauncher(),
        admit=host_guard.guarded_admission(system_admission, check),
        identity=process_start,
        probe=system_probe,
        stop=stop,
        starvation_windows=args.starvation_windows,
        max_slices=args.max_slices,
    )


if __name__ == "__main__":
    raise SystemExit(main())
