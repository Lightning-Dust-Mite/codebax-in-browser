"""Automatic work dispatch for the campaign (CIB-57). Doc: docs/engineering/CAMPAIGN-DISPATCH.md.

The chain  state -> eligibility -> lane registration -> worker dispatch -> completion consumption  had no automatic links: nothing
discovered heavy workloads for `lane.py`, nothing computed which light or medium task comes next, completion events were only
announced, and an obsolete watcher could wait forever. This module supplies those links. It is a set of PURE decisions plus a few
small, explicit writers; it starts no process, signals no process and never edits `CAMPAIGN_STATE.json`.

Sub-commands (JSON on stdout; `--campaign DIR` is the campaign directory):

* `discover`    which registry workloads are eligible, and why each excluded one is not (names the decision, file or variable).
* `sync`        register the eligible, absent workloads into the lane. DRY-RUN unless `--apply`. Only ever INSERTS a name that is
                absent from the lane registry; an existing job (running, done, paused or failed) is never replaced or reset.
* `next-tasks`  the next executable light/medium tasks for `--slots N`; a blocked or in-flight task never blocks another one.
* `consume`     process completion events (a finished lane job, a worker marker) exactly once: release successors, free claims,
                emit the next plan. Idempotent; never moves a marker (the launcher's ledger depends on unconsumed markers).
* `recover-claims`  free a claim whose worker died without a marker (LOST_MARKER, one failure counted) or that outlived CLAIM_TTL_S
                (CLAIM_EXPIRED, recorded only). REPORT-ONLY unless `--apply`, which is host-checked (it judges local pids); each freed
                claim is recorded once under `flagged` as `claim:<id>`. `tick` does this on every real run, host-checked.
* `watchdog`    report watchers that are obsolete, expired, self-matching or unverifiable. It only REPORTS (or `--mark`s its own
                state); it never signals anything.
* `status`      one summary: derived campaign status, lane, eligible workloads, tasks, watchers.

Stdlib only. Clock, filesystem existence, lane store and process identity are injectable; the tests start no process.
"""

import argparse
import contextlib
import fcntl
import json
import os
import re
import shlex
import sys
import tempfile
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Protocol

import campaign_resume
import host_guard
import lane

SCHEMA_VERSION = 1
FORBIDDEN_PORTS = frozenset({9333, 9339, 9340, 3333, 9350})
TASK_WEIGHTS = ("light", "medium", "heavy")
DEFAULT_TASK_WEIGHT = "medium"
# READY / EXECUTABLE_NOW (the queue file's word) / RESIDUAL_SLICES (merged work left a next slice: the slice IS the new task) start a
# worker; WAITING_DEPENDENCY only when every dependency is done.
SELECTABLE = ("READY", "EXECUTABLE_NOW", "RESIDUAL_SLICES", "WAITING_DEPENDENCY")
# Every status the campaign writes, with who must act. A status missing here is reported as `unknown`, never silently skipped.
STATUS_ROUTE: dict[str, tuple[str, str]] = {
    "READY": ("worker", "start a worker"),
    "EXECUTABLE_NOW": ("worker", "start a worker"),
    "RESIDUAL_SLICES": ("worker", "start a worker on the next slice"),
    "RUNNING": ("in_flight", "a worker is running; wait for its completion marker or PR"),
    "WAITING_DEPENDENCY": ("dependency", "every listed dependency must be done"),
    "WAITING_RESOURCE": ("resource", "a resource the task waits for (admission, a lane job, a build) must be available"),
    "VERIFICATION_PENDING": ("verification", "an independent exact-head verification of the merged work"),
    "DECIDED": ("coordinator", "record the decision and merge the decision PR"),
    "DONE_BUT_OPEN": ("coordinator", "verify acceptance and close the ticket"),
    "DEFERRED": ("deferred", "the deferral trigger named on the ticket"),
    "BLOCKED_BY_DECISION": ("founder", "an explicit founder decision record"),
    "BLOCKED_EXTERNAL": ("external", "an external prerequisite the system cannot supply"),
    "WAITING_OPERATOR": ("operator", "an operator action"),
    "EPIC_CONTAINER": ("container", "tracks its children; nothing to run"),
}


def route_of(status: str) -> tuple[str, str]:
    return STATUS_ROUTE.get(status, ("unknown", f"status {status or '(none)'} is not in STATUS_ROUTE: the coordinator must classify it"))


CLAIM_TTL_S = 6 * 3600  # a claimed task whose worker never reported is handed out again after this
EXIT_NOT_ACKNOWLEDGED = 3  # a host-local act (registering lane jobs, judging local pids) was refused by host_guard
MAX_TASK_FAILURES = 3
ACTIVE, WAITING, COMPLETE, BLOCKED_EXTERNAL = "active", "waiting", "complete", "blocked_external"
SHELL_TOKENS = frozenset({"|", "||", "&&", ";", ">", ">>", "<", "&"})
SECRET_KEY = re.compile(r"[A-Za-z_]*(TOKEN|SECRET|PASSWORD|PASSWD|APIKEY|API_KEY|CREDENTIAL)[A-Za-z_]*", re.IGNORECASE)
VARIABLE = re.compile(r"\{(LDM|REPO|HOME)\}|\{ENV:([A-Za-z_][A-Za-z0-9_]*)\}")
PORT_FLAGS = ("--port", "--remote-debugging-port")
DRIFT_FIELDS = (
    "argv", "cwd", "weight", "priority", "window_min", "grace_min", "units", "refused_rcs", "done_check", "max_failures",
)  # fmt: skip
HERE = Path(__file__).resolve().parent
DEFAULT_REGISTRY = HERE / "workloads.json"
DEFAULT_CAMPAIGN = Path.home() / "lightning-dust-mite" / "codebax-in-browser"


# ---------------------------------------------------------------------------------------------------------------- environment


@dataclass(frozen=True)
class Env:
    """Everything the decisions read from the host, injectable. `exists` is the only filesystem probe eligibility uses."""

    ldm: Path
    repo: Path
    home: Path
    environ: Mapping[str, str]
    exists: Callable[[str], bool] = os.path.exists


# Documented defaults for tool locations a fresh shell does not export: used ONLY when the variable is unset or empty and the file exists
# ({HOME} is substituted). Paths of tools, never secrets. The Chrome for Testing build is the one the e2e harnesses are pinned to; the
# Firefox and geckodriver paths are the ones the registered firefox lane jobs already run with.
ENV_DEFAULTS: dict[str, str] = {
    "CHROME_BIN": "{HOME}/.cache/codebax-toolchain/browsers/chromium-1200/chrome-mac-x64/"
    "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "CODEBAX_FIREFOX_BIN": "{HOME}/Applications/Firefox-161.0.1.app/Contents/MacOS/firefox",
    "CODEBAX_GECKODRIVER_BIN": "{HOME}/.cache/codebax-toolchain/bin/geckodriver",
}


def with_env_defaults(environ: Mapping[str, str], home: Path, exists: Callable[[str], bool] = os.path.exists) -> dict[str, str]:
    out = dict(environ)
    for name, template in ENV_DEFAULTS.items():
        path = template.replace("{HOME}", str(home))
        if not out.get(name) and exists(path):
            out[name] = path
    return out


def default_env(repo: Path | None = None, environ: Mapping[str, str] | None = None) -> Env:
    e = os.environ if environ is None else environ
    home = Path(e.get("HOME") or Path.home())
    ldm = Path(e.get("CODEBAX_LDM") or home / "lightning-dust-mite")
    where = repo or (Path(e["CODEBAX_REPO"]) if e.get("CODEBAX_REPO") else HERE.parent.parent)  # a redeployed copy is not inside the repo
    return Env(ldm=ldm, repo=where.expanduser().resolve(), home=home, environ=with_env_defaults(e, home))


