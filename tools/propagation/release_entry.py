"""Version-scoped caller contract for the release skill's propagation stage (CIB-158, DESIGN-NOTE section 5; offline, pure).

What this is: the one place a per-version release entry joins the two halves it needs for ONE downstream version: the result of the
`propagate(...)` skill interface (detect/plan/resume over the exact wave) and the release-stage conditions (`release_stage.verify_stage`).
`bind` fixes the target to one allow-listed version and to one exact wave (the exact source SHA, or the exact plan keys); `decide`
refuses any propagation evidence that names another version, another source branch or another source SHA, and carries every
non-success status through with no credit.

What this is NOT: a release, a tag, a promotion, a merge or a decision of READY_FOR_RELEASE (`READY_FOR_RELEASE` is always False). It
performs no I/O and starts no process; the caller reads the world and passes plain data. It does not import the propagate interface: the
propagation result is read as plain data (a status string, a tuple of evidence strings and a tuple of blockers), so any producer that
honours that shape can be joined, and a forged or malformed result is BLOCKED.

Fail-closed rules (each tested):
- the version must be in the caller's allow-list (taken from the authenticated DAG) and match exactly; the wave must name an exact 40-hex
  source SHA or exact plan keys of this source branch, this version's branch and one source SHA; a key list repeating a key is refused;
- a propagation status other than DONE, WAITING, BLOCKED, NOOP or HOLD, or any non-exact type, is BLOCKED;
- every evidence item must be exactly `KEY`, `KEY:STATE` (a known state), `missing:<this version's branch>` or `missing:KEY`; a key of
  another source branch, SHA or version, or (when keys are bound) outside the bound set, and any other text, is BLOCKED even when the
  status is DONE; NOOP and DONE must carry no blocker and no gap, NOOP carries no evidence, and DONE names a RECORDED key of the bound
  wave (every bound plan key when keys are bound) and every key it names RECORDED; a key named twice is BLOCKED;
- BLOCKED, HOLD and WAITING from propagation are carried through (the worst of the two halves wins: BLOCKED, then HOLD, then WAITING) and
  the stage result is never allowed to turn them into progress; DONE needs propagation NOOP or DONE AND the stage DONE;
- `credit` is True only for DONE.
"""

from __future__ import annotations

import os
import re
import sys
from dataclasses import dataclass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import release_stage as rs  # noqa: E402

READY_FOR_RELEASE = False  # this contract never decides it
DONE, WAITING, BLOCKED, NOOP, HOLD = rs.DONE, rs.WAITING, rs.BLOCKED, rs.NOOP, rs.HOLD
STATUSES = (DONE, WAITING, BLOCKED, NOOP, HOLD)
SHA40 = re.compile(r"[0-9a-f]{40}")
VERSION = re.compile(r"\d+\.\d+")
KEY = re.compile(r"(?P<src>[^@:]+)@(?P<sha>[0-9a-f]{40})->(?P<tgt>[^@:]+)@(?P<tip>[0-9a-f]{40})")
_RANK = {WAITING: 1, HOLD: 2, BLOCKED: 3}
# The journal states a plan key may carry in evidence (a copy of propagation.STATES; a test pins the two together).
STATES_KNOWN = frozenset(
    {
        "DETECTED",
        "PLANNED",
        "GENERATED",
        "CI_PENDING",
        "CI_RED",
        "REPAIRING",
        "REVIEW_REQUESTED",
        "REVIEW_PASS",
        "GATE_ELIGIBLE",
        "HANDED_OFF",
        "MERGED",
        "VERIFIED",
        "RECORDED",
        "SUPERSEDED",
        "HELD",
        "BLOCKED",
    }
)


@dataclass(frozen=True)
class Binding:
    version: str
    source_branch: str
    source_sha: str
    plan_keys: tuple[str, ...]

    @property
    def target(self) -> str:
        return f"mvp-{self.version}"


@dataclass(frozen=True)
class Refusal:
    reason: str


@dataclass(frozen=True)
class Entry:
    status: str
    evidence: tuple[str, ...]
    blockers: tuple[str, ...]

    @property
    def credit(self) -> bool:
        """True only when every condition is proven; every other status earns nothing."""
        return self.status == DONE


