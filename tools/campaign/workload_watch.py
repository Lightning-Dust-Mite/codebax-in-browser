"""Event-driven watcher for a `workload_executor` workload (CIB-57). Replaces `quiet_watch.sh`.

    python3 workload_watch.py watch --spec tools/campaign/executors/<id>.json [--keep-running] [--interval S] [--max-polls N]
    python3 workload_watch.py ensure --spec ...        # start a detached watcher unless one is alive (what `tick` does: re-arm)

One poll observes the executor's state, lock, artifacts, the disk gate, the open non-draft PR count and the base branch tip, and turns what
CHANGED into events. Each event has a stable key; a key is notified ONCE (persisted in `watch-state.json`, so a restart or a re-armed
watcher repeats nothing), and an unchanged state produces nothing. Events: launcher_dead, deadline_expired, executor_failed,
executor_blocked, stalled (no admission log line for `stall_min`), run_valid, artifact_invalid, artifact_missing, disk_gate (open or
closed), nondraft_prs, base_moved. The ones that need a session (launcher_dead, stalled, artifact_*) also write a completion marker so
`campaign_resume` wakes one; the others are printed and logged only. A `gh` or `git` failure is retried with backoff and then skipped:
the previous baseline is kept, so a network outage loses nothing and invents no event.
"""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import backoff
import dispatch
import host_guard
import lane
import workload_executor as wx

DISK_GATE_GIB = 100
WAKE_KINDS = frozenset({"launcher_dead", "stalled", "artifact_invalid", "artifact_missing"})


@dataclass(frozen=True)
class Event:
    key: str
    kind: str
    text: str


@dataclass
class Probes:
    """Everything the watcher reads from outside the executor's own files; each returns None when it cannot answer."""

    disk_free_gib: Callable[[], float | None] = field(default=lambda: _statvfs_gib())
    open_prs: Callable[[], int | None] = field(default=lambda: None)
    base_tip: Callable[[], str | None] = field(default=lambda: None)


def _statvfs_gib() -> float | None:
    try:
        s = os.statvfs("/System/Volumes/Data" if Path("/System/Volumes/Data").exists() else "/")
    except OSError:
        return None
    return s.f_bavail * s.f_frsize / 2**30


def gh_probes(repo_slug: str, repo_dir: Path, base: str, sleep: Callable[[float], None] = time.sleep) -> Probes:
    def prs() -> int | None:
        def call() -> int:
            p = subprocess.run(
                ["gh", "pr", "list", "--repo", repo_slug, "--state", "open", "--json", "number,isDraft", "--limit", "100"],
                capture_output=True, text=True, timeout=60, check=False,
            )  # fmt: skip
            if p.returncode != 0:
                raise OSError(f"gh rc {p.returncode}")
            return sum(1 for x in json.loads(p.stdout) if not x.get("isDraft"))

        try:
            return backoff.retry_backoff(
                call, attempts=3, base_s=2.0, sleep=sleep, retriable=(OSError, ValueError, subprocess.SubprocessError)
            )
        except (OSError, ValueError, subprocess.SubprocessError):
            return None

    def tip() -> str | None:
        def call() -> str:
            p = subprocess.run(
                ["git", "-C", str(repo_dir), "ls-remote", "origin", f"refs/heads/{base}"],
                capture_output=True,
                text=True,
                timeout=60,
                check=False,
            )
            if p.returncode != 0 or not p.stdout.strip():
                raise OSError(f"git ls-remote rc {p.returncode}")
            return p.stdout.split()[0][:8]

        try:
            return backoff.retry_backoff(call, attempts=3, base_s=2.0, sleep=sleep, retriable=(OSError, subprocess.SubprocessError))
        except (OSError, subprocess.SubprocessError):
            return None

    return Probes(open_prs=prs, base_tip=tip)


# ------------------------------------------------------------------------------------------------------------------ one poll


def _read_watch_state(paths: wx.Paths) -> dict[str, Any]:
    try:
        raw = json.loads(paths.watch_state.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"notified": [], "last": {}}
    return raw if isinstance(raw, dict) else {"notified": [], "last": {}}


