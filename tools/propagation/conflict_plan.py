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


def _strs(x: object) -> tuple[str, ...] | None:
    """`x` as a tuple of exact `str`, or None when it is anything else (a bare string, a subclass, a list)."""
    if type(x) is not tuple or not all(type(i) is str for i in x):
        return None
    return x


def _all_entry_paths(section: list[str]) -> set[str]:
    """Every entry-looking path anywhere in a section (header entries and body lines alike), for the forbidden-path refusal only."""
    return {m.group(4) for ln in section[1:] if (m := cr._ENTRY.match(ln))}


def _only_conflicted_sections(text: str, files: frozenset[str]) -> str | None:
    """The sections of legacy merge-tree output that name a conflicted file, or None when the text must not be sent: a line outside any
    section, a section naming a forbidden path (clean or not), or no section for ANY ONE conflicted file
    (every one must be covered). Everything else is dropped."""
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    sections: list[list[str]] = []
    for ln in lines:
        if cr._HEADER.match(ln):
            sections.append([ln])
        elif sections:
            sections[-1].append(ln)
        else:
            return None
    kept: list[str] = []
    covered: set[str] = set()
    for sec in sections:
        entries = []  # only the entry lines directly after the header count (as conflict_report.parse reads them); a body line never does
        for ln in sec[1:]:
            m = cr._ENTRY.match(ln)
            if m is None:
                break
            entries.append(m.group(4))
        paths = set(entries)
        if any(ca.forbidden(x) for x in paths) or any(ca.forbidden(x) for x in _all_entry_paths(sec)):
            return None
        if len(paths) > 1:  # git's legacy output names ONE path in every entry of a section; anything else is not git's output: refuse
            return None
        if paths & files:
            kept.extend(sec)
            covered |= paths & files
    if covered != files:  # every conflicted file needs its own section: partial context is never sent
        return None
    return "\n".join(kept) + "\n" if kept else None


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
        # Read every field once and rebuild the report from exact plain types: a NamedTuple's fields are arbitrary objects.
        status, files, banned, reason = rep.status, rep.files, rep.forbidden, rep.reason
        files, banned = _strs(files), _strs(banned)
        if type(status) is not str or type(reason) is not str or files is None or banned is None:
            return _human("the conflict report fields are not plain text")
        rep = cr.Report(status, files, banned, reason)
        base = cr.plan_no_api(rep)
        if base.status == cr.CLEAN:
            if files or banned:
                return _human("a CLEAN report must list no files")
            return Plan(CLEAN, None, base.reasons, None)
        if status != cr.CONFLICT or not files:
            return _human(*base.reasons)  # PROVISIONAL or unrecognised: held, no model
        if banned or any(ca.forbidden(f) for f in files):
            return _human(*base.reasons, "a forbidden path is never sent to a model")  # recomputed: the report's own list is not trusted
        if type(mode) is not str or mode != "propose":
            return _human(*base.reasons, "the model boundary is not enabled: no call was made")
        if type(merge_text) is not str or type(target) is not str or not target:
            return _human(*base.reasons, "the merge text or target is unreadable: no call was made")
        if transport is None or type(budget) is not ca.Budget:
            return _human(*base.reasons, "no transport or budget was given: no call was made")
        sent = _only_conflicted_sections(merge_text, frozenset(files))
        if sent is None:
            return _human(*base.reasons, "the merge text does not safely cover the conflicted files: no call was made")
        files = list(files)
        out = ca.propose(
            "conflict",
            {"target": target, "files": files},
            {"merge_tree": sent},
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
