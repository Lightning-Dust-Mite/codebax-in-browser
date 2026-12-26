"""Read-only shadow orchestration over every downstream target (CIB-158, DESIGN-NOTE sections 5, 8 and 12; offline, repo-local).

`aggregate` joins the planner (`propagation.shadow_plan`: DAG, detection, holds, plan keys) with the per-version release-entry stage
adapter (`release_stage.verify_stage`) for EVERY downstream target of one source branch, and returns one aggregate with a per-target
record. Everything is re-read per target on each call (the live tip of every target and of the source), so a target that moved, a held
target or a target whose evidence names an older head can never be carried by the others.

Aggregate `status` (the shadow decision about PROPAGATION; never an action):
- HOLD     any target carries a hold (a label or an implicit hold), whether or not it is behind;
- BLOCKED  a target ref is absent, the DAG yields no target, the source is not plannable, or a target's stage evidence is stale or failed
           (its candidate is not that target's live tip, a revalidation failed, ancestry does not hold);
- WAITING  some target is behind the source tip (a sync is still to be planned);
- NOOP     every target already contains the source tip, none is held, none is blocked.
Release-entry readiness is reported SEPARATELY as `release_entry` (DONE only when every target's stage is DONE, else WAITING or
BLOCKED): a NOOP propagation says nothing about release readiness, which also needs a released upstream, a ledger sync and revalidation
per target.

Repo-local only: it uses `ReadOnlyGit`, calls no model, writes nothing (`writes` is always empty), sets no label and performs no release,
tag, promotion or merge. Standard library only.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

import propagation as p
import release_stage as rs

HOLD, BLOCKED, WAITING, NOOP = "HOLD", "BLOCKED", "WAITING", "NOOP"
_PLAN_GIT_ERRORS = (
    OSError,
    RuntimeError,
    UnicodeError,
    p.subprocess.SubprocessError,
)  # the plan read: a DagError or other ValueError stays a validation block
_GIT_ERRORS = (
    OSError,
    RuntimeError,
    ValueError,
    p.subprocess.SubprocessError,
)  # an unreadable repository, a failed, timed-out or undecodable git command
PRIORITY = (HOLD, BLOCKED, WAITING, NOOP)  # the first that applies to any target wins


def aggregate(
    git: p.ReadOnlyGit,
    dag_text: str,
    source_branch: str,
    stage_requests: Mapping[str, Any],
    labels: Mapping[str, Iterable[str]] | None = None,
    implicit_holds: Iterable[str] = (),
    policies: Mapping[str, Any] | None = None,
) -> dict:
    """The shadow aggregate for `source_branch` and all its downstream targets. Never raises for a planning or evidence problem: it returns
    BLOCKED with the reason."""
    try:
        targets = p.downstream_targets(p.parse_dag(dag_text), source_branch)
        labels, implicit_holds, bad = _holds_input(labels, implicit_holds, targets)  # the ONLY copies used from here on
        if bad:
            return _result(BLOCKED, source_branch, None, [], [], [bad])
        plan = p.shadow_plan(git, dag_text, source_branch, labels=labels, implicit_holds=implicit_holds)
    except (
        _PLAN_GIT_ERRORS
    ) as e:  # first: undecodable git output is a UnicodeError, which is also a ValueError (the validation handler below)
        return _result(
            BLOCKED, source_branch, None, [], [], [f"the plan could not be made: a git read failed ({type(e).__name__})"], release="BLOCKED"
        )
    except (p.DagError, ValueError) as e:
        return _result(BLOCKED, source_branch, None, [], [], [f"the plan could not be made: {str(e)[:160]}"])
    source_tip = plan["wave_tip"]
    if not targets:
        return _result(BLOCKED, source_branch, source_tip, [], [], ["the DAG yields no downstream target"])
    behind = {it["target"]: it for it in plan["items"]}
    records: list[dict] = []
    for target in targets:
        try:
            records.append(
                _target(git, target, source_branch, source_tip, behind.get(target), stage_requests, labels, implicit_holds, policies)
            )
        except _GIT_ERRORS as e:  # the target could not be read: blocked, its holds kept, never an escaping exception
            held = p.holds_for((labels or {}).get(target, ()), implicit_holds)
            version = target[len("mvp-") :] if target.startswith("mvp-") else target
            records.append(
                {
                    "target": target,
                    "version": version,
                    "head": None,
                    "base": source_tip,
                    "holds": held,
                    "status": HOLD if held else BLOCKED,  # a hold stays a hold even when the target cannot be read
                    "release_entry": HOLD if held else BLOCKED,
                    "reasons": [f"hold {h}" for h in held] + [f"a git read failed ({type(e).__name__}): the target could not be verified"],
                    "evidence": (),
                }
            )
    try:
        source_now = git.tip(f"origin/{source_branch}")
    except _GIT_ERRORS as e:
        return _result(
            BLOCKED,
            source_branch,
            source_tip,
            records,
            plan["notes"],
            [f"snapshot could not be re-read: a git read failed ({type(e).__name__})"],
            release="BLOCKED",  # the target rows are diagnostics of an unconfirmed snapshot, never release readiness
        )
    if source_now != source_tip:  # the source moved while the targets were read: no consistent snapshot
        return _result(
            BLOCKED,
            source_branch,
            source_tip,
            records,
            plan["notes"],
            ["snapshot drift: the source tip moved during the read"],
            release="BLOCKED",  # the target rows are diagnostics of an invalid snapshot, never release readiness
        )
    status = next(s for s in PRIORITY if any(r["status"] == s for r in records) or s == NOOP)
    stages = [r["release_entry"] for r in records]
    release = "BLOCKED" if "BLOCKED" in stages or "HOLD" in stages else ("DONE" if all(s == "DONE" for s in stages) else "WAITING")
    return _result(status, source_branch, source_tip, records, plan["notes"], [], release)


_COLLECTIONS = (list, tuple, set, frozenset)  # exact types only: a subclass can change what each iteration yields


def _exact(value: object, types: tuple[type, ...]) -> bool:
    """Exact-type membership by IDENTITY: `type(x) in (...)` compares with ==, which a metaclass can forge."""
    return any(type(value) is t for t in types)


def _holds_input(labels: object, implicit: object, targets: list[str]) -> tuple[dict[str, tuple[str, ...]], tuple[str, ...], str | None]:
    """Materialise the hold inputs ONCE and validate the copies, so a hold that cannot be read is never dropped: labels must be a mapping of
    exact-str real target names to an exact list, tuple, set or frozenset of exact-str names, implicit holds an exact collection of
    non-empty exact-str names. Returns (labels, implicit, None) or ({}, (), the reason)."""
    out: dict[str, tuple[str, ...]] = {}
    if labels is not None:
        if not isinstance(labels, Mapping):
            return {}, (), "labels must be a mapping of target to a collection of label names"
        for k, v in list(labels.items()):  # one pass over the caller's mapping
            if type(k) is not str or k not in targets:
                return {}, (), f"labels name {k!r}, which is not a downstream target of this source (a typo would drop a hold)"
            if not _exact(v, _COLLECTIONS):
                return {}, (), f"the labels of {k} must be a list, tuple or set of names (a bare string or iterator would drop a hold)"
            vals = tuple(v)  # one pass over the caller's collection; everything below uses this copy
            if not all(type(x) is str for x in vals):
                return {}, (), f"the labels of {k} must all be strings"
            out[k] = vals
    if not _exact(implicit, _COLLECTIONS):
        return {}, (), "implicit_holds must be a list, tuple or set of non-empty strings"
    imp = tuple(implicit)
    if not all(type(x) is str and x for x in imp):
        return {}, (), "implicit_holds must be a list, tuple or set of non-empty strings"
    return out, imp, None


def _target(git, target, source_branch, source_tip, item, stage_requests, labels, implicit_holds, policies=None) -> dict:
    version = target[len("mvp-") :] if target.startswith("mvp-") else target
    head = git.tip(f"origin/{target}")  # the live tip, read now for this target
    held = p.holds_for((labels or {}).get(target, ()), implicit_holds)
    rec: dict[str, Any] = {"target": target, "version": version, "head": head, "base": source_tip, "holds": held}
    if head is None:
        return {**rec, "status": BLOCKED, "release_entry": "BLOCKED", "reasons": [f"origin/{target} is absent"], "evidence": ()}
    if item is not None and item["target_tip"] != head:  # the ref moved after the plan was made: the plan no longer describes this head
        return _drift(rec, f"origin/{target} moved after planning")
    if item is None and not git.is_ancestor(source_tip, head):  # "current" is verified against THIS head, never inherited from the plan
        return _drift(rec, f"origin/{target} no longer contains the source tip: it moved after planning")
    if held:
        return {**rec, "status": HOLD, "release_entry": "HOLD", "reasons": [f"hold {h}" for h in held], "evidence": ()}
    if item is not None:
        return {
            **rec,
            "status": WAITING,
            "release_entry": "WAITING",
            "reasons": [f"behind the source tip by {item['behind']}: a sync is still to be planned"],
            "plan_key": item["key"],
            "evidence": (),
        }
    try:
        request = stage_requests.get(target) if isinstance(stage_requests, Mapping) else None  # read ONCE
    except Exception as e:  # noqa: BLE001 - an unreadable stage request is a deterministic block, never an escaping exception
        return {
            **rec,
            "status": BLOCKED,
            "release_entry": "BLOCKED",
            "reasons": [f"the stage request is unreadable ({type(e).__name__})"],
            "evidence": (),
        }
    if request is None or not isinstance(request, Mapping):
        return {
            **rec,
            "status": NOOP,
            "release_entry": "WAITING",
            "reasons": ["current; no release-entry evidence supplied"],
            "evidence": (),
        }
    if type(request) is not dict:  # a Mapping subclass can answer get() and []/keys() differently: not evidence
        return {**rec, "status": BLOCKED, "release_entry": "BLOCKED", "reasons": ["the evidence is not a plain dict"], "evidence": ()}
    try:
        snap = _plain(request)  # one deep snapshot of plain data; verify_stage never sees a caller-controlled nested object
    except ValueError as e:
        return {**rec, "status": BLOCKED, "release_entry": "BLOCKED", "reasons": [f"the evidence is not plain data: {e}"], "evidence": ()}
    declared = snap.get("holds")
    if type(declared) is not list or not all(type(x) is str for x in declared):
        return {
            **rec,
            "status": BLOCKED,
            "release_entry": "BLOCKED",
            "reasons": ["the evidence's holds are not a list of names"],
            "evidence": (),
        }
    names = tuple(declared)  # the hold test and the report use this validated copy
    if names:  # a request that says it is held is held, never discarded
        return {
            **rec,
            "status": HOLD,
            "release_entry": "HOLD",
            "reasons": [f"hold {h}" for h in sorted(set(names))],
            "holds": list(names),
            "evidence": (),
        }
    # The version policy (what this version REQUIRES) comes from the caller's own `policies`, never from the evidence being judged.
    # It is read ONCE and copied to plain data; a missing or unreadable policy is a block, never an ordinary-only checklist.
    try:
        raw_policy = policies.get(target) if isinstance(policies, Mapping) else None
        policy = _plain(raw_policy) if type(raw_policy) is dict else None
    except Exception as e:  # noqa: BLE001 - an unreadable policy is a deterministic block
        return {
            **rec,
            "status": BLOCKED,
            "release_entry": "BLOCKED",
            "reasons": [f"the version policy is unreadable ({type(e).__name__})"],
            "evidence": (),
        }
    if policy is None:
        return {
            **rec,
            "status": BLOCKED,
            "release_entry": "BLOCKED",
            "reasons": [f"no version policy was supplied for {target}: the evidence cannot define what is required"],
            "evidence": (),
        }
    # The branch tip is ALWAYS the one just read for this target; the caller's candidate must equal it or the evidence is stale.
    fresh = {**snap, "branch_tip": head, "holds": []}
    res = rs.verify_stage(fresh, {"version": version, "branch": target, "policy": policy})
    if res.status == rs.BLOCKED:
        return {**rec, "status": BLOCKED, "release_entry": "BLOCKED", "reasons": list(res.blockers), "evidence": tuple(res.evidence)}
    return {**rec, "status": NOOP, "release_entry": res.status, "reasons": list(res.blockers), "evidence": tuple(res.evidence)}


MAX_DEPTH, MAX_NODES = 8, 5000


def _room(container: Any, budget: list[int]) -> None:
    """Refuse a container that cannot fit in the remaining node budget, from its exact length, before anything is copied. Only called on an
    exact list or dict, whose len() runs no caller code."""
    if len(container) > budget[0]:
        raise ValueError("too deep or too large")


def _plain(value: object, depth: int = 0, budget: list[int] | None = None) -> Any:
    """A deep copy made only of exact dict (exact-str keys), list, str, int, bool and None. Anything else (a subclass, a tuple, a float, a
    cycle, too deep or too large) is refused, so nothing a caller controls is read again after this copy."""
    if budget is None:
        budget = [MAX_NODES]
    budget[0] -= 1
    if budget[0] < 0 or depth > MAX_DEPTH:
        raise ValueError("too deep or too large")
    t = type(value)
    if t is str or t is int or t is bool or value is None:
        return value
    if t is list:
        _room(value, budget)  # the size is checked BEFORE any element is visited or copied
        return [_plain(x, depth + 1, budget) for x in value]  # an exact list runs no caller code while it is iterated
    if t is dict:
        _room(value, budget)
        out = {}
        for k, v in value.items():
            if type(k) is not str:
                raise ValueError("a key is not an exact str")
            out[k] = _plain(v, depth + 1, budget)
        return out
    raise ValueError("a value of another type is not plain data")  # never format the foreign type: its name could be hostile


def _drift(rec: dict, why: str) -> dict:
    return {**rec, "status": BLOCKED, "release_entry": "BLOCKED", "reasons": [f"snapshot drift: {why}"], "evidence": ()}


def _result(status, source_branch, source_tip, records, notes, reasons, release="WAITING") -> dict:
    return {
        "status": status,
        "release_entry": release,
        "source_branch": source_branch,
        "source_tip": source_tip,
        "targets": records,
        "notes": list(notes),
        "reasons": list(reasons),
        "writes": [],
    }
