"""Driver of the OUTCOME-BLIND served-site feasibility count (CIB-153 continuation, PROTOCOL A14).

    python3 corpus_v2_feasibility_run.py cells <repo_root> <scratch_dir> <indexer_revision>   # site frames + served flags
    python3 corpus_v2_feasibility_run.py build <repo_root> <indexer_revision>                 # pure, from the committed cell counts

`cells` needs the cached trees of the final partial-frame members (`$CBX_CORPUS_CACHE`, fetched by the continuation/Freeze 2 collectors),
`pnpm install` in the worktree and `TS_MODULE_DIR` (a directory holding a `typescript` 5.x package; default `apps/extension/node_modules`).
For each member it (1) enumerates the identifier sites of the corpus site frame (`ts_facts.ts`, the frame of `corpus_partial_sample`),
(2) runs the UNCHANGED `indexSnapshot` (Tier A fold) over the cached tree overlaid with its config data and records which sites it serves
and at which target, and (3) writes only per repository-by-kind-group COUNTS (sites, served sites, multiplicities of distinct served
targets). It reads no
label, draws nothing, scores nothing and executes nothing from an analysed repository (files are only parsed). Served flags are engine
output used for COUNTING ONLY; correctness is never evaluated and no count here is an accuracy or precision/recall claim.
"""

import json
import os
import shutil
import subprocess
import sys
from collections import Counter
from pathlib import Path
from typing import Any

import corpus_fetch
from corpus_partial_sample import KIND_GROUP
from corpus_pipeline import screen_files
from corpus_split import normalize
from corpus_ts_run import ts_repo_facts
from corpus_v2 import sha256_file
from corpus_v2_feasibility import GROUPS, feasibility
from corpus_v2_freeze2 import dump
from corpus_v2_freeze2_run import load

EVIDENCE_DIR = "docs/engineering/evidence/CIB-153/continuation"
OUT_DIR = "corpus/v2/continuation"
HARNESS_SRC = f"{EVIDENCE_DIR}/served-harness.test.ts.txt"
HARNESS_DST = "apps/extension/src/indexer/ts/zzServedCheck.test.ts"
CELLS_FILE = f"{EVIDENCE_DIR}/served-cells.json"
OUT_FILE = f"{OUT_DIR}/served-feasibility.continuation.json"


def members(root: Path) -> list[dict[str, Any]]:
    frame = load(root, f"{OUT_DIR}/partial-frame.continuation.json")
    split = load(root, f"{OUT_DIR}/partial-split.continuation.json")["assignments"]
    return [{"repo": m["repo"], "sha": m["sha"], "split": split[normalize(m["repo"])]} for m in frame["members"]]


def utf16_col(line_text: str, col_cp: int) -> int:
    """UTF-16 offset of the code-point offset `col_cp` in `line_text` (indexer shards count UTF-16 units, `ts_facts` code points)."""
    return len(line_text[:col_cp].encode("utf-16-le")) // 2


def run_served(root: Path, scratch: Path, repo: str, sha: str, cache: Path, timeout_s: int = 1500) -> dict[str, Any]:
    base = corpus_fetch.cache_dir(cache, repo, sha, "TypeScript")
    ov = scratch / "overlay" / f"{repo.replace('/', '__')}__{sha}"
    if ov.exists():
        shutil.rmtree(ov)
    shutil.copytree(base / "tree", ov, symlinks=False)
    shutil.copytree(base / "config-data", ov, symlinks=False, dirs_exist_ok=True)
    inp, out = scratch / "served-in.json", scratch / "served-out.json"
    inp.write_text(json.dumps([{"repo": repo, "sha": sha, "tree": str(ov)}]), encoding="utf-8")
    out.unlink(missing_ok=True)
    env = {**os.environ, "CBX_IN": str(inp), "CBX_OUT": str(out), "NODE_OPTIONS": "--max-old-space-size=8192"}
    cmd = ["npx", "vitest", "run", "src/indexer/ts/zzServedCheck.test.ts", f"--testTimeout={timeout_s * 1000}"]
    r = subprocess.run(cmd, cwd=root / "apps/extension", env=env, capture_output=True, text=True, timeout=timeout_s + 120, check=False)
    shutil.rmtree(ov, ignore_errors=True)
    if r.returncode != 0 or not out.is_file():
        raise RuntimeError(f"served harness failed for {repo}@{sha}: {(r.stdout + r.stderr)[-400:]}")
    res: dict[str, Any] = json.loads(out.read_text(encoding="utf-8"))[0]
    return res


