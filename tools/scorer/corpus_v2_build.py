"""Build the Gate B corpus v2 data files (docs/engineering/GATE-B-CORPUS-V2-PLAN.md). Reads cached TREES AS DATA; labels are never opened.

Usage: python3 corpus_v2_build.py <repo_root> <indexer_revision> <classification_run_revision>
Outputs under `<repo_root>/corpus/`: split-TypeScript.v2.json and v2/*.json. The v1 files are only read (and hashed), never written.
"""

import json
import sys
from pathlib import Path
from typing import Any

from corpus_fetch import cache_tree, default_cache
from corpus_partial_frame import build_frame
from corpus_partial_scan import record_from_tree
from corpus_partial_split import assign
from corpus_split import normalize
from corpus_v2 import (
    COMPLETE,
    EXCLUDED,
    HOLD,
    PARTIAL_MEMBER,
    SALT_EXPANSION,
    SEED_FORMULA_EXPANSION,
    carry_over_split,
    classify,
    expansion_queue,
    sha256_file,
    workspace_names,
)

EVIDENCE = "docs/engineering/evidence/CIB-23/complete-bucket-config-data/results.json"
NINE = (
    "Crosstalk-Solutions/project-nomad",
    "Egonex-AI/Understand-Anything",
    "lerna/lerna",
    "lyswhut/lx-music-desktop",
    "socketio/socket.io",
    "styled-components/styled-components",
    "vadimdemedes/ink",
    "xyflow/xyflow",
    "yangshun/tech-interview-handbook",
)
EXPANSION_TARGET_NEW = 9
V1_INPUTS = (
    "corpus/split-TypeScript.json",
    "corpus/admitted-TypeScript.json",
    "corpus/heldout-draw-plan.json",
    "corpus/heldout/labels-TypeScript.json",
    "corpus/heldout/draw-TypeScript.json",
    "corpus/partial/frame-v1.json",
    "corpus/partial/split-v1.json",
    "corpus/partial/frame-input-v1.json",
    "corpus/eligibility/TypeScript-batch1.json",
    "corpus/eligibility/TypeScript-batch2.json",
    "corpus/candidates/ranking-TypeScript.json",
    EVIDENCE,
    "docs/engineering/evidence/CIB-23/complete-bucket-config-data/manifest.json",
)


def dump(path: Path, obj: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=1, sort_keys=False) + "\n", encoding="utf-8")


