"""Durable, single-owner executor for one sequential measured workload (CIB-57). Replaces the ad-hoc ab_launcher.sh / quiet_watch.sh pair.

    python3 workload_executor.py run    --spec tools/campaign/executors/<id>.json [--lane-home D --campaign D --registry F --repo D]
    python3 workload_executor.py renew  --spec ... --hours H      # a woken session renews the deadline (also clears a FAILED/BLOCKED stop)
    python3 workload_executor.py status --spec ...

What it guarantees (each pinned by a test, local simulation only):

* ONE owner. A lock records pid + the kernel start time of the process (+ the boot token, informational). Liveness is decided on pid and
  start time ONLY: a second `run` exits 75 while the holder lives, whatever the boot token says (kern.boottime moves when the wall clock
  steps, which must never make a live executor look dead). A holder that is dead, or whose pid now belongs to a process with another start
  time (pid reuse, which is also what a reboot looks like), is stale and taken over.
  It also refuses (state BLOCKED, exit 78) while the legacy launcher process or an active lane job for the same workload exists, because
  two concurrent runs would mix their timings. The same refusal applies, before EVERY run, while any process of the workload's own
  command exists that is not this executor's recorded child tree (a killed legacy launcher leaves its node and Chrome children running).
  Matching is by argv shape, never by a substring of the command line: `foreign_markers` are script basenames run by node (an editor or
  grep that merely mentions the name does not count), and `foreign_profile_prefixes` match only a Chrome that carries the harness's own
  signature (`--remote-debugging-port` and a `--user-data-dir` under a temp directory whose name starts with the prefix; storeQuotaRun.mjs
  uses `cbx-quota-profile-`). An idle Chrome with its default profile is not this workload and never blocks.
* Never a silent end. At the deadline it writes `state=DEADLINE_EXPIRED` durably, sets `attention`, and writes ONE completion marker
  (`executor-<id>-deadline-<epoch>`) that `campaign_resume` turns into a session wake and that `stop_gate` counts as pending work; `tick`
  prints an `executor_attention` next action until a session runs `renew`. A FAILED or BLOCKED executor does the same.
* A run whose artifact is complete counts as one of the runs even when its verdict is FAIL (failing assertions): the artifact is valid
  measurement data, and conclusions drawn from it must flag the failing assertions. A run whose mid-run admission check refused for a
  non-disk reason (possible self-inflicted pressure) is kept and gets a `run<N>.notes` sidecar so a possibly contaminated run is visible.
* Valid artifacts only. A `run<N>.json` counts only if it parses, has `outcome == complete` and carries every required arm; anything else
  is MOVED to `quarantine/` (never deleted) and the run is repeated. Resume starts at the lowest missing valid run.
* No contaminated timing. A run starts only after two consecutive ADMITs `pair_gap_s` apart. During a run, a refusal caused ONLY by the
  disk gate aborts the run (the partial output is quarantined and the run restarts after two fresh ADMITs); any other refusal (memory
  pressure the run itself may cause) is recorded in the state's `midrun_notes` and the run continues. A surviving child of a killed
  executor is waited for, never overlapped.
* Reboot and session loss: all progress is in `state.json` and the run files; a launchd `RunAtLoad` + `StartInterval` job (template under
  docs/engineering/launchd, not installed by this repo) simply runs `run` again.
"""

import argparse
import contextlib
import fcntl
import hashlib
import json
import os
import re
import signal
import subprocess
import sys
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Protocol

import campaign_resume
import dispatch
import host_guard
import lane
import reclaim

EXIT_NOT_ACKNOWLEDGED, EXIT_LOCKED, EXIT_DEADLINE, EXIT_BLOCKED, EXIT_FAILED, EXIT_USAGE, EXIT_STOPPED = 74, 75, 76, 78, 79, 2, 143
ST_IDLE, ST_ADMITTING, ST_RUNNING = "IDLE", "ADMITTING", "RUNNING"
ST_DONE, ST_DEADLINE, ST_FAILED, ST_BLOCKED = "DONE", "DEADLINE_EXPIRED", "FAILED", "BLOCKED"
TERMINAL = frozenset({ST_DONE, ST_DEADLINE, ST_FAILED, ST_BLOCKED})
SAFE_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}")
BOOT_RE = re.compile(r"sec\s*=\s*(\d+)")
ABORT_GRACE_S = 10.0