def expand(text: str, env: Env) -> tuple[str, list[str]]:
    """Substitute {LDM} {REPO} {HOME} {ENV:NAME}; returns (text, names of unset variables). {minutes} and {units} are left for the lane."""
    missing: list[str] = []

    def sub(m: "re.Match[str]") -> str:
        if m.group(1):
            return str({"LDM": env.ldm, "REPO": env.repo, "HOME": env.home}[m.group(1)])
        name = m.group(2)
        value = env.environ.get(name)
        if not value:
            missing.append(name)
            return m.group(0)
        return value

    return VARIABLE.sub(sub, text), missing


# ---------------------------------------------------------------------------------------------------------------- registry


@dataclass
class Validation:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def _str_list(v: object) -> bool:
    return isinstance(v, list) and all(isinstance(x, str) for x in v)


def validate_registry(raw: object) -> Validation:
    """Schema validation of workloads.json. Errors make the registry unusable; warnings are reported and tolerated (the seed's own
    Gate B done_check must stay representable: it reproduces the live lane job byte for byte)."""
    out = Validation()
    if not isinstance(raw, dict) or raw.get("schema_version") != SCHEMA_VERSION or not isinstance(raw.get("workloads"), list):
        out.errors.append(f"registry: need an object with schema_version {SCHEMA_VERSION} and a workloads list")
        return out
    ids: list[Any] = [w.get("id") for w in raw["workloads"] if isinstance(w, dict) and isinstance(w.get("id"), str)]
    for idx, w in enumerate(raw["workloads"]):
        if not isinstance(w, dict):
            out.errors.append(f"workloads[{idx}]: not an object")
            continue
        wid = w.get("id")
        tag = f"workload {wid!r}"
        try:
            lane.check_name(wid)
        except ValueError as e:
            out.errors.append(f"workloads[{idx}]: {e}")
            continue
        if ids.count(wid) > 1:
            out.errors.append(f"{tag}: duplicate id")
        argv = w.get("argv")
        if not _str_list(argv) or not argv:
            out.errors.append(f"{tag}: argv must be a non-empty list of strings")
            argv = []
        if not isinstance(w.get("cwd"), str) or not w["cwd"]:
            out.errors.append(f"{tag}: cwd must be a non-empty string")
        if w.get("weight") not in lane.WEIGHTS:
            out.errors.append(f"{tag}: weight must be one of {lane.WEIGHTS}")
        if w.get("priority") not in lane.CLASS_RANK:
            out.errors.append(f"{tag}: priority must be one of {tuple(lane.CLASS_RANK)}")
        for key, low in (("window_min", 0.0), ("grace_min", -1.0)):
            v = w.get(key)
            if isinstance(v, bool) or not isinstance(v, (int, float)) or v <= low:
                out.errors.append(f"{tag}: {key} must be a number {'> 0' if low == 0.0 else '>= 0'}")
        mf = w.get("max_failures", lane.DEFAULT_MAX_FAILURES)
        if isinstance(mf, bool) or not isinstance(mf, int) or mf < 1:
            out.errors.append(f"{tag}: max_failures must be an integer >= 1")
        if not isinstance(w.get("version"), str) or not w["version"]:
            out.errors.append(f"{tag}: version must be a non-empty string")
        for key in ("requires_decisions", "requires_files", "requires_env", "on_done"):
            if not _str_list(w.get(key, [])):
                out.errors.append(f"{tag}: {key} must be a list of strings")
        rcs = w.get("refused_rcs", [])
        if not isinstance(rcs, list) or not all(isinstance(x, int) and not isinstance(x, bool) for x in rcs):
            out.errors.append(f"{tag}: refused_rcs must be a list of integers")
        dc = w.get("done_check")
        if dc is not None and (not _str_list(dc) or not dc):
            out.errors.append(f"{tag}: done_check must be null or a non-empty list of strings")
        for target in w.get("on_done", []) if _str_list(w.get("on_done", [])) else []:
            if target not in ids:
                out.errors.append(f"{tag}: on_done names unknown workload {target!r}")
            if target == wid:
                out.errors.append(f"{tag}: on_done names itself")
        out.errors.extend(f"{tag}: {p}" for p in _argv_problems(argv))
        if dc is None:
            out.warnings.append(f"{tag}: no done_check; the lane keeps giving it slices after its work is finished")
        elif _str_list(dc) and not _is_shell_free(dc):
            out.warnings.append(
                f"{tag}: done_check carries shell syntax (a `|`, `&&`, `;` or a leading KEY=value) but the lane runs it WITHOUT a shell: "
                "it can never exit 0, so the job is never marked done (wrap it as ['sh', '-c', '...'])"
            )
    out.errors.extend(_cycles({w["id"]: list(w.get("on_done", [])) for w in raw["workloads"] if isinstance(w, dict) and "id" in w}))
    return out


def _is_shell_free(argv: Sequence[str]) -> bool:
    return not (any(a in SHELL_TOKENS for a in argv) or lane.ASSIGNMENT.fullmatch(argv[0]))


def _argv_problems(argv: Sequence[str]) -> list[str]:
    problems: list[str] = []
    for i, a in enumerate(argv):
        for flag in PORT_FLAGS:
            value = argv[i + 1] if a == flag and i + 1 < len(argv) else a[len(flag) + 1 :] if a.startswith(flag + "=") else None
            if value is not None and value.isdigit() and int(value) in FORBIDDEN_PORTS:
                problems.append(f"{flag} {value} is a forbidden port (other sessions own {sorted(FORBIDDEN_PORTS)})")
        m = lane.ASSIGNMENT.fullmatch(a)
        if m and SECRET_KEY.fullmatch(m.group(1)):
            problems.append(f"argv carries a secret-looking assignment {m.group(1)}=...; the lane stores argv in jobs.json")
    if any(a.endswith("golden/cli.mjs") for a in argv) and not any(a == "--port" or a.startswith("--port=") for a in argv):
        problems.append("golden/cli.mjs without an explicit --port: its default 9350 is forbidden")
    return problems


def _cycles(graph: Mapping[str, list[str]]) -> list[str]:
    state: dict[str, int] = {}
    errors: list[str] = []

    def visit(n: str, trail: list[str]) -> None:
        if state.get(n) == 2:
            return
        if state.get(n) == 1:
            errors.append("on_done cycle: " + " -> ".join([*trail[trail.index(n) :], n]))
            return
        state[n] = 1
        for m in graph.get(n, []):
            if m in graph:
                visit(m, [*trail, n])
        state[n] = 2

    for n in graph:
        visit(n, [])
    return errors


def load_registry(path: Path) -> dict[str, Any]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    v = validate_registry(raw)
    if v.errors:
        raise ValueError(f"{path}: " + "; ".join(v.errors))
    return raw


# ---------------------------------------------------------------------------------------------------------------- decisions, versions


@dataclass(frozen=True)
class Decision:
    id: str
    resolved: bool
    why: str


def read_decisions(path: Path) -> dict[str, Decision]:
    """Decisions are an EXPLICIT record file (`{"decisions": {"<id>": {"status": "resolved", "resolved_by": "founder", "source": "..."}}}`),
    written by a person or the coordinator after the founder answered. This module never writes it and never infers a resolution from prose:
    an absent record, a record that is not `resolved`, or one without a source reference counts as UNRESOLVED."""
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    block = raw.get("decisions") if isinstance(raw, dict) else None
    out: dict[str, Decision] = {}
    for did, rec in block.items() if isinstance(block, dict) else []:
        if not isinstance(rec, dict):
            out[did] = Decision(did, False, "record is not an object")
        elif rec.get("status") != "resolved":
            out[did] = Decision(did, False, f"status is {rec.get('status')!r}, not 'resolved'")
        elif rec.get("resolved_by") != "founder" or not str(rec.get("source", "")).strip():
            out[did] = Decision(did, False, "resolved record lacks resolved_by 'founder' or a source reference")
        else:
            out[did] = Decision(did, True, str(rec["source"]))
    return out