def build(root: Path, indexer_rev: str, run_rev: str) -> dict[str, str]:
    load = lambda rel: json.loads((root / rel).read_text(encoding="utf-8"))  # noqa: E731
    split_v1, admitted, results = load("corpus/split-TypeScript.json"), load("corpus/admitted-TypeScript.json"), load(EVIDENCE)
    v1_by_name = {normalize(r["full_name"]): r for r in split_v1["repos"]}
    by_repo = {r["repo"]: r for r in results}
    cache = default_cache()
    classified, frame_records = [], []
    for name in NINE:
        v1 = v1_by_name[normalize(name)]
        base = cache_tree(cache, name, v1["pinned_sha"], "TypeScript").parent
        rec = record_from_tree(name, v1["pinned_sha"], base / "tree")
        rec["workspace_packages"] = workspace_names(base / "config-data")
        frame_records.append(rec)
        c = classify(by_repo[name], rec, exposure="v1-" + v1["split"] + "-complete-bucket-and-pr-311-evidence")
        c["v1_split"] = v1["split"]
        classified.append(c)
    entrants = [c["repo"] for c in classified if c["bucket"] == PARTIAL_MEMBER]
    recl = {
        "schema": "gateb-corpus-reclassification/v2",
        "indexer_revision": indexer_rev,
        "classification_run_revision": run_rev,
        "evidence": EVIDENCE,
        "rule": "tools/scorer/corpus_v2.py classify(): function of (indexer record, frame record); no accuracy data",
        "repos": classified,
        "frame_records": frame_records,
        "counts": {b: sum(1 for c in classified if c["bucket"] == b) for b in (COMPLETE, PARTIAL_MEMBER, HOLD, EXCLUDED)},
    }
    dump(root / "corpus/v2/reclassification-TypeScript.v2.json", recl)

    carried = carry_over_split(split_v1, NINE)
    queue = expansion_queue(
        [load("corpus/eligibility/TypeScript-batch1.json"), load("corpus/eligibility/TypeScript-batch2.json")],
        admitted["admitted"],
        after_rank=admitted["last_rank_examined"],
    )
    dump(
        root / "corpus/split-TypeScript.v2.json",
        {
            "protocol": "docs/corpus/PROTOCOL.md v1 + amendment A13 (corpus v2)",
            "language": "TypeScript",
            "corpus_version": 2,
            "supersedes": "corpus/split-TypeScript.json (kept unchanged as corpus version 1)",
            "status": "COMPLETE_BUCKET_PROVISIONAL: retained repositories still need indexer classification; expansion not run",
            "counts": carried["counts"],
            "repos": carried["repos"],
            "reclassified_out": [
                {"full_name": c["repo"], "v1_split": c["v1_split"], "v2_bucket": c["bucket"], "code": c["code"], "v2_role": "dev_exposed"}
                for c in classified
            ],
        },
    )
    dump(
        root / "corpus/v2/expansion-queue-TypeScript.v2.json",
        {
            "schema": "gateb-complete-expansion-queue/v2",
            "frozen_before": "any classification of a queue member, any label and any score",
            "source": "corpus/eligibility/TypeScript-batch{1,2}.json measured eligible, rank > last v1 rank examined",
            "after_rank": admitted["last_rank_examined"],
            "target_new_complete_repositories": EXPANSION_TARGET_NEW,
            "target_total_complete_repositories": len(carried["repos"]) + EXPANSION_TARGET_NEW,
            "admission_rule": (
                "walk queue in rank order; classify with the indexer; admit COMPLETE until the target is met; "
                "partial-by-package-extends goes to the partial frame; others are logged excluded; "
                "continue the ranking in batches of 20 if the queue is exhausted (PROTOCOL step 4)"
            ),
            "repo_inclusion_probability": (
                "1 for every queue member in rank order up to the stop point, 0 beyond; no random repository sampler"
            ),
            "split_salt": SALT_EXPANSION,
            "split_rule": "first ceil(k/2) of the NEWLY admitted by sha256(salt + lower-cased name) are heldout; v1 assignments untouched",
            "draw_seed_formula": SEED_FORMULA_EXPANSION,
            "queue": queue["queue"],
            "skipped": queue["skipped"],
        },
    )

    exposed = ["sindresorhus/ky", "TanStack/query", "pmndrs/zustand", "unjs/ofetch", *entrants]
    frame_in = load("corpus/partial/frame-input-v1.json")
    frame = build_frame(frame_in["records"] + [r for r in frame_records if r["repo"] in entrants], design_exposed=exposed)
    for m in frame["members"]:
        m["exposure"] = "v1-complete-bucket-and-pr-311-evidence" if m["repo"] in entrants else ("design" if m["design_exposed"] else None)
    frame["schema"] = "gateb-partial-frame/v2"
    frame["indexer_revision"] = indexer_rev
    dump(root / "corpus/v2/partial-frame.v2.json", frame)
    dump(root / "corpus/v2/partial-split.v2.json", assign(frame["members"]))

    excl = []
    for c in classified:
        if c["bucket"] in (HOLD, EXCLUDED):
            excl.append(
                {
                    "repo": c["repo"],
                    "sha": c["sha"],
                    "stage": "reclassification",
                    "bucket_excluded_from": ["complete", "partial-frame"],
                    "code": c["code"],
                    "detail": c.get("detail"),
                    "evidence": EVIDENCE,
                    "indexer_revision": indexer_rev,
                    "rerun_when": "indexer revision changes (for example CIB-143 exact workspace versions)",
                }
            )
    dump(
        root / "corpus/v2/exclusion-log-TypeScript.v2.json",
        {"schema": "gateb-exclusion-log/v2", "indexer_revision": indexer_rev, "entries": excl},
    )
    hashes = {rel: sha256_file(root / rel) for rel in V1_INPUTS}
    outs = [
        "corpus/split-TypeScript.v2.json",
        "corpus/v2/reclassification-TypeScript.v2.json",
        "corpus/v2/expansion-queue-TypeScript.v2.json",
        "corpus/v2/partial-frame.v2.json",
        "corpus/v2/partial-split.v2.json",
        "corpus/v2/exclusion-log-TypeScript.v2.json",
    ]
    hashes_out = {rel: sha256_file(root / rel) for rel in outs}
    dump(
        root / "corpus/v2/PLAN-MANIFEST.v2.json",
        {
            "schema": "gateb-corpus-plan-manifest/v2",
            "plan": "docs/engineering/GATE-B-CORPUS-V2-PLAN.md",
            "indexer_revision": indexer_rev,
            "classification_run_revision": run_rev,
            "v1_inputs_sha256": hashes,
            "v2_outputs_sha256": hashes_out,
            "frozen": "this manifest is committed before any v2 label or score; its own hash is the commit that adds it",
        },
    )
    return hashes_out


if __name__ == "__main__":
    print(json.dumps(build(Path(sys.argv[1]), sys.argv[2], sys.argv[3]), indent=1))