def _text(x: object) -> bool:
    return type(x) is str and bool(x)


def bind(
    version: object,
    source_branch: object,
    allowed_versions: object,
    source_sha: object = "",
    plan_keys: object = (),
) -> Binding | Refusal:
    """One allow-listed version bound to one exact wave. Returns a Binding, or a Refusal naming what is wrong."""
    if (
        type(allowed_versions) is not tuple
        or not allowed_versions
        or not all(type(v) is str and VERSION.fullmatch(v) for v in allowed_versions)
    ):
        return Refusal("allowed_versions must be a non-empty tuple of release versions taken from the authenticated DAG")
    if type(version) is not str or VERSION.fullmatch(version) is None or version not in allowed_versions:
        return Refusal("the version is not exactly one of the allow-listed release versions")
    if not _text(source_branch) or re.fullmatch(r"mvp-\d+\.\d+", str(source_branch)) is None:
        return Refusal("the source branch must be a version branch name such as mvp-1.1")
    if type(source_sha) is not str or (source_sha and SHA40.fullmatch(source_sha) is None):
        return Refusal("source_sha must be empty or 40 lowercase hex characters")
    if type(plan_keys) is not tuple or not all(type(k) is str for k in plan_keys) or len(set(plan_keys)) != len(plan_keys):
        return Refusal("plan_keys must be a tuple of distinct plan key strings")
    if source_branch == f"mvp-{version}":
        return Refusal("the source branch cannot be the bound version's own branch")
    sha = source_sha
    for key in plan_keys:
        m = KEY.fullmatch(key)
        if m is None or m["src"] != source_branch or m["tgt"] != f"mvp-{version}":
            return Refusal(f"every plan key must be {source_branch}@<sha>->mvp-{version}@<tip>")
        if sha and m["sha"] != sha:
            return Refusal("every plan key must carry the one bound source sha")
        sha = sha or m["sha"]
    if not sha:
        return Refusal("name the wave exactly: an explicit source_sha or the exact plan_keys")
    return Binding(version, str(source_branch), sha, plan_keys)


def _blocked(*reasons: str) -> Entry:
    return Entry(BLOCKED, (), tuple(r[:200] for r in reasons))


def _blockers(raw: object) -> tuple[str, ...] | None:
    """Blockers as text: each is a string, or an object whose `exact_prereq` is a string (the propagate interface's Blocker)."""
    if type(raw) is not tuple:
        return None
    out = []
    for b in raw:
        text = b if type(b) is str else getattr(b, "exact_prereq", None)
        if type(text) is not str:
            return None
        out.append(text[:200])
    return tuple(out)


def _evidence_problem(evidence: tuple[str, ...], binding: Binding, status: str, blockers: tuple[str, ...]) -> str | None:
    """Why the propagation result does not support its status for the bound wave, or None.

    Every evidence item must be exactly `KEY`, `KEY:STATE` (a known state), `missing:<this version's branch>` or `missing:KEY`, and every
    key must belong to the bound version, source branch and source sha (and to the bound plan keys when they are set). A NOOP or DONE
    result must be clean: no blockers and no gap; NOOP carries no evidence (nothing to do), and DONE names a RECORDED key of the bound
    wave, every bound plan key when they are set."""
    recorded: set[str] = set()
    unfinished = False
    seen: set[str] = set()
    gaps = False
    for item in evidence:
        gap = item.startswith("missing:")
        name = item[len("missing:") :] if gap else item
        gaps = gaps or gap
        if gap and name == binding.target:
            continue
        state = ""
        if not gap and ":" in name:
            name, state = name.rsplit(":", 1)
            if state not in STATES_KNOWN:
                return f"evidence {item[:80]!r} has an unknown state"
        m = KEY.fullmatch(name)
        if m is None:
            return f"evidence {item[:80]!r} is not a plan key or a gap of the bound wave"
        if m["src"] != binding.source_branch or m["tgt"] != binding.target or m["sha"] != binding.source_sha:
            return f"evidence names a plan key outside the bound version and source sha ({name[:120]})"
        if binding.plan_keys and name not in binding.plan_keys:
            return f"evidence names a plan key outside the bound plan keys ({name[:120]})"
        if not gap:
            if name in seen:
                return f"evidence names the plan key {name[:120]} more than once"
            seen.add(name)
            if state == "RECORDED":
                recorded.add(name)
            else:
                unfinished = True
    if status not in (NOOP, DONE):
        return None
    if blockers or gaps:
        return f"a {status} propagation result must carry no blocker and no gap"
    if status == NOOP and evidence:
        return "a NOOP propagation result carries no evidence"
    if status == DONE:
        if unfinished:
            return "a DONE propagation result must show every key it names RECORDED"
        if not recorded:
            return "a DONE propagation result must name a RECORDED key of the bound wave"
        if binding.plan_keys and recorded != set(binding.plan_keys):
            return "a DONE propagation result must show every bound plan key RECORDED"
    return None


