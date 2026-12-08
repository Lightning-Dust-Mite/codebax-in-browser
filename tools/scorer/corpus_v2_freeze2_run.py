"""Gate B corpus v2 Freeze 2 driver: collect DATA, run the indexer harness, then build the Freeze 2 files.

    python3 corpus_v2_freeze2_run.py collect <repo_root> <scratch_dir> <indexer_revision> <run_revision>   # network + indexer harness
    python3 corpus_v2_freeze2_run.py build   <repo_root> <indexer_revision> <run_revision>                # pure, from committed records

`collect` needs `pnpm install` in the worktree, the corpus cache (`$CBX_CORPUS_CACHE`, outside git) and token-less network access to
codeload.github.com; it never opens a label or heldout file, runs no scorer and executes nothing from an analysed repository (the harness
only calls `planProjects` over file bytes). It writes the recorded inputs under `docs/engineering/evidence/CIB-153/freeze2/`. `build`
reads only committed files and writes `corpus/v2/freeze2/*.json` (new files; Freeze 1 and v1 files are never written).
"""

import datetime
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import corpus_fetch
from corpus_partial_scan import record_from_tree
from corpus_split import normalize
from corpus_v2 import COMPLETE, sha256_file, workspace_names
from corpus_v2_collect import NetworkLog, collect
from corpus_v2_freeze2 import OUT_DIR, build_outputs, classify_one, dump, key, sha256_path

EVIDENCE_DIR = "docs/engineering/evidence/CIB-153/freeze2"
HARNESS_SRC = f"{EVIDENCE_DIR}/harness.test.ts.txt"
HARNESS_DST = "apps/extension/src/indexer/ts/zzCorpusCheck.test.ts"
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
TARGET_NEW = 9
FREEZE1_MANIFEST = "corpus/v2/PLAN-MANIFEST.v2.json"
INPUT_FILES = (
    "corpus/split-TypeScript.json",
    "corpus/split-TypeScript.v2.json",
    "corpus/v2/partial-frame.v2.json",
    "corpus/v2/expansion-queue-TypeScript.v2.json",
    "corpus/v2/exclusion-log-TypeScript.v2.json",
    FREEZE1_MANIFEST,
)


def load(root: Path, rel: str) -> Any:
    return json.loads((root / rel).read_text(encoding="utf-8"))


def harness_one(root: Path, scratch: Path, full_name: str, sha: str, cache: Path, timeout_s: int = 900) -> dict[str, Any]:
    """Overlay the cached tree and config data in a scratch copy and run `planProjects` over it (vitest harness, data only)."""
    base = corpus_fetch.cache_dir(cache, full_name, sha, "TypeScript")
    ov = scratch / "overlay" / f"{full_name.replace('/', '__')}__{sha}"
    if ov.exists():
        shutil.rmtree(ov)
    shutil.copytree(base / "tree", ov, symlinks=False)
    shutil.copytree(base / "config-data", ov, symlinks=False, dirs_exist_ok=True)
    inp, out = scratch / "in.json", scratch / "out.json"
    inp.write_text(json.dumps([{"repo": full_name, "sha": sha, "tree": str(ov)}]), encoding="utf-8")
    out.unlink(missing_ok=True)
    env = {**os.environ, "CBX_IN": str(inp), "CBX_OUT": str(out)}
    cmd = ["npx", "vitest", "run", "src/indexer/ts/zzCorpusCheck.test.ts", f"--testTimeout={timeout_s * 1000}"]
    r = subprocess.run(cmd, cwd=root / "apps/extension", env=env, capture_output=True, text=True, timeout=timeout_s + 120, check=False)
    shutil.rmtree(ov, ignore_errors=True)
    if r.returncode != 0 or not out.is_file():
        raise RuntimeError(f"harness failed for {full_name}@{sha}: {(r.stdout + r.stderr)[-400:]}")
    rec: dict[str, Any] = json.loads(out.read_text(encoding="utf-8"))[0]
    return rec