def observe(spec: wx.Spec, paths: wx.Paths, rt: wx.Runtime, probes: Probes, last: dict[str, Any]) -> tuple[list[Event], dict[str, Any]]:
    """The events this poll sees, and the new baseline (`last`). Pure with respect to the executor's files: nothing is moved or deleted."""
    now = rt.clock()
    events: list[Event] = []
    try:
        st = wx.read_state(paths)
    except (OSError, ValueError, TypeError):
        st = None  # tick reports an unreadable state as executor_attention; this poll just has nothing to compare
    alive = wx.lock_alive(paths, rt.identity, rt.boot())
    new_last = dict(last)

    if st is not None:
        if st.state in (wx.ST_ADMITTING, wx.ST_RUNNING) and alive is False:
            events.append(
                Event(f"launcher_dead:{st.pid}:{int(st.started)}", "launcher_dead", f"executor pid {st.pid} is gone in state {st.state}")
            )
        elif st.state == wx.ST_IDLE and alive is False and now - st.updated > spec.relaunch_grace_s:
            events.append(
                Event(
                    f"launcher_idle:{int(st.updated)}", "launcher_dead", f"executor idle and not relaunched for {int(now - st.updated)} s"
                )
            )
        if st.state == wx.ST_DEADLINE:
            events.append(
                Event(
                    f"deadline:{int(st.deadline)}", "deadline_expired", f"deadline passed with {len(st.valid_runs)}/{spec.runs} valid runs"
                )
            )
        if st.state in (wx.ST_FAILED, wx.ST_BLOCKED):
            tag = hashlib.sha256(st.detail.encode()).hexdigest()[:8]
            events.append(Event(f"{st.state.lower()}:{tag}", f"executor_{st.state.lower()}", st.detail[:200]))
        if alive and st.state in (wx.ST_ADMITTING, wx.ST_RUNNING) and st.last_progress and now - st.last_progress > spec.stall_min * 60:
            events.append(
                Event(f"stalled:{int(st.last_progress)}", "stalled", f"no admission log line for {int((now - st.last_progress) / 60)} min")
            )

    running_n = st.run if st is not None and st.state == wx.ST_RUNNING else None
    child_n = (st.child or {}).get("run") if st is not None else None  # a recorded child (current or a survivor) may still be writing
    for n in range(1, spec.runs + 1):
        f = spec.out_dir / f"run{n}.json"
        if not f.exists():
            if st is not None and st.state == wx.ST_DONE:
                events.append(Event(f"artifact_missing:{n}", "artifact_missing", f"run{n}.json is gone although the executor finished"))
            continue
        if n == running_n or n == child_n:
            continue  # being written right now, or a survivor child may still be writing it
        why = wx.validate_run(f, spec)
        stamp = int(f.stat().st_mtime)
        if why is None:
            events.append(Event(f"run_valid:{n}:{stamp}", "run_valid", f"run{n}.json is valid"))
        else:
            events.append(Event(f"artifact_invalid:{n}:{stamp}", "artifact_invalid", f"run{n}.json invalid: {why}"))
    qdir = spec.out_dir / "quarantine"
    for q in sorted(qdir.iterdir()) if qdir.is_dir() else []:
        events.append(Event(f"quarantined:{q.name}", "artifact_invalid", f"{q.name} was quarantined (kept, not deleted)"))

    free = probes.disk_free_gib()
    if free is not None:
        ok = free >= DISK_GATE_GIB
        if last.get("disk_ok") is not None and last["disk_ok"] != ok:
            n = int(last.get("disk_transitions", 0)) + 1
            new_last["disk_transitions"] = n
            events.append(
                Event(f"disk_gate:{n}", "disk_gate", f"free disk {'reached' if ok else 'fell below'} {DISK_GATE_GIB} GiB ({free:.1f})")
            )
        new_last["disk_ok"] = ok
    for name, kind, probe in (("prs", "nondraft_prs", probes.open_prs), ("tip", "base_moved", probes.base_tip)):
        value = probe()
        if value is None:
            continue  # unreachable: keep the baseline, say nothing
        if last.get(name) is not None and last[name] != value:
            events.append(Event(f"{kind}:{value}", kind, f"{name} changed {last[name]} -> {value}"))
        new_last[name] = value
    return events, new_last


