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


def meets(t: Mapping[str, Any], margin: float = 1.0) -> bool:
    return (
        t["expected_served_sites"] >= MIN_SERVED_SITES * margin
        and t["expected_distinct_targets"] >= MIN_CLUSTERS * margin
        and t["p_at_least_min_repos_with_served_site"] >= REPO_CONFIDENCE
    )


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


def smallest_cap(repos: Sequence[Mapping[str, Any]], margin: float) -> int | None:
    """Smallest uniform per-cell cap whose EXPECTED counts reach the floors (times `margin`), or None if even labelling everything fails."""
    biggest = max((r["cells"].get(g, {}).get("N", 0) for r in repos for g in GROUPS), default=0)
    ok = lambda c: meets(totals(repos, c), margin)  # noqa: E731
    if not ok(biggest):
        return None
    lo, hi = 1, biggest
    while lo < hi:
        mid = (lo + hi) // 2
        if ok(mid):
            hi = mid
        else:
            lo = mid + 1
    return lo


def smallest_served_k(repos: Sequence[Mapping[str, Any]], margin: float) -> int | None:
    """Smallest per-cell number k of SERVED sites to draw (served-stratified draw) so that served sites reach the floor x margin.

    Distinct targets and repositories are checked at the same k by the full-frame ceiling of the served sites kept (an upper bound)."""
    biggest = max((r["cells"].get(g, {}).get("S", 0) for r in repos for g in GROUPS), default=0)
    if sum(served_stratified(r["cells"], None) for r in repos) < MIN_SERVED_SITES * margin:
        return None
    lo, hi = 1, max(biggest, 1)
    while lo < hi:
        mid = (lo + hi) // 2
        if sum(served_stratified(r["cells"], mid) for r in repos) >= MIN_SERVED_SITES * margin:
            hi = mid
        else:
            lo = mid + 1
    return lo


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
        cap = smallest_cap(heldout, margin) if structurally_feasible else None
        rule[f"margin_{margin}"] = {
            "uniform_cap_per_cell": cap,
            "totals_at_cap": totals(heldout, cap) if cap is not None else None,
            "served_stratified_k_per_cell": smallest_served_k(heldout, margin) if structurally_feasible else None,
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
