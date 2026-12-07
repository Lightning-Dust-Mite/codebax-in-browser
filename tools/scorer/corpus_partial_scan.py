"""Offline scan of cached corpus trees for package `extends` (Gate B partial bucket; docs/corpus/PARTIAL-BUCKET.md).

Reads only `tsconfig*.json` files that `corpus_fetch` already cached (`$CBX_CORPUS_CACHE`); parses them as JSON with comments as DATA and
executes nothing from the analysed repositories. `package.json` is not cached, so workspace packages are unknown (`None`) and every hit
stays `candidate_unverified`. Output records have the shape of `corpus/partial/frame-input-v1.json`.
"""

import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from corpus_partial_frame import build_frame


def jsonc_loads(text: str) -> Any:
    """`json.loads` after removing `//` and `/* */` comments outside strings and trailing commas (tsconfig dialect)."""
    out: list[str] = []
    i, n = 0, len(text)
    in_str = False
    while i < n:
        c = text[i]
        if in_str:
            out.append(c)
            if c == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 1
            elif c == '"':
                in_str = False
        elif c == '"':
            in_str = True
            out.append(c)
        elif text.startswith("//", i):
            while i < n and text[i] != "\n":
                i += 1
            continue
        elif text.startswith("/*", i):
            end = text.find("*/", i + 2)
            i = n if end < 0 else end + 2
            continue
        else:
            out.append(c)
        i += 1
    cleaned: list[str] = []
    in_str = False
    s = "".join(out)
    for j, c in enumerate(s):
        if in_str:
            cleaned.append(c)
            if c == '"' and s[j - 1] != "\\":
                in_str = False
            continue
        if c == '"':
            in_str = True
        if c in "}]" and cleaned:
            k = len(cleaned) - 1
            while k >= 0 and cleaned[k].isspace():
                k -= 1
            if k >= 0 and cleaned[k] == ",":
                del cleaned[k]
        cleaned.append(c)
    return json.loads("".join(cleaned).lstrip("﻿"))


def record_from_tree(repo: str, sha: str, tree: Path) -> dict[str, Any]:
    """Frame-input record from the cached `tsconfig*.json` files of one tree (sorted, symlinks never followed)."""
    paths = sorted(p for p in tree.rglob("tsconfig*.json") if p.is_file() and not p.is_symlink() and "node_modules" not in p.parts)
    configs: list[dict[str, Any]] = []
    failed: list[str] = []
    for p in paths:
        rel = p.relative_to(tree).as_posix()
        try:
            data = jsonc_loads(p.read_text(encoding="utf-8"))
            ext = data.get("extends") if isinstance(data, dict) else None
        except (ValueError, UnicodeDecodeError):
            failed.append(rel)
            continue
        specs = [ext] if isinstance(ext, str) else [e for e in ext if isinstance(e, str)] if isinstance(ext, list) else []
        configs.append({"path": rel, "extends": specs})
    return {
        "repo": repo,
        "sha": sha,
        "n_tsconfig_total": len(paths),
        "n_fetched": len(configs),
        "tree_truncated": False,
        "parse_fail": failed,
        "workspace_packages": None,
        "configs": configs,
    }


def scan_admitted(admitted: Sequence[Mapping[str, Any]], cache: Path) -> dict[str, Any]:
    """Scan every admitted repository whose tree is cached; `complete_corpus` is NOT applied (this IS the complete corpus)."""
    from corpus_fetch import cache_tree

    records, missing = [], []
    for a in admitted:
        tree = cache_tree(cache, a["full_name"], a["pinned_sha"], "TypeScript")
        if tree.is_dir():
            records.append(record_from_tree(a["full_name"], a["pinned_sha"], tree))
        else:
            missing.append(a["full_name"])
    frame = build_frame(records)
    return {
        "schema": "gateb-partial-cache-scan/v1",
        "scanned": len(records),
        "not_cached": missing,
        "with_package_extends": [{k: m[k] for k in ("repo", "sha", "status", "partial_reasons", "notes")} for m in frame["members"]],
        "counts": frame["counts"],
    }


def main(admitted_path: str) -> None:
    from corpus_fetch import default_cache

    admitted = json.loads(Path(admitted_path).read_text(encoding="utf-8"))["admitted"]
    print(json.dumps(scan_admitted(admitted, default_cache()), indent=1))


if __name__ == "__main__":
    import sys

    main(sys.argv[1])
