"""One idempotent step that drives the campaign forward (CIB-57). Doc: docs/engineering/DISPATCH-LIVE-PATH-AUDIT-2026-12-09.md.

The pieces in `dispatch.py` and `lane.py` were correct and unit-tested but nothing called them: the coordinator (an LLM session) was the
only driver, a lane runner exits when it has nothing ready and nothing restarts it, finished jobs and PR/CI facts were never fed back
into the task statuses. `tick` is the single entry point that closes those gaps. It is NOT a daemon and NOT a watcher: run it from the
coordinator loop (or `/loop`, or cron); every run does its work and exits.

    python3 tick.py [--dry-run] [--claim] [--slots N] [--repo CHECKOUT] [--campaign DIR]

In order: (a) reconcile from facts: consume finished lane jobs and worker markers, read the open PRs and their CI from `gh` (read-only);
(b) register every eligible workload that is not in the lane (`dispatch.sync`: insert-only, preconditions, decisions and versions
respected; the lane runner still asks the admission checker before every slice); (c) start the lane runner when a job is ready and no
runner holds the lock; (d) print the next actions the coordinator must perform: tasks needing a worker, PRs needing exact-head review
and merge, red PRs needing a fix; (e) when nothing is executable, exit 3 naming each exact prerequisite. A ticket-by-ticket blocker
matrix is written next to `plan.json` every real run.

`--dry-run` writes nothing (no ledger, no lane registry, no matrix) and starts nothing. A tick never edits CAMPAIGN_STATE.json, never
signals a process, never touches the running lane job. Exit codes: 0 something is executable or running, 2 error, 3 nothing executable.
`--stop-check` is the stop-hook signal (exit 0 may stop, 2 eligible work remains) and replaces the exit codes above for that run.
"""

import argparse
import dataclasses
import json
import os
import re
import subprocess
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import dispatch
import host_guard
import lane
import reclaim as reclaim_mod
import workload_executor as wx
import workload_watch

EXIT_NOTHING = 3
DEFAULT_GH_REPO = "Lightning-Dust-Mite/codebax-in-browser"
TICKET = re.compile(r"CIB-\d+")
FAILED_CI = frozenset({"FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED"})
GOOD_CI = frozenset({"SUCCESS", "SKIPPED", "NEUTRAL"})
GhList = Callable[[], list[dict[str, Any]]]
Spawn = Callable[[Sequence[str], Path, Mapping[str, str]], int]


# ---------------------------------------------------------------------------------------------------------------- pull requests


@dataclass
class PullRequest:
    number: int
    ticket: str | None
    head_branch: str
    head_sha: str
    base: str
    draft: bool
    ci: str  # green | failed | pending | none
    failing: list[str] = field(default_factory=list)


def ci_state(rollup: object) -> tuple[str, list[str]]:
    """Collapse a `statusCheckRollup` (check runs carry status/conclusion, commit statuses carry state)."""
    failing: list[str] = []
    pending = False
    seen = False
    for c in rollup if isinstance(rollup, list) else []:
        if not isinstance(c, dict):
            continue
        seen = True
        outcome = str(c.get("conclusion") or c.get("state") or "").upper()
        if str(c.get("status", "COMPLETED")).upper() != "COMPLETED" or outcome in ("", "PENDING", "EXPECTED"):
            pending = True
        elif outcome in FAILED_CI:
            failing.append(str(c.get("name") or c.get("context") or "?"))
        elif outcome not in GOOD_CI:
            pending = True
    state = "failed" if failing else "pending" if pending else "green" if seen else "none"
    return state, failing


