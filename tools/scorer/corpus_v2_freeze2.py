"""Gate B corpus v2, FREEZE 2: the rule outputs (admitted complete list and split, partial frame and split, exclusion log, manifest).

See docs/engineering/GATE-B-CORPUS-V2-PLAN.md sections 2 and 6. Everything here is a PURE function of recorded data:
indexer records (`planProjects` output at one recorded revision), frame records (tsconfig `extends` facts plus workspace package names of
the pinned tree) and the frozen Freeze 1 / v1 files. No label, heldout file, accuracy datum or scorer output is an input; nothing is
fetched here (collection is `corpus_v2_collect.py`) and nothing from an analysed repository is executed. The same inputs always give the
same outputs; a different indexer revision needs a new run and a new dated record. Freeze 1 and v1 files are only read, never written.
"""

import hashlib
import json
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

from corpus_partial_frame import build_frame
from corpus_partial_split import assign
from corpus_split import normalize
from corpus_v2 import (
    COMPLETE,
    EXCLUDED,
    PARTIAL_MEMBER,
    SALT_EXPANSION,
    SEED_FORMULA_EXPANSION,
    classify,
    expansion_rank_key,
    split_expansion,
)

SCHEMA = "gateb-corpus-freeze2/v2"
OUT_DIR = "corpus/v2/freeze2"
DESIGN_EXPOSED = ("sindresorhus/ky", "TanStack/query", "pmndrs/zustand", "unjs/ofetch")
MIN_HELDOUT_COMPLETE = 8
NOT_REACHED = "not-reached-by-stop-rule"

Key = tuple[str, str]


def key(repo: str, sha: str) -> Key:
    return (normalize(repo), sha)


class MissingRecord(KeyError):
    """No indexer or frame record exists for a repository the rules need; the run is incomplete, never guessed."""


def lookup(records: Mapping[Key, Mapping[str, Any]], repo: str, sha: str, what: str) -> Mapping[str, Any]:
    try:
        return records[key(repo, sha)]
    except KeyError as e:
        raise MissingRecord(f"no {what} record for {repo}@{sha}") from e


def classify_one(
    repo: str, sha: str, indexer: Mapping[Key, Mapping[str, Any]], frames: Mapping[Key, Mapping[str, Any]], exposure: str | None
) -> dict[str, Any]:
    c = classify(lookup(indexer, repo, sha, "indexer"), lookup(frames, repo, sha, "frame"), exposure=exposure)
    c["repo"] = repo
    return c


def walk_queue(
    queue: Sequence[Mapping[str, Any]], target: int, classify_entry: Callable[[Mapping[str, Any]], dict[str, Any]]
) -> dict[str, Any]:
    """Admission walk in rank order: admit the first `target` queue members the indexer classifies complete; later members are not reached.

    `classify_entry` is only called for reached members (so a driver can fetch lazily). Partial-by-package-extends goes to the partial
    frame, everything else is excluded with its code. The stop point never depends on a label or metric. An exhausted queue is reported
    with its shortfall, never padded.
    """
    outcomes: list[dict[str, Any]] = []
    admitted: list[str] = []
    for q in queue:
        base = {k: q[k] for k in ("rank", "full_name", "pinned_sha")}
        if len(admitted) >= target:
            outcomes.append({**base, "outcome": "not_reached", "code": NOT_REACHED, "classification": None})
            continue
        c = classify_entry(q)
        if c["bucket"] == COMPLETE:
            admitted.append(q["full_name"])
            outcomes.append({**base, "outcome": "admitted_complete", "code": c["code"], "classification": c})
        elif c["bucket"] == PARTIAL_MEMBER:
            outcomes.append({**base, "outcome": "partial_frame_candidate", "code": c["code"], "classification": c})
        else:
            outcomes.append({**base, "outcome": "excluded" if c["bucket"] == EXCLUDED else "held", "code": c["code"], "classification": c})
    reached = [o for o in outcomes if o["outcome"] != "not_reached"]
    return {
        "target_new_complete": target,
        "admitted": admitted,
        "shortfall": max(0, target - len(admitted)),
        "queue_exhausted": len(admitted) < target,
        "stop_rank": next((o["rank"] for o in reversed(reached) if o["outcome"] == "admitted_complete"), None)
        if len(admitted) >= target
        else None,
        "outcomes": outcomes,
    }


