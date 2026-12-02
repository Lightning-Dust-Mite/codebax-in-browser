"""Admission of eligible repositories down the committed ranking (docs/corpus/PROTOCOL.md steps 3-4).

Candidates are walked in rank order; the first `target` eligible ones are admitted, except that a repository whose root
commit is already held by an admitted one is skipped (shared history would make the two samples dependent). The result
depends only on the measured eligibility records, never on the dev/heldout split, which is computed afterwards.
"""

import glob
import json
import sys
from pathlib import Path
from typing import Any

TARGET = 40


def admit(results: list[dict[str, Any]], target: int = TARGET) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Return (admitted, skipped_shared_root) from rank-ordered, rank-contiguous eligibility records."""
    ranked = sorted(results, key=lambda r: int(r["rank"]))
    if [int(r["rank"]) for r in ranked] != list(range(1, len(ranked) + 1)):
        raise ValueError("eligibility records must cover ranks 1..N without gaps or duplicates")
    admitted: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    roots: set[str] = set()
    for rec in ranked:
        if len(admitted) == target:
            break
        if not rec["eligible"]:
            continue
        root = rec.get("root_commit")
        if not isinstance(root, str) or not root:
            raise ValueError(f"eligible record without root_commit: {rec['full_name']}")
        if root in roots:
            skipped.append(rec)
            continue
        roots.add(root)
        admitted.append(rec)
    if len(admitted) < target:
        raise ValueError(f"only {len(admitted)} of {target} admitted; run more eligibility batches")
    return admitted, skipped


def main(language: str, directory: str) -> None:
    results: list[dict[str, Any]] = []
    for path in sorted(glob.glob(str(Path(directory) / f"{language}-batch*.json"))):
        results += json.loads(Path(path).read_text(encoding="utf-8"))["results"]
    admitted, skipped = admit(results)
    out = {
        "protocol": "docs/corpus/PROTOCOL.md v1",
        "language": language,
        "target": TARGET,
        "last_rank_examined": admitted[-1]["rank"],
        "admitted": [{k: r[k] for k in ("rank", "id", "full_name", "pinned_sha", "code_lines", "root_commit")} for r in admitted],
        "skipped_shared_root": [{"rank": r["rank"], "full_name": r["full_name"], "root_commit": r["root_commit"]} for r in skipped],
    }
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
