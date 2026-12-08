"""Gate B partial-bucket continuation driver: collect DATA, run the indexer harness, then build the continuation files (CIB-153).

    python3 corpus_v2_continuation_run.py collect  <repo_root> <scratch_dir> <indexer_revision> <run_revision>   # network + indexer harness
    python3 corpus_v2_continuation_run.py build    <repo_root> <indexer_revision> <run_revision>                # pure, from committed records
    python3 corpus_v2_continuation_run.py manifest <repo_root> <indexer_revision> <run_revision>                # hash every committed input/output

`collect` reuses the Freeze 2 collector (`corpus_v2_collect`: token-less codeload reads at the pinned sha, 2 s pacing, caps, abort after 2
consecutive 403/429, safe extraction) and the Freeze 2 `planProjects` harness; it needs `pnpm install` in the worktree, the corpus cache
(`$CBX_CORPUS_CACHE`, outside git) and network access to codeload.github.com. It never opens a label or heldout file, runs no scorer and
executes nothing from an analysed repository. `build` reads only committed files and writes NEW files under `corpus/v2/continuation/`
(Freeze 1, Freeze 2 and v1 files are never written). Batch 1 is derived from the Freeze 2 queue walk; a later batch N is read from
`corpus/v2/continuation/batch-N.announce.json`, which must be committed BEFORE its classification.
"""

import datetime
import json
import shutil
import sys
from pathlib import Path
from typing import Any

import corpus_fetch
from corpus_split import normalize
from corpus_v2 import sha256_file
from corpus_v2_collect import NetworkLog, collect
from corpus_v2_continuation import OUT_DIR, batch_entries_from_freeze2, build_outputs
from corpus_v2_freeze2 import dump, key
from corpus_v2_freeze2_run import HARNESS_DST, HARNESS_SRC, frame_record, harness_one, load

EVIDENCE_DIR = "docs/engineering/evidence/CIB-153/continuation"
FREEZE2_DIR = "corpus/v2/freeze2"
FREEZE2_REVISION = "6a7e3bad32fa3c65b9533f351624d9c1cf0a8139"
MANIFEST = f"{OUT_DIR}/MANIFEST.continuation.json"


def batches(root: Path) -> list[dict[str, Any]]:
    """Batch 1 (the 19 unreached queue members) plus every announced later batch, in order."""
    out: list[dict[str, Any]] = [{"batch": 1, "entries": batch_entries_from_freeze2(load(root, f"{FREEZE2_DIR}/queue-walk.freeze2.json"))}]
    n = 2
    while (root / OUT_DIR / f"batch-{n}.announce.json").is_file():
        out.append({"batch": n, "entries": load(root, f"{OUT_DIR}/batch-{n}.announce.json")["entries"]})
        n += 1
    return out


def do_collect(root: Path, scratch: Path, revision: str, run_rev: str) -> None:
    cache = corpus_fetch.default_cache()
    ev = root / EVIDENCE_DIR
    ev.mkdir(parents=True, exist_ok=True)
    scratch.mkdir(parents=True, exist_ok=True)
    state_path = scratch / "state.json"
    state: dict[str, Any] = (
        json.loads(state_path.read_text()) if state_path.is_file() else {"indexer": {}, "frames": {}, "collection": {}, "network": []}
    )
    log = NetworkLog()
    log.entries = list(state["network"])
    today = datetime.datetime.now(datetime.UTC).date()
    shutil.copyfile(root / HARNESS_SRC, root / HARNESS_DST)

    def save() -> None:
        state["network"] = log.entries
        state_path.write_text(json.dumps(state), encoding="utf-8")

    try:
        for b in batches(root):
            for q in b["entries"]:
                name, sha = q["full_name"], q["pinned_sha"]
                k = f"{normalize(name)}@{sha}"
                if k in state["indexer"]:
                    continue
                res = collect(name, sha, "TypeScript", cache, today, log, scratch / "tarballs")
                state["collection"][k] = {
                    "repo": name,
                    "sha": sha,
                    "batch": b["batch"],
                    "tree_was_cached": res["tree_was_cached"],
                    "tree_hash": res["tree"]["tree_hash"],
                    "tree_files": res["tree"]["files"],
                    "tree_bytes": res["tree"]["bytes"],
                    "config_data": res["config_data"],
                }
                state["frames"][k] = frame_record(name, sha, cache)
                state["indexer"][k] = harness_one(root, scratch, name, sha, cache)
                save()
                print(f"done {k} buildPartial={state['indexer'][k]['buildPartial']} reasons={state['indexer'][k]['allReasons']}", flush=True)
    finally:
        (root / HARNESS_DST).unlink(missing_ok=True)
        save()
    dump(ev / "indexer-records.json", {"indexer_revision": revision, "run_revision": run_rev, "records": list(state["indexer"].values())})
    dump(ev / "frame-records.json", {"records": list(state["frames"].values())})
    dump(ev / "collection-records.json", {"records": list(state["collection"].values())})
    dump(ev / "network-log.json", {"host": "codeload.github.com", "auth": "none (token-less)", "entries": state["network"]})