def labelling_gate(
    bucket: str, split_status: str, heldout: int, dev: int, unconfirmed: Sequence[str], *, min_heldout: int, review_recorded: bool = False
) -> dict[str, Any]:
    """`labelling_allowed` is true only when every structural condition holds AND the independent statistical review is recorded."""
    shortfall: list[str] = []
    if split_status != "SUFFICIENT":
        shortfall.append(f"split {split_status}")
    if heldout < min_heldout:
        shortfall.append(f"heldout {heldout} < {min_heldout} (short by {min_heldout - heldout})")
    if unconfirmed:
        shortfall.append(f"members without indexer confirmation at the recorded revision: {sorted(unconfirmed)}")
    frame_ok = not shortfall
    if frame_ok and not review_recorded:
        shortfall.append("independent statistical review NOT_RUN (plan section 6: required before draws, blind labelling and scoring)")
    return {
        "bucket": bucket,
        "frame_conditions_met": frame_ok,
        "labelling_allowed": frame_ok and review_recorded,
        "counts": {"heldout": heldout, "dev": dev},
        "shortfall": shortfall,
        "not_run": ["new heldout draws", "blind labelling", "scoring", "human spot-check (CIB-33)"],
    }


def exclusion_entry(
    c: Mapping[str, Any], stage: str, excluded_from: list[str], evidence: str, revision: str, rerun_when: str, **extra: Any
) -> dict[str, Any]:
    return {
        "repo": c["repo"],
        "sha": c["sha"],
        "stage": stage,
        "bucket_excluded_from": excluded_from,
        "code": c["code"],
        "detail": c.get("detail"),
        "evidence": evidence,
        "indexer_revision": revision,
        "rerun_when": rerun_when,
        **extra,
    }


