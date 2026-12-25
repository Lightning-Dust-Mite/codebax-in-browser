"""Release-skill stage adapter: propagate, then verify every target holds the release checkpoint (CIB-158, DESIGN-NOTE section 5).

Offline and pure.

Implements ONLY the propagation part of docs/engineering/VERSION-DAG.md section 6 item 2 (candidate contains the released upstream's final
commit, sync recorded, revalidation on the exact candidate). It does NOT evaluate item 1 beyond `upstream.released` (earlier versions all
RELEASED and verified) nor item 3 (the version's acceptance-task gates): those stay NOT_VERIFIED here. It is a pure function over plain data
the caller read from authenticated sources. It evaluates CONDITIONS only: it never tags, releases, promotes, merges, writes or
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
VERSION = re.compile(r"\d+\.\d+")
READY_FOR_RELEASE = False  # this stage never decides it
OFFICIAL_ROWS = frozenset({"42-5", "42-7", "42-9"})
DONE, WAITING, BLOCKED, NOOP, HOLD = "DONE", "WAITING", "BLOCKED", "NOOP", "HOLD"
STATUSES = (DONE, WAITING, BLOCKED, NOOP, HOLD)


class Result(NamedTuple):
    status: str
    evidence: tuple[str, ...]
    blockers: tuple[str, ...]  # one exact prerequisite per entry


def _eq(value: object, expected: str) -> bool:
    """Equality that a str subclass cannot forge: the value must be exactly `str` before it is compared."""
    return type(value) is str and value == expected


def _sha(x: object) -> bool:
    return type(x) is str and SHA40.fullmatch(x) is not None


def _policy(raw: object) -> tuple[tuple[list[str], list[str]] | None, str]:
    """(required_items, official_rows) of a well-formed version policy, else (None, reason). Exact types only; no duplicates; every official
    row must also be a required item."""
    if type(raw) is not dict or set(raw) != {"required_items", "official_rows"}:
        return None, "policy must be exactly {required_items, official_rows}"
    items, rows = raw["required_items"], raw["official_rows"]
    if type(items) is not list or not items or not all(type(i) is str and i for i in items) or len(set(items)) != len(items):
        return None, "policy required_items must be a non-empty list of distinct names"
    if type(rows) is not list or not all(type(i) is str and i in OFFICIAL_ROWS for i in rows) or len(set(rows)) != len(rows):
        return None, "policy official_rows must be a list of distinct official rows (42-5, 42-7, 42-9)"
    if set(rows) - set(items):
        return None, "policy official rows must be among its required items"
    return (list(items), list(rows)), ""


def verify_stage(request: object, expected: object) -> Result:
    """Evaluate one downstream version's propagation conditions.

    `expected` is {version, branch, policy} chosen by the CALLER from authoritative sources, never taken from the request being judged:
    version and branch from the authenticated VERSION-DAG snapshot (branch mvp-<version>; `request` must name the same), and `policy`
    {required_items [item_id], official_rows [row]} = the checklist this version REQUIRES (the version's acceptance gates, and the official
    CIB-42 rows that apply to it). Without a valid policy the stage is BLOCKED: a producer's own lists can never define what is required.
    The request's required_items must contain every policy item and its official_rows every policy row (extras only add checks).
    `request` is a mapping of plain data:
      version, branch (str); candidate (40-hex: the release candidate's SHA); branch_tip (40-hex: the tip read just now)
      official_rows [row]: the official CIB-42 rows that apply to this version (explicit, possibly empty; all must be in required_items)
      holds [str]; upstream {released: bool, final_commit: 40-hex | None}; contains {upstream: 40-hex, candidate: 40-hex, ancestor: bool}
      ledger_sync {upstream: 40-hex, candidate: 40-hex} | None
      revalidation {item_id: {candidate: 40-hex, status: "PASS"|"FAIL"|other, source: str, acceptance: bool}}; required_items [item_id]
    Returns DONE only when every condition is proven for the exact current candidate; BLOCKED for a failure or a stale identity; WAITING for
    anything provisional or not yet released; HOLD when a hold is set."""
    try:
        return _verify(request, expected)
    except Exception as e:  # noqa: BLE001 - malformed input is a block with a reason, never a crash and never DONE
        return Result(BLOCKED, (), (f"the request could not be evaluated ({type(e).__name__})",))


def _verify(request: object, expected: object) -> Result:
    if not isinstance(request, Mapping):
        return Result(BLOCKED, (), ("the request is not a mapping",))
    r = request
    # The target identity comes from the caller's AUTHENTICATED DAG/branch snapshot, never from the request being judged: the request must
    # name exactly that version and branch, so the same candidate evidence cannot be replayed for another target.
    if not isinstance(expected, Mapping):
        return Result(BLOCKED, (), ("expected must be the authenticated {version, branch} of the target",))
    ev, eb = expected.get("version"), expected.get("branch")
    if type(ev) is not str or type(eb) is not str or VERSION.fullmatch(ev) is None or eb != f"mvp-{ev}":
        return Result(BLOCKED, (), ("expected version and branch must be exact text, with branch mvp-<version>",))
    if not _eq(r.get("version"), ev) or not _eq(r.get("branch"), eb):
        return Result(BLOCKED, (), (f"the request does not name the expected target (version {ev}, branch {eb})",))
    policy, why = _policy(expected.get("policy"))
    if policy is None:
        return Result(BLOCKED, (), (f"no valid version policy chosen independently of the evidence: {why}",))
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
            or not _eq(contains.get("upstream"), final)
            or not _eq(contains.get("candidate"), candidate)
            or contains.get("ancestor") is not True
        ):
            return Result(
                BLOCKED, (), ("the candidate does not contain the released upstream's final commit (ancestry for this exact pair)",)
            )
        ledger = r.get("ledger_sync")
        if not isinstance(ledger, Mapping) or not _eq(ledger.get("upstream"), final) or not _eq(ledger.get("candidate"), candidate):
            waiting.append("the sync of the released upstream's final commit is not recorded in the ledger for this candidate")
    required = r.get("required_items")
    reval = r.get("revalidation")
    if not isinstance(required, list) or not required or not all(type(i) is str and i for i in required):
        return Result(BLOCKED, (), ("required_items must be a non-empty list of names",))
    official = r.get(
        "official_rows"
    )  # the official CIB-42 rows that apply to this version: given explicitly, never inferred from the checklist
    if not isinstance(official, list) or not all(type(i) is str and i in OFFICIAL_ROWS for i in official):
        return Result(
            BLOCKED, (), ("official_rows must be a list naming only the official rows 42-5, 42-7, 42-9 (an empty list if none apply)",)
        )
    missing = sorted(set(official) - set(required))
    if missing:
        return Result(BLOCKED, (), (f"required_items omits the applicable official rows: {', '.join(missing)}",))
    absent = sorted(set(policy[0]) - set(required))
    if absent:  # the producer may not drop what the version's own policy requires
        return Result(BLOCKED, (), (f"required_items omits items the version policy requires: {', '.join(absent)[:160]}",))
    dropped = sorted(set(policy[1]) - set(official))
    if dropped:  # an official row the policy applies must be declared too, or both lists could be trimmed together
        return Result(BLOCKED, (), (f"official_rows omits rows the version policy applies: {', '.join(dropped)}",))
    folded = {row.casefold() for row in OFFICIAL_ROWS}
    lookalikes = [i for i in required if i not in OFFICIAL_ROWS and i.strip().casefold() in folded]
    if lookalikes:  # a spelling variant of an official row is never an ordinary item
        return Result(BLOCKED, (), ("required_items has a spelling variant of an official row",))
    if not isinstance(reval, Mapping):
        return Result(BLOCKED, (), ("revalidation must be a mapping",))
    evidence: list[str] = []
    for item in required:
        rec = reval.get(item)
        if not isinstance(rec, Mapping) or not _eq(rec.get("candidate"), candidate):
            waiting.append(f"revalidation {item} is missing or not for the exact candidate")
            continue
        status = rec.get("status")
        if type(status) is not str:
            waiting.append(f"revalidation {item} has no recognisable status")
            continue
        if status == "FAIL":
            return Result(BLOCKED, (), (f"revalidation {item} failed on the exact candidate",))  # a failure is never downgraded
        if item in OFFICIAL_ROWS and not (rec.get("acceptance") is True and _eq(rec.get("source"), "official-acceptance")):
            waiting.append(f"{item} needs a validated official acceptance result: CI or fixture evidence never counts")
            continue
        if status != "PASS":
            waiting.append(f"revalidation {item} is {status!r}, not PASS")
            continue
        evidence.append(item)
    if waiting:
        return Result(WAITING, tuple(evidence), tuple(w[:200] for w in waiting))
    return Result(DONE, tuple(evidence), ())