def parse_prs(raw: Sequence[Mapping[str, Any]]) -> list[PullRequest]:
    out: list[PullRequest] = []
    for r in raw:
        ci, failing = ci_state(r.get("statusCheckRollup"))
        branch, title = str(r.get("headRefName", "")), str(r.get("title", ""))
        m = TICKET.search(branch) or TICKET.search(title)
        out.append(
            PullRequest(
                number=int(r["number"]),
                ticket=m.group(0) if m else None,
                head_branch=branch,
                head_sha=str(r.get("headRefOid", "")),
                base=str(r.get("baseRefName", "")),
                draft=bool(r.get("isDraft")),
                ci=ci,
                failing=failing,
            )
        )
    return out


def gh_open_prs(slug: str) -> GhList:
    def run() -> list[dict[str, Any]]:
        proc = subprocess.run(
            ["gh", "pr", "list", "-R", slug, "--state", "open", "--limit", "100", "--json",
             "number,title,headRefName,headRefOid,baseRefName,isDraft,statusCheckRollup"],
            capture_output=True, text=True, timeout=90, check=False,
        )  # fmt: skip
        if proc.returncode != 0:
            raise OSError(f"gh pr list failed (rc {proc.returncode}): {proc.stderr.strip()[:200]}")
        data = json.loads(proc.stdout)
        if not isinstance(data, list):
            raise ValueError("gh pr list did not return a list")
        return data

    return run


# ---------------------------------------------------------------------------------------------------------------- lane runner


def lock_alive(home: Path, identity: Callable[[int], str | None]) -> bool | None:
    """Is a lane runner holding the lock? Reads only (`lane.describe` would rewrite jobs.json). None = the lock file is unreadable."""
    path = home / "lane.lock"
    if not path.exists():
        return False
    try:
        rec = json.loads(path.read_text())
        return lane.same_process(identity, int(rec["pid"]), str(rec["start"]))
    except (OSError, ValueError, KeyError, TypeError):
        return None


def spawn_detached(argv: Sequence[str], log: Path, environ: Mapping[str, str]) -> int:
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("ab") as out:
        proc = subprocess.Popen(  # noqa: S603 - argv is built here from sys.executable and this directory's lane.py
            list(argv), stdin=subprocess.DEVNULL, stdout=out, stderr=out, start_new_session=True, env=dict(environ), close_fds=True
        )
    return proc.pid


def pending_jobs(jobs: Mapping[str, Any]) -> list[str]:
    return sorted(n for n, j in jobs.items() if not j.get("done") and not j.get("paused") and j.get("status") != "failed")


# ---------------------------------------------------------------------------------------------------------------- workload executors


def executor_states(lane_home: Path) -> list[tuple[str, wx.State, dict[str, str]]]:
    """Every executor that has run on this host: (workload id, its state, meta). Read-only; an unreadable entry is skipped."""
    out: list[tuple[str, wx.State, dict[str, str]]] = []
    root = lane_home / "executors"
    for state_file in sorted(root.glob("*/state.json")) if root.is_dir() else []:
        paths = wx.Paths(state_file.parent)
        try:
            meta = json.loads(paths.meta.read_text(encoding="utf-8")) if paths.meta.exists() else {}
        except (OSError, ValueError):
            meta = {}
        meta = {str(k): str(v) for k, v in meta.items()} if isinstance(meta, dict) else {}
        try:
            st = wx.read_state(paths)
        except (OSError, ValueError, TypeError) as e:  # a state nobody can read must not hide the executor: a session has to look
            note = f"state.json is unreadable ({type(e).__name__}); inspect {paths.state.name} and the run files before renewing"
            bad = wx.State(state="UNREADABLE", attention={"kind": "unreadable_state", "note": note})
            out.append((state_file.parent.name, bad, meta))
            continue
        if st is not None:
            out.append((state_file.parent.name, st, meta))
    return out


# ---------------------------------------------------------------------------------------------------------------- the tick


@dataclass
class Row:
    kind: str  # task | workload | lane_job | pull_request
    id: str
    title: str
    status: str
    status_source: str
    owner: str  # worker | coordinator | founder | operator | dependency | resource | external | deferred | version | in_flight | ...
    executable: bool
    prerequisites: list[str]


