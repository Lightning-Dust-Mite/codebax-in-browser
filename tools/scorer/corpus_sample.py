"""Sampling frame and seeded draw for CIB-23 (docs/corpus/SAMPLING-PLAN.md slice 6).

The frame is one entry per declaration with its stratum and candidate count. Symbols above `MAX_CANDIDATES` candidates are
outside the frame and form a separate high-fan-out stratum (decision D2); symbols with no candidate have no usage occurrence
and are reported, not sampled.

The draw orders symbols by a keyed hash instead of `random.shuffle`, so the order depends only on the committed seed and the
symbol ids, never on the Python version. The MAIN order is one permutation of the whole frame: any prefix of length m is a
simple random sample with equal inclusion probability m / N (self-weighting; `stats.py` has no weighting design effect). The
SUPPLEMENT order is a permutation per stratum, interleaved round-robin, and is descriptive only. Adjudication follows an order
and stops only on budget, so the inclusion probability is recorded at the stop point (`project`).

A heldout draw is refused unless the caller names the protocol amendment that authorises it. This is a tripwire against an
accidental draw, not a verification that the amendment is merged. The adjudication budget MUST be counted in symbols: a stop
point that depends on the candidate counts of the drawn symbols would make m / N only approximate. Symbol ids are unique
across repositories because `frame_entries` prefixes them with the repository.
"""

import hashlib
import math
from collections import defaultdict
from collections.abc import Mapping, Sequence
from typing import Any, Literal, TypedDict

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


def _main_order(eligible: Sequence[FrameEntry], seed: int) -> list[FrameEntry]:
    """One seeded permutation of the whole frame; every prefix is a simple random sample."""
    return sorted(eligible, key=lambda e: _key(seed, "main", e["sym_id"]))


def _supplement_order(eligible: Sequence[FrameEntry], seed: int) -> list[FrameEntry]:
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
    if split not in SPLITS:
        raise ValueError(f"unknown split {split!r}")
    if split == "heldout" and not heldout_authorised_by:
        raise PermissionError("heldout draw refused: name the PROTOCOL amendment that authorises it")
    wrong = [e["sym_id"] for e in eligible if e["split"] != split]
    if wrong:
        raise ValueError(f"entries of another split in a {split} draw: {wrong[:3]}")
    ids = [e["sym_id"] for e in eligible]
    if len(set(ids)) != len(ids):
        raise ValueError("duplicate sym_id in the eligible frame")
    return {"main": _main_order(eligible, seed), "supplement": _supplement_order(eligible, seed)}


def project(
    order: Sequence[FrameEntry],
    eligible: Sequence[FrameEntry],
    stopped_after: int,
    kind: Literal["main", "supplement"] = "main",
) -> dict[str, Any]:
    """Inclusion probabilities at the stop point (`stopped_after` symbols adjudicated, taken from the front of `order`).

    `order` must be a permutation of `eligible` (checked). Main order: pi = m / N for every symbol. Supplement order
    (`kind="supplement"`): pi = m_s / N_s per stratum, where m_s is how many of that stratum fall in the prefix. A stratum with
    fewer than `MIN_STRATUM_OCCURRENCES` frame occurrences (summed
    candidate sites) is listed as descriptive only."""
    ids = [e["sym_id"] for e in eligible]
    if len(set(ids)) != len(ids) or sorted(ids) != sorted(e["sym_id"] for e in order):
        raise ValueError("order is not a permutation of the eligible frame (or ids are not unique)")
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
        pi[e["sym_id"]] = taken[e["stratum"]] / n_stratum[e["stratum"]] if kind == "supplement" else stopped_after / n_total
    return {
        "stopped_after": stopped_after,
        "frame_symbols": n_total,
        "pi": pi,
        "descriptive_strata": sorted(s for s, n in occurrences.items() if n < MIN_STRATUM_OCCURRENCES),
        "taken_by_stratum": dict(taken),
    }


class DrawPlan(TypedDict):
    """The pre-registered budgets (PROTOCOL.md A6 item 3), fixed before the first heldout label and never raised."""

    main_symbols: int
    high_fanout_symbols: int
    high_fanout_site_ceiling: int
    supplement_per_stratum: int
    double_label_share: float


def plan_draw(part: Mapping[str, Any], seed: int, plan: DrawPlan, split: str, heldout_authorised_by: str | None = None) -> dict[str, Any]:
    """The whole labelling plan of one split from `frame()` output: the main prefix (pi = m / N), the seeded double-label subset,
    the high-fan-out stratum (symbols in seeded order, whole or skipped against the site ceiling, own approximate pi) and the
    per-stratum supplement (strata with at least `MIN_STRATUM_OCCURRENCES` frame occurrences, descriptive only). Every choice is a
    function of the seed, the frame and the plan, so it can be recomputed. A heldout plan needs `heldout_authorised_by`."""
    eligible: list[FrameEntry] = list(part["eligible"])
    high: list[FrameEntry] = list(part["high_fanout"])
    orders = draw(eligible, seed, split, heldout_authorised_by)
    m = min(plan["main_symbols"], len(eligible))
    main = orders["main"][:m]
    in_main = {e["sym_id"] for e in main}
    n_double = math.ceil(
        round(plan["double_label_share"] * len(main), 9)
    )  # at least the share; the rounding guards float noise (0.2 * 300)
    double = sorted(main, key=lambda e: _key(seed, "double", e["sym_id"]))[:n_double]
    chosen: list[FrameEntry] = []
    skipped: list[FrameEntry] = []
    sites = 0
    for e in sorted(high, key=lambda e: _key(seed, "high_fanout", e["sym_id"])):
        if len(chosen) >= plan["high_fanout_symbols"]:
            break
        if sites + e["k"] > plan["high_fanout_site_ceiling"]:
            skipped.append(e)
            continue
        chosen.append(e)
        sites += e["k"]
    occurrences: dict[str, int] = defaultdict(int)
    for e in eligible:
        occurrences[e["stratum"]] += e["k"]
    taken: dict[str, int] = defaultdict(int)
    supplement: list[FrameEntry] = []
    for e in orders["supplement"]:
        if occurrences[e["stratum"]] < MIN_STRATUM_OCCURRENCES or taken[e["stratum"]] >= plan["supplement_per_stratum"]:
            continue
        taken[e["stratum"]] += 1
        supplement.append(e)
    return {
        "main": main,
        "main_pi": m / len(eligible) if eligible else 0.0,
        "double_label": double,
        "high_fanout": chosen,
        "high_fanout_skipped": skipped,
        "high_fanout_sites": sites,
        "high_fanout_pi_approx": len(chosen) / len(high) if high else 0.0,
        "supplement": supplement,
        "supplement_also_in_main": sorted(e["sym_id"] for e in supplement if e["sym_id"] in in_main),
        "descriptive_strata": sorted(s for s, n in occurrences.items() if n < MIN_STRATUM_OCCURRENCES),
    }


def frame_entries(decl_strata: Mapping[str, str], ks: Mapping[str, int], repo: str, split: str) -> list[FrameEntry]:
    """Frame entries for one repository from `classify_all` output and candidate counts keyed by the extractor's `sym_id`.

    The frame id is `<repo>|<sym_id>`: extractor ids are only unique within a repository (`setup.py:1:0:f` exists in many)."""
    return [{"sym_id": f"{repo}|{s}", "repo": repo, "split": split, "stratum": decl_strata[s], "k": ks[s]} for s in sorted(decl_strata)]