@dataclass(frozen=True)
class VersionSync:
    base: str
    synced: bool


def read_version_sync(path: Path) -> dict[str, VersionSync]:
    """Explicit dev-ahead signal `{"MVP1.1": {"base": "MVP1.0", "synced": true}}`; never derived from CAMPAIGN_STATE `versions`, which
    lags the branches."""
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    return {
        k: VersionSync(str(v.get("base", "")), v.get("synced") is True)
        for k, v in (raw.items() if isinstance(raw, dict) else [])
        if isinstance(v, dict)
    }


def current_version(versions: Mapping[str, str]) -> str | None:
    """The version being finished now: the first `in-progress` one. Everything else is dev-ahead and needs a sync record."""
    return next((v for v, s in versions.items() if s == "in-progress"), None)


def version_problem(version: str | None, requires: Sequence[str], ctx: "Context") -> str | None:
    if not version:
        return None
    sync = ctx.version_sync
    for need in requires:
        if not (need in sync and sync[need].synced):
            return f"requires version {need} synced; no synced record"
    if version == ctx.current_version:
        return None
    rec = sync.get(version)
    if rec is None and ctx.current_version is None:
        return None  # no version is marked in-progress, so nothing can be called dev-ahead; only an explicit unsynced record blocks
    if rec is None:
        return f"version {version} is dev-ahead of {ctx.current_version or 'the current version'} and has no sync record (fail closed)"
    if not rec.synced:
        return f"version {version} is not yet synced with its base {rec.base or '?'}"
    return None


@dataclass
class Context:
    env: Env
    decisions: Mapping[str, Decision] = field(default_factory=dict)
    version_sync: Mapping[str, VersionSync] = field(default_factory=dict)
    current_version: str | None = None
    versions: Sequence[str] = ()  # priority order, earliest first
    done: frozenset[str] = frozenset()  # done task and workload ids
    released: frozenset[str] = frozenset()
    claims: Mapping[str, float] = field(default_factory=dict)
    failures: Mapping[str, int] = field(default_factory=dict)
    now: float = 0.0

    def decision_problem(self, did: str) -> str | None:
        d = self.decisions.get(did)
        if d is None:
            return f"decision {did!r} has no record (unresolved)"
        return None if d.resolved else f"decision {did!r} unresolved: {d.why}"


# ---------------------------------------------------------------------------------------------------------------- workloads


@dataclass
class Verdict:
    id: str
    eligible: bool
    reasons: list[str] = field(default_factory=list)
    blocked_by_decisions: list[str] = field(default_factory=list)


def successor_ids(registry: Mapping[str, Any]) -> set[str]:
    return {t for w in registry["workloads"] for t in w.get("on_done", [])}


def evaluate_workload(w: Mapping[str, Any], gated_successors: set[str], ctx: Context) -> Verdict:
    v = Verdict(w["id"], True)

    def no(reason: str) -> None:
        v.eligible = False
        v.reasons.append(reason)

    if w["id"] in ctx.done:
        no("already done (its lane job finished or a completion event was consumed)")
    if w.get("unavailable_reason"):
        no(f"unavailable: {w['unavailable_reason']}")
    for did in w.get("requires_decisions", []):
        problem = ctx.decision_problem(did)
        if problem:
            v.blocked_by_decisions.append(did)
            no(problem)
    if w["id"] in gated_successors and w["id"] not in ctx.released:
        no("successor: waits for its predecessor's completion event")
    problem = version_problem(w.get("version"), [], ctx)
    if problem:
        no(problem)
    for name in w.get("requires_env", []):
        if not ctx.env.environ.get(name):
            no(f"environment variable {name} is unset")
    for raw_path in w.get("requires_files", []):
        path, missing = expand(raw_path, ctx.env)
        if missing:
            continue  # already reported as an unset variable (requires_env) or reported below
        if not ctx.env.exists(path):
            no(f"missing precondition file {path}")
    _, missing_vars = expand(" ".join([*w["argv"], w["cwd"]]), ctx.env)
    for name in sorted(set(missing_vars)):
        if not ctx.env.environ.get(name) and f"environment variable {name} is unset" not in v.reasons:
            no(f"environment variable {name} is unset")
    return v


def discover(registry: Mapping[str, Any], ctx: Context) -> list[Verdict]:
    gated = successor_ids(registry)
    return [evaluate_workload(w, gated, ctx) for w in registry["workloads"]]


def build_job(w: Mapping[str, Any], env: Env) -> lane.Job:
    def ex(s: str) -> str:
        return expand(s, env)[0]

    dc = w.get("done_check")
    return lane.Job(
        name=w["id"],
        argv=[ex(a) for a in w["argv"]],
        cwd=str(Path(ex(w["cwd"])).expanduser().resolve()),
        weight=w["weight"],
        priority=w["priority"],
        window_min=float(w["window_min"]),
        grace_min=float(w["grace_min"]),
        units=int(w.get("units", 0)),
        est_remaining_min=w.get("est_remaining_min"),
        refused_rcs=list(w.get("refused_rcs", [])),
        done_check=[ex(a) for a in dc] if dc else None,
        max_failures=int(w.get("max_failures", lane.DEFAULT_MAX_FAILURES)),
        paused=bool(w.get("paused", False)),
    )


class LaneStore(Protocol):
    def snapshot(self) -> dict[str, Any]: ...
    def add_missing(self, jobs: Sequence[lane.Job]) -> list[str]: ...


class FileLane:
    """The real lane registry. `snapshot` is a lock-free read (lane.load; jobs.json is replaced atomically), because lane.registry()
    rewrites the file on exit even for a reader. `add_missing` is the ONLY writer: under the registry flock, inserts names that are
    absent. It never touches an existing entry, `running`, `backoff` or `lane.lock`."""

    def __init__(self, home: Path) -> None:
        self.home = home

    def snapshot(self) -> dict[str, Any]:
        return lane.load(self.home)

    def add_missing(self, jobs: Sequence[lane.Job]) -> list[str]:
        added: list[str] = []
        with lane.registry(self.home) as reg:
            for job in jobs:
                if job.name in reg["jobs"]:
                    continue
                job.vruntime = lane.fair_start(reg, job.name)
                lane.put(reg, job)
                added.append(job.name)
        return added


@dataclass
class SyncReport:
    apply: bool
    to_register: list[str] = field(default_factory=list)
    registered: list[str] = field(default_factory=list)
    present: list[str] = field(default_factory=list)
    drift: dict[str, dict[str, Any]] = field(default_factory=dict)
    excluded: dict[str, list[str]] = field(default_factory=dict)
    unmanaged: list[str] = field(default_factory=list)
    lint: list[str] = field(default_factory=list)


def sync(registry: Mapping[str, Any], ctx: Context, store: LaneStore, apply: bool) -> SyncReport:
    """Idempotent registration. A workload already in the lane (any status) is `present`: only compared, never changed."""
    report = SyncReport(apply)
    jobs = store.snapshot()["jobs"]
    by_id = {w["id"]: w for w in registry["workloads"]}
    fresh: list[lane.Job] = []
    for verdict in discover(registry, ctx):
        w = by_id[verdict.id]
        if verdict.id in jobs:
            report.present.append(verdict.id)
            want = asdict(build_job(w, ctx.env))
            drift = {k: {"lane": jobs[verdict.id].get(k), "registry": want[k]} for k in DRIFT_FIELDS if jobs[verdict.id].get(k) != want[k]}
            if drift:
                report.drift[verdict.id] = drift
            continue
        if not verdict.eligible:
            report.excluded[verdict.id] = verdict.reasons
            continue
        report.to_register.append(verdict.id)
        fresh.append(build_job(w, ctx.env))
    report.unmanaged = sorted(set(jobs) - set(by_id))
    report.lint = validate_registry(registry).warnings
    if apply and fresh:
        report.registered = store.add_missing(fresh)
    return report


