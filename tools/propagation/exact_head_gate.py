"""Label-triggered, exact-head hand-off decision for the version-propagation agent (CIB-158, DESIGN-NOTE sections 7, 8, 10; offline).

What this is: a pure function from the CURRENT state of one sync PR (labels with who set them, head, base tip, checks, the recorded review,
the recorded owner-gate result) to one decision: ELIGIBLE for the exclusive hand-off, or the exact reason it is not. It performs no I/O: the
caller reads live GitHub state and passes it in, and re-reads before acting (the decision is only as fresh as its input).

What this is NOT: it never merges, labels, comments or calls anything. ELIGIBLE means "emit one hand-off record"; the merge belongs to the
independent merger. Standard library only; nothing here can reach a network.

Fail-closed rules (every one tested):
- a trigger label counts only when set by an allow-listed actor; a hold label stops everything whoever set it;
- the review must PASS with zero blocking findings for EXACTLY the current head, and must have been recorded against the current base tip;
- every required check must be present and SUCCESS on the current head (`sync:skip-optional` never skips one), including real-chrome when
  the caller lists it as required;
- the owner-gate record must be PASS with no denies for the same head and base;
- a merged, draft, wrongly targeted or unknown-state PR is never eligible; a malformed state is BLOCKED, never an exception.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass

SHA40 = re.compile(r"[0-9a-f]{40}")
TARGET = re.compile(r"mvp-\d+\.\d+")
TRIGGER_LABELS = ("sync:auto", "sync:wave")
HOLD_LABELS = ("sync:hold", "sync:needs-human")
OPTIONAL_SKIP_LABEL = "sync:skip-optional"

ELIGIBLE = "ELIGIBLE"
HELD = "HELD"
NOT_TRIGGERED = "NOT_TRIGGERED"
STALE_HEAD = "STALE_HEAD"
STALE_BASE = "STALE_BASE"
BLOCKED = "BLOCKED"
NOOP = "NOOP"
STATUSES = (ELIGIBLE, HELD, NOT_TRIGGERED, STALE_HEAD, STALE_BASE, BLOCKED, NOOP)


@dataclass(frozen=True)
class Decision:
    status: str
    reasons: tuple[str, ...]
    handoff: dict | None = None  # present only when ELIGIBLE: the exact record to emit, once per (pr, head, base tip)


def handoff_key(pr: int, head: str, base_tip: str) -> str:
    """Exactly one hand-off per PR per head and tip: this is its dedup key."""
    return f"pr{pr}@{head}->{base_tip}"


def _sha(x: object) -> bool:
    return isinstance(x, str) and SHA40.fullmatch(x) is not None


def _labels(raw: object) -> list[tuple[str, str]] | None:
    """(label, actor) pairs from `[{"name":..,"actor":..}, ...]`; None when the shape is wrong."""
    if not isinstance(raw, (list, tuple)):
        return None
    out = []
    for item in raw:
        if not isinstance(item, Mapping) or not isinstance(item.get("name"), str) or not isinstance(item.get("actor"), str):
            return None
        out.append((item["name"], item["actor"]))
    return out


def decide(state: object, allowlist: Iterable[str], handed_off: Iterable[str] = ()) -> Decision:
    """The decision for one PR. `state` is a mapping:
    number, head, base_tip, target, draft, merged, labels [{name, actor}], required_checks [name], checks {name: conclusion},
    review {head, base_tip, verdict, blocking, reviewer} | None, gate {head, base_tip, verdict, denies} | None.
    `allowlist` is the set of actors whose trigger labels count; `handed_off` the dedup keys already emitted."""
    try:
        return _decide(state, frozenset(allowlist), frozenset(handed_off))
    except Exception as e:  # noqa: BLE001 - a malformed state is a block with a reason, never a crash of the agent
        return Decision(BLOCKED, (f"the state could not be evaluated ({type(e).__name__})",))


def _decide(state: object, allow: frozenset[str], handed_off: frozenset[str]) -> Decision:
    if not isinstance(state, Mapping):
        return Decision(BLOCKED, ("the state is not a mapping",))
    s = state
    if s.get("merged") is True:
        return Decision(NOOP, ("already merged",))
    number, head, base_tip, target = s.get("number"), s.get("head"), s.get("base_tip"), s.get("target")
    if not isinstance(number, int) or isinstance(number, bool) or number < 1:
        return Decision(BLOCKED, ("the PR number is not a positive integer",))
    if not _sha(head) or not _sha(base_tip):
        return Decision(BLOCKED, ("head and base tip must be full lowercase 40-hex SHAs",))
    if not isinstance(target, str) or TARGET.fullmatch(target) is None:
        return Decision(BLOCKED, (f"target {target!r} is not a version integration branch (main, release branches and tags are excluded)",))
    if s.get("draft") is not False:
        return Decision(BLOCKED, ("the PR is a draft or its draft state is unknown",))
    labels = _labels(s.get("labels"))
    if labels is None:
        return Decision(BLOCKED, ("labels must be a list of {name, actor}",))

    holds = [name for name, _ in labels if name in HOLD_LABELS]  # a hold stops everything, whoever set it
    if holds:
        return Decision(HELD, tuple(f"hold label {h}" for h in sorted(set(holds))))
    trusted = [name for name, actor in labels if name in TRIGGER_LABELS and actor in allow]
    untrusted = [name for name, actor in labels if name in TRIGGER_LABELS and actor not in allow]
    if not trusted:
        reasons = ["no trigger label set by an allow-listed actor"]
        reasons += [f"trigger label {n} was set by an actor who is not allow-listed: ignored" for n in sorted(set(untrusted))]
        return Decision(NOT_TRIGGERED, tuple(reasons))

    review, gate = s.get("review"), s.get("gate")
    if not isinstance(review, Mapping):
        return Decision(BLOCKED, ("no recorded review",))
    if review.get("head") != head:
        return Decision(STALE_HEAD, (f"the review is for head {review.get('head')!r}, not the current head",))
    if review.get("base_tip") != base_tip:
        return Decision(STALE_BASE, ("the review was recorded against another base tip: update the branch, new head, new review and CI",))
    if review.get("verdict") != "PASS" or review.get("blocking") != 0 or isinstance(review.get("blocking"), bool):
        return Decision(BLOCKED, ("the review is not PASS with zero blocking findings",))

    required = s.get("required_checks")
    checks = s.get("checks")
    if (
        not isinstance(required, (list, tuple))
        or not required
        or not all(isinstance(r, str) for r in required)
        or not isinstance(checks, Mapping)
    ):
        return Decision(BLOCKED, ("required_checks must be a non-empty list of names and checks a mapping",))
    problems = [f"required check {r} is {checks.get(r, 'missing')}" for r in required if checks.get(r) != "SUCCESS"]
    if problems:  # sync:skip-optional is deliberately not consulted here: it can never skip a required check
        return Decision(BLOCKED, tuple(problems))

    if not isinstance(gate, Mapping):
        return Decision(BLOCKED, ("no owner-gate record",))
    if gate.get("head") != head or gate.get("base_tip") != base_tip:
        return Decision(
            STALE_HEAD if gate.get("head") != head else STALE_BASE, ("the gate record is not for the current head and base tip",)
        )
    if gate.get("verdict") != "PASS" or gate.get("denies") != []:
        return Decision(BLOCKED, (f"the gate is {gate.get('verdict')!r} with denies {gate.get('denies')!r}",))

    key = handoff_key(number, head, base_tip)
    if key in handed_off:
        return Decision(NOOP, (f"hand-off {key} was already emitted",))
    return Decision(
        ELIGIBLE,
        ("every condition holds for the current head and base tip",),
        {"key": key, "pr": number, "head": head, "base_tip": base_tip, "target": target, "reviewer": review.get("reviewer")},
    )
