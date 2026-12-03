"""Confidence-bound acceptance method for the semantic accuracy objectives (PROTOCOL A11, CIB-58). Pure functions, no I/O.

Three metrics (definition precision, reference precision, reference recall) times two languages are tested one-sided against
their targets on the MAIN heldout sample only (an equal-probability prefix of one hash-ordered permutation, so every symbol has the
same inclusion probability and the ratio estimator needs no weights). High-fan-out and supplement symbols are descriptive and are
rejected by `evaluate`, never pooled.

What is exact and what is not (A11 states the same):
- `cp_lower` / `cp_upper` / `binom_cdf` are exact Clopper-Pearson for INDEPENDENT Bernoulli trials (bisection on the binomial CDF;
  numerical error only). A simple random sample of symbols without replacement from a finite frame makes it conservative.
- Sites within a symbol and symbols within a repository are not independent. For such data NO exact interval is claimed:
  the bound is the minimum of (a) Clopper-Pearson on an effective sample size n / deff and (b) symbol-level and repository-level
  cluster bootstrap percentile bounds. Both are approximations, and the label says so (`require_honest_label`).
- The bootstrap percentile bound is degenerate with zero errors (it equals 1) and the linearised deff is 1 there, so the bootstrap
  can never produce a PASS alone: the decision bound is the minimum of all components, and the Kish term (structural, needs no
  errors) keeps the effective sample size honest.
- The family of 6 tests is controlled with Holm (step-down, FWER 0.05). Each reported bound is computed at the alpha of its Holm
  step, so the rule `PASS iff lower_bound >= target` holds literally (given the floors).
"""

import math
import random
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from math import exp, lgamma, log, log1p

METRICS: tuple[str, ...] = ("definition_precision", "reference_precision", "reference_recall")
DEFAULT_TARGETS: Mapping[str, float] = {"definition_precision": 0.99, "reference_precision": 0.99, "reference_recall": 0.95}

STRESS_ICC = 0.3  # sensitivity ICC a PASS must also survive
METHOD_EXACT = "exact CP, independent"
METHOD_CP_EFFECTIVE = "CP on effective n, approximate"
METHOD_BOOTSTRAP = "cluster bootstrap, approximate"
METHOD_COMBINED = "min(CP on effective n, cluster bootstrap), approximate"
APPROXIMATE_METHODS = (METHOD_CP_EFFECTIVE, METHOD_BOOTSTRAP, METHOD_COMBINED)

PASS = "PASS"
NOT_VERIFIED = "NOT_VERIFIED"

CLAIM_SCOPE = "agreement with agent-adjudicated labels (not human-verified); main-sample population only"


# ---------------------------------------------------------------- exact binomial machinery


def binom_cdf(k: int, n: int, p: float) -> float:
    """P(X <= k) for X ~ Binomial(n, p), summed in log space so large n cannot overflow or underflow."""
    if k < 0:
        return 0.0
    if k >= n:
        return 1.0
    if p <= 0.0:
        return 1.0
    if p >= 1.0:
        return 0.0
    log_p, log_q = log(p), log1p(-p)
    terms = [lgamma(n + 1) - lgamma(i + 1) - lgamma(n - i + 1) + i * log_p + (n - i) * log_q for i in range(k + 1)]
    top = max(terms)
    return min(1.0, exp(top) * sum(exp(t - top) for t in terms))


def binom_upper_tail(k: int, n: int, p: float) -> float:
    """P(X >= k) for X ~ Binomial(n, p). Computed from the shorter tail's complement only when that loses no precision."""
    if k <= 0:
        return 1.0
    if k > n:
        return 0.0
    return max(0.0, 1.0 - binom_cdf(k - 1, n, p))


def _check_counts(successes: int, n: int) -> None:
    if n <= 0 or successes < 0 or successes > n:
        raise ValueError("require n > 0 and 0 <= successes <= n")


def _check_alpha(alpha: float) -> None:
    if not 0.0 < alpha < 0.5:
        raise ValueError("require 0 < alpha < 0.5")


def cp_lower(successes: int, n: int, alpha: float) -> float:
    """Exact one-sided Clopper-Pearson lower bound L at level 1 - alpha: P(X >= successes | p = L) = alpha (independent trials)."""
    _check_counts(successes, n)
    _check_alpha(alpha)
    if successes == 0:
        return 0.0
    lo, hi = 0.0, successes / n
    for _ in range(100):  # P(X >= k | p) is increasing in p
        mid = (lo + hi) / 2
        if binom_upper_tail(successes, n, mid) > alpha:
            hi = mid
        else:
            lo = mid
    return lo


