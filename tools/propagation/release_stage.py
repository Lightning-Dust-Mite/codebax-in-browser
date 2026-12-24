"""Release-skill stage adapter: propagate, then verify every target holds the release checkpoint (CIB-158, DESIGN-NOTE section 5).

Offline and pure.

Implements the per-version checks of docs/engineering/VERSION-DAG.md section 6 items 1-3 that concern propagation, as a pure function over
plain data the caller read from authenticated sources. It evaluates CONDITIONS only: it never tags, releases, promotes, merges, writes or
calls anything, and READY_FOR_RELEASE is not decided here (`READY_FOR_RELEASE` below is always False; the founder GO of item 4 is separate).

Fail closed: a missing, stale, unreleased, provisional or unbound input is never DONE. A reviewed CHECKPOINT never satisfies a release
condition. Official CIB-42 rows 42-5/42-7/42-9 are decided only by a separately validated official acceptance result, never by CI evidence.
Standard library only; no I/O.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import NamedTuple

SHA40 = re.compile(r"[0-9a-f]{40}")
READY_FOR_RELEASE = False  # this stage never decides it
OFFICIAL_ROWS = frozenset({"42-5", "42-7", "42-9"})
DONE, WAITING, BLOCKED, NOOP, HOLD = "DONE", "WAITING", "BLOCKED", "NOOP", "HOLD"
STATUSES = (DONE, WAITING, BLOCKED, NOOP, HOLD)


class Result(NamedTuple):
    status: str
    evidence: tuple[str, ...]
    blockers: tuple[str, ...]  # one exact prerequisite per entry


def _sha(x: object) -> bool:
    return type(x) is str and SHA40.fullmatch(x) is not None


def verify_stage(request: object) -> Result:
    """Evaluate one downstream version's propagation conditions.

    `request` is a mapping of plain data:
      version, branch (str); candidate (40-hex: the release candidate's SHA); branch_tip (40-hex: the branch tip read just now)
      holds [str]; upstream {released: bool, final_commit: 40-hex | None}; contains {upstream: 40-hex, candidate: 40-hex, ancestor: bool}
      ledger_sync {upstream: 40-hex, candidate: 40-hex} | None
      revalidation {item_id: {candidate: 40-hex, status: "PASS"|"FAIL"|other, source: str, acceptance: bool}}; required_items [item_id]
    Returns DONE only when every condition is proven for the exact current candidate; BLOCKED for a failure or a stale identity; WAITING for
    anything provisional or not yet released; HOLD when a hold is set."""
    try:
        return _verify(request)
    except Exception as e:  # noqa: BLE001 - malformed input is a block with a reason, never a crash and never DONE
        return Result(BLOCKED, (), (f"the request could not be evaluated ({type(e).__name__})",))


def _verify(request: object) -> Result:
    if not isinstance(request, Mapping):
        return Result(BLOCKED, (), ("the request is not a mapping",))
    r = request
    holds = r.get("holds")
    if not isinstance(holds, list) or not all(type(h) is str for h in holds):
        return Result(BLOCKED, (), ("holds must be a list of names",))
    if holds:
        return Result(HOLD, (), tuple(f"hold {h}"[:200] for h in sorted(set(holds))))
    candidate, tip = r.get("candidate"), r.get("branch_tip")
    if not _sha(candidate) or not _sha(tip):
        return Result(BLOCKED, (), ("candidate and branch_tip must be full lowercase 40-hex SHAs",))
    if candidate != tip:  # current branch identity: a candidate that is not the branch tip now is stale
        return Result(BLOCKED, (), ("the candidate is not the current branch tip: re-read and re-validate on the new head",))
    waiting: list[str] = []
    up = r.get("upstream")
    if not isinstance(up, Mapping) or up.get("released") is not True:
        waiting.append("the upstream is not released: a reviewed checkpoint never satisfies a release condition")
    final = up.get("final_commit") if isinstance(up, Mapping) else None
    if not _sha(final):
        waiting.append("the released upstream's final commit is not recorded")
    else:
        contains = r.get("contains")
        if (
            not isinstance(contains, Mapping)
            or contains.get("upstream") != final
            or contains.get("candidate") != candidate
            or contains.get("ancestor") is not True
        ):
            return Result(
                BLOCKED, (), ("the candidate does not contain the released upstream's final commit (ancestry for this exact pair)",)
            )
        ledger = r.get("ledger_sync")
        if not isinstance(ledger, Mapping) or ledger.get("upstream") != final or ledger.get("candidate") != candidate:
            waiting.append("the sync of the released upstream's final commit is not recorded in the ledger for this candidate")
    required = r.get("required_items")
    reval = r.get("revalidation")
    if not isinstance(required, list) or not required or not all(type(i) is str and i for i in required):
        return Result(BLOCKED, (), ("required_items must be a non-empty list of names",))
    if not isinstance(reval, Mapping):
        return Result(BLOCKED, (), ("revalidation must be a mapping",))
    evidence: list[str] = []
    for item in required:
        rec = reval.get(item)
        if not isinstance(rec, Mapping) or rec.get("candidate") != candidate:
            waiting.append(f"revalidation {item} is missing or not for the exact candidate")
            continue
        status = rec.get("status")
        if status == "FAIL":
            return Result(BLOCKED, (), (f"revalidation {item} failed on the exact candidate",))  # a failure is never downgraded
        if item in OFFICIAL_ROWS and not (rec.get("acceptance") is True and rec.get("source") == "official-acceptance"):
            waiting.append(f"{item} needs a validated official acceptance result: CI or fixture evidence never counts")
            continue
        if status != "PASS":
            waiting.append(f"revalidation {item} is {status!r}, not PASS")
            continue
        evidence.append(item)
    if waiting:
        return Result(WAITING, tuple(evidence), tuple(w[:200] for w in waiting))
    return Result(DONE, tuple(evidence), ())