def count_repo(tree: Path, files: list[str], sites: list[dict[str, Any]], served: list[list[Any]]) -> dict[str, Any]:
    """Join the site frame with the served cells and reduce to counts per kind group. Pure given its inputs (reads source lines)."""
    by_pos: dict[tuple[str, int, int], tuple[str, int, int]] = {(s[0], s[1], s[2]): (s[3], s[4], s[5]) for s in served}
    lines: dict[str, list[str]] = {}
    n_cells: dict[str, int] = {g: 0 for g in GROUPS}
    s_cells: dict[str, int] = {g: 0 for g in GROUPS}
    per_target: dict[tuple[str, int, int], Counter[str]] = {}
    matched = 0
    for s in sites:
        f = s["file"]
        if f not in lines:
            lines[f] = (tree / f).read_text(encoding="utf-8", errors="replace").split("\n")
        text = lines[f][s["line"] - 1]
        group = KIND_GROUP[s["kind"]]
        n_cells[group] += 1
        tgt = by_pos.get((f, s["line"], utf16_col(text, s["col_cp"])))
        if tgt is not None:
            matched += 1
            s_cells[group] += 1
            per_target.setdefault(tgt, Counter())[group] += 1
    vectors: Counter[tuple[int, ...]] = Counter(tuple(c.get(g, 0) for g in GROUPS) for c in per_target.values())
    return {
        "cells": {g: {"N": n_cells[g], "S": s_cells[g]} for g in GROUPS},
        "target_vectors": [[*v, n] for v, n in sorted(vectors.items())],
        "frame_files": len(files),
        "frame_sites": len(sites),
        "served_cells_total": len(served),
        "served_cells_matched_to_a_frame_site": matched,
        "served_cells_without_a_frame_site": len(served) - matched,
    }


def do_cells(root: Path, scratch: Path, revision: str) -> None:
    cache = corpus_fetch.default_cache()
    ts_dir = Path(os.environ.get("TS_MODULE_DIR", str(root / "apps/extension/node_modules")))
    scratch.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(root / HARNESS_SRC, root / HARNESS_DST)
    rows: list[dict[str, Any]] = []
    try:
        for m in members(root):
            tree = corpus_fetch.cache_dir(cache, m["repo"], m["sha"], "TypeScript") / "tree"
            files, _excluded = screen_files(tree, corpus_fetch.kept_files(tree, "TypeScript"))
            facts = ts_repo_facts(tree, files, ts_dir)
            res = run_served(root, scratch, m["repo"], m["sha"], cache)
            counted = count_repo(tree, files, facts["sites"], res["served"])
            cov = res.get("coverage") or {}
            rows.append(
                {
                    "repo": m["repo"],
                    "sha": m["sha"],
                    "split": m["split"],
                    "indexer": {"status": res["status"], "tierA": res["tierA"], "ms": res["ms"], "files": res["files"]},
                    "coverage": {k: cov.get(k) for k in ("occurrences", "limits", "tierA", "partialConfigs", "configs")},
                    "shard_occurrences": res["shardOccurrences"],
                    "shard_served": res["shardServed"],
                    **counted,
                }
            )
            print(
                f"done {m['repo']} split={m['split']} status={res['status']} tierA={res['tierA']} "
                f"sites={counted['frame_sites']} served={sum(c['S'] for c in counted['cells'].values())} ms={res['ms']}",
                flush=True,
            )
    finally:
        (root / HARNESS_DST).unlink(missing_ok=True)
    dump(
        root / CELLS_FILE,
        {
            "schema": "gateb-served-cells/v1",
            "indexer_revision": revision,
            "note": "STRUCTURE ONLY: counts of frame sites, sites served by the unchanged Tier A engine and multiplicities of distinct "
            "served targets per repository-by-kind-group cell. No label, correctness, draw or score. Engine flags are counted only.",
            "tree_basis": "cached corpus tree (TypeScript sources and tsconfig files) overlaid with its config data; "
            "indexSnapshot inputComplete=true, default time budget",
            "repos": rows,
        },
    )


def do_build(root: Path, revision: str) -> None:
    doc = load(root, CELLS_FILE)
    if doc["indexer_revision"] != revision:
        raise ValueError("served-cells.json was produced at a different indexer revision")
    pick = lambda split: [  # noqa: E731
        {"repo": r["repo"], "cells": r["cells"], "target_vectors": r["target_vectors"]} for r in doc["repos"] if r["split"] == split
    ]
    result = feasibility(pick("heldout"), pick("dev"))
    result["indexer_revision"] = revision
    result["inputs"] = {CELLS_FILE: sha256_file(root / CELLS_FILE)}
    result["per_repository"] = [
        {
            "repo": r["repo"],
            "split": r["split"],
            "indexer_status": r["indexer"]["status"],
            "tierA_eligible_build": r["indexer"]["tierA"],
            "cells": r["cells"],
            "distinct_served_targets": sum(v[len(GROUPS)] for v in r["target_vectors"]),
            "shard_occurrences": r["shard_occurrences"],
        }
        for r in doc["repos"]
    ]
    dump(root / OUT_FILE, result)


if __name__ == "__main__":
    cmd, root_arg = sys.argv[1], Path(sys.argv[2]).resolve()
    if cmd == "cells":
        do_cells(root_arg, Path(sys.argv[3]), sys.argv[4])
    elif cmd == "build":
        do_build(root_arg, sys.argv[3])
    else:
        raise SystemExit(__doc__)