def poll_once(spec: wx.Spec, paths: wx.Paths, campaign: Path, rt: wx.Runtime, probes: Probes) -> list[Event]:
    """Observe, keep only keys never notified before, persist them, write wake markers. Returns the NEW events."""
    paths.home.mkdir(parents=True, exist_ok=True)
    state = _read_watch_state(paths)
    seen = set(state.get("notified", []))
    events, last = observe(spec, paths, rt, probes, dict(state.get("last", {})))
    fresh = [e for e in events if e.key not in seen]
    for e in fresh:
        with paths.watch_events.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps({"ts": rt.clock(), "key": e.key, "kind": e.kind, "text": e.text}, sort_keys=True) + "\n")
        if e.kind in WAKE_KINDS:
            digest = hashlib.sha256(e.key.encode()).hexdigest()[:10]
            wx.emit_marker(
                campaign, f"watch-{spec.workload}-{e.kind}-{digest}",
                {"finished_at": rt.clock(), "rc": 75, "results": [], "note": e.text, "kind": e.kind},
            )  # fmt: skip
    dispatch.atomic_write(
        paths.watch_state,
        json.dumps({"notified": sorted(seen | {e.key for e in fresh})[-2000:], "last": last}, indent=1, sort_keys=True) + "\n",
    )
    return fresh


def watch(
    spec: wx.Spec, paths: wx.Paths, campaign: Path, rt: wx.Runtime, probes: Probes,
    *, interval_s: float, keep_running: bool, max_polls: int | None, out: Any = None,
) -> int:  # fmt: skip
    """Poll until a batch of new events (one notification), or forever with `keep_running`. Exit 0."""
    stream = out or sys.stdout
    polls = 0
    while not rt.stop.count and (max_polls is None or polls < max_polls):
        polls += 1
        fresh = poll_once(spec, paths, campaign, rt, probes)
        for e in fresh:
            stream.write(f"{e.kind}: {e.text}\n")
        stream.flush()
        if fresh and not keep_running:
            return 0
        st = wx.read_state(paths)
        if st is not None and st.state in wx.TERMINAL:
            return 0  # nothing more will happen without a session (renew); its events were flushed above, tick re-arms after a renewal
        rt.sleep(interval_s)
    return 0


# ------------------------------------------------------------------------------------------------------------------ re-arm


def watcher_alive(paths: wx.Paths, rt: wx.Runtime) -> bool:
    return bool(wx.lock_alive(paths, rt.identity, rt.boot(), lock=paths.watch_lock))


def watcher_argv(meta: dict[str, str]) -> list[str]:
    return [
        sys.executable, str(Path(__file__).resolve()), "--lane-home", meta["lane_home"], "--campaign", meta["campaign"],
        "--registry", meta["registry"], "--repo", meta["repo"], "watch", "--spec", meta["spec"], "--keep-running",
    ]  # fmt: skip


def rearm_all(lane_home: Path, rt: wx.Runtime, spawn: Callable[[Sequence[str], Path, dict[str, str]], int]) -> list[str]:
    """Start a detached watcher for every executor that should be watched (not DONE, not already DEADLINE/FAILED: their event is a marker)
    and has none alive. Returns the workload ids re-armed. Called by `tick` (host-checked there); idempotent."""
    armed: list[str] = []
    root = lane_home / "executors"
    for meta_file in sorted(root.glob("*/meta.json")) if root.is_dir() else []:
        paths = wx.Paths(meta_file.parent)
        try:
            st = wx.read_state(paths)
        except (OSError, ValueError, TypeError):
            continue
        if st is None or st.state in (wx.ST_DONE, wx.ST_DEADLINE, wx.ST_FAILED) or watcher_alive(paths, rt):
            continue
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8"))
            argv = watcher_argv(meta)
        except (OSError, ValueError, KeyError, TypeError):
            continue
        spawn(argv, paths.home / "watch.log", dict(rt.environ))
        armed.append(meta_file.parent.name)
    return armed


