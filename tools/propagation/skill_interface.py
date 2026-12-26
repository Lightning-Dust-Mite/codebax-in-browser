"""The reusable `propagate(config, request) -> Result` skill interface of the version-propagation agent (CIB-158; offline).
See DESIGN-NOTE section 5.

What this is: the typed entry point the per-version release skill calls. It maps one request onto the read-only core that already exists
(`propagation.detect`, `propagation.shadow_plan`, `Journal.replay`) and returns one Result: a status (DONE, WAITING, BLOCKED, NOOP, HOLD),
evidence ids, an optional next wake and the exact prerequisite of every blocker. It reads git only through the caller's `ReadOnlyGit`
and the
caller's `Journal`; it writes nothing, calls no API
and never merges, pushes, labels, tags, releases or publishes.

Implemented request kinds: `detect`, `plan` and `resume`, in mode `shadow` only. The kinds `generate`, `repair`, `route_review`, `handoff`,
`verify` and `record` are part of the interface but have no implementation behind this entry point: each returns BLOCKED with its exact
prerequisite, never DONE and never a silent pass. Any mode other than `shadow` is BLOCKED (the owner enables propose and operate).

Fail-closed rules (each tested): a malformed config or request, an unknown kind or mode, a target outside the DAG's downstream set of the
source (`main`, a release branch, a tag, an unknown name), an unreadable DAG, a git read failure and an invalid journal are BLOCKED with a
reason naming the failing part (the exception type, never its text); nothing raises. `detect` and `plan` report WAITING while any downstream
branch lacks the source tip and NOOP only when every selected target already contains it; a held target reports HOLD and is never planned.

Standard library plus `propagation` only: nothing here can reach a network or start a process of its own.
"""

from __future__ import annotations

import os
import re
import sys
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import propagation as p  # noqa: E402

DONE, WAITING, BLOCKED, NOOP, HOLD = "DONE", "WAITING", "BLOCKED", "NOOP", "HOLD"
STATUSES = (DONE, WAITING, BLOCKED, NOOP, HOLD)
KINDS = ("detect", "plan", "generate", "repair", "route_review", "handoff", "verify", "record", "resume")
IMPLEMENTED = ("detect", "plan", "resume")
MODES = ("shadow", "propose", "operate")

# What a not-built kind needs before it can run. Plain statements of the missing piece, not a promise of a date.
NOT_BUILT = {
    "generate": (
        "the generate stage is not wired to this entry point; it needs the owner's decision to write sync branches (DESIGN-NOTE section 17)"
    ),
    "repair": (
        "the repair stage is not wired to this entry point; it needs the model boundary enabled by the owner and a CI-red sync to repair"
    ),
    "route_review": (
        "the review-routing stage is not built; it needs the owner's decision on the separate author identity and reviewer routing"
    ),
    "handoff": (
        "recording a hand-off is not built; `exact_head_gate.decide` is the pure decision and the exclusive hand-off "
        "record needs the owner's merge-handoff rule"
    ),
    "verify": (
        "post-merge verification is not wired to this entry point; it needs the independent merger's receipt "
        "and `owner-merge-gate.py verify` read by the caller"
    ),
    "record": (
        "the ledger record stage is not wired to this entry point; it needs an observed merge receipt and the owner's ledger-write decision"
    ),
}
MODE_PREREQ = "only mode `shadow` is enabled; propose and operate need the owner's decision (DESIGN-NOTE sections 13 and 17)"


@dataclass(frozen=True)
class Config:
    dag_text: str
    source_branch: str
    mode: str = "shadow"


@dataclass(frozen=True)
class Request:
    kind: str
    targets: tuple[str, ...] = ()
    labels: Mapping[str, tuple[str, ...]] = field(default_factory=dict)
    implicit_holds: tuple[str, ...] = ()
    source_sha: str = ""  # resume: the exact source tip of the wave (40 lowercase hex)
    plan_keys: tuple[str, ...] = ()  # resume: the exact plan keys of the wave


@dataclass(frozen=True)
class Blocker:
    id: str
    exact_prereq: str


@dataclass(frozen=True)
class Result:
    status: str
    evidence: tuple[str, ...] = ()
    blockers: tuple[Blocker, ...] = ()
    next_wake: Mapping[str, object] | None = None
    history: tuple[str, ...] = ()  # auditable past states (`KEY:SUPERSEDED`); never completion evidence


_GIT_ERRORS = (OSError, RuntimeError, ValueError, p.subprocess.SubprocessError)


def _blocked(blocker_id: str, prereq: str) -> Result:
    return Result(BLOCKED, (), (Blocker(blocker_id, prereq),))


def _texts(x: object) -> tuple[str, ...] | None:
    if type(x) is not tuple or not all(type(i) is str and i for i in x):
        return None
    return x


