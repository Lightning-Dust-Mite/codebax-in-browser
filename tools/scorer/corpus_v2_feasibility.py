"""Gate B partial bucket: OUTCOME-BLIND served-site coverage feasibility (CIB-153 continuation, PROTOCOL A14).

A pure function of STRUCTURAL data: per partial-frame repository and kind group, the number of identifier sites `N`, the number of those
that the unchanged Tier A engine serves `S` (a served flag, never correctness), and the multiplicities of the distinct served targets.
No label, no adjudication, no accuracy datum and no seeded draw is an input or is run: the draw is only modelled by its expectation
(simple random sample without replacement of `min(N, cap)` sites per repository-by-kind cell, `corpus_partial_sample.draw`).

It answers one question before any label exists: can the unchanged floors of `corpus_partial_score` (300 served labelled sites, 100 distinct
served targets, 8 heldout repositories with served sites) be met by the current draw (cap 60 per cell), and if not, what is the exact
shortfall and the smallest larger draw that would meet them. The answer is a SPECIFICATION input for the sampling-protocol owner; it
never changes the frame, the split, the floors or a stop condition. Precision and recall are NOT_RUN here.
"""

import math
from collections.abc import Mapping, Sequence
from typing import Any

from corpus_partial_sample import CELL_CAP, KIND_GROUP
from corpus_partial_score import MIN_CLUSTERS, MIN_REPOS, MIN_SERVED_SITES

GROUPS = tuple(sorted(set(KIND_GROUP.values())))
SCHEMA = "gateb-served-feasibility/v1"
MARGINS = (1.0, 1.25)  # expectation must reach floor * margin; the floors themselves are not lowered
REPO_CONFIDENCE = 0.95  # P(at least MIN_REPOS heldout repositories have a served site in the draw) required by the specification


def p_none(population: int, marked: int, n: int) -> float:
    """P(a simple random sample of `n` of `population` contains none of `marked` given items) = C(N-m, n) / C(N, n)."""
    if marked <= 0 or n <= 0:
        return 1.0
    if population - marked < n:
        return 0.0
    out = 1.0
    for i in range(n):
        out *= (population - marked - i) / (population - i)
    return out


def drawn(population: int, cap: int | None) -> int:
    return population if cap is None else min(population, cap)


def repo_expectation(cells: Mapping[str, Mapping[str, int]], vectors: Sequence[Sequence[int]], cap: int | None) -> dict[str, float]:
    """Expected served sites drawn, expected distinct served targets drawn and P(at least one served site drawn) for one repository.

    `cells[group] = {"N", "S"}`; `vectors` rows `[m_group0, m_group1, m_group2, count]` (in `GROUPS` order): `count` distinct served targets
    that have `m_g` served sites in group `g`. A target is drawn when any of its served sites is drawn (cells are drawn independently).
    """
    n_g = {g: drawn(cells.get(g, {}).get("N", 0), cap) for g in GROUPS}
    big = {g: cells.get(g, {}).get("N", 0) for g in GROUPS}
    served = {g: cells.get(g, {}).get("S", 0) for g in GROUPS}
    exp_sites = math.fsum(n_g[g] * served[g] / big[g] for g in GROUPS if big[g])
    p_zero = 1.0
    for g in GROUPS:
        p_zero *= p_none(big[g], served[g], n_g[g])
    exp_targets = 0.0
    for row in vectors:
        miss = 1.0
        for g, m in zip(GROUPS, row[: len(GROUPS)], strict=True):
            miss *= p_none(big[g], m, n_g[g])
        exp_targets += row[len(GROUPS)] * (1.0 - miss)
    return {"expected_served_sites": exp_sites, "expected_distinct_targets": exp_targets, "p_at_least_one_served": 1.0 - p_zero}


def served_stratified(cells: Mapping[str, Mapping[str, int]], k: int | None) -> int:
    """Served sites obtained by drawing up to `k` SERVED sites per cell (all of them when `k` is None)."""
    return sum(min(cells.get(g, {}).get("S", 0), k) if k is not None else cells.get(g, {}).get("S", 0) for g in GROUPS)