def spawn_detached(argv: Sequence[str], log: Path, environ: dict[str, str]) -> int:
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("ab") as out:
        proc = subprocess.Popen(  # noqa: S603 - argv is built from sys.executable and this file
            list(argv), stdin=subprocess.DEVNULL, stdout=out, stderr=out, start_new_session=True, env=environ, close_fds=True
        )
    return proc.pid


# ------------------------------------------------------------------------------------------------------------------ CLI


def main(
    argv: Sequence[str] | None = None, *, rt: wx.Runtime | None = None, probes: Probes | None = None, env: dispatch.Env | None = None
) -> int:
    p = argparse.ArgumentParser(prog="workload_watch.py", description=__doc__.splitlines()[0] if __doc__ else "")
    p.add_argument("--lane-home")
    p.add_argument("--campaign", default=os.environ.get("CODEBAX_CAMPAIGN_DIR", str(dispatch.DEFAULT_CAMPAIGN)))
    p.add_argument("--registry", default=str(dispatch.DEFAULT_REGISTRY))
    p.add_argument("--repo")
    p.add_argument("--gh-repo", default="Lightning-Dust-Mite/codebax-in-browser")
    p.add_argument("--base", default="mvp-1.1")
    sub = p.add_subparsers(dest="cmd", required=True)
    w = sub.add_parser("watch")
    w.add_argument("--spec", required=True)
    w.add_argument("--interval", type=float, default=20.0)
    w.add_argument("--max-polls", type=int)
    w.add_argument("--keep-running", action="store_true")
    sub.add_parser("ensure").add_argument("--spec", required=True)
    args = p.parse_args(argv)
    e = env or dispatch.default_env(Path(args.repo) if args.repo else None)
    home = lane.lane_home(args.lane_home)
    runtime = rt or wx.Runtime(environ=e.environ)
    try:
        spec = wx.load_spec(Path(args.spec), e, Path(args.registry))
    except (OSError, ValueError, KeyError) as ex:
        print(f"watch: {type(ex).__name__}: {ex}", file=sys.stderr)
        return wx.EXIT_USAGE
    paths = wx.Paths.of(home, spec.workload)
    check = runtime.host_check or host_guard.HostGuard(home)
    verdict = check("process", None)
    if not verdict.ok:
        print(f"watch: {host_guard.NOT_ACKNOWLEDGED}: {verdict.reason}", file=sys.stderr)
        digest = hashlib.sha256(verdict.reason.encode()).hexdigest()[:8]
        wx.emit_marker(
            Path(args.campaign).expanduser(),
            f"watch-{spec.workload}-host-{digest}",
            {
                "finished_at": runtime.clock(),
                "rc": wx.EXIT_NOT_ACKNOWLEDGED,
                "results": [],
                "note": verdict.reason,
                "kind": "host",
            },
        )
        return wx.EXIT_NOT_ACKNOWLEDGED
    if args.cmd == "ensure":
        if watcher_alive(paths, runtime):
            print("alive")
            return 0
        meta = {
            "spec": str(Path(args.spec).resolve()), "registry": str(Path(args.registry).resolve()),
            "campaign": str(Path(args.campaign).expanduser()), "repo": str(e.repo), "lane_home": str(home),
        }  # fmt: skip
        paths.home.mkdir(parents=True, exist_ok=True)
        pid = spawn_detached(watcher_argv(meta), paths.home / "watch.log", dict(runtime.environ))
        print(f"rearmed pid {pid}")
        return 0
    ok, why = wx.acquire(paths, runtime, lock=paths.watch_lock)
    if not ok:
        print(f"watch: {why}", file=sys.stderr)
        return wx.EXIT_LOCKED
    try:
        probe = probes or gh_probes(args.gh_repo, e.repo, args.base)
        return watch(
            spec, paths, Path(args.campaign).expanduser(), runtime, probe,
            interval_s=args.interval, keep_running=args.keep_running, max_polls=args.max_polls,
        )  # fmt: skip
    finally:
        wx.release(paths, lock=paths.watch_lock)


if __name__ == "__main__":
    raise SystemExit(main())