@dataclass(frozen=True)
class Spec:
    workload: str
    out_dir: Path
    cwd: Path
    runs: int
    run_argv: tuple[str, ...]
    required_arm_keys: tuple[str, ...]
    schema_prefix: str = "cbx-store-quota-run/"
    deadline_h: float = 72.0
    pair_gap_s: float = 32.0
    refuse_retry_s: float = 120.0
    midrun_poll_s: float = 60.0
    max_failures: int = 2
    stall_min: float = 30.0
    relaunch_grace_s: float = 900.0
    legacy_launcher: str | None = None
    lane_job: str | None = None
    env_pass: tuple[str, ...] = ()
    foreign_markers: tuple[str, ...] = ()  # script basenames that, run by node, mean "a run of this workload is going on"
    foreign_profile_prefixes: tuple[str, ...] = ()  # temp profile-directory name prefixes of the harness's own Chrome


def load_spec(path: Path, env: dispatch.Env, registry: Path = dispatch.DEFAULT_REGISTRY) -> Spec:
    """The spec file names a registry workload (its `cwd` and required environment come from the registry entry) and adds what the
    registry cannot say: per-run argv, artifact validity, deadline and cadence. Raises ValueError on anything unusable."""
    raw = json.loads(path.read_text(encoding="utf-8"))
    wid = raw.get("workload")
    if not isinstance(wid, str) or not SAFE_ID.fullmatch(wid):
        raise ValueError("spec.workload must be a safe id")
    entry = next((w for w in dispatch.load_registry(registry)["workloads"] if w.get("id") == wid), None)
    if entry is None:
        raise ValueError(f"workload {wid!r} is not in the registry")
    cwd, missing = dispatch.expand(str(entry.get("cwd", "{REPO}")), env)
    out_text, missing_out = dispatch.expand(str(raw.get("out_dir", "")), env)
    if missing or missing_out or not out_text:
        raise ValueError(f"spec paths use unset variables {missing + missing_out}")
    argv = raw.get("run_argv")
    if not isinstance(argv, list) or not argv or not all(isinstance(a, str) for a in argv) or "{out}" not in "".join(argv):
        raise ValueError("spec.run_argv must be a non-empty string list containing {out}")
    arms = raw.get("required_arm_keys")
    if not isinstance(arms, list) or not arms or not all(isinstance(a, str) for a in arms):
        raise ValueError("spec.required_arm_keys must be a non-empty string list")
    runs = raw.get("runs")
    if not isinstance(runs, int) or isinstance(runs, bool) or not 1 <= runs <= 99:
        raise ValueError("spec.runs must be an integer 1..99")

    def num(key: str, default: float) -> float:
        try:
            return float(raw.get(key, default))
        except (TypeError, ValueError) as e:
            raise ValueError(f"spec.{key} must be a number") from e

    return Spec(
        workload=wid,
        out_dir=Path(out_text).expanduser(),
        cwd=Path(cwd),
        runs=runs,
        run_argv=tuple(argv),
        required_arm_keys=tuple(arms),
        schema_prefix=str(raw.get("schema_prefix", Spec.schema_prefix)),
        deadline_h=num("deadline_h", Spec.deadline_h),
        pair_gap_s=num("pair_gap_s", Spec.pair_gap_s),
        refuse_retry_s=num("refuse_retry_s", Spec.refuse_retry_s),
        midrun_poll_s=num("midrun_poll_s", Spec.midrun_poll_s),
        max_failures=int(raw.get("max_failures", 2)),
        stall_min=num("stall_min", Spec.stall_min),
        relaunch_grace_s=num("relaunch_grace_s", Spec.relaunch_grace_s),
        legacy_launcher=raw.get("legacy_launcher"),
        lane_job=raw.get("lane_job", wid),
        env_pass=tuple(str(x) for x in raw.get("env_pass", entry.get("requires_env", []))),
        foreign_markers=tuple(str(x) for x in raw.get("foreign_markers", [])),
        foreign_profile_prefixes=tuple(str(x) for x in raw.get("foreign_profile_prefixes", [])),
    )


# ------------------------------------------------------------------------------------------------------------------ state on disk


@dataclass
class State:
    state: str = ST_IDLE
    deadline: float = 0.0
    updated: float = 0.0
    started: float = 0.0  # when the current owner started (the watcher keys a death on it)
    pid: int = 0
    run: int = 0
    valid_runs: list[int] = field(default_factory=list)
    failures: dict[str, int] = field(default_factory=dict)
    aborts: int = 0
    last_progress: float = 0.0
    last_verdict: str = ""
    disk_gate_blocking: bool = False
    child: dict[str, Any] = field(default_factory=dict)
    attention: dict[str, Any] | None = None
    midrun_notes: list[str] = field(default_factory=list)
    detail: str = ""
    boot: str = ""

    @staticmethod
    def from_json(raw: object) -> "State":
        if not isinstance(raw, dict):
            raise ValueError("executor state is not an object")
        known = {k: v for k, v in raw.items() if k in State.__dataclass_fields__}
        return State(**known)