# ---------------------------------------------------------------------------------------------------------------- tasks


@dataclass
class Task:
    id: str
    status: str
    version: str | None
    weight: str
    deps: list[str]
    blocked_by: list[str]
    requires_synced: list[str]
    priority: int
    external_blocker: str
    order: int
    title: str = ""
    next_slice: str = ""
    status_source: str = ""  # "state", "queue" or "either" (DONE): which hand-written file the status came from


VERSION_NUMBER = re.compile(r"(?:MVP)?(\d+\.\d+)", re.IGNORECASE)


def normalise_version(v: object) -> str | None:
    """The queue writes `1.0`, CAMPAIGN_STATE `versions` writes `MVP1.0`; both name one version. `epic` and `candidate` name no release, so
    they stay as written and never match a version record."""
    if not isinstance(v, str) or not v:
        return None
    m = VERSION_NUMBER.fullmatch(v.strip())
    return f"MVP{m.group(1)}" if m else v


def _normalise_task(raw: Mapping[str, Any], order: int) -> Task | None:
    tid = raw.get("id")
    if not isinstance(tid, str) or not tid:
        return None

    def strs(key: str) -> list[str]:
        v = raw.get(key, [])
        return [x for x in v if isinstance(x, str)] if isinstance(v, list) else []

    weight = raw.get("weight")
    prio = raw.get("priority", 100)
    version = normalise_version(raw.get("version"))
    return Task(
        id=tid,
        status=str(raw.get("status", "")).upper(),
        version=version,
        weight=weight if weight in TASK_WEIGHTS else DEFAULT_TASK_WEIGHT,
        deps=strs("deps"),
        blocked_by=strs("blocked_by"),
        requires_synced=strs("requires_synced"),
        priority=prio if isinstance(prio, int) and not isinstance(prio, bool) else 100,
        external_blocker=str(raw.get("external_blocker", "")),
        order=order,
        title=str(raw.get("title", "")),
        next_slice=str(raw.get("next_slice", "")),
        status_source=str(raw.get("_status_source", "")),
    )


def merge_tasks(state_tasks: object, queue_tasks: object, queue_is_newer: bool = True) -> list[Task]:
    """CAMPAIGN_STATE `tasks` (id, status, note) combined with the queue file (deps, version, weight, blocked_by, ...).
    The queue supplies STRUCTURE; STATUS comes from whichever file was written last (`queue_is_newer`), because both are hand-maintained
    and the older one is stale (the live queue was written hours before the state file and disagreed on several tasks). A DONE status
    in either source is final."""
    merged: dict[str, dict[str, Any]] = {}
    for is_queue, src in ((False, state_tasks), (True, queue_tasks)):
        for raw in src if isinstance(src, list) else []:
            if not (isinstance(raw, dict) and isinstance(raw.get("id"), str)):
                continue
            prev = merged.get(raw["id"], {})
            done = str(prev.get("status", "")).upper() == "DONE" or str(raw.get("status", "")).upper() == "DONE"
            combined = {**prev, **raw}
            keep_previous = is_queue and not queue_is_newer and "status" in prev
            if keep_previous:
                combined["status"] = prev["status"]
            elif "status" in raw:
                combined["_status_source"] = "queue" if is_queue else "state"
            merged[raw["id"]] = {**combined, **({"status": "DONE", "_status_source": "either"} if done else {})}
    return [t for i, raw in enumerate(merged.values()) if (t := _normalise_task(raw, i))]


def task_problems(t: Task, tasks: Mapping[str, Task], ctx: Context) -> list[str]:
    """Why `t` cannot be started now; empty = executable."""
    out: list[str] = []
    if t.id in ctx.done or t.status == "DONE":
        return ["done"]
    if t.status == "RUNNING":
        out.append("in flight (status RUNNING)")
    claimed = ctx.claims.get(t.id)
    if claimed is not None and ctx.now - claimed < CLAIM_TTL_S:
        out.append("in flight (claimed by an earlier dispatch, no completion event yet)")
    if ctx.failures.get(t.id, 0) >= MAX_TASK_FAILURES:
        out.append(f"quarantined after {ctx.failures[t.id]} failed worker runs")
    if t.status not in (*SELECTABLE, "RUNNING"):
        kind, need = route_of(t.status)
        out.append(f"status {t.status or '(none)'} is not dispatchable ({kind}): needs {need}")
    elif t.status == "WAITING_DEPENDENCY" and not t.deps:
        out.append("status WAITING_DEPENDENCY with no recorded deps: cannot prove the dependency is met")
    for d in t.deps:
        if d not in ctx.done and not (d in tasks and tasks[d].status == "DONE"):
            out.append(f"dependency {d} not done")
    for did in t.blocked_by:
        problem = ctx.decision_problem(did)
        if problem:
            out.append(problem)
    vp = version_problem(t.version, t.requires_synced, ctx)
    if vp:
        out.append(vp)
    return out


@dataclass
class Selection:
    selected: list[str] = field(default_factory=list)
    skipped: dict[str, list[str]] = field(default_factory=dict)
    heavy: list[str] = field(default_factory=list)  # selected tasks whose worker must pass heavy admission before heavy steps


def version_rank(version: str | None, order: Sequence[str]) -> int:
    return order.index(version) if version in order else len(order) if version else -1


def select_tasks(tasks: Sequence[Task], ctx: Context, slots: int) -> Selection:
    """The next executable tasks, earliest version first, then declared priority, then file order. Every task is judged
    on its own: a blocked, in-flight or quarantined task is skipped and never holds back an unrelated one."""
    by_id = {t.id: t for t in tasks}
    sel = Selection()
    ranked = sorted(tasks, key=lambda t: (version_rank(t.version, ctx.versions), t.priority, t.order))
    for t in ranked:
        problems = task_problems(t, by_id, ctx)
        if problems == ["done"]:
            continue
        if not problems and t.weight == "heavy" and sel.heavy:
            problems = [f"heavy: {sel.heavy[0]} already holds the one heavy worker slot of this selection"]
        if problems or len(sel.selected) >= slots:
            sel.skipped[t.id] = problems or ["no free slot"]
            continue
        sel.selected.append(t.id)
        if t.weight == "heavy":
            sel.heavy.append(t.id)
    return sel


# ---------------------------------------------------------------------------------------------------------------- campaign status


@dataclass
class StatusVerdict:
    status: str
    reason: str
    prerequisites: list[str] = field(default_factory=list)


