"""Gate B partial-bucket CONTINUATION (CIB-153, PROTOCOL A14, plan addendum "partial-bucket continuation"): pure outputs from recorded data.

Everything here is a PURE function of recorded data: indexer records (`planProjects` at one recorded revision), frame records (tsconfig
`extends` facts and workspace package names of the pinned tree), the committed Freeze 2 outputs and the pre-announced batch list. No
label, heldout file, accuracy datum, engine output or scorer output is an input; nothing is fetched here (collection is
`corpus_v2_collect.py`) and nothing from an analysed repository is executed. Freeze 1, Freeze 2 and v1 files are only read, never written.

Rules (fixed by the amendment committed before any batch member was classified):
- every `package-extends-only` repository joins the partial frame (non-exposed, origin `continuation`);
- a `complete` repository is NOT admitted to the complete bucket (its stop rule fired at rank 239): logged `complete-after-stop-rule`;
- every other result is excluded or held with its stable `corpus_v2` code; a repository is never substituted;
- the split is `gateb-partial-split/v1` (`corpus_partial_split.assign`) re-run UNCHANGED over the merged member list;
- the stop condition counts repositories only (non-exposed members versus the floor), never served coverage or accuracy.
"""

from collections.abc import Mapping, Sequence
from typing import Any

from corpus_partial_frame import build_frame
from corpus_partial_split import assign
from corpus_split import normalize
from corpus_v2 import COMPLETE, EXCLUDED, PARTIAL_MEMBER
from corpus_v2_freeze2 import NOT_REACHED, classify_one, labelling_gate, lookup

SCHEMA = "gateb-partial-continuation/v1"
OUT_DIR = "corpus/v2/continuation"
COMPLETE_AFTER_STOP = "complete-after-stop-rule"
ORIGIN = "continuation"

Key = tuple[str, str]


