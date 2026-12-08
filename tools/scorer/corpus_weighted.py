"""Weighted estimator for unequal-probability designs (PROTOCOL V3 section 5.4; CIB-58). Pure functions, no I/O.

The complete bucket is an equal-probability draw and uses `corpus_stats.evaluate` unchanged. This module exists for designs with
unequal inclusion probabilities (the partial-bucket repository-floor census) and for any future rule change; it is a NEW module so the
frozen
`corpus_stats.py` is untouched (the protocol text names it `corpus_stats.evaluate_weighted`; the location is recorded in section 9.1).

Specification (section 5.4), per metric, for units i (symbols) with counts (u_i, d_i), weights w_i = 1 / pi_i and clusters c (symbol or
repository):
- point estimate R = sum(w u) / sum(w d);
- linearised deff of a clustering: z_c = sum_{i in c} w_i (u_i - R d_i); V(R) = n_c / (n_c - 1) * sum(z_c^2) / (sum(w d))^2 (z has mean 0 by
  construction of R); deff = V(R) / (R (1 - R) / n) for the SAME n = sum(d) unweighted trials, floored at 1. The weights are already
  inside V,
  so this term is NOT multiplied by the Kish weight deff;
- structural term = Kish cluster deff at rho (1 + (m* - 1) rho, m* size-weighted unweighted cluster size) times the Kish weight deff
  n sum(w^2 d) / (sum(w d))^2 (trial-level weights), independent of observed errors;
- deff = max(linearised symbol, linearised repository, structural), at rho 0.1 and at the stress rho 0.3 (the smaller bound decides);
- bound = Clopper-Pearson lower bound on the effective counts (failures rounded UP, trials DOWN); labelled "approximate", never exact.
There is NO bootstrap component here: section 5.4 specifies none, so this path is the CP-on-effective-n component of A11 only, with the same
floors, Holm family and honesty labels. The existing partial-bucket scorer keeps its own (more conservative) product form unchanged.
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

import corpus_stats as cs
from corpus_stats import METRICS, MetricResult, SymbolOutcome

Unit = tuple[int, int]


def weighted_ratio(units: Sequence[Unit], weights: Sequence[float]) -> float:
    """sum(w u) / sum(w d); 0.0 when sum(w d) = 0."""
    _check(units, weights)
    den = sum(w * d for (_, d), w in zip(units, weights, strict=True))
    return sum(w * u for (u, _), w in zip(units, weights, strict=True)) / den if den > 0 else 0.0


def _check(units: Sequence[Unit], weights: Sequence[float]) -> None:
    if len(units) != len(weights):
        raise ValueError("one weight per unit")
    if any(w <= 0.0 or not math.isfinite(w) for w in weights):
        raise ValueError("weights must be finite and positive")
    if any(u < 0 or d < 0 or u > d for u, d in units):
        raise ValueError("units must be (num, den) with 0 <= num <= den")


def kish_weight_deff(weights: Sequence[float], sizes: Sequence[int] | None = None) -> float:
    """Kish weight design effect n sum(w^2 s) / (sum(w s))^2 with n = sum(s) trials (sizes s default 1 per unit)."""
    s = list(sizes) if sizes is not None else [1] * len(weights)
    if len(s) != len(weights) or any(x < 0 for x in s) or not any(s):
        raise ValueError("need non-negative sizes, one per weight, not all zero")
    if any(w <= 0.0 for w in weights):
        raise ValueError("weights must be positive")
    n = sum(s)
    return n * sum(w * w * x for w, x in zip(weights, s, strict=True)) / sum(w * x for w, x in zip(weights, s, strict=True)) ** 2


def weighted_linearised_deff(units: Sequence[Unit], weights: Sequence[float], groups: Sequence[str] | None = None) -> float:
    """Linearised variance of the weighted ratio over the SRS variance of the same n unweighted trials, floored at 1.

    Clusters are the units themselves (symbols) or, when `groups` names a cluster per unit, the groups (repositories): the cluster total is
    z_c = sum over the cluster's units of w (u - R d). 1.0 with fewer than 2 clusters, no trials, singleton trials or a ratio of 0 or 1.
    """
    _check(units, weights)
    n = sum(d for _, d in units)
    den_w = sum(w * d for (_, d), w in zip(units, weights, strict=True))
    ratio = weighted_ratio(units, weights)
    keys: list[object] = list(range(len(units))) if groups is None else list(groups)
    if len(keys) != len(units):
        raise ValueError("one group per unit")
    totals: dict[object, float] = {}
    sizes: dict[object, int] = {}
    for k, (u, d), w in zip(keys, units, weights, strict=True):
        totals[k] = totals.get(k, 0.0) + w * (u - ratio * d)
        sizes[k] = sizes.get(k, 0) + d
    n_clusters = len(totals)
    if n_clusters < 2 or n == 0 or den_w == 0.0 or all(v <= 1 for v in sizes.values()):
        return 1.0
    srs = ratio * (1.0 - ratio) / n
    if srs == 0.0:
        return 1.0
    variance = n_clusters / (n_clusters - 1) * sum(t * t for t in totals.values()) / den_w**2
    return max(1.0, variance / srs)


def weighted_effective_counts(ratio: float, trials: int, deff: float) -> tuple[int, int]:
    """Effective (successes, trials): n_eff rounds DOWN, effective failures round UP, so the bound is never optimistic."""
    if deff < 1.0:
        raise ValueError("deff must be >= 1")
    n_eff = math.floor(trials / deff + 1e-9)
    failures = min(n_eff, math.ceil((1.0 - ratio) * trials / deff - 1e-9)) if ratio < 1.0 else 0
    return max(n_eff - failures, 0), n_eff


@dataclass(frozen=True)
class _WPrepared:
    key: str
    target: float
    ratio: float
    trials: int
    n_symbols: int
    n_repos: int
    deff: float
    deff_stress: float
    blockers: tuple[str, ...]
    coverage: float
    abstention_rate: float


def _prepare_weighted(
    key: str,
    metric: str,
    target: float,
    outcomes: Sequence[SymbolOutcome],
    weights: Sequence[float],
    icc_symbol: float,
    min_symbols: int,
    min_repos: int,
    unassessable: str | None,
) -> _WPrepared:
    units = [cs._pairs(o, metric) for o in outcomes]
    _check(units, weights)
    trials = sum(d for _, d in units)
    ratio = weighted_ratio(units, weights)
    live = [d for _, d in units if d > 0]
    size_weighted = sum(d * d for d in live) / trials if trials else 1.0
    measured = max(weighted_linearised_deff(units, weights), weighted_linearised_deff(units, weights, [o.repo for o in outcomes]))
    weight_deff = kish_weight_deff(weights, [d for _, d in units]) if trials else 1.0
    kish = max(size_weighted, 1.0)
    deff = max(measured, cs.kish_deff(kish, icc_symbol) * weight_deff)
    deff_stress = max(measured, cs.kish_deff(kish, max(icc_symbol, cs.STRESS_ICC)) * weight_deff)
    live_repos = len({o.repo for o, (_, d) in zip(outcomes, units, strict=True) if d > 0})
    blockers: list[str] = []
    if unassessable is not None:
        blockers.append(unassessable)
    if len(live) < min_symbols:
        blockers.append(f"fewer than {min_symbols} main-sample symbols with trials ({len(live)}): indicative only")
    if live_repos < min_repos:
        blockers.append(f"fewer than {min_repos} repositories with trials ({live_repos}): indicative only")
    if trials == 0:
        blockers.append("no trials for this metric")
    coverage, abstention = cs._coverage(outcomes, metric)
    return _WPrepared(key, target, ratio, trials, len(live), live_repos, deff, deff_stress, tuple(blockers), coverage, abstention)


def _wpvalue(p: _WPrepared) -> float:
    if p.blockers:
        return 1.0
    s_eff, n_eff = weighted_effective_counts(p.ratio, p.trials, p.deff)
    return cs.cp_pvalue(s_eff, n_eff, p.target) if n_eff > 0 else 1.0


def _wbound(p: _WPrepared, alpha: float, deff: float) -> float:
    if p.trials == 0:
        return 0.0
    s_eff, n_eff = weighted_effective_counts(p.ratio, p.trials, deff)
    return cs.cp_lower(s_eff, n_eff, alpha) if n_eff > 0 else 0.0


def evaluate_weighted(
    outcomes_by_language: Mapping[str, Sequence[SymbolOutcome]],
    weights_by_language: Mapping[str, Sequence[float]],
    *,
    targets: Mapping[str, float] = cs.DEFAULT_TARGETS,
    alpha: float = 0.05,
    icc_symbol: float = 0.1,
    min_symbols: int = 100,
    min_repos: int = 8,
    unassessable: Mapping[str, str] | None = None,
) -> dict[str, MetricResult]:
    """Weighted analogue of `corpus_stats.evaluate` (module docstring). `weights_by_language[lang][i]` = 1 / pi of `outcomes[i]`.

    Same keys, floors, Holm family of 3 metrics x languages (unassessable tests stay in with p = 1), main-role-only rule and verdict logic
    as `evaluate`; the bound is the CP component only and is labelled approximate (a weighted interval is never exact).
    """
    cs._check_alpha(alpha)
    blocked = dict(unassessable or {})
    prepared: list[_WPrepared] = []
    for language in sorted(outcomes_by_language):
        outcomes = list(outcomes_by_language[language])
        weights = list(weights_by_language[language])
        if len(weights) != len(outcomes):
            raise ValueError(f"{language}: one weight per outcome")
        bad = sorted({o.role for o in outcomes if o.role != "main"})
        if bad:
            raise ValueError(f"{language}: roles {bad} are descriptive and must not be pooled; pass main-sample symbols only")
        for metric in METRICS:
            key = f"{language}:{metric}"
            prepared.append(
                _prepare_weighted(key, metric, targets[metric], outcomes, weights, icc_symbol, min_symbols, min_repos, blocked.get(key))
            )
    pvalues = [_wpvalue(p) for p in prepared]
    alphas = cs.holm_step_alphas(pvalues, alpha)
    results: dict[str, MetricResult] = {}
    for p, pv, a in zip(prepared, pvalues, alphas, strict=True):
        lower = min(_wbound(p, a, p.deff), _wbound(p, a, p.deff_stress))
        passed = not p.blockers and lower >= p.target
        method = cs.require_honest_label(cs.METHOD_CP_EFFECTIVE, clustered=True)
        name = p.key.split(":")[1]
        claim = (
            f"{name} >= {p.target:.4g} at Holm-adjusted FWER {alpha} (approximate, weighted, conditional on the structural ICC)"
            if passed
            else f"{name} >= {lower:.4f} at Holm-step alpha {a:.4g} (approximate, weighted); target {p.target:.4g} NOT_VERIFIED"
        )
        results[p.key] = MetricResult(
            key=p.key, point=p.ratio, lower_bound=lower, target=p.target, alpha_used=a, method=method,
            effective_n=p.trials / p.deff, deff=p.deff, trials=p.trials, n_symbols=p.n_symbols, n_repos=p.n_repos,
            coverage=p.coverage, abstention_rate=p.abstention_rate, verdict=cs.PASS if passed else cs.NOT_VERIFIED,
            strongest_claim=claim, pvalue=pv, caveats=p.blockers,
        )  # fmt: skip
    return results