def stratified_expectation(cells: Mapping[str, Mapping[str, int]], vectors: Sequence[Sequence[int]], k: int) -> dict[str, float]:
    """Expected distinct served targets of a served-stratified draw of `min(S, k)` served sites per cell (inclusion `min(1, k/S)`)."""
    served = {g: cells.get(g, {}).get("S", 0) for g in GROUPS}
    n_g = {g: min(served[g], k) for g in GROUPS}
    targets = 0.0
    for row in vectors:
        miss = 1.0
        for g, m in zip(GROUPS, row[: len(GROUPS)], strict=True):
            miss *= p_none(served[g], m, n_g[g])
        targets += row[len(GROUPS)] * (1.0 - miss)
    return {"expected_served_sites": float(sum(n_g.values())), "expected_distinct_targets": targets}


def p_at_least(probabilities: Sequence[float], k: int) -> float:
    """Poisson-binomial P(at least `k` successes) for independent repositories (draws are independent across cells)."""
    dist = [1.0]
    for p in probabilities:
        nxt = [0.0] * (len(dist) + 1)
        for i, q in enumerate(dist):
            nxt[i] += q * (1.0 - p)
            nxt[i + 1] += q * p
        dist = nxt
    return math.fsum(dist[k:])


def totals(repos: Sequence[Mapping[str, Any]], cap: int | None) -> dict[str, Any]:
    per = [repo_expectation(r["cells"], r["target_vectors"], cap) for r in repos]
    # Targets are repository-qualified (corpus_partial_score._target_key), so distinct targets add up across repositories.
    return {
        "cap": cap,
        "expected_served_sites": math.fsum(p["expected_served_sites"] for p in per),
        "expected_distinct_targets": math.fsum(p["expected_distinct_targets"] for p in per),
        "expected_repos_with_served_site": math.fsum(p["p_at_least_one_served"] for p in per),
        "p_at_least_min_repos_with_served_site": p_at_least([p["p_at_least_one_served"] for p in per], MIN_REPOS),
        "sites_to_label": sum(sum(drawn(r["cells"].get(g, {}).get("N", 0), cap) for g in GROUPS) for r in repos),
    }


FLOORS = ("served_sites", "distinct_targets", "repos_with_served_site")


def meets_floor(t: Mapping[str, Any], floor: str, margin: float = 1.0) -> bool:
    """One floor on EXPECTED totals (the repository floor on a probability); the floors themselves are the unchanged scorer constants."""
    if floor == "served_sites":
        return bool(t["expected_served_sites"] >= MIN_SERVED_SITES * margin)
    if floor == "distinct_targets":
        return bool(t["expected_distinct_targets"] >= MIN_CLUSTERS * margin)
    return bool(t["p_at_least_min_repos_with_served_site"] >= REPO_CONFIDENCE)