def build_input(root: Path, revision: str, run_rev: str) -> dict[str, Any]:
    idx_doc = load(root, f"{EVIDENCE_DIR}/indexer-records.json")
    frames_doc = load(root, f"{EVIDENCE_DIR}/frame-records.json")
    if idx_doc["indexer_revision"] != revision:
        raise ValueError("indexer-records.json was produced at a different indexer revision")
    return {
        "revision": revision,
        "freeze2_indexer_revision": FREEZE2_REVISION,
        "run_revision": run_rev,
        "batches": batches(root),
        "freeze2_frame": load(root, f"{FREEZE2_DIR}/partial-frame.freeze2.json"),
        "indexer": {key(r["repo"], r["sha"]): r for r in idx_doc["records"]},
        "frames": {key(r["repo"], r["sha"]): r for r in frames_doc["records"]},
        "evidence": {"indexer_records": f"{EVIDENCE_DIR}/indexer-records.json"},
    }


def do_build(root: Path, revision: str, run_rev: str) -> None:
    for name, obj in build_outputs(build_input(root, revision, run_rev)).items():
        dump(root / OUT_DIR / name, obj)


def do_manifest(root: Path, revision: str, run_rev: str) -> None:
    ev, out = root / EVIDENCE_DIR, root / OUT_DIR
    freeze2 = sorted(p for p in (root / FREEZE2_DIR).glob("*.json"))
    recorded = sorted(p for p in ev.glob("*") if p.is_file())
    outputs = sorted(p for p in out.glob("*.json") if p.name != Path(MANIFEST).name)
    rel = lambda p: p.relative_to(root).as_posix()  # noqa: E731
    dump(
        root / MANIFEST,
        {
            "schema": "gateb-corpus-continuation-manifest/v1",
            "plan": "docs/engineering/GATE-B-CORPUS-V2-PLAN.md",
            "protocol_amendment": "docs/corpus/PROTOCOL.md A14",
            "indexer_revision": revision,
            "freeze2_indexer_revision": FREEZE2_REVISION,
            "classification_run_revision": run_rev,
            "freeze2_files_sha256": {rel(p): sha256_file(p) for p in freeze2},
            "freeze2_note": "cited and re-hashed to show the Freeze 2 outputs are unchanged; no label or heldout file was read",
            "recorded_inputs_sha256": {rel(p): sha256_file(p) for p in recorded},
            "outputs_sha256": {rel(p): sha256_file(p) for p in outputs},
            "frozen": "committed before any v2 label, draw or score; labelling_allowed stays false",
        },
    )


if __name__ == "__main__":
    cmd, root_arg = sys.argv[1], Path(sys.argv[2])
    if cmd == "collect":
        do_collect(root_arg, Path(sys.argv[3]), sys.argv[4], sys.argv[5])
    elif cmd == "build":
        do_build(root_arg, sys.argv[3], sys.argv[4])
    elif cmd == "manifest":
        do_manifest(root_arg, sys.argv[3], sys.argv[4])
    else:
        raise SystemExit(__doc__)
