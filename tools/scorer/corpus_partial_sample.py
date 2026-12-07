"""Site sampling (inclusion probabilities recorded) and blind label schema for the Gate B PARTIAL bucket (docs/corpus/PARTIAL-BUCKET.md).

Sampling frame: every identifier site of a split member (the `Site` records of `ts_facts.ts`: file, line, col_cp, kind, token). ALL sites
are sampled, served or not, so the labelled sample supports both served precision (sites the engine serves) and coverage (the rest).
Stratum = (repository, site-kind group); within a stratum sites are drawn by one seeded hash order (simple random sample without
replacement), `pi = n / N` is recorded on every drawn site, and the seed is derived from the committed split digest, so it cannot be
chosen after seeing the sites. Nothing here reads a repository or runs an analyser.

Labels are written OUTSIDE the extension by an adjudicator who sees only the packet (the site locator and the base-config reference,
never the engine answer or tier) and resolves the site against the REAL base config. `validate_label` rejects anything else.
"""

import hashlib
import math
from collections.abc import Mapping, Sequence
from typing import Any

from corpus_scorer_labels import PROVENANCE_METHODS

PLAN_ID = "gateb-partial-sample/v1"
CELL_CAP = 60  # sites drawn per (repository, kind group); all of them when the cell is smaller
KIND_GROUP = {"ident": "ident", "import_spec": "import_spec", "export_spec": "import_spec", "attr": "member"}
SITE_KINDS = frozenset(KIND_GROUP)
TRUTH_KINDS = frozenset({"definition", "external", "no_definition", "ambiguous"})
SYNTHETIC_PREFIX = "synthetic/"
# Descriptive synthetic stratum (ADR-0016 6.2.1): constructed fixtures, never heldout clusters, never pooled into a bound.
SYNTHETIC_FAMILIES = ("moduleSuffixes", "rootDirs", "allowJs", "sibling_candidates")


def is_synthetic(repo: str) -> bool:
    return repo.lower().startswith(SYNTHETIC_PREFIX)


def site_id(site: Mapping[str, Any]) -> str:
    return f"{site['repo'].lower()}@{site['file']}:{site['line']}:{site['col_cp']}"


def seed_for(split_digest: str) -> str:
    return hashlib.sha256(f"{PLAN_ID}|{split_digest}".encode()).hexdigest()


def _order_key(seed: str, sid: str) -> str:
    return hashlib.sha256(f"{seed}|{sid}".encode()).hexdigest()


def draw(
    sites: Sequence[Mapping[str, Any]], split: Mapping[str, Any], *, scope: str = "heldout", synthetic: bool = False
) -> dict[str, Any]:
    """Draw the sample for `scope` ("heldout" or "dev"). Refuses a split that is not final unless `synthetic` (dry runs only).

    Returns `{"plan", "seed", "split_digest", "cells", "sites"}`: `cells` maps `repo|group` to N, n, pi; each drawn site carries
    `site_id`, `stratum` and its cell's `pi`. Sites of repositories outside `scope` are ignored; unknown repositories are an error.
    """
    if scope not in ("heldout", "dev"):
        raise ValueError(f"scope must be heldout or dev, got {scope!r}")
    if not synthetic and not split.get("assignments_final"):
        raise ValueError("the split is not final: no sample may be drawn from a provisional frame")
    assignments: Mapping[str, str] = split["assignments"]
    seed = seed_for(split["split_digest"])
    cells: dict[str, list[dict[str, Any]]] = {}
    seen: set[str] = set()
    for s in sites:
        repo = s["repo"].lower()
        if repo not in assignments:
            raise ValueError(f"site of {repo!r}, which is not a split member")
        if s["kind"] not in SITE_KINDS:
            raise ValueError(f"unknown site kind {s['kind']!r}")
        sid = site_id(s)
        if sid in seen:
            raise ValueError(f"duplicate site {sid}")
        seen.add(sid)
        if assignments[repo] == scope:
            cells.setdefault(f"{repo}|{KIND_GROUP[s['kind']]}", []).append({**s, "site_id": sid})
    out_cells: dict[str, dict[str, Any]] = {}
    drawn: list[dict[str, Any]] = []
    for key in sorted(cells):
        members = sorted(cells[key], key=lambda x: _order_key(seed, x["site_id"]))
        n = min(len(members), CELL_CAP)
        pi = n / len(members)
        out_cells[key] = {"N": len(members), "n": n, "pi": pi}
        drawn.extend({**m, "stratum": key, "pi": pi} for m in members[:n])
    return {"plan": PLAN_ID, "seed": seed, "split_digest": split["split_digest"], "scope": scope, "cells": out_cells, "sites": drawn}


def packets(sample: Mapping[str, Any], pins: Mapping[str, str]) -> list[dict[str, Any]]:
    """Adjudicator packets: the locator and the base-config reference only (no engine answer, tier, `pi` or stratum)."""
    return [
        {
            "site_id": s["site_id"],
            "repo": s["repo"],
            "sha": pins[s["repo"].lower()],
            "file": s["file"],
            "line": s["line"],
            "col_cp": s["col_cp"],
            "token": s["token"],
            "kind": s["kind"],
            "base_config": "resolve against the real base config of the nearest tsconfig `extends` chain at the pinned sha",
        }
        for s in sample["sites"]
    ]


def _is_int(v: Any, minimum: int) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and v >= minimum


def validate_label(label: Mapping[str, Any], split_digest: str) -> None:
    """Raise ValueError unless `label` is a blind, real-base-config adjudication bound to `split_digest`."""
    sid = label.get("site_id")
    if not isinstance(sid, str) or not sid:
        raise ValueError("label needs a site_id")
    if label.get("split_digest") != split_digest:
        raise ValueError(f"{sid}: label is bound to a different split (digest mismatch)")
    truth = label.get("truth")
    if truth not in TRUTH_KINDS:
        raise ValueError(f"{sid}: truth must be one of {sorted(TRUTH_KINDS)}, got {truth!r}")
    if truth == "definition":
        if not isinstance(label.get("def_file"), str) or not _is_int(label.get("def_line"), 1) or not _is_int(label.get("def_col_cp"), 0):
            raise ValueError(f"{sid}: a definition label needs def_file, def_line (>= 1) and def_col_cp (>= 0)")
    prov = label.get("provenance")
    if not isinstance(prov, Mapping):
        raise ValueError(f"{sid}: provenance is required")
    if prov.get("method") not in PROVENANCE_METHODS:
        raise ValueError(f"{sid}: provenance method must be one of {sorted(PROVENANCE_METHODS)}, got {prov.get('method')!r}")
    if not _is_int(prov.get("passes"), 1):
        raise ValueError(f"{sid}: provenance passes must be a positive integer")
    if prov.get("blind") is not True:
        raise ValueError(f"{sid}: the adjudicator must be blind to the engine output (provenance.blind must be true)")
    if prov.get("real_base_config") is not True:
        raise ValueError(f"{sid}: the site must be adjudicated against the real base config (provenance.real_base_config must be true)")


def effective_fraction(sample: Mapping[str, Any]) -> float:
    """Overall sampled fraction n / N across cells (descriptive; per-site `pi` is what the scorer uses)."""
    big = sum(c["N"] for c in sample["cells"].values())
    return math.fsum(c["n"] for c in sample["cells"].values()) / big if big else 0.0
