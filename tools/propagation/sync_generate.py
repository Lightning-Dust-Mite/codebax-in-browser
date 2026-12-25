"""Version routing for one planned sync, with the pinned head and base (CIB-158, DESIGN-NOTE section 5 `generate`; offline).

What this is: a pure function from ONE `PLAN` item of `propagation.shadow_plan` to a description of the sync it would make: the sync branch
name, the worktree directory name, the merge-commit message, the pull-request title, the guard conditions that must still hold, and the
argv lists of the git commands in order. Every command names a 40-hex commit, never a moving ref, so the sync is made from exactly the
source tip and target tip the plan was made against.

What this is NOT: it runs nothing. `executed` is always False and `writes` is always empty; the argv lists are data for a caller that
re-reads the guards first. It never pushes, opens a pull request, labels, merges or calls a model. Standard library only.

Fail-closed rules (every one tested): the item must be an exact `PLAN` item with no holds; its key must equal the key recomputed from its
own fields; the source must be a plannable version branch distinct from the target; the ticket must look like `CIB-<n>`; any malformed or
forged input returns a REFUSED result with a reason, never an exception and never a command.
"""

from __future__ import annotations

import re
from collections.abc import Mapping

import propagation as p

TICKET = re.compile(r"CIB-\d+")
ITEM_KEYS = frozenset(
    {"key", "target", "source_branch", "source_sha", "target_tip", "behind", "status", "holds", "journal_state", "voided_keys"}
)


def _refused(reason: str) -> dict:
    return {"status": "REFUSED", "reason": reason, "executed": False, "writes": [], "commands": []}


def _text(value: object) -> bool:
    return type(value) is str and value != ""


def generate(item: object, ticket: object) -> dict:
    """The sync that `item` (one element of `shadow_plan(...)["items"]`) would make, for `ticket`. Never runs anything."""
    if type(item) is not dict or type(ticket) is not str or TICKET.fullmatch(ticket) is None:
        return _refused("item must be a plain dict and ticket CIB-<n>")
    if set(item) != ITEM_KEYS:
        return _refused("item has unexpected or missing keys")
    if item["status"] != "PLAN" or type(item["status"]) is not str:
        return _refused("only a PLAN item can be generated")
    if type(item["holds"]) is not list or item["holds"]:
        return _refused("the item is held")
    fields = ("key", "target", "source_branch", "source_sha", "target_tip")
    if not all(_text(item[f]) for f in fields):
        return _refused("item fields must be non-empty text")
    source, source_sha, target, tip = item["source_branch"], item["source_sha"], item["target"], item["target_tip"]
    if p.VERSION_BRANCH.fullmatch(source) is None or source == target:
        return _refused("source must be a version branch distinct from the target")
    try:
        key = p.plan_key(source, source_sha, target, tip)
    except ValueError as e:
        return _refused(str(e))
    if key != item["key"]:
        return _refused("item key does not match its own fields")
    short = source_sha[:8]
    branch = f"sync/{target}/{ticket}/from_{short}"
    message = f"\U0001f500 sync({target}): Merge {source} {short}"
    return {
        "status": "GENERATED",
        "key": key,
        "branch": branch,
        "worktree": f"cbx-sync-{target.removeprefix('mvp-')}-{short}",
        "merge_message": message,
        "pr_title": f"[{ticket}] {message}",
        "pr_base": target,
        "guards": [
            {"ref": f"origin/{source}", "expect": source_sha},
            {"ref": f"origin/{target}", "expect": tip},
        ],
        "commands": [
            ["git", "worktree", "add", "-b", branch, f"../cbx-sync-{target.removeprefix('mvp-')}-{short}", tip],
            ["git", "merge", "--no-ff", "-m", message, source_sha],
        ],
        "executed": False,
        "writes": [],
    }


def generate_wave(plan: Mapping[str, object], ticket: object) -> list[dict]:
    """One result per item of a `shadow_plan` result, in plan order; HELD and ALREADY_PLANNED items come back REFUSED."""
    items = plan.get("items") if isinstance(plan, Mapping) else None
    if type(items) is not list:
        return [_refused("plan has no item list")]
    return [generate(i, ticket) for i in items]