def derive_campaign_status(
    tasks: Sequence[Task], verdicts: Sequence[Verdict], registry: Mapping[str, Any], lane_jobs: Mapping[str, Any], ctx: Context
) -> StatusVerdict:
    """The rule that keeps an EMPTY PR QUEUE from ending the campaign (the PR queue is deliberately not an input):

    * `active`   something can run: a selectable task, a running or in-flight task, an eligible workload that is not finished, or a
                 lane job that is neither done nor failed.
    * `complete` every task is done and every workload is done or unavailable.
    * `blocked_external` ONLY when everything left is held by an external prerequisite that nothing in the system can supply (an
                 unresolved founder decision, a named external blocker, WAITING_OPERATOR); the reason names each prerequisite.
    * `waiting`  everything else: work remains but is blocked on dependencies, resources, claims or a unmet precondition."""
    open_tasks = [t for t in tasks if t.status != "DONE" and t.id not in ctx.done]
    wl = {w["id"]: w for w in registry["workloads"]}
    open_workloads = [v for v in verdicts if v.id not in ctx.done and not wl[v.id].get("unavailable_reason")]
    live_lane = [n for n, j in lane_jobs.items() if not j.get("done") and j.get("status") != "failed" and not j.get("paused")]
    sel = select_tasks(tasks, ctx, slots=len(tasks) or 1)
    if sel.selected or live_lane or any(v.eligible for v in open_workloads) or any(t.status == "RUNNING" for t in open_tasks):
        return StatusVerdict(
            ACTIVE,
            f"{len(sel.selected)} executable task(s), {len(live_lane)} live lane job(s), "
            f"{sum(v.eligible for v in open_workloads)} eligible workload(s)",
        )
    if not open_tasks and not open_workloads:
        return StatusVerdict(COMPLETE, "every task is done and every workload is done or unavailable")
    prereqs: list[str] = []
    internal = False  # something is held by a cause the system itself can clear (dependency, resource, claim, precondition)
    for t in open_tasks:
        mine = [p for did in t.blocked_by if (p := ctx.decision_problem(did))]
        if t.external_blocker:
            mine.append(t.external_blocker)
        if t.status == "WAITING_OPERATOR":
            mine.append("waiting for the operator")
        prereqs.extend(f"{t.id}: {p}" for p in mine)
        internal = internal or not mine
    for v in open_workloads:
        if v.blocked_by_decisions:
            prereqs.extend(f"workload {v.id}: {r}" for r in v.reasons if "decision" in r)
        else:
            internal = True
    if prereqs and not internal:
        return StatusVerdict(BLOCKED_EXTERNAL, "every remaining item waits on an external prerequisite", sorted(set(prereqs)))
    return StatusVerdict(
        WAITING, f"{len(open_tasks)} task(s) and {len(open_workloads)} workload(s) remain, none executable now", sorted(set(prereqs))
    )


# ---------------------------------------------------------------------------------------------------------------- dispatch state


@dataclass
class DispatchState:
    consumed: list[str] = field(default_factory=list)
    done: list[str] = field(default_factory=list)  # task and workload ids finished by a consumed event
    released: list[str] = field(default_factory=list)
    claims: dict[str, float] = field(default_factory=dict)
    failures: dict[str, int] = field(default_factory=dict)
    flagged: dict[str, dict[str, Any]] = field(default_factory=dict)

    @staticmethod
    def from_json(raw: object) -> "DispatchState":
        if not isinstance(raw, dict):
            raise ValueError("dispatch state is not an object")
        return DispatchState(
            consumed=[x for x in raw.get("consumed", []) if isinstance(x, str)],
            done=[x for x in raw.get("done", []) if isinstance(x, str)],
            released=[x for x in raw.get("released", []) if isinstance(x, str)],
            claims={k: float(v) for k, v in raw.get("claims", {}).items()},
            failures={k: int(v) for k, v in raw.get("failures", {}).items()},
            flagged=dict(raw.get("flagged", {})),
        )


def state_path(campaign: Path) -> Path:
    return campaign / ".claude" / "dispatch" / "state.json"


def read_state(path: Path) -> DispatchState:
    """Lock-free read. A missing file is empty state; a corrupt one RAISES (never silently resets the consumed ledger)."""
    try:
        return DispatchState.from_json(json.loads(path.read_text(encoding="utf-8")))
    except FileNotFoundError:
        return DispatchState()


def atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


@contextlib.contextmanager
def locked_state(path: Path) -> Iterator[DispatchState]:
    """Read-modify-write under an exclusive flock; ONE atomic write holds the ledger and every effect, so a crash leaves either none or
    all of a batch."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with (path.parent / "state.lock").open("a") as lk:
        fcntl.flock(lk, fcntl.LOCK_EX)
        try:
            st = read_state(path)
            yield st
            atomic_write(path, json.dumps(asdict(st), indent=1, sort_keys=True) + "\n")
        finally:
            fcntl.flock(lk, fcntl.LOCK_UN)


# ---------------------------------------------------------------------------------------------------------------- completion events


@dataclass(frozen=True)
class Event:
    id: str
    subject: str
    ok: bool
    source: str
    at: float | None = None  # when the worker finished (marker `finished_at`); None = unknown, treated as the current attempt


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def collect_events(campaign: Path, lane_jobs: Mapping[str, Any]) -> list[Event]:
    """Durable completion facts: finished lane jobs and worker markers (pending and already processed ones; a marker moved by
    `campaign_resume.py consume` is still an unconsumed EVENT here until this ledger has seen it)."""
    events: list[Event] = []
    for name, j in sorted(lane_jobs.items()):
        if j.get("done"):
            events.append(Event(f"lane-done:{name}", name, True, "lane"))
        elif j.get("status") == "failed":
            events.append(Event(f"lane-failed:{name}:{j.get('last_end')}", name, False, "lane"))
    comp = campaign / ".claude" / "completions"
    for folder in (comp, comp / "processed"):
        for p in sorted(folder.glob("*.json")) if folder.is_dir() else []:
            rec = _read_json(p)
            if not isinstance(rec, dict):
                continue
            subject = rec.get("workload") or rec.get("task") or rec.get("id") or p.stem
            fin = rec.get("finished_at")
            at = float(fin) if isinstance(fin, (int, float)) and not isinstance(fin, bool) else None
            events.append(Event(f"marker:{p.stem}:{fin}", str(subject), rec.get("rc") == 0, "marker", at))
    seen: set[str] = set()
    return [e for e in events if not (e.id in seen or seen.add(e.id))]


@dataclass
class ConsumeResult:
    new_events: list[str] = field(default_factory=list)
    done: list[str] = field(default_factory=list)
    released: list[str] = field(default_factory=list)
    failed: list[str] = field(default_factory=list)
    ignored: list[str] = field(default_factory=list)


def consume(campaign: Path, registry: Mapping[str, Any], tasks: Sequence[Task], lane_jobs: Mapping[str, Any]) -> ConsumeResult:
    """Apply every not-yet-seen completion event ONCE. Successful: the subject is done, a workload's `on_done` successors are
    released, a task claim is freed. Failed: the claim is freed (the task can be retried, then quarantined) and nothing is released.
    A second call finds every event in the ledger and changes nothing."""
    wl = {w["id"]: w for w in registry["workloads"]}
    known = set(wl) | {t.id for t in tasks}
    result = ConsumeResult()
    events = collect_events(campaign, lane_jobs)
    with locked_state(state_path(campaign)) as st:
        for ev in events:
            if ev.id in st.consumed:
                continue
            st.consumed.append(ev.id)
            result.new_events.append(ev.id)
            if ev.subject not in known:
                result.ignored.append(ev.id)
                continue
            claimed_at = st.claims.get(ev.subject)
            # A marker that finished BEFORE the current claim was taken belongs to an earlier attempt: it must not free the newer attempt's
            # live claim (double dispatch).
            late = claimed_at is not None and ev.at is not None and ev.at < claimed_at
            if not late:
                st.claims.pop(ev.subject, None)
            # recover_claims already counted each LOST_MARKER loss: that attempt's own late failure marker is not another failure. Every
            # recovered claim keeps a window (claimed_at .. next_claim_at, the re-offer) in the task's flag; a failed marker is discounted
            # against the window it finished in, and a window discounts ONE marker. A marker with no usable `at` takes the most recent open
            # window (err toward under-counting: it is bounded by the number of lost workers, a premature quarantine is not recoverable
            # without a human). A genuine failure of a rerun outside claim() that finishes inside an open window is discounted too.
            window = None if ev.ok else open_loss_window(st.flagged.get(f"claim:{ev.subject}", {}), ev.at)
            already_counted = window is not None
            if window is not None:
                window["used"] = True
            if not ev.ok:
                if not already_counted:
                    st.failures[ev.subject] = st.failures.get(ev.subject, 0) + 1
                result.failed.append(ev.subject)
                continue
            if ev.subject not in st.done:
                st.done.append(ev.subject)
                result.done.append(ev.subject)
            for succ in wl.get(ev.subject, {}).get("on_done", []):
                if succ not in st.released:
                    st.released.append(succ)
                    result.released.append(succ)
        st.consumed = st.consumed[-2000:]
    return result


def open_loss_window(flag: Mapping[str, Any], at: float | None) -> dict[str, Any] | None:
    """The unused LOST_MARKER window of a task's flag that a failure marker finishing at `at` belongs to (None `at`: the most recent)."""
    windows = [w for w in flag.get("windows", []) if w.get("verdict") == "LOST_MARKER" and not w.get("used")]
    if at is None:
        return windows[-1] if windows else None
    for w in windows:
        if float(w.get("claimed_at", 0.0)) <= at < float(w.get("next_claim_at") or float("inf")):
            return w
    return None


