"""Gate B corpus v2: deterministic reclassification, frozen split carry-over and expansion queue.

See docs/engineering/GATE-B-CORPUS-V2-PLAN.md.

Everything here is a pure function of recorded DATA: indexer classification records (`planProjects` output, same shape as
`docs/engineering/evidence/CIB-23/complete-bucket-config-data/results.json`), config facts, the frozen v1 files and the PROTOCOL eligibility
measurements. No accuracy data, label or scorer output is an input, nothing is fetched, and nothing from an analysed repository is executed
(`package.json` and tsconfig files are parsed as JSON data only). Classification is a function of the indexer revision that produced the
indexer records, which every output records.
"""

import hashlib
import json
import math
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from corpus_partial_frame import CANDIDATE_UNVERIFIED, ELIGIBLE, REASON_PREFIX, decide, package_name
from corpus_split import normalize

COMPLETE = "complete"
PARTIAL_MEMBER = "partial_frame_member"
EXCLUDED = "excluded"
HOLD = "hold_pending_indexer_revision"

SALT_EXPANSION = "gateb-complete-v2|"
SEED_FORMULA_EXPANSION = "int(sha256('CIB-23|TypeScript|v2'),16) % 2**32"


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def workspace_names(config_data: Path) -> list[str]:
    """Sorted distinct `name` fields of every `package.json` under a cached config-data directory (JSON data only, symlinks skipped)."""
    names: set[str] = set()
    for p in sorted(config_data.rglob("package.json")):
        if p.is_symlink() or not p.is_file() or "node_modules" in p.parts:
            continue
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except (ValueError, UnicodeDecodeError):
            continue
        if isinstance(data, dict) and isinstance(data.get("name"), str):
            names.add(data["name"])
    return sorted(names)


def classify(indexer: Mapping[str, Any], frame_record: Mapping[str, Any], *, exposure: str | None = None) -> dict[str, Any]:
    """Classify one repository from its indexer record and its frame-input record. Pure.

    Order of the rules (the first that applies decides):
    1. indexer says the build is not partial -> `complete`;
    2. any indexer reason that is not `extends-not-relative:<spec>` -> `excluded` (`other-partial-reason`): the existing partial-frame
       rule needs the package `extends` to be the ONLY partial reason, and no allowance for derived reasons is added here;
    3. every package spec is a workspace package of the snapshot -> `hold_pending_indexer_revision` (`workspace-link-unproven`):
       neither complete (the indexer cannot prove the link) nor a partial-frame member (the base is in the snapshot);
    4. the existing frame rule (`corpus_partial_frame.decide`) must give `eligible`/`candidate_unverified` and its external
       reasons must equal the indexer's reasons exactly (`confirm_with_indexer`) -> `partial_frame_member`, else `excluded`.
    """
    repo = indexer["repo"]
    reasons = sorted(indexer.get("allReasons") or [])
    base = {"repo": repo, "sha": indexer["sha"], "indexer_reasons": reasons, "exposure": exposure}
    if not indexer["buildPartial"]:
        return {**base, "bucket": COMPLETE, "code": "indexer-complete", "frame_status": None}
    other = sorted({r.split(":", 1)[0] for r in reasons if not r.startswith(REASON_PREFIX)})
    if other:
        return {**base, "bucket": EXCLUDED, "code": "other-partial-reason", "detail": other, "frame_status": None}
    workspace = set(frame_record.get("workspace_packages") or [])
    specs = [r[len(REASON_PREFIX) :] for r in reasons]
    if specs and all(package_name(s) in workspace for s in specs):
        return {**base, "bucket": HOLD, "code": "workspace-link-unproven", "detail": specs, "frame_status": None}
    decision = decide(frame_record)
    if decision["status"] not in (ELIGIBLE, CANDIDATE_UNVERIFIED):
        return {
            **base,
            "bucket": EXCLUDED,
            "code": "frame-rule:" + ",".join(decision["excluded_because"]),
            "frame_status": decision["status"],
        }
    frame_reasons = sorted(decision["partial_reasons"])
    external_indexer = sorted(r for r in reasons if package_name(r[len(REASON_PREFIX) :]) not in workspace)
    if frame_reasons != external_indexer:
        return {
            **base,
            "bucket": EXCLUDED,
            "code": "indexer-frame-mismatch",
            "detail": {"frame": frame_reasons, "indexer_external": external_indexer},
            "frame_status": decision["status"],
        }
    return {**base, "bucket": PARTIAL_MEMBER, "code": "package-extends-only", "frame_status": decision["status"], "indexer_confirmed": True}


def carry_over_split(v1_split: Mapping[str, Any], reclassified: Sequence[str]) -> dict[str, Any]:
    """Frozen v1 assignments for the repositories that stay in the complete bucket. Never re-ranks, never reassigns."""
    moved = {normalize(n) for n in reclassified}
    known = {normalize(r["full_name"]) for r in v1_split["repos"]}
    if not moved <= known:
        raise ValueError(f"reclassified repositories not in the v1 split: {sorted(moved - known)}")
    kept = [dict(r) for r in v1_split["repos"] if normalize(r["full_name"]) not in moved]
    return {"repos": kept, "counts": {s: sum(1 for r in kept if r["split"] == s) for s in ("dev", "heldout")}}


def expansion_queue(batches: Sequence[Mapping[str, Any]], admitted: Sequence[Mapping[str, Any]], *, after_rank: int) -> dict[str, Any]:
    """Candidates measured eligible by PROTOCOL section 2 and ranked after `after_rank` (the last v1 rank examined), in rank order.

    A candidate sharing a root commit with any v1 admitted repository (the nine included) is recorded as skipped (PROTOCOL A3), not queued.
    """
    admitted_names = {normalize(a["full_name"]) for a in admitted}
    admitted_roots = {a["root_commit"] for a in admitted}
    seen: set[str] = set()
    queue: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for r in sorted((r for b in batches for r in b["results"]), key=lambda r: r["rank"]):
        if not r.get("eligible") or r["rank"] <= after_rank:
            continue
        name = normalize(r["full_name"])
        if name in admitted_names or name in seen:
            continue
        seen.add(name)
        entry = {k: r[k] for k in ("rank", "id", "full_name", "pinned_sha", "pinned_on", "code_lines", "root_commit")}
        if r["root_commit"] in admitted_roots:
            skipped.append({**entry, "reason": "shared-root-commit-with-admitted"})
        else:
            queue.append(entry)
    roots = [q["root_commit"] for q in queue]
    if len(set(roots)) != len(roots):
        raise ValueError("queue candidates share a root commit; resolve in rank order before freezing")
    return {"queue": queue, "skipped": skipped}


def expansion_rank_key(full_name: str) -> str:
    return hashlib.sha256((SALT_EXPANSION + normalize(full_name)).encode("utf-8")).hexdigest()


def split_expansion(admitted_new: Sequence[str]) -> dict[str, str]:
    """Split the NEWLY admitted repositories among themselves: first ceil(k/2) by salted hash are heldout. v1 assignments are untouched."""
    names = [normalize(n) for n in admitted_new]
    if len(set(names)) != len(names):
        raise ValueError("duplicate repositories in the expansion list")
    ranked = sorted(names, key=expansion_rank_key)
    cut = math.ceil(len(ranked) / 2)
    return {n: ("heldout" if i < cut else "dev") for i, n in enumerate(ranked)}
