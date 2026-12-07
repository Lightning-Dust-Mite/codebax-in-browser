"""Deterministic dev/heldout split for the Gate B PARTIAL bucket (ADR-0005 item 2: committed before any label exists).

Rule `gateb-partial-split/v1` (fixed here, committed with the frame, never tuned after a label):
1. Design-exposed repositories (their snapshots informed the Tier A rule) are always dev.
2. The remaining pool is ranked by sha256("gateb-partial-v1|" + ASCII-lower-cased full name); the first
   max(MIN_HELDOUT, ceil(pool / 2)) names (capped at the pool size) are heldout, the rest dev.
3. The split is SUFFICIENT only with at least MIN_HELDOUT heldout and MIN_DEV dev repositories. An insufficient split is reported as
   such and its assignments are provisional: `labelling_allowed` stays False.
4. `split_digest` binds rule parameters, member list and assignments. Labels and outcomes carry it; the scorer refuses a mismatch.
Growing the frame changes the rank prefix, so the split is recomputed (and the digest changes) BEFORE any label; once labels exist the
frame is frozen and a changed digest invalidates them.
"""

import hashlib
import json
import math
from collections.abc import Mapping, Sequence
from typing import Any

from corpus_split import normalize

RULE = "gateb-partial-split/v1"
SALT = "gateb-partial-v1|"
MIN_HELDOUT = 8
MIN_DEV = 2


def rank_key(full_name: str) -> str:
    return hashlib.sha256((SALT + normalize(full_name)).encode("utf-8")).hexdigest()


def assign(members: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """Split frame members (`{"repo", "design_exposed"}`) per the rule. Pure and independent of input order."""
    names = [normalize(m["repo"]) for m in members]
    if len(set(names)) != len(names):
        raise ValueError("duplicate repositories in the frame")
    forced_dev = sorted(normalize(m["repo"]) for m in members if m.get("design_exposed"))
    pool = sorted((n for n in names if n not in forced_dev), key=rank_key)
    cut = min(len(pool), max(MIN_HELDOUT, math.ceil(len(pool) / 2)))
    assignments = {n: "heldout" for n in pool[:cut]}
    assignments.update({n: "dev" for n in pool[cut:]})
    assignments.update({n: "dev" for n in forced_dev})
    heldout = sorted(n for n, s in assignments.items() if s == "heldout")
    dev = sorted(n for n, s in assignments.items() if s == "dev")
    sufficient = len(heldout) >= MIN_HELDOUT and len(dev) >= MIN_DEV
    ordered = {n: assignments[n] for n in sorted(assignments)}
    digest = split_digest(ordered)
    return {
        "schema": "gateb-partial-split/v1",
        "rule": RULE,
        "salt": SALT,
        "min_heldout": MIN_HELDOUT,
        "min_dev": MIN_DEV,
        "rank_order": [{"repo": n, "rank_key": rank_key(n), "forced_dev": n in forced_dev} for n in sorted(names, key=rank_key)],
        "assignments": ordered,
        "counts": {"heldout": len(heldout), "dev": len(dev)},
        "status": "SUFFICIENT" if sufficient else "INSUFFICIENT_FRAME",
        "assignments_final": sufficient,
        "labelling_allowed": False,  # also requires indexer confirmation of every member (frame `confirm_with_indexer`)
        "split_digest": digest,
    }


def split_digest(assignments: Mapping[str, str]) -> str:
    payload = {"rule": RULE, "salt": SALT, "min_heldout": MIN_HELDOUT, "min_dev": MIN_DEV, "assignments": dict(sorted(assignments.items()))}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()


def main(frame_path: str) -> None:
    """Print the split of a committed frame file (`corpus/partial/frame-v1.json`)."""
    from pathlib import Path

    frame = json.loads(Path(frame_path).read_text(encoding="utf-8"))
    print(json.dumps(assign(frame["members"]), indent=1))


if __name__ == "__main__":
    import sys

    main(sys.argv[1])