def cp_upper(successes: int, n: int, alpha: float) -> float:
    """Exact one-sided Clopper-Pearson upper bound U at level 1 - alpha: P(X <= successes | p = U) = alpha (independent trials)."""
    _check_counts(successes, n)
    _check_alpha(alpha)
    if successes == n:
        return 1.0
    lo, hi = successes / n, 1.0
    for _ in range(100):  # P(X <= k | p) is decreasing in p
        mid = (lo + hi) / 2
        if binom_cdf(successes, n, mid) > alpha:
            lo = mid
        else:
            hi = mid
    return hi


def cp_pvalue(successes: int, n: int, target: float) -> float:
    """Exact one-sided p-value of H0: p <= target against p > target. `cp_lower(k, n, a) >= target` iff this is <= a."""
    _check_counts(successes, n)
    return binom_upper_tail(successes, n, target)


# ---------------------------------------------------------------- design effect and effective sample size


def kish_deff(mean_cluster_size: float, icc: float) -> float:
    """Kish design effect 1 + (m - 1) * icc: structural, so it stays defined at zero errors."""
    if mean_cluster_size < 1.0 or not 0.0 <= icc <= 1.0:
        raise ValueError("require mean_cluster_size >= 1 and 0 <= icc <= 1")
    return 1.0 + (mean_cluster_size - 1.0) * icc


def ratio_estimate(units: Sequence[tuple[int, int]]) -> float:
    """Ratio estimator sum(num) / sum(den) over sampling units. Equal inclusion probabilities, so no weights. 0.0 if sum(den) = 0."""
    den = sum(d for _, d in units)
    return sum(u for u, _ in units) / den if den > 0 else 0.0


def linearised_deff(units: Sequence[tuple[int, int]]) -> float:
    """Cluster-robust (Taylor linearised) variance of the ratio estimator over its SRS-of-trials variance, floored at 1.

    `units` are the (num, den) totals of the clusters (symbols, or repositories). With a single cluster, zero trials or a ratio
    of exactly 0 or 1 there is no variance to compare, so 1.0 is returned and the structural Kish term must cover that case.
    """
    _validate_units(units)
    n_clusters = len(units)
    den = sum(d for _, d in units)
    if n_clusters < 2 or den == 0 or all(d <= 1 for _, d in units):  # singleton clusters are plain Bernoulli trials
        return 1.0
    ratio = ratio_estimate(units)
    srs_var = ratio * (1.0 - ratio) / den
    if srs_var == 0.0:
        return 1.0
    resid = sum((u - ratio * d) ** 2 for u, d in units)
    cluster_var = n_clusters / (n_clusters - 1) * resid / den**2
    return max(1.0, cluster_var / srs_var)


def effective_counts(successes: int, trials: int, deff: float) -> tuple[int, int]:
    """Effective (successes, trials) after dividing by deff. Failures round UP and trials DOWN, so the bound is never optimistic."""
    if deff < 1.0:
        raise ValueError("deff must be >= 1")
    if successes < 0 or successes > trials:
        raise ValueError("require 0 <= successes <= trials")
    n_eff = math.floor(trials / deff + 1e-9)
    failures_eff = min(n_eff, math.ceil((trials - successes) / deff - 1e-9)) if trials > successes else 0
    return max(n_eff - failures_eff, 0), n_eff


def effective_n(trials: int, deff: float) -> float:
    """Effective sample size trials / deff (a real number, for reporting)."""
    if deff < 1.0:
        raise ValueError("deff must be >= 1")
    return trials / deff


# ---------------------------------------------------------------- cluster bootstrap


def cluster_bootstrap_ratios(clusters: Sequence[tuple[int, int]], resamples: int, seed: int) -> list[float]:
    """Sorted bootstrap replicates of the ratio estimator, resampling whole clusters with replacement (seeded, deterministic).

    A replicate with no trials at all is recorded as 0.0 (the conservative value). Percentile bootstrap: approximate, and
    unreliable near 0 or 1 with few events; it is only ever used inside a minimum (see module docstring).
    """
    _validate_units(clusters)
    if not clusters or resamples < 1:
        raise ValueError("need at least one cluster and one resample")
    rng = random.Random(seed)
    n = len(clusters)
    reps: list[float] = []
    for _ in range(resamples):
        num = den = 0
        for _ in range(n):
            u, d = clusters[rng.randrange(n)]
            num += u
            den += d
        reps.append(num / den if den > 0 else 0.0)
    reps.sort()
    return reps