def frame_record(full_name: str, sha: str, cache: Path) -> dict[str, Any]:
    base = corpus_fetch.cache_dir(cache, full_name, sha, "TypeScript")
    rec = record_from_tree(full_name, sha, base / "tree")
    rec["workspace_packages"] = workspace_names(base / "config-data")
    return rec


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

    def process(full_name: str, sha: str) -> None:
        k = f"{normalize(full_name)}@{sha}"
        if k in state["indexer"]:
            return
        res = collect(full_name, sha, "TypeScript", cache, today, log, scratch / "tarballs")
        state["collection"][k] = {
            "repo": full_name,
            "sha": sha,
            "tree_was_cached": res["tree_was_cached"],
            "tree_hash": res["tree"]["tree_hash"],
            "tree_files": res["tree"]["files"],
            "tree_bytes": res["tree"]["bytes"],
            "config_data": res["config_data"],
        }
        state["frames"][k] = frame_record(full_name, sha, cache)
        state["indexer"][k] = harness_one(root, scratch, full_name, sha, cache)
        save()
        print(f"done {k} buildPartial={state['indexer'][k]['buildPartial']} reasons={state['indexer'][k]['allReasons']}", flush=True)

    try:
        split_v2 = load(root, "corpus/split-TypeScript.v2.json")
        split_v1 = {normalize(r["full_name"]): r for r in load(root, "corpus/split-TypeScript.json")["repos"]}
        frame_v2 = load(root, "corpus/v2/partial-frame.v2.json")
        targets = [(r["full_name"], r["pinned_sha"]) for r in split_v2["repos"]]
        targets += [(n, split_v1[normalize(n)]["pinned_sha"]) for n in NINE]
        targets += [(m["repo"], m["sha"]) for m in frame_v2["members"] if normalize(m["repo"]) not in {normalize(n) for n in NINE}]
        for name, sha in targets:
            process(name, sha)
        queue = load(root, "corpus/v2/expansion-queue-TypeScript.v2.json")["queue"]
        admitted = 0
        pos = 0
        while admitted < TARGET_NEW and pos < len(queue):
            need = TARGET_NEW - admitted  # never fetch more than the stop rule still needs: no overshoot
            for q in queue[pos : pos + need]:
                process(q["full_name"], q["pinned_sha"])
            pos += need
            idx = {key(*k.split("@")): v for k, v in state["indexer"].items()}
            frames = {key(*k.split("@")): v for k, v in state["frames"].items()}
            admitted = sum(
                1
                for q in queue[:pos]
                if key(q["full_name"], q["pinned_sha"]) in idx
                and classify_one(q["full_name"], q["pinned_sha"], idx, frames, None)["bucket"] == COMPLETE
            )
    finally:
        (root / HARNESS_DST).unlink(missing_ok=True)
        save()
    dump(ev / "indexer-records.json", {"indexer_revision": revision, "run_revision": run_rev, "records": list(state["indexer"].values())})
    dump(ev / "frame-records.json", {"records": list(state["frames"].values())})
    dump(ev / "collection-records.json", {"records": list(state["collection"].values())})
    dump(ev / "network-log.json", {"host": "codeload.github.com", "auth": "none (token-less)", "entries": state["network"]})


def do_build(root: Path, revision: str, run_rev: str) -> None:
    ev = EVIDENCE_DIR
    idx_doc, frames_doc = load(root, f"{ev}/indexer-records.json"), load(root, f"{ev}/frame-records.json")
    if idx_doc["indexer_revision"] != revision:
        raise ValueError("indexer-records.json was produced at a different indexer revision")
    inp = {
        "revision": revision,
        "run_revision": run_rev,
        "target_new": TARGET_NEW,
        "nine": list(NINE),
        "split_v1": load(root, "corpus/split-TypeScript.json"),
        "split_v2": load(root, "corpus/split-TypeScript.v2.json"),
        "frame_v2": load(root, "corpus/v2/partial-frame.v2.json"),
        "queue": load(root, "corpus/v2/expansion-queue-TypeScript.v2.json"),
        "freeze1_exclusions": load(root, "corpus/v2/exclusion-log-TypeScript.v2.json"),
        "indexer": {key(r["repo"], r["sha"]): r for r in idx_doc["records"]},
        "frames": {key(r["repo"], r["sha"]): r for r in frames_doc["records"]},
        "evidence": {"indexer_records": f"{ev}/indexer-records.json"},
    }
    outputs = build_outputs(inp)
    for name, obj in outputs.items():
        dump(root / OUT_DIR / name, obj)
    inputs = {rel: sha256_file(root / rel) for rel in INPUT_FILES}
    recorded = {
        f"{ev}/{n}": sha256_file(root / ev / n)
        for n in ("indexer-records.json", "frame-records.json", "collection-records.json", "network-log.json", "harness.test.ts.txt")
    }
    outs = {f"{OUT_DIR}/{n}": sha256_path(root / OUT_DIR / n) for n in sorted(outputs)}
    dump(
        root / OUT_DIR / "MANIFEST.freeze2.json",
        {
            "schema": "gateb-corpus-freeze2-manifest/v2",
            "plan": "docs/engineering/GATE-B-CORPUS-V2-PLAN.md",
            "indexer_revision": revision,
            "classification_run_revision": run_rev,
            "freeze1_manifest": {
                "path": FREEZE1_MANIFEST,
                "sha256": inputs[FREEZE1_MANIFEST],
                "note": "its v1_inputs_sha256 (including the heldout label and draw files) is cited, not re-hashed: no label file was read",
            },
            "frozen_inputs_sha256": inputs,
            "recorded_inputs_sha256": recorded,
            "outputs_sha256": outs,
            "frozen": "committed before any v2 label, draw or score",
        },
    )


if __name__ == "__main__":
    cmd, root_arg = sys.argv[1], Path(sys.argv[2])
    if cmd == "collect":
        do_collect(root_arg, Path(sys.argv[3]), sys.argv[4], sys.argv[5])
    elif cmd == "build":
        do_build(root_arg, sys.argv[3], sys.argv[4])
    else:
        raise SystemExit(__doc__)