def _valid(config: object, request: object) -> Result | None:
    """A BLOCKED Result when the config or request is malformed, else None."""
    if type(config) is not Config or type(request) is not Request:
        return _blocked("malformed-input", "pass a Config and a Request built by this module")
    if type(config.dag_text) is not str or type(config.source_branch) is not str or type(config.mode) is not str:
        return _blocked("malformed-config", "dag_text, source_branch and mode must be strings")
    if type(request.kind) is not str or _texts(request.targets) is None or _texts(request.implicit_holds) is None:
        return _blocked("malformed-request", "kind must be a string; targets and implicit_holds must be tuples of non-empty strings")
    if type(request.source_sha) is not str or (request.source_sha and not p.SHA40.fullmatch(request.source_sha)):
        return _blocked("malformed-request", "source_sha must be empty or 40 lowercase hex characters")
    if type(request.plan_keys) is not tuple or not all(type(k) is str for k in request.plan_keys):
        return _blocked("malformed-request", "plan_keys must be a tuple of plan key strings")
    if config.mode not in MODES:
        return _blocked("unknown-mode", f"mode must be one of {', '.join(MODES)}")
    if request.kind not in KINDS:
        return _blocked("unknown-kind", f"kind must be one of {', '.join(KINDS)}")
    return None


def _labels_snapshot(request: Request) -> dict[str, tuple[str, ...]] | None:
    """The request's labels copied ONCE into a plain dict of exact str keys to tuples of str; None when they are not that shape.
    Only this copy is used afterwards, so a Mapping that answers differently on a later read cannot change the decision."""
    raw = request.labels
    if not isinstance(raw, Mapping):
        return None
    out: dict[str, tuple[str, ...]] = {}
    for k, v in list(raw.items()):
        if type(k) is not str or type(v) is not tuple or not all(type(i) is str for i in v):
            return None
        out[k] = v
    return out


def _selected(items: Iterable[Mapping[str, Any]], targets: tuple[str, ...]) -> list[Mapping[str, Any]]:
    return [i for i in items if not targets or i["target"] in targets]


def propagate(config: Config, request: Request, git: p.ReadOnlyGit | None = None, journal: p.Journal | None = None) -> Result:
    """One request in, one Result out; read-only, never raises. See the module docstring for the rules."""
    try:
        return _propagate(config, request, git, journal)
    except Exception as e:  # noqa: BLE001 - any unexpected failure is a block naming the exception type only, never a crash
        return _blocked("unexpected-failure", f"the request could not be evaluated ({type(e).__name__})")


def _propagate(config: Config, request: Request, git: object, journal: object) -> Result:
    bad = _valid(config, request)
    if bad is not None:
        return bad
    labels = _labels_snapshot(request)
    if labels is None:
        return _blocked("malformed-request", "labels must map a branch name to a tuple of label strings")
    if git is not None and not isinstance(git, p.ReadOnlyGit):
        return _blocked("malformed-input", "git must be the read-only git adapter (propagation.ReadOnlyGit)")
    if journal is not None and not isinstance(journal, p.Journal):
        return _blocked("malformed-input", "journal must be a propagation.Journal")
    if config.mode != "shadow":
        return _blocked("mode-not-enabled", MODE_PREREQ)
    if request.kind in NOT_BUILT:
        return _blocked(f"{request.kind}-not-built", NOT_BUILT[request.kind])
    try:
        dag = p.parse_dag(config.dag_text)
        if config.source_branch in p.EXCLUDED_TARGETS or config.source_branch not in dag:
            return _blocked("source-not-plannable", f"{config.source_branch!r} is not a plannable source branch of the DAG")
        downstream = p.downstream_targets(dag, config.source_branch)
        outside = [t for t in request.targets if t not in downstream]
        if outside:
            return _blocked("target-not-downstream", f"{outside[0]!r} is not a downstream target of {config.source_branch}")
        if request.kind == "resume":
            return _resume(journal, config.source_branch, request.targets or tuple(downstream), request)
        if git is None:
            return _blocked("no-git", "pass the read-only git adapter for detect and plan")
        for target in request.targets or downstream:
            if git.tip(f"origin/{target}") is None:
                return _blocked(f"target-ref-missing:{target}", f"origin/{target} does not resolve; fetch it before detecting or planning")
        return _plan(config, request, labels, git, journal, detect_only=request.kind == "detect")
    except p.DagError as e:
        return _blocked("dag-unreadable", f"the DAG or source branch could not be read ({type(e).__name__})")
    except _GIT_ERRORS as e:
        return _blocked("read-failed", f"a read failed ({type(e).__name__})")