def bootstrap_lower(sorted_reps: Sequence[float], alpha: float) -> float:
    """One-sided percentile lower bound: the floor(alpha * (B + 1))-th smallest replicate; 0.0 when alpha is unresolvable at B."""
    _check_alpha(alpha)
    k = math.floor(alpha * (len(sorted_reps) + 1) + 1e-9)
    return sorted_reps[k - 1] if k >= 1 else 0.0


def bootstrap_pvalue(sorted_reps: Sequence[float], target: float) -> float:
    """Bootstrap p-value (1 + #{replicates < target}) / (B + 1); `bootstrap_lower(reps, a) >= target` iff this is <= a."""
    below = sum(1 for r in sorted_reps if r < target)
    return (1 + below) / (len(sorted_reps) + 1)


# ---------------------------------------------------------------- multiplicity


def holm_adjust(pvalues: Sequence[float]) -> list[float]:
    """Holm step-down adjusted p-values (monotone, capped at 1), in the input order. Controls the FWER under any dependence."""
    m = len(pvalues)
    order = sorted(range(m), key=lambda i: pvalues[i])
    adjusted = [0.0] * m
    running = 0.0
    for rank, i in enumerate(order):
        running = max(running, min(1.0, (m - rank) * pvalues[i]))
        adjusted[i] = running
    return adjusted


def holm_step_alphas(pvalues: Sequence[float], alpha: float) -> list[float]:
    """The per-test alpha at which each test is judged: alpha / (m - rank) up to the first non-rejection, that step's alpha after it.

    A test is rejected by Holm exactly when its p-value is <= the alpha returned here, so a bound computed at this alpha is
    >= target iff Holm rejects.
    """
    m = len(pvalues)
    order = sorted(range(m), key=lambda i: pvalues[i])
    alphas = [alpha / m] * m
    stop: float | None = None
    for rank, i in enumerate(order):
        step = alpha / (m - rank)
        if stop is None and pvalues[i] > step:
            stop = step
        alphas[i] = stop if stop is not None else step
    return alphas


# ---------------------------------------------------------------- honest labelling


def require_honest_label(method: str, clustered: bool) -> str:
    """Return `method` unless it claims exactness for clustered data, in which case raise. Approximations are never called exact."""
    if method == METHOD_EXACT and clustered:
        raise ValueError("an interval for clustered or weighted data is never labelled exact")
    if method not in (METHOD_EXACT, *APPROXIMATE_METHODS):
        raise ValueError(f"unknown method label {method!r}")
    return method


def cohen_kappa(both_yes: int, first_only: int, second_only: int, both_no: int) -> float:
    """Cohen's kappa of two labelers on a binary decision. An input to the label-uncertainty report, never proof of label accuracy."""
    n = both_yes + first_only + second_only + both_no
    if n <= 0 or min(both_yes, first_only, second_only, both_no) < 0:
        raise ValueError("need non-negative counts with n > 0")
    observed = (both_yes + both_no) / n
    expected = ((both_yes + first_only) * (both_yes + second_only) + (second_only + both_no) * (first_only + both_no)) / n**2
    return 1.0 if expected == 1.0 else (observed - expected) / (1.0 - expected)


# ---------------------------------------------------------------- evaluation


@dataclass(frozen=True)
class SymbolOutcome:
    """Scored outcome of one sampled symbol. Counts are over its candidate sites and its queries.

    `ref_fn` MUST include the true references of an abstained find-usages query (recall is over all true references, so
    abstention costs recall). Definition precision is over answered definition queries only; abstentions are reported as
    coverage instead.
    """

    repo: str
    role: str  # "main", "high_fanout" or "supplement"
    def_correct: int = 0
    def_wrong: int = 0
    def_abstained: int = 0
    ref_tp: int = 0
    ref_fp: int = 0
    ref_fn: int = 0
    ref_queries: int = 1
    ref_abstained: int = 0


@dataclass(frozen=True)
class MetricResult:
    key: str
    point: float
    lower_bound: float
    target: float
    alpha_used: float
    method: str
    effective_n: float
    deff: float
    trials: int
    n_symbols: int
    n_repos: int
    coverage: float
    abstention_rate: float
    verdict: str
    strongest_claim: str
    pvalue: float
    caveats: tuple[str, ...] = field(default_factory=tuple)
    claim_scope: str = CLAIM_SCOPE


def _validate_units(units: Sequence[tuple[int, int]]) -> None:
    if any(u < 0 or d < 0 or u > d for u, d in units):
        raise ValueError("units must be (num, den) with 0 <= num <= den")


def _pairs(o: SymbolOutcome, metric: str) -> tuple[int, int]:
    if metric == "definition_precision":
        return o.def_correct, o.def_correct + o.def_wrong
    if metric == "reference_precision":
        return o.ref_tp, o.ref_tp + o.ref_fp
    if metric == "reference_recall":
        return o.ref_tp, o.ref_tp + o.ref_fn
    raise ValueError(f"unknown metric {metric!r}")


