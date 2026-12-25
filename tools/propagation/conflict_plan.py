"""Conflict plan: joins the offline conflict report to the disabled-by-default model boundary (CIB-158, DESIGN-NOTE 12.6; offline).

`plan` is a pure function. It decides whether the model boundary may be asked about a textual conflict, and returns one outcome:

- CLEAN: the report proved the merge textually clean. No model call.
- NEEDS_HUMAN (hold `sync:needs-human`): everything else that is not a bounded, allowed proposal: a PROVISIONAL report, a conflict that
  touches a forbidden path, a mode other than `propose`, an unreadable report or merge text, or any refusal by the adapter. No model call
  is made for the first four.
- PROPOSED: the adapter returned a validated patch for a CONFLICT with no forbidden path. The patch is data only: it is never applied, and
  the hold `sync:needs-human` stays set because a human or a reviewed exact-head run must accept it.

It never runs git, applies a patch, writes a ref, labels or comments. The caller passes in the report and the conflict text it already read.
Standard library only; the only transport that can be passed in this tree is the offline `FakeTransport` (the real one always refuses).
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import NamedTuple

import claude_adapter as ca
import conflict_report as cr

CLEAN, NEEDS_HUMAN, PROPOSED = "CLEAN", "NEEDS_HUMAN", "PROPOSED"
HOLD = cr.HOLD_NEEDS_HUMAN


class Plan(NamedTuple):
    status: str  # CLEAN | NEEDS_HUMAN | PROPOSED
    hold: str | None
    reasons: tuple[str, ...]
    proposal: dict | None  # present only when PROPOSED: {kind, patch, files}; never applied here


def _human(*reasons: str) -> Plan:
    return Plan(NEEDS_HUMAN, HOLD, tuple(r[:300] for r in reasons), None)


def plan(
    rep: object,
    merge_text: object,
    target: object,
    *,
    mode: str = "disabled",
    transport: Callable[[Mapping], Mapping] | None = None,
    budget: ca.Budget | None = None,
) -> Plan:
    """The plan for one conflict report. Never raises for a malformed input: it is NEEDS_HUMAN with a reason."""
    try:
        if type(rep) is not cr.Report:
            return _human("the conflict report is not recognised")
        base = cr.plan_no_api(rep)
        if base.status == cr.CLEAN:
            return Plan(CLEAN, None, base.reasons, None)
        if rep.status != cr.CONFLICT or not rep.files:
            return _human(*base.reasons)  # PROVISIONAL or unrecognised: held, no model
        if rep.forbidden:
            return _human(*base.reasons)  # a forbidden path is never sent to a model
        if mode != "propose":
            return _human(*base.reasons, "the model boundary is not enabled: no call was made")
        if not isinstance(merge_text, str) or not isinstance(target, str) or not target:
            return _human(*base.reasons, "the merge text or target is unreadable: no call was made")
        if transport is None or type(budget) is not ca.Budget:
            return _human(*base.reasons, "no transport or budget was given: no call was made")
        files = list(rep.files)
        out = ca.propose(
            "conflict",
            {"target": target, "files": files},
            {"merge_tree": merge_text},
            transport=transport,
            budget=budget,
            mode=mode,
            allowed_files=files,
        )
        if type(out) is ca.Proposal:
            return Plan(
                PROPOSED,
                HOLD,
                ("a proposed patch for the conflicted files; never applied, a human must accept it",),
                {"kind": out.kind, "patch": out.payload["patch"], "files": list(out.payload["files"])},
            )
        if type(out) is ca.Refusal:
            return _human(*base.reasons, f"the model boundary refused: {out.reason}")
        return _human(*base.reasons, "the model boundary returned an unrecognised result")
    except Exception as e:  # noqa: BLE001 - a malformed input is a hold with a reason, never a crash of the agent
        return _human(f"the plan could not be made ({type(e).__name__})")