@dataclass(frozen=True)
class Paths:
    home: Path  # <lane home>/executors/<workload>

    @staticmethod
    def of(lane_home: Path, workload: str) -> "Paths":
        return Paths(lane_home / "executors" / workload)

    state = property(lambda s: s.home / "state.json")
    flock = property(lambda s: s.home / "state.flock")
    lock = property(lambda s: s.home / "executor.lock")
    watch_lock = property(lambda s: s.home / "watcher.lock")
    watch_state = property(lambda s: s.home / "watch-state.json")
    watch_events = property(lambda s: s.home / "watch-events.jsonl")
    admission_log = property(lambda s: s.home / "admission.log")
    run_log = property(lambda s: s.home / "run.log")
    meta = property(lambda s: s.home / "meta.json")  # how to restart this executor and its watcher: spec, registry, campaign, repo


def read_state(paths: Paths) -> State | None:
    try:
        return State.from_json(json.loads(paths.state.read_text(encoding="utf-8")))
    except FileNotFoundError:
        return None


@contextlib.contextmanager
def locked_state(paths: Paths) -> Iterator[State]:
    """Read-modify-write under an exclusive flock (the executor and a session's `renew` both write); one atomic replace."""
    paths.home.mkdir(parents=True, exist_ok=True)
    with paths.flock.open("a") as lk:
        fcntl.flock(lk, fcntl.LOCK_EX)
        try:
            st = read_state(paths) or State()
            yield st
            dispatch.atomic_write(paths.state, json.dumps(asdict(st), indent=1, sort_keys=True) + "\n")
        finally:
            fcntl.flock(lk, fcntl.LOCK_UN)


# ------------------------------------------------------------------------------------------------------------------ run artifacts


def find_splits(node: object) -> list[dict[str, Any]]:
    """Every `split` mapping in the result tree (one per measured shard class)."""
    out: list[dict[str, Any]] = []
    if isinstance(node, dict):
        for k, v in node.items():
            if k == "split" and isinstance(v, dict):
                out.append(v)
            else:
                out.extend(find_splits(v))
    elif isinstance(node, list):
        for v in node:
            out.extend(find_splits(v))
    return out