def _plan(
    config: Config,
    request: Request,
    labels: dict[str, tuple[str, ...]],
    git: p.ReadOnlyGit,
    journal: p.Journal | None,
    *,
    detect_only: bool,
) -> Result:
    if detect_only:
        items = [
            {"key": i.key, "target": i.target, "status": "PLAN", "holds": []}
            for i in p.detect(git, p.parse_dag(config.dag_text), config.source_branch)
        ]
    else:
        planned = p.shadow_plan(git, config.dag_text, config.source_branch, labels, request.implicit_holds, journal)
        items = list(planned["items"])
    chosen = _selected(items, request.targets)
    if not chosen:
        return Result(NOOP)
    held = [i for i in chosen if i["status"] == "HELD"]
    open_ = [i for i in chosen if i["status"] != "HELD"]
    blockers = tuple(Blocker(f"held:{i['target']}", "remove the hold label or implicit hold: " + ", ".join(i["holds"])) for i in held)
    if not open_:
        return Result(HOLD, tuple(str(i["key"]) for i in held), blockers)
    wake = {"trigger": "every selected downstream branch contains the source tip", "expiry": None}
    return Result(WAITING, tuple(str(i["key"]) for i in open_), blockers, wake)


KEY = re.compile(r"(?P<src>[^@]+)@(?P<sha>[0-9a-f]{40})->(?P<tgt>[^@]+)@[0-9a-f]{40}")


def _wave(source: str, selected: tuple[str, ...], request: Request) -> tuple[str, tuple[str, ...]] | Result:
    """The exact wave a resume is about: (source sha, exact plan keys or ()), or a BLOCKED Result when it is not named exactly."""
    sha = request.source_sha
    keys = request.plan_keys
    if len(set(keys)) != len(keys):
        return _blocked("plan-key-invalid", "plan_keys must not repeat a key")
    for key in keys:
        m = KEY.fullmatch(key)
        if m is None or m["src"] != source or m["tgt"] not in selected:
            return _blocked("plan-key-invalid", f"every plan key must be {source}@<sha>->(a selected target)@<tip>")
        if sha and m["sha"] != sha:
            return _blocked("plan-key-sha-mismatch", "every plan key must carry the named source_sha")
        sha = sha or m["sha"]
    if not sha:
        return _blocked("resume-wave-missing", "name the wave exactly: pass source_sha (40 hex) or the exact plan_keys")
    return sha, keys


def _resume(journal: p.Journal | None, source: str, selected: tuple[str, ...], request: Request) -> Result:
    if journal is None:
        return _blocked("no-journal", "pass the journal directory the previous run wrote")
    wave = _wave(source, selected, request)
    if isinstance(wave, Result):
        return wave
    sha, exact = wave
    try:
        replayed = journal.replay()
    except (ValueError, OSError) as e:
        return _blocked("journal-invalid", f"the journal cannot be replayed ({type(e).__name__})")
    latest = {}
    for key, rec in replayed.items():
        m = KEY.fullmatch(key)
        if m is None:
            return _blocked("journal-key-unrecognised", "a journal key is not a plan key (source@sha->target@tip); it cannot be scoped")
        # only this wave: the same source branch, the exact source sha and a selected target (or one of the exact plan keys)
        if (key in exact) if exact else (m["src"] == source and m["sha"] == sha and m["tgt"] in selected):
            latest[key] = rec
    wanted = list(exact) if exact else [t for t in selected]
    history = tuple(f"{k}:SUPERSEDED" for k, r in sorted(latest.items()) if r["state"] == "SUPERSEDED")
    parked = {k: r for k, r in latest.items() if r["state"] in ("HELD", "BLOCKED")}
    live = {k: r for k, r in latest.items() if r["state"] not in ("RECORDED", "SUPERSEDED")}
    evidence = tuple(f"{k}:{r['state']}" for k, r in sorted(live.items()))
    if any(r["state"] == "HELD" for r in parked.values()):
        return Result(
            HOLD,
            evidence,
            tuple(Blocker(f"held:{k}", "remove the hold, then resume to " + str(r["resume_to"])) for k, r in sorted(parked.items())),
            history=history,
        )
    if parked:
        return Result(
            BLOCKED,
            evidence,
            tuple(Blocker(f"blocked:{k}", "clear the blocker, then resume to " + str(r["resume_to"])) for k, r in sorted(parked.items())),
            history=history,
        )
    if live:
        return Result(WAITING, evidence, (), {"trigger": "the next state of each listed key", "expiry": None}, history)
    if exact:
        recorded = {k for k, r in latest.items() if r["state"] == "RECORDED"}
        missing = tuple(f"missing:{k}" for k in wanted if k not in recorded)
    else:
        recorded_targets = {m["tgt"] for k, r in latest.items() if r["state"] == "RECORDED" and (m := KEY.fullmatch(k))}
        missing = tuple(f"missing:{t}" for t in wanted if t not in recorded_targets)
    # Completion evidence is the RECORDED proof only: a superseded plan is history (auditable in `history`), never evidence of completion.
    done = tuple(f"{k}:RECORDED" for k, r in sorted(latest.items()) if r["state"] == "RECORDED")
    if missing:
        return Result(WAITING, done + missing, (), {"trigger": "a recorded key for every part of the named wave", "expiry": None}, history)
    return Result(DONE, done, (), None, history)