def claim(campaign: Path, ids: Sequence[str], now: float) -> list[str]:
    """Take the claims under the state lock and return only the ids newly acquired. A live claim (younger than CLAIM_TTL_S) is never
    overwritten, so of two claimers that selected the same task before either wrote, exactly one owns it (D4)."""
    acquired: list[str] = []
    with locked_state(state_path(campaign)) as st:
        for i in ids:
            held = st.claims.get(i)
            if held is None or now - held >= CLAIM_TTL_S:
                st.claims[i] = now
                acquired.append(i)
                flag = st.flagged.get(f"claim:{i}")
                if flag is not None:  # the last recovered attempt ends here: later markers belong to the new attempt
                    flag.setdefault("next_claim_at", now)
                    if flag.get("windows") and flag["windows"][-1].get("next_claim_at") is None:
                        flag["windows"][-1]["next_claim_at"] = now
    return acquired


def recover_claims(
    campaign: Path,
    now: float,
    statuses: Mapping[str, str] | None = None,
    started: Mapping[str, float] | None = None,
    apply: bool = True,
) -> list[dict[str, Any]]:
    """Release claims that can no longer be honoured and record why, in `flagged` under `claim:<id>` (one entry per freed claim).

    * LOST_MARKER: the claim's registered job (`campaign_resume` job id == task id) has no live producer and no marker, so the worker died
      or its marker was lost. The claim is freed now instead of after CLAIM_TTL_S and one failure is counted (the existing quarantine after
      MAX_TASK_FAILURES then bounds repeated loss). The judgement is made INSIDE the state lock from the current marker and job files, so a
      marker that arrived meanwhile is never mistaken for a loss. If the worker's marker still turns up later, `consume` does not count a
      second failure for it.
    * CLAIM_EXPIRED: older than CLAIM_TTL_S with no completion event. Selection already treats it as free; this records the fact and
      frees the entry, and counts no failure (an unreported long task must not be quarantined by the clock alone). A worker that never
      registers a job is bounded ONLY by this: it is re-offered every CLAIM_TTL_S (6 h) without a failure count.

    The registered pid must be the worker itself: a wrapper pid that exits early makes the claim look lost and frees it while the worker
    still runs. A job record that is older than the claim, or has no numeric `started`, does not belong to this claim and never counts, so
    a re-offered task is not condemned by the corpse of its previous attempt. A younger claim whose job is alive or unknown is never
    touched. Judging a pid is meaningful on one machine only: callers must have a host_guard acknowledgement (tick and the CLI do).
    Each recovery appends a window (claimed_at .. re-offer, last 8) to the flag; `consume` discounts a late failed marker against one
    open LOST_MARKER window.
    `apply=False` only reports what would be freed. Idempotent: a freed claim is not recorded again. `statuses`/`started` inject the
    job facts for tests."""
    out: list[dict[str, Any]] = []
    ctx = locked_state(state_path(campaign)) if apply else contextlib.nullcontext(read_state(state_path(campaign)))
    with ctx as st:
        for tid, at in sorted(st.claims.items()):
            if statuses is not None:
                status = statuses.get(tid, "")
                begun = None if started is None else started.get(tid)
                of_this_claim = started is None or (begun is not None and begun >= at)
            else:
                status = campaign_resume.job_status(campaign, tid, now) if campaign_resume.read_job(campaign, tid) else ""
                raw = (campaign_resume.read_job(campaign, tid) or {}).get("started")
                of_this_claim = isinstance(raw, (int, float)) and not isinstance(raw, bool) and float(raw) >= at
            if status == "ORPHANED_PRODUCER" and of_this_claim:
                verdict = "LOST_MARKER"
                st.failures[tid] = st.failures.get(tid, 0) + 1
            elif now - at >= CLAIM_TTL_S:
                verdict = "CLAIM_EXPIRED"
            else:
                continue
            del st.claims[tid]
            windows = [
                *st.flagged.get(f"claim:{tid}", {}).get("windows", [])[-7:],
                {"claimed_at": at, "next_claim_at": None, "verdict": verdict},
            ]
            st.flagged[f"claim:{tid}"] = {
                "first_seen": now, "verdict": verdict, "codes": [verdict.lower()], "claimed_at": at, "windows": windows,
            }  # fmt: skip
            out.append({"task": tid, "verdict": verdict, "claimed_at": at, "applied": apply})
    return out


# ---------------------------------------------------------------------------------------------------------------- watchdog


@dataclass
class Finding:
    code: str
    detail: str


@dataclass
class WatcherReport:
    id: str
    verdict: str  # OK | OBSOLETE | UNVERIFIABLE
    findings: list[Finding] = field(default_factory=list)


def _words(command: object) -> list[str]:
    parts = [str(c) for c in command] if isinstance(command, list) else [command] if isinstance(command, str) else []
    return [w for part in parts for w in shlex.split(part)]


def pgrep_findings(command: object) -> list[Finding]:
    """`pgrep -f PATTERN` matches the full command line of EVERY process, including the shell that runs the watcher: when the watcher's
    own command line contains PATTERN it matches itself and the awaited process 'exists' forever."""
    try:
        words = _words(command)
    except ValueError:
        words = str(command).split()
    text = " ".join(str(c) for c in command) if isinstance(command, list) else str(command)
    out: list[Finding] = []
    for i, w in enumerate(words):
        if w != "pgrep" and not w.endswith("/pgrep"):
            continue
        flags = [a for a in words[i + 1 :] if a.startswith("-") and not a.startswith("--")]
        if not any("f" in f[1:] for f in flags):
            continue
        rest = [a for a in words[i + 1 :] if not a.startswith("-")]
        out.append(Finding("pgrep_f", "`pgrep -f` reads other processes' command lines (and secrets in them); use pid plus start time"))
        if rest:
            pattern = rest[0].strip("'\"")
            try:
                hit = re.search(pattern, text) is not None
            except re.error:
                hit = pattern in text
            if hit:
                out.append(
                    Finding(
                        "pgrep_f_self_match",
                        f"pattern {pattern!r} occurs in the watcher's own command line: it matches itself, so the wait never ends",
                    )
                )
    return out


def _epoch(v: object) -> float | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        with contextlib.suppress(ValueError):
            from datetime import datetime

            return datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp()
    return None