@dataclass
class TickResult:
    mode: str
    now: float
    consumed: list[str] = field(default_factory=list)
    pending_events: list[str] = field(default_factory=list)
    registered: list[str] = field(default_factory=list)
    to_register: list[str] = field(default_factory=list)
    runner: dict[str, Any] = field(default_factory=dict)
    reclaim: dict[str, Any] = field(default_factory=dict)
    watchers_rearmed: list[str] = field(default_factory=list)
    next_actions: list[dict[str, Any]] = field(default_factory=list)
    matrix: list[Row] = field(default_factory=list)
    gh: dict[str, Any] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)
    recovered_claims: list[dict[str, Any]] = field(default_factory=list)
    host: dict[str, Any] = field(default_factory=dict)  # kind -> host_guard verdict, for every host-local action the tick considered

    @property
    def executable(self) -> bool:
        return bool(self.next_actions) or bool(self.runner.get("busy"))


def _owner_of(problem: str, status: str) -> str:
    low = problem.lower()
    if low.startswith("decision"):
        return "founder"
    if low.startswith("dependency"):
        return "dependency"
    if "version" in low:
        return "version"
    if low.startswith("in flight"):
        return "in_flight"
    if low.startswith("quarantined"):
        return "coordinator"
    return dispatch.route_of(status)[0]


def _classify_task(t: dispatch.Task, selected: bool, problems: list[str]) -> tuple[str, list[str]]:
    if selected:
        return "worker", [t.next_slice or "start a worker"]
    if problems == ["no free slot"]:
        return "worker", ["executable, but every worker slot of this tick is taken"]
    return _owner_of(problems[0], t.status), problems