def _coverage(outcomes: Sequence[SymbolOutcome], metric: str) -> tuple[float, float]:
    if metric == "definition_precision":
        asked = sum(o.def_correct + o.def_wrong + o.def_abstained for o in outcomes)
        abstained = sum(o.def_abstained for o in outcomes)
    else:
        asked = sum(o.ref_queries for o in outcomes)
        abstained = sum(o.ref_abstained for o in outcomes)
    if asked == 0:
        return 0.0, 0.0
    return 1.0 - abstained / asked, abstained / asked


@dataclass(frozen=True)
class _Prepared:
    key: str
    target: float
    num: int
    den: int
    n_symbols: int
    n_repos: int
    deff: float
    deff_stress: float
    clustered: bool
    sym_reps: list[float]
    repo_reps: list[float]
    coverage: float
    abstention_rate: float
    blockers: tuple[str, ...]
    caveats: tuple[str, ...]


def _prepare(
    key: str,
    metric: str,
    target: float,
    outcomes: Sequence[SymbolOutcome],
    *,
    icc_symbol: float,
    resamples: int,
    seed: int,
    min_symbols: int,
    min_repos: int,
    unassessable: str | None,
) -> _Prepared:
    sym_units = [_pairs(o, metric) for o in outcomes]
    repo_totals: dict[str, tuple[int, int]] = {}
    for o, (u, d) in zip(outcomes, sym_units, strict=True):
        ru, rd = repo_totals.get(o.repo, (0, 0))
        repo_totals[o.repo] = (ru + u, rd + d)
    repo_units = list(repo_totals.values())
    num = sum(u for u, _ in sym_units)
    den = sum(d for _, d in sym_units)
    live_symbols = [d for _, d in sym_units if d > 0]
    # Size-weighted mean cluster size (sum m^2 / sum m): the Kish factor for unequal clusters; the plain mean understates it.
    size_weighted = sum(d * d for d in live_symbols) / den if den else 1.0
    measured = max(linearised_deff(sym_units), linearised_deff(repo_units))
    deff = max(measured, kish_deff(max(size_weighted, 1.0), icc_symbol))
    deff_stress = max(measured, kish_deff(max(size_weighted, 1.0), max(icc_symbol, STRESS_ICC)))
    clustered = any(d > 1 for _, d in sym_units) or any(d > 1 for _, d in repo_units)
    if not clustered:
        deff = deff_stress = 1.0
    blockers: list[str] = []
    if unassessable is not None:
        blockers.append(unassessable)
    live_repos = sum(1 for _, d in repo_units if d > 0)
    if len(live_symbols) < min_symbols:
        blockers.append(f"fewer than {min_symbols} main-sample symbols with trials ({len(live_symbols)}): indicative only")
    if live_repos < min_repos:
        blockers.append(f"fewer than {min_repos} repositories with trials ({live_repos}): indicative only")
    if den == 0:
        blockers.append("no trials for this metric")
    caveats: list[str] = []
    if den > 0 and den - num < 5:
        caveats.append(
            "fewer than 5 error events: repository-level clustering cannot be measured from the data; the bound is conditional on "
            "the structural Kish term alone (open question for independent statistical review)"
        )
    if den > 0 and len(outcomes) >= 1 and not blockers:
        sym_reps = cluster_bootstrap_ratios(sym_units, resamples, seed)
        repo_reps = cluster_bootstrap_ratios(repo_units, resamples, seed + 1)
    else:
        sym_reps, repo_reps = [], []
    coverage, abstention = _coverage(outcomes, metric)
    return _Prepared(
        key, target, num, den, len(live_symbols), live_repos, deff, deff_stress, clustered, sym_reps, repo_reps, coverage, abstention,
        tuple(blockers), tuple(caveats),
    )  # fmt: skip


def _pvalue(p: _Prepared) -> float:
    if p.blockers:
        return 1.0
    if not p.clustered:
        return cp_pvalue(p.num, p.den, p.target)
    s_eff, n_eff = effective_counts(p.num, p.den, p.deff)
    if n_eff <= 0:
        return 1.0
    return max(cp_pvalue(s_eff, n_eff, p.target), bootstrap_pvalue(p.sym_reps, p.target), bootstrap_pvalue(p.repo_reps, p.target))


