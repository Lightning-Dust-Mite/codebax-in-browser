"""Confidence bounds for Gate B claims (ADR-0005). Pure standard library, deterministic, tested.

Exact (Clopper-Pearson) one-sided bounds are found by bisection on the binomial CDF, so there is no scipy dependency and no
approximation beyond floating point. Clustered data are handled through an effective sample size n / deff, where the design
effect deff is estimated by a seeded cluster bootstrap over clusters (e.g. symbols within repositories).
"""

import math
import random
from math import exp, lgamma, log, log1p


def _binom_cdf(k: int, n: int, p: float) -> float:
    """P(X <= k) for X ~ Binomial(n, p), computed in log space so large n cannot overflow or underflow."""
    if k < 0:
        return 0.0
    if k >= n:
        return 1.0
    if p <= 0.0:
        return 1.0
    if p >= 1.0:
        return 0.0
    log_p, log_q = log(p), log1p(-p)
    log_terms = [lgamma(n + 1) - lgamma(i + 1) - lgamma(n - i + 1) + i * log_p + (n - i) * log_q for i in range(k + 1)]
    top = max(log_terms)
    return min(1.0, exp(top) * sum(exp(t - top) for t in log_terms))


def cp_upper(k: int, n: int, confidence: float = 0.95) -> float:
    """One-sided upper confidence bound on a proportion after k events in n trials (exact Clopper-Pearson)."""
    _check(k, n, confidence)
    if k == n:
        return 1.0
    lo, hi = k / n, 1.0
    for _ in range(100):  # P(X <= k | p) is decreasing in p; find p with P = 1 - confidence
        mid = (lo + hi) / 2
        if _binom_cdf(k, n, mid) > 1.0 - confidence:
            lo = mid
        else:
            hi = mid
    return hi


def cp_lower(k: int, n: int, confidence: float = 0.95) -> float:
    """One-sided lower confidence bound on a proportion after k events in n trials (exact Clopper-Pearson)."""
    _check(k, n, confidence)
    if k == 0:
        return 0.0
    lo, hi = 0.0, k / n
    for _ in range(100):  # P(X >= k | p) is increasing in p; find p with P = 1 - confidence
        mid = (lo + hi) / 2
        if 1.0 - _binom_cdf(k - 1, n, mid) > 1.0 - confidence:
            hi = mid
        else:
            lo = mid
    return lo


def n_needed(max_errors: int, threshold: float, confidence: float = 0.95) -> int:
    """Smallest n such that observing at most `max_errors` errors proves error rate <= threshold at the given confidence."""
    if max_errors < 0 or not 0.0 < threshold < 1.0 or not 0.5 < confidence < 1.0:
        raise ValueError("invalid arguments")
    n = max_errors + 1
    while _binom_cdf(max_errors, n, threshold) > 1.0 - confidence:
        n += 1
    return n


def design_effect(clusters: list[tuple[int, int]], resamples: int = 2000, seed: int = 0) -> float:
    """Design effect (>= 1) of a clustered proportion: cluster-bootstrap variance over simple-random-sampling variance.

    `clusters` holds (events, trials) per cluster. Returns 1.0 when there is no variance to compare (no events or all events).
    This is only an estimate (plug-in, noisy with few events); `gate_deff` is the safeguard. The caller chooses the cluster unit
    (symbols or repositories); coarser units give larger design effects and a harder gate.
    """
    if not clusters or any(t <= 0 or e < 0 or e > t for e, t in clusters):
        raise ValueError("clusters must be non-empty (events, trials) pairs with 0 <= events <= trials")
    total_e = sum(e for e, _ in clusters)
    total_n = sum(t for _, t in clusters)
    p = total_e / total_n
    srs_var = p * (1.0 - p) / total_n
    if srs_var == 0.0 or len(clusters) < 2:
        return 1.0
    rng = random.Random(seed)
    estimates: list[float] = []
    for _ in range(resamples):
        picked = [clusters[rng.randrange(len(clusters))] for _ in clusters]
        n = sum(t for _, t in picked)
        estimates.append(sum(e for e, _ in picked) / n)
    mean = sum(estimates) / len(estimates)
    boot_var = sum((x - mean) ** 2 for x in estimates) / (len(estimates) - 1)
    return max(1.0, boot_var / srs_var)


def kish_deff(mean_cluster_size: float, icc: float) -> float:
    """Kish design effect 1 + (m - 1) * icc from the cluster structure alone (works when there are zero events)."""
    if mean_cluster_size < 1.0 or not 0.0 <= icc <= 1.0:
        raise ValueError("require mean_cluster_size >= 1 and 0 <= icc <= 1")
    return 1.0 + (mean_cluster_size - 1.0) * icc


def gate_deff(clusters: list[tuple[int, int]], icc: float, resamples: int = 2000, seed: int = 0) -> float:
    """Design effect used by the gate: the larger of the bootstrap estimate and the structural Kish value.

    The bootstrap alone degenerates to 1 at zero errors (no variance), exactly the gate's best case, so the structural term
    (with a stated conservative `icc`, replaced by a measured one once the corpus exists) is always applied.
    """
    mean_size = sum(t for _, t in clusters) / len(clusters) if clusters else 1.0
    return max(design_effect(clusters, resamples, seed), kish_deff(mean_size, icc))


def effective(events: int, trials: int, deff: float) -> tuple[int, int]:
    """Effective (events, trials) after dividing by the design effect; events are rounded UP so the bound is never optimistic."""
    if deff < 1.0:
        raise ValueError("deff must be >= 1")
    n_eff = math.floor(trials / deff + 1e-9)
    e_eff = min(n_eff, math.ceil(events / deff - 1e-9)) if events else 0
    return max(e_eff, 0), n_eff


def passes_recall_gate(misses: int, true_refs: int, deff: float = 1.0, max_miss_rate: float = 0.05, confidence: float = 0.95) -> bool:
    """Recall >= 1 - max_miss_rate with the given confidence: one-sided upper bound on the miss rate on the effective sample."""
    return passes_precision_gate(misses, true_refs, deff, max_miss_rate, confidence)


def passes_precision_gate(errors: int, answered: int, deff: float = 1.0, threshold: float = 0.01, confidence: float = 0.95) -> bool:
    """ADR-0005 decision rule: one-sided upper bound on the error rate, on the effective sample, must be <= threshold."""
    e_eff, n_eff = effective(errors, answered, deff)
    if n_eff <= 0:
        return False
    return cp_upper(e_eff, n_eff, confidence) <= threshold


def _check(k: int, n: int, confidence: float) -> None:
    if n <= 0 or k < 0 or k > n or not 0.5 < confidence < 1.0:
        raise ValueError("require n > 0, 0 <= k <= n and 0.5 < confidence < 1")