def validate_run(path: Path, spec: Spec) -> str | None:
    """None when the file is a complete result with every required arm, else the reason it is not."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as e:
        return f"unreadable ({type(e).__name__})"
    if not text.strip():
        return "empty file (a partial write)"
    try:
        data = json.loads(text)
    except ValueError:
        return "not valid JSON (a partial write)"
    if not isinstance(data, dict):
        return "not a JSON object"
    if not str(data.get("schema", "")).startswith(spec.schema_prefix):
        return f"schema {data.get('schema')!r} is not {spec.schema_prefix}*"
    if data.get("outcome") != "complete":
        return f"outcome {data.get('outcome')!r} is not complete"
    splits = find_splits(data)
    if not splits:
        return "no per-arm split data"
    for s in splits:
        absent = [a for a in spec.required_arm_keys if a not in s]
        if absent:
            return f"arm(s) missing: {', '.join(absent)}"
    return None


def quarantine(spec: Spec, path: Path, now: float) -> Path:
    """Move (never delete) a file out of the way, under a name that cannot collide."""
    qdir = spec.out_dir / "quarantine"
    qdir.mkdir(parents=True, exist_ok=True)
    dest = qdir / f"{path.name}.{int(now)}"
    i = 1
    while dest.exists():
        dest = qdir / f"{path.name}.{int(now)}.{i}"
        i += 1
    os.replace(path, dest)
    return dest


def scan_runs(spec: Spec, now: float) -> tuple[list[int], list[str]]:
    """(valid run numbers, quarantined file names). Files outside run1..runN are left alone."""
    valid: list[int] = []
    moved: list[str] = []
    for n in range(1, spec.runs + 1):
        f = spec.out_dir / f"run{n}.json"
        if not f.exists():
            continue
        why = validate_run(f, spec)
        if why is None:
            valid.append(n)
        else:
            moved.append(f"{quarantine(spec, f, now).name}: {why}")
    return valid, moved


# ------------------------------------------------------------------------------------------------------------------ runtime seams


class Child(Protocol):
    pid: int

    def poll(self) -> int | None: ...
    def terminate(self) -> None: ...
    def kill(self) -> None: ...


Spawn = Callable[[Sequence[str], Path, Mapping[str, str], Path], Child]


def popen_spawn(argv: Sequence[str], cwd: Path, env: Mapping[str, str], log: Path) -> Child:
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("ab") as out:
        return subprocess.Popen(  # noqa: S603 - argv comes from the checked spec
            list(argv), cwd=str(cwd), env=dict(env), stdin=subprocess.DEVNULL, stdout=out, stderr=out, start_new_session=True
        )


def boot_token() -> str | None:
    """The boot time from `sysctl -n kern.boottime` (seconds). It changes on every reboot, which makes a recorded (pid, start) from before
    a reboot unmistakably stale even when the pid was reused. None when it cannot be read: the lock then relies on pid + start alone."""
    try:
        out = subprocess.run(["/usr/sbin/sysctl", "-n", "kern.boottime"], capture_output=True, text=True, timeout=10, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    m = BOOT_RE.search(out.stdout)
    return m.group(1) if m else None


def list_processes() -> list[tuple[int, str]]:
    try:
        out = subprocess.run([lane.PS, "-axo", "pid=,command="], capture_output=True, text=True, timeout=15, check=False)
    except (OSError, subprocess.SubprocessError):
        return []
    rows: list[tuple[int, str]] = []
    for line in out.stdout.splitlines():
        head, _, cmd = line.strip().partition(" ")
        if head.isdigit():
            rows.append((int(head), cmd.strip()))
    return rows


INTERPRETERS_NODE = frozenset({"node", "nodejs"})
INTERPRETERS_SHELL = frozenset({"bash", "sh", "zsh", "dash"})


def runs_script(cmd: str, script: str, interpreters: frozenset[str]) -> bool:
    """Is `cmd` an interpreter running a file called `script`? Leading `env` and NAME=value words are skipped; an argument that merely
    mentions the name (an editor, grep, a later option, a path inside a longer word) does not match."""
    toks = cmd.split()
    while toks and (os.path.basename(toks[0]) == "env" or ("=" in toks[0] and not toks[0].startswith("-"))):
        toks = toks[1:]
    if not toks or os.path.basename(toks[0]) not in interpreters:
        return False
    first = next((t for t in toks[1:] if not t.startswith("-")), "")  # the script is the first non-option word (`bash -c vim x` is not it)
    return os.path.basename(first) == script


def temp_roots() -> tuple[str, ...]:
    import tempfile

    base = tempfile.gettempdir()
    return tuple({base, os.path.realpath(base), "/tmp", "/private/tmp", "/var/folders", "/private/var/folders"})


def is_harness_chrome(cmd: str, prefixes: Sequence[str], roots: Sequence[str] | None = None) -> bool:
    """A Chrome started by the benchmark harness: `--remote-debugging-port` plus `--user-data-dir=<temp dir>/<prefix>*`."""
    toks = cmd.split()
    if not any(t.startswith("--remote-debugging-port") for t in toks):
        return False
    for t in toks:
        if t.startswith("--user-data-dir="):
            path = t.split("=", 1)[1]
            name = os.path.basename(path.rstrip("/"))
            if any(name.startswith(x) for x in prefixes) and any(path.startswith(r.rstrip("/") + "/") for r in (roots or temp_roots())):
                return True
    return False


def list_parents() -> dict[int, int]:
    try:
        out = subprocess.run([lane.PS, "-axo", "pid=,ppid="], capture_output=True, text=True, timeout=15, check=False)
    except (OSError, subprocess.SubprocessError):
        return {}
    pairs: dict[int, int] = {}
    for line in out.stdout.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
            pairs[int(parts[0])] = int(parts[1])
    return pairs


@dataclass
class Runtime:
    clock: Callable[[], float] = time.time
    sleep: Callable[[float], None] = time.sleep
    admit: Callable[[str], tuple[str, str]] = lane.system_admission
    spawn: Spawn = popen_spawn
    identity: Callable[[int], str | None] = lane.process_start
    boot: Callable[[], str | None] = boot_token
    processes: Callable[[], list[tuple[int, str]]] = list_processes
    parents: Callable[[], dict[int, int]] = field(default=lambda: list_parents())
    host_check: host_guard.HostCheck | None = None
    stop: lane.StopFlag = field(default_factory=lane.StopFlag)
    environ: Mapping[str, str] = field(default_factory=lambda: dict(os.environ))


# ------------------------------------------------------------------------------------------------------------------ lock


def acquire(paths: Paths, rt: Runtime, me: int | None = None, lock: Path | None = None) -> tuple[bool, str]:
    """One owner per workload. Stale = holder gone, its pid reused by another process, or recorded under another boot."""
    pid = os.getpid() if me is None else me
    mine = rt.identity(pid)
    if mine is None:
        return False, "cannot read this process's start time"
    boot = rt.boot() or ""
    paths.home.mkdir(parents=True, exist_ok=True)
    with paths.flock.open("a") as lk:
        fcntl.flock(lk, fcntl.LOCK_EX)
        try:
            path = lock or paths.lock
            if path.exists():
                try:
                    rec = json.loads(path.read_text(encoding="utf-8"))
                    holder, start = int(rec["pid"]), str(rec["start"])
                except (OSError, ValueError, KeyError, TypeError):
                    holder, start = 0, ""
                if holder and holder != pid and lane.same_process(rt.identity, holder, start):
                    return False, f"another executor holds the lock (pid {holder}, started {start})"
            dispatch.atomic_write(path, json.dumps({"pid": pid, "start": mine, "boot": boot}) + "\n")
        finally:
            fcntl.flock(lk, fcntl.LOCK_UN)
    return True, "acquired"


def release(paths: Paths, me: int | None = None, lock: Path | None = None) -> None:
    pid = os.getpid() if me is None else me
    path = lock or paths.lock
    with contextlib.suppress(OSError, ValueError, KeyError, TypeError):
        if int(json.loads(path.read_text(encoding="utf-8"))["pid"]) == pid:
            path.unlink()


def lock_alive(paths: Paths, identity: Callable[[int], str | None], boot: str | None = None, lock: Path | None = None) -> bool | None:
    """Is a live owner recorded? Decided on pid + start time only (`boot` is accepted for callers' convenience and ignored: the boot token
    can move with the wall clock). False when there is no lock, None when it is unreadable."""
    try:
        rec = json.loads((lock or paths.lock).read_text(encoding="utf-8"))
        return lane.same_process(identity, int(rec["pid"]), str(rec["start"]))
    except FileNotFoundError:
        return False
    except (OSError, ValueError, KeyError, TypeError):
        return None


# ------------------------------------------------------------------------------------------------------------------ events


def emit_marker(campaign: Path, marker_id: str, body: Mapping[str, Any]) -> bool:
    """Write one completion marker, once: an existing marker (pending or already processed) is never rewritten."""
    comp = campaign / ".claude" / "completions"
    if (
        not campaign_resume.SAFE_ID.fullmatch(marker_id)
        or (comp / f"{marker_id}.json").exists()
        or (comp / "processed" / f"{marker_id}.json").exists()
    ):
        return False
    dispatch.atomic_write(comp / f"{marker_id}.json", json.dumps({"id": marker_id, **body}))
    return True


# ------------------------------------------------------------------------------------------------------------------ the executor


class Executor:
    def __init__(self, spec: Spec, paths: Paths, campaign: Path, rt: Runtime, meta: Mapping[str, str] | None = None) -> None:
        self.spec, self.paths, self.campaign, self.rt, self.meta = spec, paths, campaign, rt, dict(meta or {})

    # -- state helpers --
    def update(self, **fields: Any) -> State:
        with locked_state(self.paths) as st:
            for k, v in fields.items():
                setattr(st, k, v)
            st.updated = self.rt.clock()
            return State(**asdict(st))

    def log(self, text: str) -> None:
        self.paths.home.mkdir(parents=True, exist_ok=True)
        with self.paths.admission_log.open("a", encoding="utf-8") as fh:
            fh.write(f"{time.strftime('%FT%TZ', time.gmtime(self.rt.clock()))} {text}\n")

    def attention(self, kind: str, rc: int, note: str, stamp: str, workload_done: bool = False) -> None:
        """Make the stop visible: state attention + ONE marker per distinct (kind, stamp) that wakes a session."""
        marker = f"executor-{self.spec.workload}-{kind}-{stamp}"
        body: dict[str, Any] = {"finished_at": self.rt.clock(), "rc": rc, "results": [], "note": note, "kind": kind}
        if workload_done:
            body["workload"] = self.spec.workload  # a finished workload is consumed as a normal completion
        written = emit_marker(self.campaign, marker, body)
        if not workload_done:
            self.update(attention={"kind": kind, "marker": marker, "note": note, "since": self.rt.clock(), "written": written})

    # -- admission --
    def check(self, tag: str = "") -> tuple[str, str]:
        verdict, detail = self.rt.admit("heavy")
        self.log(f"{tag}{verdict} {detail}".replace("\n", " "))
        self.update(last_progress=self.rt.clock(), last_verdict=verdict, disk_gate_blocking=verdict == "REFUSE" and "disk gate" in detail)
        return verdict, detail

    def admit_twice(self) -> str:
        """Two consecutive ADMITs `pair_gap_s` apart. 'ok', 'deadline' or 'stop'."""
        s = self.spec
        while True:
            if self.rt.stop.count:
                return "stop"
            if self.rt.clock() >= self.deadline():
                return "deadline"
            verdict, _ = self.check()
            if verdict == "ADMIT":
                self.rt.sleep(s.pair_gap_s)
                if self.rt.stop.count:
                    return "stop"
                if self.rt.clock() >= self.deadline():
                    return "deadline"
                if self.check()[0] == "ADMIT":
                    return "ok"
                continue  # it regressed between the two checks: no run, start over
            self.rt.sleep(s.refuse_retry_s)

    def deadline(self) -> float:
        st = read_state(self.paths)
        return st.deadline if st else 0.0

    # -- guards --
    def own_tree(self) -> set[int]:
        """This process and the recorded child (a survivor of an earlier executor, or the current run) with all its descendants."""
        st = read_state(self.paths)
        root = (st.child or {}).get("pid") if st else None
        tree = {os.getpid()}
        if isinstance(root, int):
            tree.add(root)
            parents = self.rt.parents()
            grew = True
            while grew:
                grew = False
                for pid, ppid in parents.items():
                    if ppid in tree and pid not in tree:
                        tree.add(pid)
                        grew = True
        return tree

    def foreign(self) -> str | None:
        s = self.spec
        if s.legacy_launcher or s.foreign_markers or s.foreign_profile_prefixes:
            mine = self.own_tree()
            for pid, cmd in self.rt.processes():
                if pid in mine:
                    continue
                if s.legacy_launcher and runs_script(cmd, s.legacy_launcher, INTERPRETERS_SHELL):
                    return f"legacy launcher {s.legacy_launcher} is running (pid {pid}): two concurrent runs would mix timings"
                if any(runs_script(cmd, m, INTERPRETERS_NODE) for m in s.foreign_markers) or (
                    s.foreign_profile_prefixes and is_harness_chrome(cmd, s.foreign_profile_prefixes)
                ):
                    return f"a process of this workload that is not this executor's child is running (pid {pid}): a run would overlap it"
        if s.lane_job:
            try:
                job = lane.load(self.paths.home.parents[1]).get("jobs", {}).get(s.lane_job)
            except (OSError, ValueError):
                return "the lane registry is unreadable: cannot show that the lane job is paused"
            if isinstance(job, dict) and not job.get("paused") and not job.get("done") and job.get("status") != "failed":
                return f"lane job {s.lane_job} is not paused: resume it only after this executor is retired"
        return None

    def wait_survivor(self) -> str:
        """A child recorded by a killed executor may still run. Never overlap it: wait for it (bounded by the deadline)."""
        st = read_state(self.paths)
        child = (st.child if st else {}) or {}
        pid, start = child.get("pid"), child.get("start")
        if not isinstance(pid, int) or not isinstance(start, str):
            return "none"
        if not lane.same_process(self.rt.identity, pid, start):
            return "none"
        self.log(f"waiting for the surviving child of run {child.get('run')} (pid {pid})")
        while lane.same_process(self.rt.identity, pid, start):
            if self.rt.stop.count:
                return "stop"
            if self.rt.clock() >= self.deadline():
                return "deadline"
            self.rt.sleep(max(self.spec.midrun_poll_s, 0.05))
        self.update(child={})
        return "ended"

    # -- one run --
    def run_one(self, n: int) -> str:
        """'valid', 'invalid' (quarantined, counts a failure), 'aborted' (admission regressed) or 'stop'."""
        s, rt = self.spec, self.rt
        out = s.out_dir / f"run{n}.json"
        s.out_dir.mkdir(parents=True, exist_ok=True)
        argv = [a.replace("{out}", str(out)).replace("{n}", str(n)) for a in s.run_argv]
        env = {k: v for k, v in rt.environ.items() if k in ("PATH", "HOME", "TMPDIR", "LANG", *s.env_pass)}
        self.log(f"run {n} start")
        child = rt.spawn(argv, s.cwd, env, self.paths.run_log)
        self.update(
            state=ST_RUNNING, run=n, midrun_notes=[],
            child={"pid": child.pid, "start": rt.identity(child.pid) or "", "boot": rt.boot() or "", "run": n},
        )  # fmt: skip
        last = rt.clock()
        while child.poll() is None:
            if rt.stop.count:
                return "stop"  # the child keeps running (own session); the next owner waits for it
            rt.sleep(min(1.0, max(s.midrun_poll_s / 4, 0.02)))
            if rt.clock() - last < s.midrun_poll_s:
                continue
            last = rt.clock()
            verdict, detail = self.check("midrun ")
            if verdict == "REFUSE" and reclaim.disk_gate_is_only_blocker(detail):
                self.abort(child, out, n, detail)
                return "aborted"
            if verdict != "ADMIT":
                with locked_state(self.paths) as st:
                    st.midrun_notes = [*st.midrun_notes[-9:], f"run {n}: {verdict} {detail[:120]} (recorded, run continued)"]
        rc = child.poll()
        self.update(child={})
        why = validate_run(out, s) if out.exists() else "no result file written"
        if rc == 0 and why is None:
            self.log(f"run {n} rc=0 valid")
            notes = [x for x in (read_state(self.paths) or State()).midrun_notes if x.startswith(f"run {n}:")]
            if notes:  # a possibly contaminated run stays visible next to its data
                (s.out_dir / f"run{n}.notes").write_text("\n".join(notes) + "\n", encoding="utf-8")
            return "valid"
        if out.exists():
            quarantine(s, out, rt.clock())
        self.log(f"run {n} rc={rc} invalid: {why}")
        return "invalid"

    def abort(self, child: Child, out: Path, n: int, detail: str) -> None:
        self.log(f"run {n} aborted: admission regressed mid-run ({detail[:160]})")
        child.terminate()
        deadline = self.rt.clock() + ABORT_GRACE_S
        while child.poll() is None and self.rt.clock() < deadline:
            self.rt.sleep(0.1)
        if child.poll() is None:
            child.kill()
        if out.exists():
            quarantine(self.spec, out, self.rt.clock())
        with locked_state(self.paths) as st:
            st.aborts += 1
            st.child = {}
            st.midrun_notes = [*st.midrun_notes[-9:], f"run {n}: aborted, disk gate regressed mid-run; restarts after two fresh ADMITs"]

    # -- the whole thing --
    def run(self) -> int:
        s, rt = self.spec, self.rt
        now = rt.clock()
        prev = read_state(self.paths)
        if prev is None:
            prev = self.update(deadline=now + s.deadline_h * 3600, boot=rt.boot() or "")
        if prev.state == ST_DEADLINE and now >= prev.deadline:
            return EXIT_DEADLINE  # still expired and not renewed: its one event was written, none is repeated
        if prev.state == ST_FAILED:
            return EXIT_FAILED  # `renew` is the explicit decision to try again
        self.paths.home.mkdir(parents=True, exist_ok=True)
        dispatch.atomic_write(self.paths.meta, json.dumps(self.meta, indent=1, sort_keys=True) + "\n")
        self.update(state=ST_ADMITTING, pid=os.getpid(), started=now, boot=rt.boot() or "", detail="started")
        why = self.foreign()
        if why:
            self.update(state=ST_BLOCKED, detail=why)
            self.attention("blocked", EXIT_BLOCKED, why, hashlib.sha256(why.encode()).hexdigest()[:8])
            return EXIT_BLOCKED
        if prev.attention and prev.attention.get("kind") == "blocked":
            self.update(attention=None)  # the foreign run is gone: the stop resolved itself
        while True:
            survivor = self.wait_survivor()
            if survivor == "stop":
                return EXIT_STOPPED
            if survivor == "deadline":
                return self.expire()
            valid, moved = scan_runs(s, rt.clock())
            for m in moved:
                self.log(f"quarantined {m}")
            self.update(valid_runs=valid)
            if len(valid) == s.runs:
                self.update(state=ST_DONE, detail="all runs valid")
                self.attention("done", 0, f"{s.runs} valid runs in {s.out_dir}", "all", workload_done=True)
                return 0
            n = next(i for i in range(1, s.runs + 1) if i not in valid)
            self.update(state=ST_ADMITTING, run=n)
            admitted = self.admit_twice()
            if admitted == "deadline":
                return self.expire()
            if admitted == "stop":
                return EXIT_STOPPED
            why = self.foreign()  # re-checked before EVERY run, not only at startup
            if why:
                self.update(state=ST_BLOCKED, detail=why)
                self.attention("blocked", EXIT_BLOCKED, why, hashlib.sha256(why.encode()).hexdigest()[:8])
                return EXIT_BLOCKED
            result = self.run_one(n)
            if result == "stop":
                return EXIT_STOPPED
            if result == "invalid":
                with locked_state(self.paths) as st:
                    st.failures[str(n)] = st.failures.get(str(n), 0) + 1
                    count = st.failures[str(n)]
                if count >= s.max_failures:
                    note = f"run {n} failed {count} times (see {self.paths.run_log.name} and quarantine/)"
                    self.update(state=ST_FAILED, detail=note)
                    self.attention("failed", EXIT_FAILED, note, f"run{n}-{count}")
                    return EXIT_FAILED

    def expire(self) -> int:
        st = self.update(state=ST_DEADLINE, detail="deadline passed before the workload finished")
        self.attention(
            "deadline", EXIT_DEADLINE,
            f"deadline {int(st.deadline)} passed with {len(st.valid_runs)}/{self.spec.runs} valid runs; renew or escalate",
            str(int(st.deadline)),
        )  # fmt: skip
        return EXIT_DEADLINE


# ------------------------------------------------------------------------------------------------------------------ CLI


def renew(spec: Spec, paths: Paths, now: float, hours: float) -> State:
    """A woken session's decision: new deadline, clear a deadline/failed/blocked stop, forget the failure counts. Resumes at the next
    scheduled relaunch (launchd) or the next manual `run`."""
    with locked_state(paths) as st:
        st.deadline = now + hours * 3600
        st.state = ST_IDLE
        st.attention = None
        st.failures = {}
        st.detail = f"renewed for {hours:g} h"
        st.updated = now
        return State(**asdict(st))


def main(argv: Sequence[str] | None = None, *, rt: Runtime | None = None, env: dispatch.Env | None = None) -> int:
    p = argparse.ArgumentParser(prog="workload_executor.py", description=__doc__.splitlines()[0] if __doc__ else "")
    p.add_argument("--lane-home")
    p.add_argument("--campaign", default=os.environ.get("CODEBAX_CAMPAIGN_DIR", str(dispatch.DEFAULT_CAMPAIGN)))
    p.add_argument("--registry", default=str(dispatch.DEFAULT_REGISTRY))
    p.add_argument("--repo")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("run", "renew", "status"):
        c = sub.add_parser(name)
        c.add_argument("--spec", required=True)
        if name == "renew":
            c.add_argument("--hours", type=float, required=True)
    args = p.parse_args(argv)
    e = env or dispatch.default_env(Path(args.repo) if args.repo else None)
    home = lane.lane_home(args.lane_home)
    try:
        spec = load_spec(Path(args.spec), e, Path(args.registry))
    except (OSError, ValueError, KeyError) as ex:
        print(f"executor: {type(ex).__name__}: {ex}", file=sys.stderr)
        return EXIT_USAGE
    paths = Paths.of(home, spec.workload)
    runtime = rt or Runtime(environ=e.environ)
    if args.cmd == "status":
        st = read_state(paths)
        info = {
            "state": asdict(st) if st else None,
            "lock_alive": lock_alive(paths, runtime.identity, runtime.boot()),
            "valid_runs": [n for n in range(1, spec.runs + 1) if (spec.out_dir / f"run{n}.json").exists()],
        }
        print(json.dumps(info, indent=1, sort_keys=True, default=str))
        return 0
    if args.cmd == "renew":
        if args.hours <= 0 or args.hours > 24 * 14:
            print("executor: --hours must be in (0, 336]", file=sys.stderr)
            return EXIT_USAGE
        st = renew(spec, paths, runtime.clock(), args.hours)
        print(json.dumps({"state": st.state, "deadline": st.deadline}))
        return 0
    check = runtime.host_check or host_guard.HostGuard(home)
    verdict = check("process", None)
    if not verdict.ok:
        print(f"executor: {host_guard.NOT_ACKNOWLEDGED}: {verdict.reason}", file=sys.stderr)
        digest = hashlib.sha256(verdict.reason.encode()).hexdigest()[:8]  # unattended under launchd: say so once per reason, not silently
        emit_marker(
            Path(args.campaign).expanduser(),
            f"executor-{spec.workload}-host-{digest}",
            {
                "finished_at": runtime.clock(),
                "rc": EXIT_NOT_ACKNOWLEDGED,
                "results": [],
                "note": f"NOT_ACKNOWLEDGED: {verdict.reason}",
                "kind": "host",
            },
        )
        return EXIT_NOT_ACKNOWLEDGED
    ok, why = acquire(paths, runtime)
    if not ok:
        print(f"executor: {why}", file=sys.stderr)
        return EXIT_LOCKED
    signal.signal(signal.SIGTERM, runtime.stop.handle)
    signal.signal(signal.SIGINT, runtime.stop.handle)
    try:
        meta = {
            "spec": str(Path(args.spec).resolve()),
            "registry": str(Path(args.registry).resolve()),
            "campaign": str(Path(args.campaign).expanduser()),
            "repo": str(e.repo),
            "lane_home": str(home),
        }
        return Executor(spec, paths, Path(args.campaign).expanduser(), runtime, meta).run()
    finally:
        release(paths)


if __name__ == "__main__":
    raise SystemExit(main())