def full_frame(repos: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """Counts if EVERY site were labelled (the hard ceiling: no draw rule can exceed it)."""
    per = [
        {
            "repo": r["repo"],
            "sites": sum(r["cells"].get(g, {}).get("N", 0) for g in GROUPS),
            "served_sites": sum(r["cells"].get(g, {}).get("S", 0) for g in GROUPS),
            "distinct_served_targets": sum(row[len(GROUPS)] for row in r["target_vectors"]),
        }
        for r in repos
    ]
    return {
        "repos": per,
        "served_sites": sum(p["served_sites"] for p in per),
        "distinct_served_targets": sum(p["distinct_served_targets"] for p in per),
        "repos_with_served_site": sum(1 for p in per if p["served_sites"] > 0),
        "repos_with_zero_served_sites": sorted(p["repo"] for p in per if p["served_sites"] == 0),
    }


def smallest_cap(repos: Sequence[Mapping[str, Any]], margin: float, floor: str) -> int | None:
    """Smallest uniform per-cell cap whose expectation reaches ONE floor (times `margin`), or None if even labelling everything fails."""
    biggest = max((r["cells"].get(g, {}).get("N", 0) for r in repos for g in GROUPS), default=0)
    if not meets_floor(totals(repos, biggest), floor, margin):
        return None
    lo, hi = 1, biggest
    while lo < hi:
        mid = (lo + hi) // 2
        if meets_floor(totals(repos, mid), floor, margin):
            hi = mid
        else:
            lo = mid + 1
    return lo


def smallest_served_k(repos: Sequence[Mapping[str, Any]], margin: float) -> dict[str, Any] | None:
    """Smallest per-cell number k of SERVED sites to draw (served-stratified draw) meeting the served-site and distinct-target floors.

    Presence of a served site is certain for every repository that has one (k >= 1); the repository floor is judged on the ceiling.
    """

    def at(k: int) -> dict[str, float]:
        parts = [stratified_expectation(r["cells"], r["target_vectors"], k) for r in repos]
        return {key: math.fsum(p[key] for p in parts) for key in ("expected_served_sites", "expected_distinct_targets")}

    def ok(k: int) -> bool:
        t = at(k)
        return t["expected_served_sites"] >= MIN_SERVED_SITES * margin and t["expected_distinct_targets"] >= MIN_CLUSTERS * margin

    biggest = max((r["cells"].get(g, {}).get("S", 0) for r in repos for g in GROUPS), default=0)
    if biggest == 0 or not ok(biggest):
        return None
    lo, hi = 1, biggest
    while lo < hi:
        mid = (lo + hi) // 2
        if ok(mid):
            hi = mid
        else:
            lo = mid + 1
    return {"k_per_cell": lo, **at(lo), "sites_to_label": sum(served_stratified(r["cells"], lo) for r in repos)}


def feasibility(heldout: Sequence[Mapping[str, Any]], dev: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """Feasibility of the unchanged floors for the heldout partial repositories; dev repositories are descriptive only."""
    ceiling = full_frame(heldout)
    current = totals(heldout, CELL_CAP)
    current_floor = {
        "served_sites": {
            "required": MIN_SERVED_SITES,
            "expected": current["expected_served_sites"],
            "met": current["expected_served_sites"] >= MIN_SERVED_SITES,
        },
        "distinct_served_targets": {
            "required": MIN_CLUSTERS,
            "expected": current["expected_distinct_targets"],
            "met": current["expected_distinct_targets"] >= MIN_CLUSTERS,
        },
        "heldout_repos_with_served_sites": {
            "required": MIN_REPOS,
            "expected": current["expected_repos_with_served_site"],
            "p_at_least_required": current["p_at_least_min_repos_with_served_site"],
            "met": current["p_at_least_min_repos_with_served_site"] >= REPO_CONFIDENCE,
        },
    }
    ceiling_floor = {
        "served_sites": {
            "required": MIN_SERVED_SITES,
            "available": ceiling["served_sites"],
            "met": ceiling["served_sites"] >= MIN_SERVED_SITES,
        },
        "distinct_served_targets": {
            "required": MIN_CLUSTERS,
            "available": ceiling["distinct_served_targets"],
            "met": ceiling["distinct_served_targets"] >= MIN_CLUSTERS,
        },
        "heldout_repos_with_served_sites": {
            "required": MIN_REPOS,
            "available": ceiling["repos_with_served_site"],
            "met": ceiling["repos_with_served_site"] >= MIN_REPOS,
        },
    }
    structurally_feasible = all(v["met"] for v in ceiling_floor.values())
    rule: dict[str, Any] = {}
    for margin in MARGINS:
        caps = {f: smallest_cap(heldout, margin, f) for f in FLOORS}
        blocking = sorted(f for f, c in caps.items() if c is None)
        combined = None if blocking else max(c for c in caps.values() if c is not None)
        rule[f"margin_{margin}"] = {
            "smallest_uniform_cap_per_floor": caps,
            "blocking_floors_no_draw_can_meet": blocking,
            "uniform_cap_meeting_all_floors": combined,
            "totals_at_cap": totals(heldout, combined) if combined is not None else None,
            "served_stratified_draw_meeting_site_and_target_floors": smallest_served_k(heldout, margin),
        }
    return {
        "schema": SCHEMA,
        "floors_unchanged": {
            "served_labelled_sites": MIN_SERVED_SITES,
            "distinct_served_targets": MIN_CLUSTERS,
            "heldout_repos_with_served_sites": MIN_REPOS,
        },
        "current_draw": {
            "rule": "corpus_partial_sample.draw",
            "cap_per_repository_kind_cell": CELL_CAP,
            "totals_heldout": current,
            "versus_floors": current_floor,
        },
        "ceiling_if_every_site_labelled": {**ceiling, "versus_floors": ceiling_floor},
        "structurally_feasible_for_any_draw_rule": structurally_feasible,
        "minimal_larger_draw_rule_specification": rule,
        "dev_descriptive": {"totals_current_cap": totals(dev, CELL_CAP), "ceiling": full_frame(dev)},
    }