def check_watcher(
    spec: Mapping[str, Any], now: float, identity: Callable[[int], str | None], satisfied: Callable[[str, str], bool | None]
) -> WatcherReport:
    """Judge one registered watcher. `satisfied(kind, id)` says whether the awaited thing already happened (True), can still happen
    (False) or is unknown (None). Reports only; nothing is signalled or killed."""
    wid = str(spec.get("id", "?"))
    findings: list[Finding] = []
    started = _epoch(spec.get("started_at"))
    expires = _epoch(spec.get("expires_at"))
    max_wait = spec.get("max_wait_s")
    if expires is None and isinstance(max_wait, (int, float)) and not isinstance(max_wait, bool) and max_wait > 0 and started is not None:
        expires = started + float(max_wait)
    if expires is None:
        findings.append(Finding("no_expiry", "no expires_at (or max_wait_s with started_at): the wait is unbounded"))
    elif now >= expires:
        findings.append(Finding("expired", f"expired {int(now - expires)} s ago"))
    findings.extend(pgrep_findings(spec.get("command")))
    unverifiable = False
    pid = spec.get("pid")
    if isinstance(pid, int) and not isinstance(pid, bool):
        recorded = spec.get("start")
        current = identity(pid)
        if current is None:
            findings.append(Finding("target_dead", f"pid {pid} no longer exists: nobody is waiting, or the awaited process is gone"))
        elif not recorded or recorded == lane.UNKNOWN_START or current == lane.UNKNOWN_START:
            unverifiable = True
            findings.append(
                Finding("unverifiable_identity", f"pid {pid} exists but no start time was recorded: cannot tell it from a reused pid")
            )
        elif current != recorded:
            findings.append(Finding("pid_reused", f"pid {pid} now belongs to another process (start {current!r}, recorded {recorded!r})"))
    else:
        findings.append(Finding("no_pid", "no pid recorded: the watcher cannot be verified"))
        unverifiable = True
    waits = spec.get("waits_on")
    if isinstance(waits, dict):
        kind, target = str(waits.get("kind", "")), str(waits.get("id", ""))
        if kind == "never" or str(spec.get("condition", "")).strip().lower() in {"never", "false", "0"}:
            findings.append(Finding("unsatisfiable_condition", "the wait condition can never become true"))
        else:
            state = satisfied(kind, target)
            if state is True:
                findings.append(Finding("already_satisfied", f"{kind} {target!r} already happened; the watcher is waiting for the past"))
            elif state is None:
                findings.append(Finding("unknown_target", f"{kind} {target!r} is not known to the registry, state or markers"))
    codes = {f.code for f in findings}
    hard = codes - {"pgrep_f", "unverifiable_identity", "no_pid"}
    verdict = "OBSOLETE" if hard else "UNVERIFIABLE" if unverifiable else "OK"
    return WatcherReport(wid, verdict, findings)


def collect_watchers(campaign: Path) -> list[dict[str, Any]]:
    """Registered watchers: `.claude/dispatch/watchers.json` (a list of specs), the state file's `admission_watcher`, and the admission
    watchers' own records under `.claude/admission/*/watcher.json`."""
    specs: list[dict[str, Any]] = []
    listed = _read_json(campaign / ".claude" / "dispatch" / "watchers.json")
    specs.extend(s for s in (listed if isinstance(listed, list) else []) if isinstance(s, dict))
    state = _read_json(campaign / "CAMPAIGN_STATE.json")
    aw = state.get("admission_watcher") if isinstance(state, dict) else None
    if isinstance(aw, dict):
        specs.append({
            "id": f"admission_watcher:{aw.get('job', aw.get('cond', '?'))}", "pid": aw.get("pid"), "start": aw.get("start"),
            "started_at": aw.get("started"), "command": aw.get("script", ""), "expires_at": aw.get("expires_at"),
            "max_wait_s": aw.get("max_wait_s"),
        })  # fmt: skip
    adm = campaign / ".claude" / "admission"
    for p in sorted(adm.glob("*/watcher.json")) if adm.is_dir() else []:
        rec = _read_json(p)
        if isinstance(rec, dict):
            specs.append({"id": f"admission:{p.parent.name}", **rec})
    return specs


def make_satisfied(campaign: Path, registry: Mapping[str, Any], ctx: Context, tasks: Sequence[Task]) -> Callable[[str, str], bool | None]:
    wl = {w["id"] for w in registry["workloads"]}
    tids = {t.id for t in tasks}
    comp = campaign / ".claude" / "completions"

    def satisfied(kind: str, target: str) -> bool | None:
        if kind == "marker":
            return True if (comp / "processed" / f"{target}.json").exists() else False if (comp / f"{target}.json").exists() else None
        if kind == "workload":
            return target in ctx.done if target in wl else None
        if kind == "task":
            return target in ctx.done or any(t.id == target and t.status == "DONE" for t in tasks) if target in tids else None
        if kind == "decision":
            d = ctx.decisions.get(target)
            return d.resolved if d else False
        return None

    return satisfied


# ---------------------------------------------------------------------------------------------------------------- orchestration


@dataclass
class Paths:
    campaign: Path
    registry: Path = DEFAULT_REGISTRY
    lane_home: Path = field(default_factory=lane.lane_home)
    decisions: Path | None = None
    queue: Path | None = None
    version_sync: Path | None = None

    def decisions_file(self) -> Path:
        return self.decisions or self.campaign / "DISPATCH-DECISIONS.json"

    def queue_file(self) -> Path:
        return self.queue or self.campaign / "DISPATCH-QUEUE.json"

    def version_file(self) -> Path:
        return self.version_sync or self.campaign / "DISPATCH-VERSIONS.json"


@dataclass
class Loaded:
    registry: dict[str, Any]
    tasks: list[Task]
    ctx: Context
    lane_jobs: dict[str, Any]
    campaign_state: dict[str, Any]


def _newer(a: Path, b: Path) -> bool:
    """True when `a` was written after `b` (an absent file is older than anything)."""

    def mtime(p: Path) -> float:
        try:
            return p.stat().st_mtime
        except OSError:
            return 0.0

    return mtime(a) >= mtime(b)


def load_all(paths: Paths, env: Env, now: float, store: LaneStore | None = None) -> Loaded:
    registry = load_registry(paths.registry)
    raw_state = _read_json(paths.campaign / "CAMPAIGN_STATE.json")
    cstate: dict[str, Any] = raw_state if isinstance(raw_state, dict) else {}
    queue = _read_json(paths.queue_file())
    queue_tasks = queue.get("tasks") if isinstance(queue, dict) else queue  # the live file is a bare list of tasks
    tasks = merge_tasks(cstate.get("tasks"), queue_tasks, _newer(paths.queue_file(), paths.campaign / "CAMPAIGN_STATE.json"))
    raw_versions = cstate.get("versions")
    versions: dict[str, str] = {str(k): str(v) for k, v in raw_versions.items()} if isinstance(raw_versions, dict) else {}
    ds = read_state(state_path(paths.campaign))
    try:
        lane_jobs = dict((store or FileLane(paths.lane_home)).snapshot()["jobs"])
    except (OSError, ValueError):
        lane_jobs = {}
    # A workload whose lane job finished is done even before `consume` has seen the event: otherwise a finished job stays "eligible"
    # and `derive_campaign_status` reports `active` forever while nothing can run.
    done = set(ds.done) | {t.id for t in tasks if t.status == "DONE"} | {n for n, j in lane_jobs.items() if j.get("done")}
    ctx = Context(
        env=env,
        decisions=read_decisions(paths.decisions_file()),
        version_sync=read_version_sync(paths.version_file()),
        current_version=current_version(versions),
        versions=list(versions),
        done=frozenset(done),
        released=frozenset(ds.released),
        claims=dict(ds.claims),
        failures=dict(ds.failures),
        now=now,
    )
    return Loaded(registry, tasks, ctx, lane_jobs, cstate)


def build_plan(paths: Paths, env: Env, now: float, slots: int = 3, store: LaneStore | None = None) -> dict[str, Any]:
    """The advisory next-step plan (read-only): what to register, which tasks to start, the derived campaign status. Written next to the
    resume prompt by `campaign_resume.run`; the resumed session verifies it against the state file before acting."""
    ld = load_all(paths, env, now, store)
    verdicts = discover(ld.registry, ld.ctx)
    sel = select_tasks(ld.tasks, ld.ctx, slots)
    status = derive_campaign_status(ld.tasks, verdicts, ld.registry, ld.lane_jobs, ld.ctx)
    return {
        "generated_at": now,
        "campaign_status": asdict(status),
        "register_into_lane": [v.id for v in verdicts if v.eligible and v.id not in ld.lane_jobs],
        "next_tasks": sel.selected,
        "skipped_tasks": sel.skipped,
        "excluded_workloads": {v.id: v.reasons for v in verdicts if not v.eligible and v.id not in ld.lane_jobs},
        "free_slots": slots - len(sel.selected),
        "note": "advisory: verify against CAMPAIGN_STATE.json; `dispatch.py sync --apply` registers, nothing here starts a process",
    }


