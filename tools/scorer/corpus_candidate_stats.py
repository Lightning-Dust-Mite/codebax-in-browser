"""Candidate-count statistics per stratum for the D2 frame cap (docs/corpus/SAMPLING-PLAN.md slice 5).

Reports, for the DEV split only (heldout repositories are never read here, so measuring cannot contaminate them), how many
candidate sites each declaration gets: the share above `MAX_CANDIDATES`, percentiles, and how many sites alias closure adds and
scope pruning removes. TypeScript runs the `ts_facts` extractor (set TS_MODULE_DIR); its alias
closure follows relative module specifiers only.

    python3 corpus_candidate_stats.py corpus/split-Python.json corpus/fetch-Python.json > stats.json
    TS_MODULE_DIR=<node_modules with typescript 5.x> python3 corpus_candidate_stats.py \
        corpus/split-TypeScript.json corpus/fetch-TypeScript.json > stats.json
"""

import json
import math
import os
import sys
from collections import defaultdict
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from corpus_candidates import MAX_CANDIDATES, ImportGraph, RepoIndex, candidate_sites, resolve_ts_module
from corpus_classify import classify_all
from corpus_fetch import cache_tree, default_cache, kept_files
from corpus_pipeline import screen_files
from corpus_py_facts import py_facts, py_imports
from corpus_ts_run import ts_repo_facts


def percentile(sorted_values: Sequence[int], q: float) -> int:
    """Nearest-rank percentile of a sorted, non-empty sequence: the value at rank ceil(q * n)."""
    return sorted_values[max(0, min(len(sorted_values) - 1, math.ceil(q * len(sorted_values)) - 1))]


def measure_repo(root: Path, files: list[str]) -> dict[str, Any]:
    """Per-stratum candidate counts for one Python repository checkout."""
    facts = py_facts(root, files)
    imports = []
    for rel in files:
        if rel in facts["unparsed"]:
            continue
        imports += py_imports((root / rel).read_text(encoding="utf-8"), rel)
    return measure_facts(facts, ImportGraph(imports, files))


def measure_ts_repo(root: Path, files: list[str], ts_module_dir: Path) -> dict[str, Any]:
    """Per-stratum candidate counts for one TypeScript repository (alias closure through relative specifiers only)."""
    facts = ts_repo_facts(root, files, ts_module_dir)
    graph = ImportGraph(facts.get("imports", []), files, lambda fs, importer, spec, _level: resolve_ts_module(fs, importer, spec))
    return measure_facts(facts, graph)


def measure_facts(facts: Mapping[str, Any], graph: ImportGraph | None) -> dict[str, Any]:
    strata = classify_all(facts["decls"], facts["sites"])
    index = RepoIndex(facts["sites"])
    ks: dict[str, list[int]] = defaultdict(list)
    over: dict[str, int] = defaultdict(int)
    alias = pruned = 0
    for d in facts["decls"]:
        c = candidate_sites(d, index, graph)
        stratum = strata[d["sym_id"]]
        ks[stratum].append(c["k"])
        over[stratum] += c["over_cap"]
        alias += c["alias_sites"]
        pruned += c["pruned_out_of_scope"]
    return {"k_by_stratum": dict(ks), "over_cap": dict(over), "alias_sites": alias, "pruned_out_of_scope": pruned}


def summarize(per_repo: Sequence[dict[str, Any]]) -> dict[str, Any]:
    ks: dict[str, list[int]] = defaultdict(list)
    over: dict[str, int] = defaultdict(int)
    for r in per_repo:
        for stratum, values in r["k_by_stratum"].items():
            ks[stratum] += values
        for stratum, n in r["over_cap"].items():
            over[stratum] += n
    out: dict[str, Any] = {}
    for stratum, values in sorted(ks.items()):
        values.sort()
        out[stratum] = {
            "declarations": len(values),
            "zero_candidates": sum(1 for v in values if v == 0),
            "over_cap": over[stratum],
            "over_cap_share": over[stratum] / len(values),
            "p50": percentile(values, 0.5),
            "p90": percentile(values, 0.9),
            "p99": percentile(values, 0.99),
            "max": values[-1],
        }
    return {
        "max_candidates": MAX_CANDIDATES,
        "strata": out,
        "alias_sites": sum(r["alias_sites"] for r in per_repo),
        "pruned_out_of_scope": sum(r["pruned_out_of_scope"] for r in per_repo),
    }


def dev_repos(split: dict[str, Any]) -> list[dict[str, Any]]:
    """Only DEV repositories: heldout ones must never be read by measurement (ADR-0005 contamination rule)."""
    return [r for r in split["repos"] if r["split"] == "dev"]


def main(argv: list[str]) -> None:
    split = json.loads(Path(argv[0]).read_text(encoding="utf-8"))
    fetched = {r["full_name"]: r for r in json.loads(Path(argv[1]).read_text(encoding="utf-8"))["records"]}
    language = split["language"]
    cache = default_cache()
    per_repo: list[dict[str, Any]] = []
    names: list[str] = []
    ts_dir = Path(os.environ["TS_MODULE_DIR"]) if language == "TypeScript" and "TS_MODULE_DIR" in os.environ else None
    if language == "TypeScript" and ts_dir is None:
        raise SystemExit("TS_MODULE_DIR must point to a TypeScript 5.x install for the TypeScript split")
    for repo in dev_repos(split):
        rec = fetched[repo["full_name"]]
        root = cache_tree(cache, repo["full_name"], rec["sha"], language)
        files, _excluded = screen_files(root, kept_files(root, language))
        per_repo.append(measure_ts_repo(root, files, ts_dir) if ts_dir is not None else measure_repo(root, files))
        names.append(repo["full_name"])
    out = {"language": language, "split": "dev", "repos": names, **summarize(per_repo)}
    json.dump(out, sys.stdout, indent=1)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main(sys.argv[1:])
