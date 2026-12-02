"""Sampling frame and seeded draw for CIB-23 (docs/corpus/SAMPLING-PLAN.md slice 6).

The frame is one entry per declaration with its stratum and candidate count. Symbols above `MAX_CANDIDATES` candidates are
outside the frame and form a separate high-fan-out stratum (decision D2); symbols with no candidate have no usage occurrence
and are reported, not sampled.

The draw orders symbols by a keyed hash instead of `random.shuffle`, so the order depends only on the committed seed and the
symbol ids, never on the Python version. The MAIN order is one permutation of the whole frame: any prefix of length m is a
simple random sample with equal inclusion probability m / N (self-weighting; `stats.py` has no weighting design effect). The
SUPPLEMENT order is a permutation per stratum, interleaved round-robin, and is descriptive only. Adjudication follows an order
and stops only on budget, so the inclusion probability is recorded at the stop point (`project`).

A heldout draw is refused unless the caller names the merged protocol amendment that authorises it.
"""

import hashlib
from collections import defaultdict
from collections.abc import Mapping, Sequence
from typing import Any, TypedDict

from corpus_candidates import MAX_CANDIDATES

MIN_STRATUM_OCCURRENCES = 20
SPLITS = ("dev", "heldout")


class FrameEntry(TypedDict):
    sym_id: str
    repo: str
    split: str
    stratum: str
    k: int


def seed_for(language: str, version: str = "v1") -> int:
    """The committed seed: `int(sha256("CIB-23|<language>|v1"), 16) % 2**32`."""
    return int(hashlib.sha256(f"CIB-23|{language}|{version}".encode()).hexdigest(), 16) % 2**32


def frame(entries: Sequence[FrameEntry], split: str, cap: int = MAX_CANDIDATES) -> dict[str, Any]:
    """Partition `entries` of one split into the sampling frame and the excluded groups, with the excluded shares.

    Returns `eligible` (1..cap candidates), `high_fanout` (above cap), `no_candidates` (zero), and `excluded` with the share of
    symbols and of candidate sites that fall outside the frame, so the claim population is stated with its size."""
    if split not in SPLITS:
        raise ValueError(f"unknown split {split!r}")
    seen: set[str] = set()
    eligible: list[FrameEntry] = []
    high: list[FrameEntry] = []
    none: list[FrameEntry] = []
    for e in entries:
        if e["split"] != split:
            continue
        if e["sym_id"] in seen:
            raise ValueError(f"duplicate sym_id {e['sym_id']!r}")
        seen.add(e["sym_id"])
        (none if e["k"] == 0 else high if e["k"] > cap else eligible).append(e)
    symbols = len(eligible) + len(high) + len(none)
    sites = sum(e["k"] for e in (*eligible, *high))
    return {
        "eligible": eligible,
        "high_fanout": high,
        "no_candidates": none,
        "excluded": {
            "symbols": len(high) + len(none),
            "symbol_share": (len(high) + len(none)) / symbols if symbols else 0.0,
            "high_fanout_symbols": len(high),
            "high_fanout_site_share": sum(e["k"] for e in high) / sites if sites else 0.0,
        },
    }


def _key(seed: int, scope: str, sym_id: str) -> str:
    return hashlib.sha256(f"{seed}|{scope}|{sym_id}".encode()).hexdigest()


def main_order(eligible: Sequence[FrameEntry], seed: int) -> list[FrameEntry]:
    """One seeded permutation of the whole frame; every prefix is a simple random sample."""
    return sorted(eligible, key=lambda e: _key(seed, "main", e["sym_id"]))


def supplement_order(eligible: Sequence[FrameEntry], seed: int) -> list[FrameEntry]:
    """Seeded permutation per stratum, interleaved round-robin in sorted stratum order (descriptive supplement only)."""
    by_stratum: dict[str, list[FrameEntry]] = defaultdict(list)
    for e in eligible:
        by_stratum[e["stratum"]].append(e)
    queues = {s: sorted(v, key=lambda e: _key(seed, f"supplement|{s}", e["sym_id"])) for s, v in by_stratum.items()}
    out: list[FrameEntry] = []
    for rank in range(max((len(q) for q in queues.values()), default=0)):
        out += [queues[s][rank] for s in sorted(queues) if rank < len(queues[s])]
    return out


def draw(eligible: Sequence[FrameEntry], seed: int, split: str, heldout_authorised_by: str | None = None) -> dict[str, list[FrameEntry]]:
    """Both orders for one split. A heldout draw needs `heldout_authorised_by` (the merged amendment identifier)."""
    if split == "heldout" and not heldout_authorised_by:
        raise PermissionError("heldout draw refused: name the merged PROTOCOL amendment that authorises it")
    wrong = [e["sym_id"] for e in eligible if e["split"] != split]
    if wrong:
        raise ValueError(f"entries of another split in a {split} draw: {wrong[:3]}")
    return {"main": main_order(eligible, seed), "supplement": supplement_order(eligible, seed)}


def project(order: Sequence[FrameEntry], eligible: Sequence[FrameEntry], stopped_after: int, stratified: bool = False) -> dict[str, Any]:
    """Inclusion probabilities at the stop point (`stopped_after` symbols adjudicated, taken from the front of `order`).

    Main order: pi = m / N for every symbol. Supplement order (`stratified=True`): pi = m_s / N_s per stratum, where m_s is how
    many of that stratum fall in the prefix. A stratum with fewer than `MIN_STRATUM_OCCURRENCES` frame occurrences (summed
    candidate sites) is listed as descriptive only."""
    if not 0 <= stopped_after <= len(order):
        raise ValueError("stopped_after is outside the order")
    prefix = list(order[:stopped_after])
    n_total = len(eligible)
    occurrences: dict[str, int] = defaultdict(int)
    n_stratum: dict[str, int] = defaultdict(int)
    for e in eligible:
        occurrences[e["stratum"]] += e["k"]
        n_stratum[e["stratum"]] += 1
    taken: dict[str, int] = defaultdict(int)
    for e in prefix:
        taken[e["stratum"]] += 1
    pi: dict[str, float] = {}
    for e in prefix:
        pi[e["sym_id"]] = taken[e["stratum"]] / n_stratum[e["stratum"]] if stratified else stopped_after / n_total
    return {
        "stopped_after": stopped_after,
        "frame_symbols": n_total,
        "pi": pi,
        "descriptive_strata": sorted(s for s, n in occurrences.items() if n < MIN_STRATUM_OCCURRENCES),
        "taken_by_stratum": dict(taken),
    }


def frame_entries(decl_strata: Mapping[str, str], ks: Mapping[str, int], repo: str, split: str) -> list[FrameEntry]:
    """Frame entries for one repository from `classify_all` output and candidate counts keyed by `sym_id`."""
    return [{"sym_id": s, "repo": repo, "split": split, "stratum": decl_strata[s], "k": ks[s]} for s in sorted(decl_strata)]