def write_plan(
    campaign: Path, now: float, *, env: Env | None = None, paths: Paths | None = None, slots: int = 3, store: LaneStore | None = None
) -> Path:
    """Consume the completion events seen so far (idempotent), then write the plan: the marker that triggered a launch has not been
    through `consume` yet, and its successors must be in the plan the resumed session receives."""
    p, e = paths or Paths(campaign=campaign), env or default_env()
    ld = load_all(p, e, now, store)
    consume(campaign, ld.registry, ld.tasks, ld.lane_jobs)
    plan_path = campaign / ".claude" / "dispatch" / "plan.json"
    plan = build_plan(p, e, now, slots, store)
    atomic_write(plan_path, json.dumps(plan, indent=1, sort_keys=True) + "\n")
    return plan_path


def run_watchdog(paths: Paths, env: Env, now: float, identity: Callable[[int], str | None], mark: bool) -> list[WatcherReport]:
    ld = load_all(paths, env, now)
    satisfied = make_satisfied(paths.campaign, ld.registry, ld.ctx, ld.tasks)
    reports = [check_watcher(s, now, identity, satisfied) for s in collect_watchers(paths.campaign)]
    if mark and reports:
        with locked_state(state_path(paths.campaign)) as st:
            for r in reports:
                if r.verdict == "OK":
                    st.flagged.pop(r.id, None)
                else:
                    first = st.flagged.get(r.id, {}).get("first_seen", now)
                    st.flagged[r.id] = {"first_seen": first, "verdict": r.verdict, "codes": [f.code for f in r.findings]}
    return reports


# ---------------------------------------------------------------------------------------------------------------- CLI


def _dump(obj: Any) -> None:
    print(json.dumps(obj, indent=1, sort_keys=True, default=str))


def main(argv: Sequence[str] | None = None, *, env: Env | None = None, now: float | None = None, store: LaneStore | None = None,
         identity: Callable[[int], str | None] = lane.process_start, host_guard_enabled: bool = False,
         host_check: host_guard.HostCheck | None = None) -> int:  # fmt: skip
    p = argparse.ArgumentParser(prog="dispatch.py", description="Automatic work dispatch for the campaign (CIB-57).")
    p.add_argument("--campaign", default=os.environ.get("CODEBAX_CAMPAIGN_DIR", str(DEFAULT_CAMPAIGN)))
    p.add_argument("--registry", default=str(DEFAULT_REGISTRY))
    p.add_argument("--lane-home", help="lane state directory (default: lane.py's)")
    p.add_argument("--repo", help="checkout that workload cwd {REPO} resolves to (default: the one this file is in)")
    p.add_argument("--decisions")
    p.add_argument("--queue")
    p.add_argument("--version-sync")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("discover")
    s = sub.add_parser("sync")
    s.add_argument("--apply", action="store_true", help="write to the lane registry (default: dry run)")
    n = sub.add_parser("next-tasks")
    n.add_argument("--slots", type=int, required=True)
    n.add_argument("--claim", action="store_true", help="record the selected tasks as in flight")
    sub.add_parser("consume").add_argument("--slots", type=int, default=3)
    w = sub.add_parser("watchdog")
    w.add_argument("--mark", action="store_true", help="record findings in the dispatch state (never signals anything)")
    rc = sub.add_parser(
        "recover-claims", help="free expired claims and claims whose worker died without a marker; report-only unless --apply"
    )
    rc.add_argument("--apply", action="store_true", help="write: free the claims, count the failures, record them (host-checked)")
    sub.add_parser("status")
    sub.add_parser("validate")
    args = p.parse_args(argv)
    t = time.time() if now is None else now
    e = env or default_env(Path(args.repo) if args.repo else None)
    paths = Paths(
        campaign=Path(args.campaign).expanduser(),
        registry=Path(args.registry),
        lane_home=lane.lane_home(args.lane_home),
        decisions=Path(args.decisions) if args.decisions else None,
        queue=Path(args.queue) if args.queue else None,
        version_sync=Path(args.version_sync) if args.version_sync else None,
    )
    check = host_check or (host_guard.HostGuard(paths.lane_home) if host_guard_enabled else None)
    if check is not None and ((args.cmd == "sync" and args.apply) or (args.cmd == "watchdog" and args.mark)):
        # Registering lane jobs and judging local pids are host-local acts: refuse them on a machine that is not acknowledged.
        verdict = check("launcher_registry" if args.cmd == "sync" else "process", None)
        if not verdict.ok:
            _dump(host_guard.refusal(verdict))
            return EXIT_NOT_ACKNOWLEDGED
    try:
        if args.cmd == "validate":
            v = validate_registry(json.loads(paths.registry.read_text(encoding="utf-8")))
            _dump(asdict(v))
            return 2 if v.errors else 0
        ld = load_all(paths, e, t, store)
        if args.cmd == "discover":
            _dump([asdict(v) for v in discover(ld.registry, ld.ctx)])
        elif args.cmd == "sync":
            _dump(asdict(sync(ld.registry, ld.ctx, store or FileLane(paths.lane_home), args.apply)))
        elif args.cmd == "next-tasks":
            if args.slots < 0:
                print("next-tasks: --slots must be >= 0", file=sys.stderr)
                return 2
            sel = select_tasks(ld.tasks, ld.ctx, args.slots)
            if args.claim and sel.selected:
                won = set(claim(paths.campaign, sel.selected, t))
                sel.selected = [i for i in sel.selected if i in won]
                sel.heavy = [i for i in sel.heavy if i in won]
            _dump(asdict(sel))
        elif args.cmd == "consume":
            res = consume(paths.campaign, ld.registry, ld.tasks, ld.lane_jobs)
            _dump({"consumed": asdict(res), "plan": build_plan(paths, e, t, args.slots, store)})
        elif args.cmd == "recover-claims":
            if args.apply and check is not None and not (verdict := check("process", None)).ok:
                _dump(host_guard.refusal(verdict))  # judging local pids on a machine that is not acknowledged would free live claims
                return EXIT_NOT_ACKNOWLEDGED
            rows = recover_claims(paths.campaign, t, apply=args.apply)
            if check is not None and not args.apply and not (verdict := check("process", None)).ok:
                print(f"recover-claims: host not acknowledged ({verdict.reason}): these verdicts are unreliable", file=sys.stderr)
                rows = [{**r, "host_unacknowledged": verdict.reason} for r in rows]
            _dump(rows)
        elif args.cmd == "watchdog":
            reports = run_watchdog(paths, e, t, identity, args.mark)
            _dump([asdict(r) for r in reports])
        else:
            verdicts = discover(ld.registry, ld.ctx)
            status = derive_campaign_status(ld.tasks, verdicts, ld.registry, ld.lane_jobs, ld.ctx)
            _dump({
                "campaign_status": asdict(status), "recorded_campaign_status": ld.campaign_state.get("campaign_status"),
                "eligible": [v.id for v in verdicts if v.eligible], "excluded": {v.id: v.reasons for v in verdicts if not v.eligible},
                "lane": {k: {"status": j.get("status"), "done": j.get("done"), "slices": j.get("slices")} for k, j in ld.lane_jobs.items()},
                "tasks": {"open": sum(x.status != "DONE" for x in ld.tasks), "total": len(ld.tasks)},
                "dispatch_state": asdict(read_state(state_path(paths.campaign))),
            })  # fmt: skip
    except (OSError, ValueError) as ex:
        print(f"dispatch: {type(ex).__name__}: {ex}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main(host_guard_enabled=True))