def decide(binding: object, propagation: object, stage_request: object, stage_expected: object) -> Entry:
    """Join the propagation result and the release-stage conditions for the bound version. Pure; never raises."""
    try:
        return _decide(binding, propagation, stage_request, stage_expected)
    except Exception as e:  # noqa: BLE001 - a malformed input is a block with a reason, never a crash and never DONE
        return _blocked(f"the entry could not be evaluated ({type(e).__name__})")


def _plain_copy(x: object, depth: int = 0) -> object:
    """One strict copy of plain data: exact dict, list, str, int, bool and None only; anything else (a subclass, an accessor) raises."""
    if depth > 8:
        raise ValueError("too deeply nested")
    kind = type(x)
    if x is None or kind is str or kind is int or kind is bool:  # identity, never `in (...)`: a metaclass can forge `==`
        return x
    if kind is list and isinstance(x, list):
        return [_plain_copy(i, depth + 1) for i in x]
    if kind is dict and isinstance(x, dict):
        return {_plain_copy(k, depth + 1): _plain_copy(v, depth + 1) for k, v in x.items()}
    raise ValueError(f"{type(x).__name__} is not plain data")


def _decide(binding: object, propagation: object, stage_request: object, stage_expected: object) -> Entry:
    if type(binding) is not Binding:
        return _blocked("pass the Binding returned by bind()")
    status = getattr(propagation, "status", None)
    evidence = getattr(propagation, "evidence", None)
    carried = _blockers(getattr(propagation, "blockers", None))
    if type(status) is not str or status not in STATUSES:
        return _blocked("the propagation result has no recognised status")
    if type(evidence) is not tuple or not all(type(e) is str for e in evidence) or carried is None:
        return _blocked("the propagation result must carry tuple evidence and tuple blockers")
    # One strict copy of each stage input: the bound version is checked on the very data the release stage then judges, so an object
    # that answers differently on a later read cannot pass the check and be evaluated for another version.
    stage_request = _plain_copy(stage_request)
    stage_expected = _plain_copy(stage_expected)
    if (
        type(stage_expected) is not dict
        or stage_expected.get("version") != binding.version
        or stage_expected.get("branch") != binding.target
    ):
        return _blocked(f"the release-stage expectation is not for the bound version {binding.version}")
    problem = _evidence_problem(evidence, binding, status, carried)
    if problem is not None:
        return _blocked(problem)
    stage = rs.verify_stage(stage_request, stage_expected)
    if stage.status not in (DONE, WAITING, BLOCKED, HOLD):
        return _blocked("the release stage returned an unexpected status")
    parts = [(stage.status, stage.blockers)] if status in (NOOP, DONE) else [(status, carried), (stage.status, stage.blockers)]
    worst = max((s for s, _ in parts if s in _RANK), key=lambda s: _RANK[s], default=None)
    if worst is None:
        return Entry(DONE, tuple(evidence) + tuple(stage.evidence), ())
    reasons = tuple(b for s, bl in parts if s != DONE for b in bl)
    return Entry(worst, tuple(evidence) + tuple(stage.evidence), reasons)