def batch_entries_from_freeze2(queue_walk: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Batch 1: the queue members that Freeze 2 left `not-reached-by-stop-rule`, in rank order."""
    entries = [
        {"rank": o["rank"], "full_name": o["full_name"], "pinned_sha": o["pinned_sha"]}
        for o in queue_walk["outcomes"]
        if o["code"] == NOT_REACHED
    ]
    return sorted(entries, key=lambda e: e["rank"])


def classify_batch(
    entries: Sequence[Mapping[str, Any]],
    indexer: Mapping[Key, Mapping[str, Any]],
    frames: Mapping[Key, Mapping[str, Any]],
    placed: set[str],
    batch: int,
) -> list[dict[str, Any]]:
    """One outcome per entry in rank order. Never admits to the complete bucket, never skips, never substitutes.

    `placed` (normalised names of the current frame members) is updated in place, so a repository is placed once across batches.
    """
    outcomes: list[dict[str, Any]] = []
    for e in sorted(entries, key=lambda x: x["rank"]):
        c = classify_one(e["full_name"], e["pinned_sha"], indexer, frames, None)
        c["stage"], c["queue_rank"], c["batch"] = "continuation-queue", e["rank"], batch
        base = {"batch": batch, "rank": e["rank"], "full_name": e["full_name"], "pinned_sha": e["pinned_sha"]}
        if c["bucket"] == PARTIAL_MEMBER:
            if normalize(e["full_name"]) in placed:
                outcomes.append({**base, "outcome": "already_frame_member", "code": c["code"], "classification": c})
            else:
                placed.add(normalize(e["full_name"]))
                outcomes.append({**base, "outcome": "partial_frame_candidate", "code": c["code"], "classification": c})
        elif c["bucket"] == COMPLETE:
            outcomes.append({**base, "outcome": "complete_not_admitted", "code": COMPLETE_AFTER_STOP, "classification": c})
        else:
            outcomes.append({**base, "outcome": "excluded" if c["bucket"] == EXCLUDED else "held", "code": c["code"], "classification": c})
    return outcomes


def merge_frame(
    freeze2_frame: Mapping[str, Any], outcomes: Sequence[Mapping[str, Any]], frames: Mapping[Key, Mapping[str, Any]]
) -> dict[str, Any]:
    """Freeze 2 members carried verbatim plus the new entrants (frame rule `decide`, non-exposed). Sorted by lower-cased name."""
    carried = [dict(m) for m in freeze2_frame["members"]]
    new = [o for o in outcomes if o["outcome"] == "partial_frame_candidate"]
    new_frame = build_frame([lookup(frames, o["full_name"], o["pinned_sha"], "frame") for o in new])
    by_name = {normalize(o["full_name"]): o["classification"] for o in new}
    added: list[dict[str, Any]] = []
    for m in new_frame["members"]:
        c = by_name[normalize(m["repo"])]
        m["origin"], m["exposure"] = ORIGIN, None
        m["indexer_confirmed"], m["indexer_reasons"] = bool(c.get("indexer_confirmed")), c["indexer_reasons"]
        added.append(m)
    members = sorted(carried + added, key=lambda m: normalize(m["repo"]))
    excluded = list(freeze2_frame.get("excluded", [])) + list(new_frame["excluded"])
    return {
        "schema": "gateb-partial-frame/v2.continuation",
        "members": members,
        "excluded": excluded,
        "counts": {"records": len(members) + len(excluded), "members": len(members), "carried_freeze2": len(carried), "added": len(added)},
        "confirm_with_indexer": freeze2_frame["confirm_with_indexer"],
    }


def exclusion_entries(outcomes: Sequence[Mapping[str, Any]], revision: str, evidence: str) -> list[dict[str, Any]]:
    """Every repository of the batch with its single outcome and reason (never deleted, only appended in a new dated version)."""
    out: list[dict[str, Any]] = []
    for o in outcomes:
        c = o["classification"]
        joined = o["outcome"] in ("partial_frame_candidate", "already_frame_member")
        out.append(
            {
                "repo": o["full_name"],
                "sha": o["pinned_sha"],
                "stage": "continuation-classification",
                "batch": o["batch"],
                "queue_rank": o["rank"],
                "outcome": o["outcome"],
                "bucket_excluded_from": ["complete"]
                if joined or o["outcome"] == "complete_not_admitted"
                else ["complete", "partial-frame"],
                "code": o["code"],
                "detail": c.get("detail"),
                "indexer_reasons": c["indexer_reasons"],
                "evidence": evidence,
                "indexer_revision": revision,
                "rerun_when": "indexer revision changes"
                if o["outcome"] not in ("complete_not_admitted",)
                else "never: the complete stop rule already fired (a later complete result returns only as dev_exposed, R2)",
            }
        )
    return out


def build_outputs(inp: Mapping[str, Any]) -> dict[str, Any]:
    """All continuation outputs from the recorded inputs. Pure. Keys are file names under `corpus/v2/continuation/`.

    `inp`: revision, freeze2_indexer_revision, run_revision, batches (list of {"batch", "entries"}), freeze2_frame, freeze2_split,
    freeze2_queue_walk, indexer (Key -> record), frames (Key -> record), evidence (paths).
    """
    rev, evidence, idx, frames = inp["revision"], inp["evidence"], inp["indexer"], inp["frames"]
    placed = {normalize(m["repo"]) for m in inp["freeze2_frame"]["members"]}
    outcomes: list[dict[str, Any]] = []
    for b in inp["batches"]:
        outcomes.extend(classify_batch(b["entries"], idx, frames, placed, b["batch"]))
    frame = merge_frame(inp["freeze2_frame"], outcomes, frames)
    frame["indexer_revision"] = rev
    frame["freeze2_indexer_revision"] = inp["freeze2_indexer_revision"]
    split = assign(frame["members"])
    unconfirmed = [m["repo"] for m in frame["members"] if not m["indexer_confirmed"] or m["status"] != "eligible"]
    gate = labelling_gate(
        "partial", split["status"], split["counts"]["heldout"], split["counts"]["dev"], unconfirmed, min_heldout=split["min_heldout"]
    )
    split["labelling_allowed"] = gate["labelling_allowed"]
    split["indexer_revision"] = rev
    non_exposed = [m["repo"] for m in frame["members"] if not m["design_exposed"]]
    counts = {
        "classified": len(outcomes),
        "partial_frame_candidate": sum(1 for o in outcomes if o["outcome"] == "partial_frame_candidate"),
        "already_frame_member": sum(1 for o in outcomes if o["outcome"] == "already_frame_member"),
        "complete_not_admitted": sum(1 for o in outcomes if o["outcome"] == "complete_not_admitted"),
        "excluded": sum(1 for o in outcomes if o["outcome"] == "excluded"),
        "held": sum(1 for o in outcomes if o["outcome"] == "held"),
        "frame_members": len(frame["members"]),
        "non_exposed_members": len(non_exposed),
        "heldout": split["counts"]["heldout"],
        "dev": split["counts"]["dev"],
    }
    log_entries = exclusion_entries(outcomes, rev, evidence["indexer_records"])
    return {
        "classification-records.continuation.json": {
            "schema": "gateb-corpus-classifications/v2.continuation",
            "indexer_revision": rev,
            "freeze2_indexer_revision": inp["freeze2_indexer_revision"],
            "classification_run_revision": inp["run_revision"],
            "rule": "corpus_v2.classify(): pure function of (indexer record, frame record); no accuracy data, no label opened",
            "records": [o["classification"] for o in outcomes],
        },
        "queue-walk.continuation.json": {
            "schema": "gateb-queue-walk/v2.continuation",
            "indexer_revision": rev,
            "amendment": "docs/engineering/GATE-B-CORPUS-V2-PLAN.md (addendum partial-bucket continuation); docs/corpus/PROTOCOL.md A14",
            "supersedes": "corpus/v2/freeze2/queue-walk.freeze2.json entries coded not-reached-by-stop-rule (that file is kept unchanged)",
            "batches": [{"batch": b["batch"], "entries": list(b["entries"])} for b in inp["batches"]],
            "outcome_mapping": {
                "package-extends-only": "joins the partial frame (non-exposed)",
                "indexer-complete": f"NOT admitted to the complete bucket, logged {COMPLETE_AFTER_STOP}",
                "other": "excluded or held with the stable corpus_v2 code",
            },
            "counts": counts,
            "outcomes": [{k: v for k, v in o.items() if k != "classification"} for o in outcomes],
        },
        "exclusion-log.continuation.json": {
            "schema": "gateb-exclusion-log/v2.continuation",
            "indexer_revision": rev,
            "supersedes": "corpus/v2/freeze2/exclusion-log.freeze2.json (kept unchanged); its not-reached entries are resolved here",
            "entries": log_entries,
            "counts": {"entries": len(log_entries)},
        },
        "partial-frame.continuation.json": frame,
        "partial-split.continuation.json": split,
        "labelling-gate.continuation.json": {
            "schema": "gateb-labelling-gate/v2.continuation",
            "indexer_revision": rev,
            "partial": gate,
            "stop_condition": "repositories only: non-exposed frame members versus the floor of the unchanged split rule",
        },
    }
