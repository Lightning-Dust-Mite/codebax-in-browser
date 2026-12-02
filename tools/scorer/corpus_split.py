"""Deterministic dev/heldout split for corpus repositories (docs/corpus/PROTOCOL.md section 4).

`assign_splits` ranks the admitted repositories by sha256 of their ASCII-lower-cased full name and gives the first half to
heldout. The result depends only on the frozen list of names, so it cannot be steered after the list is frozen, and it
guarantees counts (a per-repository hash coin flip does not: with few repositories it can leave heldout empty).
"""

import hashlib
import math
import re

SPLITS = ("dev", "heldout")
# GitHub owner (<= 39 chars) / repository name (<= 100 chars). ASCII only, so .lower() is locale- and Unicode-version independent.
_FULL_NAME = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}$")


def normalize(full_name: str) -> str:
    """Validate `owner/name` and return its ASCII lower-case form. Rejects URLs, `.git` suffixes, `.`/`..` names and non-ASCII."""
    if not _FULL_NAME.fullmatch(full_name):
        raise ValueError(f"repo must look like owner/name (ASCII), got {full_name!r}")
    name = full_name.split("/", 1)[1]
    if name in (".", "..") or name.lower().endswith(".git"):
        raise ValueError(f"repo name not allowed: {full_name!r}")
    return full_name.lower()


def rank_key(full_name: str) -> str:
    return hashlib.sha256(normalize(full_name).encode("utf-8")).hexdigest()


def assign_splits(admitted: list[str]) -> dict[str, str]:
    """Split a frozen list: the first ceil(n/2) names by `rank_key` are heldout, the rest dev. Duplicates are rejected."""
    names = [normalize(n) for n in admitted]
    if len(set(names)) != len(names):
        raise ValueError("duplicate repositories in the admitted list")
    ranked = sorted(names, key=rank_key)
    cut = math.ceil(len(ranked) / 2)
    return {name: ("heldout" if i < cut else "dev") for i, name in enumerate(ranked)}


def main(admitted_path: str) -> None:
    """Print the split of a frozen `corpus/admitted-<language>.json` as JSON (one record per repository, rank order)."""
    import json
    from pathlib import Path

    frozen = json.loads(Path(admitted_path).read_text(encoding="utf-8"))
    splits = assign_splits([r["full_name"] for r in frozen["admitted"]])
    repos = [
        {
            "rank": r["rank"],
            "id": r["id"],
            "full_name": r["full_name"],
            "pinned_sha": r["pinned_sha"],
            "split": splits[normalize(r["full_name"])],
        }
        for r in frozen["admitted"]
    ]
    counts = {s: sum(1 for r in repos if r["split"] == s) for s in SPLITS}
    print(json.dumps({"protocol": frozen["protocol"], "language": frozen["language"], "counts": counts, "repos": repos}, indent=1))


if __name__ == "__main__":
    import sys

    main(sys.argv[1])
