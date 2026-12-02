"""Deterministic dev/heldout split for corpus repositories (docs/corpus/PROTOCOL.md).

The split depends only on the repository's full name, so nobody can steer a repository into a split, and it is stable across runs.
"""

import hashlib

SPLITS = ("dev", "heldout")


def split_for(repo: str) -> str:
    """`owner/name` (case-insensitive) -> "dev" or "heldout"."""
    owner, sep, name = repo.partition("/")
    if not sep or not owner or not name or "/" in name or any(c.isspace() for c in repo):
        raise ValueError(f"repo must look like owner/name, got {repo!r}")
    digest = hashlib.sha256(repo.lower().encode("utf-8")).digest()
    return "heldout" if digest[0] % 2 == 1 else "dev"