def _bound(p: _Prepared, alpha: float, deff: float | None = None) -> float:
    if p.den == 0:
        return 0.0
    if not p.clustered:
        return cp_lower(p.num, p.den, alpha)
    s_eff, n_eff = effective_counts(p.num, p.den, p.deff if deff is None else deff)
    cp = cp_lower(s_eff, n_eff, alpha) if n_eff > 0 else 0.0
    if not p.sym_reps:
        return cp
    return min(cp, bootstrap_lower(p.sym_reps, alpha), bootstrap_lower(p.repo_reps, alpha))


def evaluate(
    outcomes_by_language: Mapping[str, Sequence[SymbolOutcome]],
    *,
    targets: Mapping[str, float] = DEFAULT_TARGETS,
    alpha: float = 0.05,
    icc_symbol: float = 0.1,
    resamples: int = 4000,
    seed: int = 20261203,
    min_symbols: int = 100,
    min_repos: int = 8,
    unassessable: Mapping[str, str] | None = None,
) -> dict[str, MetricResult]:
    """Evaluate the 3 metrics x languages family on main-sample symbols. Keys of the result are `"<language>:<metric>"`.

    Symbols whose role is not "main" are rejected (the high-fan-out stratum and the supplement are descriptive and unpooled).
    `unassessable` maps a key to the reason a restricted claim cannot be tested (for example a TypeScript recall pending A8/A9);
    it stays in the Holm family with p = 1 so the family size never shrinks. A verdict is PASS iff the floors hold and
    `lower_bound >= target`, where the bound is computed at the alpha of the metric's Holm step; otherwise NOT_VERIFIED, with
    the strongest claim the bound does support (never a weaker target presented as the objective).
    """
    _check_alpha(alpha)
    blocked = dict(unassessable or {})
    prepared: list[_Prepared] = []
    for language in sorted(outcomes_by_language):
        outcomes = list(outcomes_by_language[language])
        bad = sorted({o.role for o in outcomes if o.role != "main"})
        if bad:
            raise ValueError(f"{language}: roles {bad} are descriptive and must not be pooled; pass main-sample symbols only")
        for metric in METRICS:
            key = f"{language}:{metric}"
            prepared.append(
                _prepare(
                    key, metric, targets[metric], outcomes, icc_symbol=icc_symbol, resamples=resamples, seed=seed,
                    min_symbols=min_symbols, min_repos=min_repos, unassessable=blocked.get(key),
                )
            )  # fmt: skip
    pvalues = [_pvalue(p) for p in prepared]
    alphas = holm_step_alphas(pvalues, alpha)
    results: dict[str, MetricResult] = {}
    for p, pv, a in zip(prepared, pvalues, alphas, strict=True):
        # The PASS must also hold with the structural intra-symbol correlation raised to STRESS_ICC: at zero or few errors the
        # nominal ICC is the only guard against clustered errors (independent review of A11), and it has no empirical basis.
        lower = min(_bound(p, a), _bound(p, a, p.deff_stress))
        passed = not p.blockers and lower >= p.target
        bonferroni = alpha / len(prepared)
        simultaneous = min(_bound(p, bonferroni), _bound(p, bonferroni, p.deff_stress))
        if not p.clustered and p.den > 0:
            method = require_honest_label(METHOD_EXACT, clustered=False)
        else:
            method = require_honest_label(METHOD_COMBINED if p.sym_reps else METHOD_CP_EFFECTIVE, clustered=True)
        point = p.num / p.den if p.den else 0.0
        metric_name = p.key.split(":")[1]
        among = " among answered queries" if metric_name != "reference_recall" else ""
        basis = (
            "exact for independent data" if method == METHOD_EXACT
            else f"approximate, site-weighted, conditional on the structural ICC and on these repositories (also holds at ICC {STRESS_ICC})"
        )  # fmt: skip
        claim = (
            f"{metric_name} >= {p.target:.4g}{among} at Holm-adjusted FWER {alpha} ({basis})"
            if passed
            else f"{metric_name} >= {lower:.4f}{among} at Holm-step alpha {a:.4g}, "
            f"{simultaneous:.4f} at Bonferroni alpha {alpha / len(prepared):.4g} ({basis}); target {p.target:.4g} NOT_VERIFIED"
        )
        results[p.key] = MetricResult(
            key=p.key, point=point, lower_bound=lower, target=p.target, alpha_used=a, method=method,
            effective_n=effective_n(p.den, p.deff), deff=p.deff, trials=p.den, n_symbols=p.n_symbols, n_repos=p.n_repos,
            coverage=p.coverage, abstention_rate=p.abstention_rate, verdict=PASS if passed else NOT_VERIFIED,
            strongest_claim=claim, pvalue=pv, caveats=p.caveats + p.blockers,
        )  # fmt: skip
    return results