def tick(
    paths: dispatch.Paths,
    env: dispatch.Env,
    now: float,
    *,
    slots: int = 3,
    dry_run: bool = False,
    claim: bool = False,
    gh: GhList | None = None,
    identity: Callable[[int], str | None] = lane.process_start,
    spawn: Spawn | None = None,
    lane_script: Path | None = None,
    admit: Callable[[str], tuple[str, str]] | None = None,
    reclaim: Callable[..., dict[str, Any]] | None = None,
    free_bytes: Callable[[], int] | None = None,
    host_check: host_guard.HostCheck | None = None,
) -> TickResult:
    res = TickResult(mode="dry-run" if dry_run else "apply", now=now)
    store = dispatch.FileLane(paths.lane_home)

    def host_ok(kind: str, what: str) -> bool:
        """A host-local action runs only when the guard acknowledges this machine for `kind`; no guard = caller opted out."""
        if host_check is None:
            return True
        v = host_check(kind, None)
        res.host[kind] = v.as_json()
        if not v.ok:
            res.warnings.append(f"{host_guard.NOT_ACKNOWLEDGED}: {what} skipped ({v.reason})")
        return v.ok

    # (a) reconcile from facts -----------------------------------------------------------------------------------------------
    ld = dispatch.load_all(paths, env, now, store)
    if dry_run:
        seen = set(dispatch.read_state(dispatch.state_path(paths.campaign)).consumed)
        res.pending_events = [e.id for e in dispatch.collect_events(paths.campaign, ld.lane_jobs) if e.id not in seen]
    else:
        res.consumed = dispatch.consume(paths.campaign, ld.registry, ld.tasks, ld.lane_jobs).new_events
        if host_ok("process", "claim recovery"):  # it judges local pids: only on the machine the guard acknowledges
            res.recovered_claims = dispatch.recover_claims(paths.campaign, now)
        ld = dispatch.load_all(paths, env, now, store)
    prs: list[PullRequest] = []
    try:
        prs = parse_prs((gh or gh_open_prs(env.environ.get("CODEBAX_GH_REPO", DEFAULT_GH_REPO)))())
        res.gh = {"ok": True, "open_prs": len(prs)}
    except (OSError, ValueError, subprocess.SubprocessError, KeyError) as e:
        res.gh = {"ok": False, "error": f"{type(e).__name__}: {e}"}
        res.warnings.append("open PRs/CI unknown (gh failed): no PR action is emitted and no ticket is treated as PR-owned")
    pr_owned: dict[str, list[PullRequest]] = {}
    for pr in prs:
        if pr.ticket and not pr.draft:  # a draft PR (do-not-merge, WIP) owns nothing: its task keeps its own classification
            pr_owned.setdefault(pr.ticket, []).append(pr)

    # (b) register eligible, absent workloads ---------------------------------------------------------------------------------
    report = dispatch.sync(ld.registry, ld.ctx, store, apply=not dry_run and host_ok("launcher_registry", "lane job registration"))
    res.to_register, res.registered = report.to_register, report.registered
    jobs = dict(store.snapshot()["jobs"])

    # (b2) disk housekeeping, bounded and rate limited. Reactive: free space for a refused heavy job, then the existing runner resumes
    # it. Preventive: free space is below reclaim_mod.PREVENTIVE_TRIGGER_BYTES, whether or not a heavy job is pending. -----------------
    guard_kw: dict[str, Any] = {"host_check": host_check} if host_check is not None else {}  # lets reclaim gate its Docker caches
    disk_ok = reclaim is not None and not dry_run and host_ok("disk", "admission check and disk reclaim")
    if admit and reclaim and disk_ok:
        heavy = [n for n in pending_jobs(jobs) if str(jobs.get(n, {}).get("weight", "heavy")) == "heavy"]
        if heavy:
            verdict, detail = admit("heavy")
            if verdict == "REFUSE" and reclaim_mod.disk_gate_is_only_blocker(detail):
                res.reclaim = reclaim(**guard_kw)
                if res.reclaim.get("ran"):
                    res.reclaim["admission_after"] = admit("heavy")[0]
    if reclaim and free_bytes and disk_ok and not res.reclaim:
        try:
            free = free_bytes()
        except OSError as e:
            res.warnings.append(f"preventive reclaim skipped: free space unreadable ({type(e).__name__}: {e})")
        else:
            if free < reclaim_mod.PREVENTIVE_TRIGGER_BYTES:
                res.reclaim = {
                    **reclaim(target_bytes=reclaim_mod.PREVENTIVE_TRIGGER_BYTES, **guard_kw),
                    "trigger": "preventive",
                    "free_before": free,
                }

    # (c) lane runner -----------------------------------------------------------------------------------------------------------
    alive = lock_alive(paths.lane_home, identity)
    ready = sorted({*pending_jobs(jobs), *(report.to_register if dry_run else [])})  # a dry run counts the jobs it would register
    running = store.snapshot().get("running")
    res.runner = {"lock_alive": alive, "pending_jobs": ready, "running_job": running.get("job") if isinstance(running, dict) else None}
    res.runner["busy"] = bool(alive and ready)
    if alive is None:
        res.warnings.append("lane.lock is unreadable: no runner is started (a held lock would make a second runner exit 75 anyway)")
    elif ready and not alive and not dry_run and not host_ok("process", "lane runner start"):
        res.runner["action"] = f"{host_guard.NOT_ACKNOWLEDGED}: runner not started"
    elif ready and not alive:
        script = lane_script or Path(__file__).resolve().parent / "lane.py"
        argv = [sys.executable, str(script), "--home", str(paths.lane_home), "run"]
        res.runner.update(action="would start" if dry_run else "started", argv=argv, busy=True)
        if not dry_run:
            pid = (spawn or (lambda a, h, e: spawn_detached(a, h / "logs" / "runner.log", e)))(argv, paths.lane_home, env.environ)
            res.runner["pid"] = pid
    elif not ready:
        res.runner["action"] = "none: no job is ready, running, or waiting"

    # (c2) a workload executor's watcher that is not alive is started again (detached; it keeps its own ledger of notified events) -----
    if not dry_run and any(True for _ in executor_states(paths.lane_home)) and host_ok("process", "watcher re-arm"):
        runtime = wx.Runtime(environ=env.environ, identity=identity)
        start = spawn or (lambda a, h, e: workload_watch.spawn_detached(a, h / "watch.log", dict(e)))
        res.watchers_rearmed = workload_watch.rearm_all(paths.lane_home, runtime, lambda a, log, e: start(a, log.parent, e))

    # (d) next actions ------------------------------------------------------------------------------------------------------------
    ctx = dataclasses.replace(ld.ctx, claims={**ld.ctx.claims, **{k: now for k in pr_owned}})
    sel = dispatch.select_tasks(ld.tasks, ctx, slots)
    by_id = {t.id: t for t in ld.tasks}
    for tid in sel.selected:
        t = by_id[tid]
        res.next_actions.append(
            {
                "action": "start_worker",
                "task": tid,
                "title": t.title,
                "weight": t.weight,
                "next_slice": t.next_slice,
                "heavy_admission_required": tid in sel.heavy,
            }  # fmt: skip
        )
    for pr in prs:
        if pr.draft:
            continue
        base = {"pr": pr.number, "head": pr.head_sha, "ticket": pr.ticket, "branch": pr.head_branch, "base": pr.base}
        if pr.ci == "failed":
            res.next_actions.append({"action": "fix_pr", **base, "failing_checks": pr.failing})
        elif pr.ci == "green":
            res.next_actions.append(
                {
                    "action": "review_and_merge",
                    **base,
                    "steps": "independent exact-head review, then owner-merge-gate.py check and the printed merge_command",
                }  # fmt: skip
            )
    for wid, est, meta in executor_states(paths.lane_home):
        if est.attention is None:
            continue
        spec = meta.get("spec", "<spec>")
        res.next_actions.append(
            {
                "action": "executor_attention",
                "workload": wid,
                "kind": est.attention.get("kind"),
                "note": est.attention.get("note"),
                "steps": f"python3 tools/campaign/workload_executor.py renew --spec {spec} --hours N (renew or escalate to the founder)",
            }  # fmt: skip
        )
    if claim and not dry_run and sel.selected:
        won = set(dispatch.claim(paths.campaign, sel.selected, now))
        res.next_actions = [a for a in res.next_actions if a.get("action") != "start_worker" or a["task"] in won]

    # (e) the blocker matrix ----------------------------------------------------------------------------------------------------------
    for t in ld.tasks:
        if t.status == "DONE" or t.id in ld.ctx.done:
            continue
        if t.id in pr_owned:
            owner, needs = (
                "in_pr",
                [f"open {'draft ' if p.draft else ''}PR #{p.number} (CI {p.ci}) owns this ticket" for p in pr_owned[t.id]],
            )
        else:
            owner, needs = _classify_task(t, t.id in sel.selected, sel.skipped.get(t.id, ["no free slot"]))
        res.matrix.append(Row("task", t.id, t.title, t.status, t.status_source, owner, t.id in sel.selected, needs))
    for v in dispatch.discover(ld.registry, ld.ctx):
        if v.id in ld.ctx.done:
            continue
        j = jobs.get(v.id)
        if j is not None and (j.get("paused") or j.get("status") == "failed"):
            state = "failed" if j.get("status") == "failed" else "paused"
            need = f"lane job {state} after {j.get('failures', 0)} failure(s): inspect its log, then `lane.py resume {v.id}` or retire it"
            res.matrix.append(Row("lane_job", v.id, "", state, "lane", "coordinator", False, [need]))
        elif j is None:
            owner = "worker" if v.eligible else "founder" if v.blocked_by_decisions else "operator"
            res.matrix.append(Row("workload", v.id, "", "unregistered", "registry", owner, v.eligible, v.reasons or ["eligible"]))
    for wid, est, _meta in executor_states(paths.lane_home):
        if est.state in (wx.ST_IDLE, wx.ST_ADMITTING, wx.ST_RUNNING) and est.attention is None:
            need = (
                f"executor {wid} is {est.state.lower()} ({len(est.valid_runs)} valid runs); only its completion marker or a wake resumes it"
            )
            res.matrix.append(Row("executor", wid, "", est.state, "executor", "in_flight", False, [need]))
    for pr in prs:
        if pr.ci in ("pending", "none") and not pr.draft:
            res.matrix.append(
                Row("pull_request", f"#{pr.number}", pr.head_branch, f"ci {pr.ci}", "gh", "ci", False, ["required CI has not finished"])
            )
    return res


