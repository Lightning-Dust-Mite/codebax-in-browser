"""Record stage for one sync target: a pinned, observed merge receipt in, proposed record data out (CIB-158 DESIGN-NOTE section 5; offline)

What this is: a pure function from (a) ONE observed merge receipt of one version-scoped sync PR and (b) the binding the hand-off was made
under (PR number, target version, source branch and tip, exact PR head, the target tip the hand-off was made against) to the record the
journal would append, or a REFUSED result with the reason. `serialize` renders a record as deterministic JSON text.

What this is NOT: it performs no I/O, writes no file, journal or ledger, sets no label, makes no request and never merges. `executed` is
always False and `writes` always empty. It does not observe anything: the receipt is data the caller read after the independent merger
merged (and after `owner-merge-gate.py verify`), and the source tip being inside the PR head is checked by that verify step, not here.

Fail-closed rules (every one tested): the receipt must be an exact MERGED receipt made by the merge-commit method; every commit id is
exactly 40 lowercase hex characters; the merge commit is a new commit with exactly two parents, the first being the target tip the hand-off
was bound to and the second the bound PR head (a moved base, a different head, swapped parents or a missing merge is refused); the receipt
names the same PR, version, source branch and source tip as the binding; the binding's own key must equal the key recomputed from its
fields. Any malformed, forged, subclassed or hostile input is REFUSED, never an exception and never a record.
"""

from __future__ import annotations

import json
import re

import propagation as p

COMMIT = re.compile(r"[0-9a-f]{40}")
REPO = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
RECEIPT_KEYS = frozenset({"repo", "pr", "target", "source_branch", "source_sha", "head", "merge_commit", "parents", "method", "state"})
BINDING_KEYS = frozenset({"repo", "pr", "key", "target", "source_branch", "source_sha", "head", "base_tip"})
RECORD_KEYS = ("key", "kind", "method", "pr", "repo", "source_branch", "source_sha", "target", "head", "base_tip", "merge_commit", "state")


def _refused(reason: str) -> dict:
    return {"status": "REFUSED", "reason": reason, "executed": False, "writes": [], "record": None}


def _text(value: object) -> bool:
    return type(value) is str and value != ""


def _commit(value: object) -> bool:
    return type(value) is str and COMMIT.fullmatch(value) is not None


def _pr(value: object) -> bool:
    return type(value) is int and value >= 1


def propose_record(receipt: object, binding: object) -> dict:
    """The record that an observed merge receipt supports for the bound sync, or REFUSED. Never runs or writes anything."""
    try:
        return _propose(receipt, binding)
    except Exception:  # a hostile object must not raise out of a fail-closed stage
        return _refused("input could not be read safely")


def _propose(receipt: object, binding: object) -> dict:
    if type(receipt) is not dict or type(binding) is not dict:
        return _refused("receipt and binding must be plain dicts")
    if not all(type(k) is str for k in receipt) or not all(type(k) is str for k in binding):
        return _refused("receipt and binding keys must be plain strings")
    if set(receipt) != RECEIPT_KEYS or set(binding) != BINDING_KEYS:
        return _refused("receipt or binding has unexpected or missing keys")
    if not (_text(binding["repo"]) and REPO.fullmatch(binding["repo"]) and _pr(binding["pr"])):
        return _refused("binding repo or pr is malformed")
    for name in ("source_sha", "head", "base_tip"):
        if not _commit(binding[name]):
            return _refused(f"binding {name} must be exactly 40 lowercase hex characters")
    if not (_text(binding["target"]) and _text(binding["source_branch"]) and _text(binding["key"])):
        return _refused("binding fields must be non-empty text")
    try:
        key = p.plan_key(binding["source_branch"], binding["source_sha"], binding["target"], binding["base_tip"])
    except ValueError as e:
        return _refused(str(e))
    if key != binding["key"]:
        return _refused("binding key does not match its own fields")
    if type(receipt["state"]) is not str or receipt["state"] != "MERGED":
        return _refused("the receipt is not an observed MERGED receipt")
    if type(receipt["method"]) is not str or receipt["method"] != "merge":
        return _refused("the receipt was not made by the merge-commit method")
    if not _commit(receipt["merge_commit"]) or not _commit(receipt["head"]) or not _commit(receipt["source_sha"]):
        return _refused("receipt commit ids must be exactly 40 lowercase hex characters")
    parents = receipt["parents"]
    if type(parents) is not list or len(parents) != 2 or not all(_commit(x) for x in parents):
        return _refused("the merge commit must have exactly two 40-hex parents")
    for name in ("repo", "pr", "target", "source_branch", "source_sha", "head"):
        if type(receipt[name]) is not type(binding[name]) or receipt[name] != binding[name]:
            return _refused(f"receipt {name} does not match the binding")
    if parents[0] == parents[1]:
        return _refused("the two parents of a merge commit must differ")
    if parents[0] != binding["base_tip"]:
        return _refused("stale base: the first parent is not the target tip the hand-off was bound to")
    if parents[1] != binding["head"]:
        return _refused("the second parent is not the bound PR head")
    if receipt["merge_commit"] in (binding["head"], binding["base_tip"], binding["source_sha"]):
        return _refused("the merge commit must be a new commit")
    record = {
        "key": key,
        "kind": "sync-merge-observed",
        "method": "merge",
        "pr": binding["pr"],
        "repo": binding["repo"],
        "source_branch": binding["source_branch"],
        "source_sha": binding["source_sha"],
        "target": binding["target"],
        "head": binding["head"],
        "base_tip": binding["base_tip"],
        "merge_commit": receipt["merge_commit"],
        "state": "RECORDED",
    }
    return {"status": "PROPOSED", "reason": "", "executed": False, "writes": [], "record": record}


def validate_record(record: object) -> str:
    """Why `record` is not a proposed record, or "" when it is one: exact keys and values, as `propose_record` builds them."""
    try:
        if type(record) is not dict or not all(type(k) is str for k in record) or set(record) != set(RECORD_KEYS):
            return "not a proposed record: unexpected or missing keys"
        for name in ("kind", "method", "state", "repo", "target", "source_branch", "key"):
            if type(record[name]) is not str:
                return f"{name} must be plain text"
        if record["kind"] != "sync-merge-observed" or record["method"] != "merge" or record["state"] != "RECORDED":
            return "kind, method or state is not that of a proposed sync record"
        if REPO.fullmatch(record["repo"]) is None or type(record["pr"]) is not int or record["pr"] < 1:
            return "repo or pr is malformed"
        for name in ("source_sha", "head", "base_tip", "merge_commit"):
            if not _commit(record[name]):
                return f"{name} must be exactly 40 lowercase hex characters"
        if record["source_branch"] == "":
            return "source_branch must be non-empty"
        if record["head"] == record["base_tip"]:
            return "the PR head must differ from the target tip"
        if record["merge_commit"] in (record["head"], record["base_tip"], record["source_sha"]):
            return "the merge commit must be a new commit"
        if p.plan_key(record["source_branch"], record["source_sha"], record["target"], record["base_tip"]) != record["key"]:
            return "key does not match the record's own fields"
    except Exception:  # a hostile value must not raise out of validation
        return "record could not be read safely"
    return ""


def serialize(record: object) -> str:
    """Deterministic JSON text of a proposed record (sorted keys, ASCII, trailing newline). Raises ValueError for anything that
    `validate_record` does not accept."""
    reason = validate_record(record)
    if reason:
        raise ValueError(reason)
    return json.dumps(record, sort_keys=True, ensure_ascii=True, indent=1) + "\n"