def build_outputs(inp: Mapping[str, Any]) -> dict[str, Any]:
    """All Freeze 2 outputs from the recorded inputs. Pure. Keys are file names under `corpus/v2/freeze2/`.

    `inp`: revision (indexer sha), run_revision, split_v1, split_v2, frame_v2, queue, nine (names), indexer (Key -> record),
    frames (Key -> record), freeze1_exclusions, evidence paths, plan_manifest_sha256, target_new.
    """
    rev, evidence, idx, frames = inp["revision"], inp["evidence"], inp["indexer"], inp["frames"]
    v1_by_name = {normalize(r["full_name"]): r for r in inp["split_v1"]["repos"]}
    nine = {normalize(n) for n in inp["nine"]}
    classifications: list[dict[str, Any]] = []
    exclusions: list[dict[str, Any]] = []
    frame_candidates: list[dict[str, Any]] = []  # classification dicts of PARTIAL_MEMBER repositories with origin
    complete: list[dict[str, Any]] = []

    def place_partial(c: dict[str, Any], origin: str, exposed: bool) -> None:
        frame_candidates.append({**c, "origin": origin, "exposed": exposed})

    # 1. The 31 retained v1 complete-bucket repositories: frozen v1 assignment, classified at the recorded revision.
    for r in inp["split_v2"]["repos"]:
        c = classify_one(r["full_name"], r["pinned_sha"], idx, frames, "v1-" + r["split"] + "-complete-bucket")
        c["stage"], c["v1_split"] = "retained-complete", r["split"]
        classifications.append(c)
        if c["bucket"] == COMPLETE:
            complete.append(
                {
                    "full_name": r["full_name"],
                    "pinned_sha": r["pinned_sha"],
                    "split": r["split"],
                    "role": "v1_frozen",
                    "origin": "v1-retained",
                    "v1_rank": r["rank"],
                }
            )
            continue
        exclusions.append(
            exclusion_entry(
                c,
                "retained-classification",
                ["complete"],
                evidence["indexer_records"],
                rev,
                "indexer revision changes",
                v1_split=r["split"],
            )
        )
        if c["bucket"] == PARTIAL_MEMBER:
            place_partial(c, "retained-reclassified", True)  # v1 complete-bucket member (studied, v1-labelled when heldout): dev-exposed

    # 2. The nine reclassified in Freeze 1: re-run at the same revision; a complete result returns as dev_exposed (plan section 3).
    for name in inp["nine"]:
        v1 = v1_by_name[normalize(name)]
        c = classify_one(name, v1["pinned_sha"], idx, frames, "v1-" + v1["split"] + "-complete-bucket-and-pr-311-evidence")
        c["stage"], c["v1_split"] = "nine-rerun", v1["split"]
        classifications.append(c)
        if c["bucket"] == COMPLETE:
            complete.append(
                {
                    "full_name": name,
                    "pinned_sha": v1["pinned_sha"],
                    "split": "dev",
                    "role": "dev_exposed",
                    "origin": "v1-nine-returned",
                    "v1_rank": v1["rank"],
                    "v1_split": v1["split"],
                }
            )
        elif c["bucket"] == PARTIAL_MEMBER:
            place_partial(c, "nine-entrant", True)
        else:
            exclusions.append(
                exclusion_entry(
                    c,
                    "reclassification",
                    ["complete", "partial-frame"],
                    evidence["indexer_records"],
                    rev,
                    "indexer revision changes",
                    v1_split=v1["split"],
                )
            )

    # 3. The v1 partial-frame members (their trees were never cached before): indexer confirmation at the recorded revision.
    frame_v1 = [m for m in inp["frame_v2"]["members"] if normalize(m["repo"]) not in nine]
    for m in frame_v1:
        exposed = normalize(m["repo"]) in {normalize(n) for n in DESIGN_EXPOSED}
        c = classify_one(m["repo"], m["sha"], idx, frames, "design" if exposed else None)
        c["stage"] = "v1-frame-confirmation"
        classifications.append(c)
        if c["bucket"] == PARTIAL_MEMBER:
            place_partial(c, "v1-frame", exposed)
        else:
            exclusions.append(
                exclusion_entry(c, "frame-confirmation", ["partial-frame"], evidence["indexer_records"], rev, "indexer revision changes")
            )

    # 4. Expansion: queue walk in rank order up to the stop rule.
    def by_queue(q: Mapping[str, Any]) -> dict[str, Any]:
        c = classify_one(q["full_name"], q["pinned_sha"], idx, frames, None)
        c["stage"], c["queue_rank"] = "queue", q["rank"]
        return c

    walk = walk_queue(inp["queue"]["queue"], inp["target_new"], by_queue)
    admitted_names = {normalize(n) for n in walk["admitted"]}
    for o in walk["outcomes"]:
        c = o["classification"]
        if c is None:
            exclusions.append(
                {
                    "repo": o["full_name"],
                    "sha": o["pinned_sha"],
                    "stage": "queue-classification",
                    "bucket_excluded_from": ["complete"],
                    "code": NOT_REACHED,
                    "detail": None,
                    "evidence": "corpus/v2/expansion-queue-TypeScript.v2.json",
                    "indexer_revision": rev,
                    "rerun_when": "never classified: the stop rule fired first",
                }
            )
            continue
        classifications.append(c)
        if o["outcome"] == "admitted_complete":
            complete.append(
                {
                    "full_name": o["full_name"],
                    "pinned_sha": o["pinned_sha"],
                    "split": None,
                    "role": "v2_expansion",
                    "origin": "v2-expansion",
                    "queue_rank": o["rank"],
                }
            )
        elif o["outcome"] == "partial_frame_candidate":
            if normalize(o["full_name"]) not in {normalize(f["repo"]) for f in frame_candidates}:
                place_partial(c, "queue-entrant", False)
            exclusions.append(
                exclusion_entry(
                    c,
                    "queue-classification",
                    ["complete"],
                    evidence["indexer_records"],
                    rev,
                    "indexer revision changes",
                    placed_in="partial-frame",
                )
            )
        else:
            exclusions.append(
                exclusion_entry(
                    c, "queue-classification", ["complete", "partial-frame"], evidence["indexer_records"], rev, "indexer revision changes"
                )
            )

    # A repository admitted to the complete bucket is never also a frame member (placed once, by the indexer).
    placed_twice = sorted(normalize(f["repo"]) for f in frame_candidates if normalize(f["repo"]) in admitted_names)
    frame_candidates = [f for f in frame_candidates if normalize(f["repo"]) not in admitted_names]
    for repo in placed_twice:
        exclusions.append(
            {
                "repo": repo,
                "sha": None,
                "stage": "frame-placement",
                "bucket_excluded_from": ["partial-frame"],
                "code": "placed-in-complete-by-indexer",
                "detail": None,
                "evidence": evidence["indexer_records"],
                "indexer_revision": rev,
                "rerun_when": "indexer revision changes",
            }
        )

    # 5. Complete split: v1 frozen + returned nine (dev) + the new admissions split among themselves by the plan salt.
    new_split = split_expansion(walk["admitted"])
    for e in complete:
        if e["origin"] == "v2-expansion":
            e["split"] = new_split[normalize(e["full_name"])]
            e["rank_key"] = expansion_rank_key(e["full_name"])
    complete.sort(key=lambda e: (e["origin"], e.get("v1_rank") or e.get("queue_rank") or 0))
    c_heldout = sum(1 for e in complete if e["split"] == "heldout")
    c_dev = sum(1 for e in complete if e["split"] == "dev")
    c_status = "SUFFICIENT" if c_heldout >= MIN_HELDOUT_COMPLETE else "INSUFFICIENT"

    # 6. Partial frame and split (unchanged rule gateb-partial-split/v1).
    exposed_names = [f["repo"] for f in frame_candidates if f["exposed"]]
    frame_records = [lookup(frames, f["repo"], f["sha"], "frame") for f in frame_candidates]
    frame = build_frame(frame_records, design_exposed=exposed_names)
    origin = {normalize(f["repo"]): f for f in frame_candidates}
    for m in frame["members"]:
        f = origin[normalize(m["repo"])]
        m["origin"], m["exposure"] = f["origin"], (f["exposure"] or ("design" if m["design_exposed"] else None))
        m["indexer_confirmed"] = bool(f.get("indexer_confirmed"))
        m["indexer_reasons"] = f["indexer_reasons"]
    frame["schema"], frame["indexer_revision"] = "gateb-partial-frame/v2.freeze2", rev
    split = assign(frame["members"])
    unconfirmed = [m["repo"] for m in frame["members"] if not m["indexer_confirmed"] or m["status"] != "eligible"]
    gate_partial = labelling_gate(
        "partial", split["status"], split["counts"]["heldout"], split["counts"]["dev"], unconfirmed, min_heldout=split["min_heldout"]
    )
    split["labelling_allowed"] = gate_partial["labelling_allowed"]
    split["indexer_revision"] = rev
    unconfirmed_c = [
        e["full_name"] for e in complete if not any(c["repo"] == e["full_name"] and c["bucket"] == COMPLETE for c in classifications)
    ]
    gate_complete = labelling_gate("complete", c_status, c_heldout, c_dev, unconfirmed_c, min_heldout=MIN_HELDOUT_COMPLETE)

    # 7. Exclusion log: the Freeze 1 entries carried (never deleted) with their re-run result, then the Freeze 2 entries.
    by_repo = {c["repo"]: c for c in classifications if c["stage"] == "nine-rerun"}
    carried: list[dict[str, Any]] = []
    for e in inp["freeze1_exclusions"]["entries"]:
        c = by_repo[e["repo"]]
        carried.append(
            {
                **e,
                "status": "resolved" if c["bucket"] == COMPLETE else "carried",
                "rerun_result": {"indexer_revision": rev, "bucket": c["bucket"], "code": c["code"]},
            }
        )
    counts = {"complete": len(complete), "partial_frame": len(frame["members"]), "exclusions_new": len(exclusions)}
    return {
        "classification-records.freeze2.json": {
            "schema": "gateb-corpus-classifications/v2.freeze2",
            "indexer_revision": rev,
            "classification_run_revision": inp["run_revision"],
            "rule": "corpus_v2.classify(): pure function of (indexer record, frame record); no accuracy data, no label opened",
            "records": classifications,
        },
        "queue-walk.freeze2.json": {
            "schema": "gateb-queue-walk/v2.freeze2",
            "indexer_revision": rev,
            "queue": "corpus/v2/expansion-queue-TypeScript.v2.json",
            "stop_rule": "admit the first 9 queue members in rank order that the indexer classifies complete; later ones are not reached",
            "split_salt": SALT_EXPANSION,
            "draw_seed_formula": SEED_FORMULA_EXPANSION,
            **{k: v for k, v in walk.items() if k != "outcomes"},
            "outcomes": [{k: v for k, v in o.items() if k != "classification"} for o in walk["outcomes"]],
        },
        "complete-split.freeze2.json": {
            "schema": "gateb-complete-split/v2.freeze2",
            "indexer_revision": rev,
            "status": c_status,
            "rule": "v1 assignments frozen (never re-ranked); re-qualifying nine return as dev_exposed; new ones split among themselves "
            "by sha256(salt + lower-cased name), first ceil(k/2) heldout",
            "counts": {"heldout": c_heldout, "dev": c_dev, "total": len(complete)},
            "repos": complete,
        },
        "partial-frame.freeze2.json": frame,
        "partial-split.freeze2.json": split,
        "labelling-gate.freeze2.json": {
            "schema": "gateb-labelling-gate/v2.freeze2",
            "indexer_revision": rev,
            "complete": gate_complete,
            "partial": gate_partial,
        },
        "exclusion-log.freeze2.json": {
            "schema": "gateb-exclusion-log/v2.freeze2",
            "indexer_revision": rev,
            "supersedes": "corpus/v2/exclusion-log-TypeScript.v2.json (kept unchanged)",
            "carried_freeze1_entries": carried,
            "entries": exclusions,
            "counts": counts,
        },
    }


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_path(path: Path) -> str:
    return sha256_bytes(path.read_bytes())


def dump(path: Path, obj: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=1, sort_keys=False) + "\n", encoding="utf-8")