def summarize(res: TickResult) -> dict[str, Any]:
    owners: dict[str, int] = {}
    for r in res.matrix:
        if not r.executable:
            owners[r.owner] = owners.get(r.owner, 0) + 1
    return owners


def nothing_executable(res: TickResult) -> list[str]:
    """Exact prerequisites, grouped, for the exit-3 message: one line per owner with the distinct needs."""
    groups: dict[str, set[str]] = {}
    for r in res.matrix:
        if r.executable:
            continue
        for need in r.prerequisites[:2]:
            groups.setdefault(r.owner, set()).add(f"{r.id}: {need}")
    return [f"{o} ({len(v)}): " + "; ".join(sorted(v)[:6]) + (" ..." if len(v) > 6 else "") for o, v in sorted(groups.items())]


def matrix_markdown(res: TickResult) -> str:
    lines = [
        "# Campaign blocker matrix",
        "",
        f"Generated by tick.py (mode {res.mode}) at epoch {res.now:.0f}. One row per open ticket, workload, lane job and pending PR.",
        "",
    ]
    lines += ["| kind | id | status (source) | owner | executable | prerequisite |", "|---|---|---|---|---|---|"]
    for r in sorted(res.matrix, key=lambda r: (r.owner, r.id)):
        need = "; ".join(r.prerequisites).replace("|", "/").replace("\n", " ")[:300]
        lines.append(
            f"| {r.kind} | {r.id} | {r.status} ({r.status_source or '-'}) | {r.owner} | {'yes' if r.executable else 'no'} | {need} |"
        )
    return "\n".join(lines) + "\n"


def write_matrix(campaign: Path, res: TickResult) -> Path:
    out = campaign / ".claude" / "dispatch"
    dispatch.atomic_write(
        out / "blocker-matrix.json", json.dumps([dataclasses.asdict(r) for r in res.matrix], indent=1, sort_keys=True) + "\n"
    )
    dispatch.atomic_write(out / "blocker-matrix.md", matrix_markdown(res))
    dispatch.atomic_write(out / "next-actions.json", json.dumps(res.next_actions, indent=1, sort_keys=True) + "\n")
    return out / "blocker-matrix.md"


def main(
    argv: Sequence[str] | None = None,
    *,
    env: dispatch.Env | None = None,
    now: float | None = None,
    gh: GhList | None = None,
    identity: Callable[[int], str | None] = lane.process_start,
    spawn: Spawn | None = None,
    admit: Callable[[str], tuple[str, str]] | None = None,
    reclaim: Callable[..., dict[str, Any]] | None = None,
    free_bytes: Callable[[], int] | None = None,
    host_guard_enabled: bool = False,
    host_check: host_guard.HostCheck | None = None,
) -> int:
    p = argparse.ArgumentParser(
        prog="tick.py", description="Idempotent campaign step: reconcile, register, run the lane, list next actions."
    )
    p.add_argument("--campaign", default=os.environ.get("CODEBAX_CAMPAIGN_DIR", str(dispatch.DEFAULT_CAMPAIGN)))
    p.add_argument("--registry", default=str(dispatch.DEFAULT_REGISTRY))
    p.add_argument("--lane-home")
    p.add_argument("--repo", help="checkout whose paths register as job cwd (default: the one this file is in); use the lane's checkout")
    p.add_argument("--slots", type=int, default=3)
    p.add_argument("--dry-run", action="store_true", help="write nothing, start nothing")
    p.add_argument(
        "--claim", action="store_true", help="record the selected tasks as in flight so the next tick does not hand them out again"
    )
    p.add_argument("--print-matrix", action="store_true", help="include the full blocker matrix in the JSON output")
    p.add_argument(
        "--stop-check",
        action="store_true",
        help="read-only: exit 0 when the coordinator may stop (nothing eligible, every open item classified), 2 when eligible work "
        "remains; see stop_gate.py. Counts against the bounded block budget and appends to .claude/stop-check.log "
        "unless --no-counter (which writes nothing).",
    )
    p.add_argument("--no-counter", action="store_true", help="with --stop-check: write nothing (no counter, no log)")
    p.add_argument(
        "--hook-input",
        metavar="PATH",
        help="with --stop-check: the Stop hook JSON payload (a path, or - for stdin); only the enrolled owner session inside the campaign "
        "directory is refused or counted, see stop_gate.py",
    )
    args = p.parse_args(argv)
    if args.stop_check:
        import stop_gate  # lazy: stop_gate imports this module

        return stop_gate.run(args, env=env, now=now, gh=gh, identity=identity)
    if args.slots < 0:
        print("tick: --slots must be >= 0", file=sys.stderr)
        return 2
    t = time.time() if now is None else now
    e = env or dispatch.default_env(Path(args.repo) if args.repo else None)
    paths = dispatch.Paths(
        campaign=Path(args.campaign).expanduser(), registry=Path(args.registry), lane_home=lane.lane_home(args.lane_home)
    )
    try:
        res = tick(
            paths,
            e,
            t,
            slots=args.slots,
            dry_run=args.dry_run,
            claim=args.claim,
            gh=gh,
            identity=identity,
            spawn=spawn,
            admit=admit,
            reclaim=reclaim,
            free_bytes=free_bytes,
            host_check=host_check or (host_guard.HostGuard(paths.lane_home, bind=not args.dry_run) if host_guard_enabled else None),
        )
        matrix_path = None if args.dry_run else write_matrix(paths.campaign, res)
    except (OSError, ValueError) as ex:
        print(f"tick: {type(ex).__name__}: {ex}", file=sys.stderr)
        return 2
    out: dict[str, Any] = {
        "mode": res.mode, "consumed_events": res.consumed, "unconsumed_events": res.pending_events, "registered": res.registered,
        "would_register": res.to_register if args.dry_run else [], "runner": res.runner,
        "reclaim": res.reclaim, "gh": res.gh, "warnings": res.warnings, "host": res.host, "recovered_claims": res.recovered_claims,
        "next_actions": res.next_actions, "blocked_by_owner": summarize(res), "matrix_file": str(matrix_path) if matrix_path else None,
    }  # fmt: skip
    out["watchers_rearmed"] = res.watchers_rearmed
    if args.print_matrix:
        out["matrix"] = [dataclasses.asdict(r) for r in res.matrix]
    if not res.executable:
        out["nothing_executable"] = nothing_executable(res)
    print(json.dumps(out, indent=1, sort_keys=True, default=str))
    if not res.executable:
        print("tick: nothing is executable. Exact prerequisites:\n  " + "\n  ".join(out["nothing_executable"]), file=sys.stderr)
        return EXIT_NOTHING
    return 0


def host_cache_reclaim(**kw: Any) -> dict[str, Any]:
    """The reclaim the real tick runs: worktree reclaim preceded by the allowlisted host caches and preview retention (CIB-158)."""
    return reclaim_mod.reclaim_once(host_caches=True, preview_retention=True, **kw)


if __name__ == "__main__":
    raise SystemExit(
        main(
            admit=lane.system_admission,
            reclaim=host_cache_reclaim,
            free_bytes=reclaim_mod.free_on_data_volume,
            host_guard_enabled=True,
        )
    )
