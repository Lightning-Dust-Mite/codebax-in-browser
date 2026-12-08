"""Pre-scoring feasibility, power and sizing analysis for the Gate B corpus v3 sampling protocol (CIB-58).

Protocol: docs/engineering/GATE-B-SAMPLING-PROTOCOL-V3.md.

SYNTHETIC COUNTS ONLY. Nothing here reads a label, a draw, an agreement file, an analyzer output or a heldout tree. Inputs are the committed
decision rule of PROTOCOL A11 (`corpus_stats.binom_cdf`, `kish_deff`, `STRESS_ICC`, Holm family of 6), the dev-only frame aggregates in
`FRAME_PROFILES` (corpus/frame-stats-*-dev.json and corpus/candidate-stats-*-dev.json), and swept planning parameters. Everything is a pure,
deterministic function (no randomness, no I/O except `main`), so the numbers table of the protocol is reproducible with
`python3 power_analysis.py` and guarded by a unit test against `corpus/v3/PROTOCOL-V3-DRAFT.json`.

What the numbers mean (and do not):
- Required EFFECTIVE n is exact for independent trials (binomial tail; equal to the CP p-value rule of `corpus_stats.cp_pvalue`).
  Raw n = effective n x deff, where deff is the Kish factor 1 + (m* - 1) * rho. That conversion is an approximation, labelled as such; it is
  never called an exact interval for clustered data.
- m* is the size-weighted mean cluster size sum(m^2) / sum(m) of answered queries per symbol, the same quantity `corpus_stats` uses. Its
  planning value comes from a lognormal fit to dev percentiles and a swept target share f; it is an illustration, not a measurement of the
  heldout. `m_star` and `mean_m` are therefore also direct inputs of every sizing function.
- Power is the probability that the PASS rule holds when the true error rate is the stated design alternative, for ONE test at one alpha.
  The Holm step actually reached depends on the outcome, so planning uses the Bonferroni alpha (guaranteed no stricter) and reports the best
  reachable step only as an optimistic bound.
"""

import json
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import corpus_stats as cs

FWER = 0.05
FAMILY_SIZE = 6
ALPHA_BONFERRONI = FWER / FAMILY_SIZE  # strictest Holm step; planning alpha
ALPHA_BEST_HOLM = FWER / 2  # least strict step a real test can reach while TypeScript recall is unassessable (p = 1)
ALPHA_SINGLE = FWER  # single test (ADR-0005 section 1; the separate partial-bucket test)
TARGETS: Mapping[str, float] = cs.DEFAULT_TARGETS
ICC_NOMINAL = 0.1
ICC_STRESS = cs.STRESS_ICC
ICC_SWEEP: tuple[float, ...] = (0.1, 0.2, 0.3, 0.5, 1.0)
DESIGN_ALTERNATIVE_FRACTION = 1 / 3  # design alternative: true error (or miss) rate = this fraction of the permitted rate
DESIGN_POWER = 0.80
ALTERNATIVE_FRACTIONS: tuple[float, ...] = (1 / 5, 1 / 4, 1 / 3, 1 / 2)
PLANNING_COVERAGE = 0.9  # assumed share of queries the analyzer answers; swept in the tables
COVERAGE_SWEEP: tuple[float, ...] = (0.7, 0.8, 0.9, 1.0)
TARGET_SHARE_SWEEP: tuple[float, ...] = (0.2, 0.5, 0.9)  # share of a symbol's candidate sites that are true references (m = f * c)
TAIL_SWEEP: tuple[float, ...] = (0.75, 1.0, 1.25)  # multiplier on the lognormal sigma of the candidate-count distribution
MAX_CANDIDATES = 150  # the A5/A6 frame cap
N_SEARCH_LIMIT = 2_000_000


# ---------------------------------------------------------------- exact binomial sizing (independent-trial equivalent)


def error_cdf(max_errors: int, n: int, target: float) -> float:
    """P(errors <= max_errors) for n trials with error rate 1 - target: the exact one-sided p-value of H0: metric <= target."""
    if max_errors < 0 or n < 1 or not 0.0 < target < 1.0:
        raise ValueError("require max_errors >= 0, n >= 1 and 0 < target < 1")
    return cs.binom_cdf(max_errors, n, 1.0 - target)


def min_effective_n(max_errors: int, target: float, alpha: float) -> int:
    """Smallest effective n at which `max_errors` errors still pass (p-value <= alpha). Monotone in n: exponential search, bisection."""
    if not 0.0 < alpha < 0.5:
        raise ValueError("require 0 < alpha < 0.5")
    lo = max_errors + 1
    hi = lo
    while error_cdf(max_errors, hi, target) > alpha:
        hi *= 2
        if hi > N_SEARCH_LIMIT:
            raise ValueError("no n below the search limit")
    while lo < hi:
        mid = (lo + hi) // 2
        if error_cdf(max_errors, mid, target) <= alpha:
            hi = mid
        else:
            lo = mid + 1
    return lo


def max_errors_at(n_eff: int, target: float, alpha: float) -> int:
    """Largest number of effective errors that still passes at n_eff (-1 when even zero errors cannot pass). Bisection."""
    if error_cdf(0, n_eff, target) > alpha:
        return -1
    lo, hi = 0, n_eff
    while lo < hi:  # largest k with cdf(k) <= alpha; cdf is increasing in k
        mid = (lo + hi + 1) // 2
        if error_cdf(mid, n_eff, target) <= alpha:
            lo = mid
        else:
            hi = mid - 1
    return lo


def power_at(n_eff: int, target: float, alpha: float, alt_error_rate: float) -> float:
    """P(PASS) at effective n when the true error rate is `alt_error_rate` (independent-trial equivalent). 0.0 when PASS is impossible."""
    if not 0.0 <= alt_error_rate < 1.0 - target + 1e-15:
        raise ValueError("the design alternative must not exceed the permitted error rate")
    c = max_errors_at(n_eff, target, alpha)
    return 0.0 if c < 0 else cs.binom_cdf(c, n_eff, alt_error_rate)


def n_for_power(target: float, alpha: float, alt_error_rate: float, power: float) -> tuple[int, int]:
    """(first, robust) effective n reaching `power`.

    Power is a sawtooth in n: it jumps up each time one more error becomes tolerable and decays in between. `first` is the smallest n at
    which the power is reached; `robust` is the smallest n from which the power holds for EVERY larger n (the planning value).
    Both are found on segment boundaries (the n at which k errors first pass), never by a linear scan.
    """
    if not 0.0 < power < 1.0:
        raise ValueError("require 0 < power < 1")
    first: int | None = None
    run_start: int | None = None  # start n of the earliest segment of the current run of segments whose whole range reaches `power`
    streak = 0
    for k in range(0, 4000):
        start = min_effective_n(k, target, alpha)
        nxt = min_effective_n(k + 1, target, alpha)
        if first is None and cs.binom_cdf(k, start, alt_error_rate) >= power:
            first = start
        if cs.binom_cdf(k, nxt - 1, alt_error_rate) >= power:  # the minimum of the segment is at its last n
            if streak == 0:
                run_start = start
            streak += 1
            if streak >= 5:
                break
        else:
            streak, run_start = 0, None
    if first is None or run_start is None:
        raise ValueError("power not reached within the search range")
    return first, run_start


def joint_power_bounds(per_test_power: float, tests: int) -> tuple[float, float]:
    """(lower, upper) bounds on P(all `tests` pass): the independent product is NOT a bound under positive dependence, so the Frechet
    lower bound 1 - tests * (1 - p) and the upper bound p are returned. Dependence between metrics of the same symbols is unknown."""
    if tests < 1 or not 0.0 <= per_test_power <= 1.0:
        raise ValueError("require tests >= 1 and 0 <= power <= 1")
    return max(0.0, round(1.0 - tests * (1.0 - per_test_power), 12)), per_test_power


# ---------------------------------------------------------------- clustering: Kish effective n and raw n


def kish(m_star: float, rho: float) -> float:
    """Kish design effect 1 + (m* - 1) * rho for the size-weighted cluster size m* (floored at 1), as in `corpus_stats._prepare`."""
    return cs.kish_deff(max(m_star, 1.0), rho)


def two_level_deff(m_star_symbol: float, rho_symbol: float, m_star_repo: float, rho_repo: float) -> float:
    """Three-level (repository > symbol > site) additive approximation 1 + (m_s - 1) rho_s + (m_r - 1) rho_r. SENSITIVITY ONLY.

    The frozen A11 rule has no structural repository term (repositories enter through the linearised and bootstrap components once errors
    exist). This function exists so the sweep can show how fast a repository-level correlation would consume the effective n.
    """
    if m_star_symbol < 1.0 or m_star_repo < 1.0 or not (0.0 <= rho_symbol <= 1.0 and 0.0 <= rho_repo <= 1.0):
        raise ValueError("require cluster sizes >= 1 and correlations in [0, 1]")
    return 1.0 + (m_star_symbol - 1.0) * rho_symbol + (m_star_repo - 1.0) * rho_repo


def effective_cap_from_repositories(n_repos: int, rho_repo: float) -> float:
    """Upper limit of the effective n when errors correlate by repository: n_repos / rho_repo as the repository size grows."""
    if n_repos < 1 or not 0.0 < rho_repo <= 1.0:
        raise ValueError("require n_repos >= 1 and 0 < rho_repo <= 1")
    return n_repos / rho_repo


def raw_n(n_eff: float, m_star: float, rho: float) -> int:
    """Raw answered queries needed for an effective n: ceil(n_eff * deff)."""
    return math.ceil(n_eff * kish(m_star, rho) - 1e-9)


def symbols_needed(n_eff: float, m_star: float, mean_m: float, rho: float, coverage: float) -> int:
    """Main-sample symbols needed: raw answered queries / (mean answered-query-eligible sites per symbol x answered share)."""
    if mean_m <= 0.0 or not 0.0 < coverage <= 1.0:
        raise ValueError("require mean_m > 0 and 0 < coverage <= 1")
    return math.ceil(raw_n(n_eff, m_star, rho) / (mean_m * coverage) - 1e-9)


# ---------------------------------------------------------------- cluster-size model from dev frame aggregates


@dataclass(frozen=True)
class FrameProfile:
    """Dev-only frame aggregates for one language: stratum -> (symbols in the dev frame, p50, p90 of candidate sites per declaration)."""

    language: str
    source: str
    strata: Mapping[str, tuple[int, float, float]]


FRAME_PROFILES: Mapping[str, FrameProfile] = {
    "TypeScript": FrameProfile(
        "TypeScript",
        "corpus/frame-stats-TypeScript-dev.json (strata) and corpus/candidate-stats-TypeScript-dev.json (p50, p90); dev split only",
        {
            "class": (448, 9, 74),
            "decorated": (236, 21, 322),
            "function": (10634, 4, 49),
            "local": (152653, 2, 6),
            "member": (25853, 43, 646),
            "module_binding": (22202, 5, 201),
            "nonbmp": (54, 178, 1626),
            "overload": (158, 41, 350),
            "reexport": (161, 17, 422),
            "shadowed": (5876, 2, 6),
        },
    ),
    "Python": FrameProfile(
        "Python",
        "corpus/frame-stats-Python-dev.json (strata) and corpus/candidate-stats-Python-dev.json (p50, p90); dev split only",
        {
            "class": (6746, 2, 36),
            "decorated": (5217, 2, 145),
            "function": (12746, 2, 37),
            "local": (192438, 2, 17),
            "member": (20549, 24, 887),
            "module_binding": (10113, 5, 385),
            "nonbmp": (39, 3, 11),
            "overload": (98, 15, 112),
            "reexport": (741, 10, 63),
            "shadowed": (4890, 2, 32),
        },
    ),
}

Z90 = 1.2815515655446004  # standard normal 90th percentile


def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def candidate_pmf(p50: float, p90: float, tail: float = 1.0, cap: int = MAX_CANDIDATES) -> list[float]:
    """pmf of the candidate-site count c in 1..cap: lognormal, median p50, 90th percentile p90 (sigma scaled by `tail`), conditioned on
    the A5 frame (1 <= c <= cap) and discretised on (c - 0.5, c + 0.5]. An approximation of dev aggregates, not a heldout measurement."""
    if p50 <= 0.0 or tail <= 0.0:
        raise ValueError("require p50 > 0 and tail > 0")
    sigma = max((math.log(max(p90, p50)) - math.log(p50)) / Z90, 0.25) * tail
    mu = math.log(p50)
    mass = [_norm_cdf((math.log(c + 0.5) - mu) / sigma) - _norm_cdf((math.log(max(c - 0.5, 0.5)) - mu) / sigma) for c in range(1, cap + 1)]
    total = sum(mass)
    return [x / total for x in mass]


@dataclass(frozen=True)
class ClusterMoments:
    mean_candidates: float
    mean_m: float  # mean answered-query-eligible sites (true references) per symbol: f * E[c]
    m_star: float  # size-weighted mean: sum(m^2) / sum(m) = f * E[c^2] / E[c], floored at 1


def cluster_moments(profile: FrameProfile, target_share: float, tail: float = 1.0) -> ClusterMoments:
    """Planning moments of the per-symbol query count m = f * c over the dev stratum mixture (continuous approximation, no rounding)."""
    if not 0.0 < target_share <= 1.0:
        raise ValueError("require 0 < target_share <= 1")
    total = sum(n for n, _, _ in profile.strata.values())
    e1 = e2 = 0.0
    for n, p50, p90 in profile.strata.values():
        weight = n / total
        pmf = candidate_pmf(p50, p90, tail)
        e1 += weight * sum(p * c for c, p in enumerate(pmf, 1))
        e2 += weight * sum(p * c * c for c, p in enumerate(pmf, 1))
    return ClusterMoments(e1, target_share * e1, max(1.0, target_share * e2 / e1))


# ---------------------------------------------------------------- the sizing tables


def required_n_table(target: float, alphas: Mapping[str, float], max_errors: int = 7) -> dict[str, list[int]]:
    """Required effective n for 0..max_errors errors at each named alpha."""
    return {name: [min_effective_n(k, target, a) for k in range(max_errors + 1)] for name, a in alphas.items()}


def power_table(
    target: float, alpha: float, fractions: Sequence[float] = ALTERNATIVE_FRACTIONS, power: float = DESIGN_POWER
) -> list[dict[str, Any]]:
    """Effective n for the design power at each alternative (alternative = fraction x permitted error rate)."""
    rows: list[dict[str, Any]] = []
    for fr in fractions:
        q1 = fr * (1.0 - target)
        first, robust = n_for_power(target, alpha, q1, power)
        rows.append({"alt_fraction": fr, "alt_error_rate": q1, "n_eff_first": first, "n_eff_robust": robust})
    return rows


def sizing_grid(
    language: str, n_eff: float, rhos: Sequence[float] = ICC_SWEEP, coverage: float = PLANNING_COVERAGE
) -> list[dict[str, Any]]:
    """Symbols needed over (target share f, tail multiplier, rho) for one language and one effective-n target."""
    profile = FRAME_PROFILES[language]
    rows: list[dict[str, Any]] = []
    for f in TARGET_SHARE_SWEEP:
        for tail in TAIL_SWEEP:
            mo = cluster_moments(profile, f, tail)
            for rho in rhos:
                rows.append(
                    {
                        "target_share": f, "tail": tail, "rho": rho, "mean_m": mo.mean_m, "m_star": mo.m_star, "deff": kish(mo.m_star, rho),
                        "raw_answered": raw_n(n_eff, mo.m_star, rho),
                        "symbols": symbols_needed(n_eff, mo.m_star, mo.mean_m, rho, coverage),
                        "candidate_sites": math.ceil(symbols_needed(n_eff, mo.m_star, mo.mean_m, rho, coverage) * mo.mean_candidates),
                    }
                )  # fmt: skip
    return rows


def planned_symbols(language: str, n_eff: float, rho: float = ICC_STRESS, coverage: float = PLANNING_COVERAGE, round_to: int = 250) -> int:
    """Pre-registered main-sample size S: the maximum over the (f, tail) sweep at `rho`, rounded UP to a multiple of `round_to`."""
    worst = max(r["symbols"] for r in sizing_grid(language, n_eff, (rho,), coverage))
    return math.ceil(worst / round_to) * round_to


def sampling_rate(sample_symbols: int, frame_symbols: int) -> float:
    """Equal inclusion probability pi* = S / N over the union frame."""
    if sample_symbols < 1 or frame_symbols < sample_symbols:
        raise ValueError("require 1 <= sample_symbols <= frame_symbols")
    return sample_symbols / frame_symbols


def v1_prefix_nesting(v1_labelled: int, v1_frame: int, pi_star: float) -> bool:
    """True when the v1 labelled prefix (first `v1_labelled` of `v1_frame` in key order) lies inside the key <= pi* sample."""
    return v1_labelled / v1_frame <= pi_star


# ---------------------------------------------------------------- partial bucket (served sites, one test at alpha 0.05)


def partial_served_sizing(
    n_eff_zero: int, n_eff_power: int, cluster_sizes: Sequence[float], rho: float = ICC_STRESS
) -> list[dict[str, Any]]:
    """Served labelled sites needed for the partial-bucket test for each size-weighted served-target cluster size m*_t.

    With an equal-probability served-site sample the sampling-weight design effect is 1; the cluster design effect is the Kish factor over
    served-target clusters. The scorer floors (300 sites, 100 targets, 8 repositories) are necessary, not sufficient.
    """
    rows: list[dict[str, Any]] = []
    for m_t in cluster_sizes:
        deff = kish(m_t, rho)
        rows.append(
            {
                "m_star_target": m_t, "deff": deff, "sites_zero_error": math.ceil(n_eff_zero * deff - 1e-9),
                "sites_for_power": math.ceil(n_eff_power * deff - 1e-9),
            }
        )  # fmt: skip
    return rows


PARTIAL_BUDGET_LADDER: tuple[int, ...] = (2750, 5500, 11000)


def partial_budget_rung(m_star_target: float, n_eff_power: int, rho: float = ICC_STRESS) -> int | None:
    """Smallest rung of the served-site budget ladder at or above the 80%-power size for the served-target cluster size, else None.

    `m_star_target` is the size-weighted served-target multiplicity sum(t^2) / sum(t) of the SERVED frame (structural data: served flags
    and served targets, no correctness). None means the power size exceeds the top rung (INFEASIBLE_AT_PREREGISTERED_DRAW for power;
    the scorer floors are reported separately and are never lowered).
    """
    needed = math.ceil(n_eff_power * kish(m_star_target, rho) - 1e-9)
    return next((rung for rung in PARTIAL_BUDGET_LADDER if rung >= needed), None)


def partial_census_or_sample(served_sites: int, budget: int) -> dict[str, Any]:
    """Pre-registered served-site rule: label ALL served sites within the budget, else sample at pi = budget / served."""
    if served_sites < 0 or budget < 1:
        raise ValueError("require served_sites >= 0 and budget >= 1")
    if served_sites <= budget:
        return {"mode": "census", "pi": 1.0, "labelled": served_sites}
    return {"mode": "equal_probability_sample", "pi": budget / served_sites, "labelled": budget}


# ---------------------------------------------------------------- assembling the protocol numbers


def protocol_numbers() -> dict[str, Any]:
    """Every number the protocol quotes, as one JSON-serialisable structure (deterministic)."""
    alphas = {"single_0.05": ALPHA_SINGLE, "best_holm_0.025": ALPHA_BEST_HOLM, "bonferroni_0.05_over_6": ALPHA_BONFERRONI}
    out: dict[str, Any] = {
        "generator": "tools/scorer/power_analysis.py",
        "synthetic_only": True,
        "alphas": alphas,
        "required_effective_n_by_errors": {
            "precision_0.99": required_n_table(0.99, alphas),
            "recall_0.95": required_n_table(0.95, alphas),
        },
    }
    prec = power_table(0.99, ALPHA_BONFERRONI)
    prec_best = power_table(0.99, ALPHA_BEST_HOLM)
    rec = power_table(0.95, ALPHA_BONFERRONI)
    out["power_effective_n"] = {
        "precision_bonferroni": prec,
        "precision_best_holm": prec_best,
        "recall_bonferroni": rec,
        "power": DESIGN_POWER,
    }
    primary = next(r for r in prec if abs(r["alt_fraction"] - DESIGN_ALTERNATIVE_FRACTION) < 1e-12)
    n_target = int(primary["n_eff_robust"])
    out["n_eff_target"] = n_target
    out["n_eff_800_check"] = {
        "max_errors_tolerated_at_bonferroni": max_errors_at(800, 0.99, ALPHA_BONFERRONI),
        "max_errors_tolerated_single_0.05": max_errors_at(800, 0.99, ALPHA_SINGLE),
        "power_at_primary_alternative_bonferroni": power_at(800, 0.99, ALPHA_BONFERRONI, primary["alt_error_rate"]),
        "power_at_target_n_eff_bonferroni": power_at(n_target, 0.99, ALPHA_BONFERRONI, primary["alt_error_rate"]),
    }
    out["joint_power_bounds_five_assessable_tests"] = joint_power_bounds(DESIGN_POWER, 5)
    out["repository_correlation_cap"] = {f"rho_repo_{r}": effective_cap_from_repositories(20, r) for r in (0.005, 0.01, 0.02, 0.05)}
    per_language: dict[str, Any] = {}
    for language in ("TypeScript", "Python"):
        moments = {f"f={f}|tail={t}": cluster_moments(FRAME_PROFILES[language], f, t) for f in TARGET_SHARE_SWEEP for t in TAIL_SWEEP}
        s_plan = planned_symbols(language, n_target)
        s_zero = planned_symbols(language, min_effective_n(0, 0.99, ALPHA_BONFERRONI))
        per_language[language] = {
            "profile_source": FRAME_PROFILES[language].source,
            "moments": {k: {"mean_candidates": v.mean_candidates, "mean_m": v.mean_m, "m_star": v.m_star} for k, v in moments.items()},
            "sizing_grid_at_target_n_eff": sizing_grid(language, n_target),
            "planned_symbols_stress_rho_0.3": s_plan,
            "planned_symbols_nominal_rho_0.1": planned_symbols(language, n_target, ICC_NOMINAL),
            "planned_symbols_zero_error_only_stress": s_zero,
            "coverage_sweep_planned_symbols": {str(c): planned_symbols(language, n_target, ICC_STRESS, c) for c in COVERAGE_SWEEP},
        }
    out["per_language"] = per_language
    out["frame_symbols_reported"] = {"TypeScript_v1_20_repositories": 170214, "Python_20_repositories": 297936}
    n_ts = per_language["TypeScript"]["planned_symbols_stress_rho_0.3"]
    n_py = per_language["Python"]["planned_symbols_stress_rho_0.3"]
    out["rates"] = {
        "TypeScript": {f"N_union={n}": sampling_rate(n_ts, n) for n in (100_000, 130_000, 170_000, 220_000)},
        "Python_N_297936": sampling_rate(n_py, 297_936),
        "v1_main_pi_TypeScript": 300 / 170_214,
        "v1_main_pi_Python": 300 / 297_936,
    }
    zero_n = min_effective_n(0, 0.99, ALPHA_SINGLE)
    p_first, p_robust = n_for_power(0.99, ALPHA_SINGLE, DESIGN_ALTERNATIVE_FRACTION * 0.01, DESIGN_POWER)
    out["partial_bucket"] = {
        "alpha": ALPHA_SINGLE,
        "n_eff_zero_error": zero_n,
        "n_eff_power_first": p_first,
        "n_eff_power_robust": p_robust,
        "served_sites_by_cluster_size": partial_served_sizing(zero_n, p_robust, (1.0, 2.0, 3.0, 5.0, 10.0)),
        "budget_ladder": list(PARTIAL_BUDGET_LADDER),
        "budget_rung_by_cluster_size": {str(m): partial_budget_rung(m, p_robust) for m in (1.0, 2.0, 3.0, 5.0, 5.4, 6.0, 10.0)},
        "scorer_floors": {"served_labelled_sites": 300, "distinct_served_targets": 100, "heldout_repositories_with_served_sites": 8},
    }
    return out


# ---------------------------------------------------------------- validation criteria (PROTOCOL V3 section 9.2): exact critical counts

VALIDATION_LEVEL = 0.01  # family-wise false-fail budget of each check (V1, V2); V1 + V2 combined is at most 0.02
V1_REPLICATIONS = 2000
V1_CELLS = 16
V2_CELLS = 24
V2_ALPHAS: tuple[float, ...] = (0.05, 0.025, ALPHA_BONFERRONI)
V2_REPLICATIONS: Mapping[float, int] = {0.05: 4000, 0.025: 4000, ALPHA_BONFERRONI: 10000}
V1_ALTERNATIVE_FWER: tuple[float, ...] = (0.07, 0.065, 0.055)  # true FWERs the V1 criterion is characterised against


def critical_count(replications: int, nominal: float, level: float) -> int:
    """Smallest k with P(Binomial(replications, nominal) >= k) <= level: a cell FAILS iff its count REACHES this value (count >= k).

    Exact one-sided binomial test of H0: true rate <= nominal at `level`. `reaches` (>=) is the only convention used for V1 and V2.
    """
    if replications < 1 or not 0.0 < nominal < 1.0 or not 0.0 < level < 1.0:
        raise ValueError("require replications >= 1, 0 < nominal < 1, 0 < level < 1")
    lo, hi = 0, replications + 1
    while lo < hi:
        mid = (lo + hi) // 2
        if cs.binom_upper_tail(mid, replications, nominal) <= level:
            hi = mid
        else:
            lo = mid + 1
    return lo


def reach_probability(replications: int, critical: int, true_rate: float) -> float:
    """P(count >= critical) when the true rate is `true_rate`: the probability a cell fails (power of the criterion)."""
    return cs.binom_upper_tail(critical, replications, true_rate)


def validation_critical_values() -> dict[str, Any]:
    """The pinned V1 and V2 critical counts and the criterion's power figures, as one JSON-serialisable structure (deterministic).

    Fixed BEFORE any result is read. A change to a replication count, a cell count or a level changes these values, never a result.
    """
    v1_level = VALIDATION_LEVEL / V1_CELLS
    v1_critical = critical_count(V1_REPLICATIONS, FWER, v1_level)
    v2_level = VALIDATION_LEVEL / V2_CELLS
    v2 = {}
    for alpha in V2_ALPHAS:
        r = V2_REPLICATIONS[alpha]
        v2[f"alpha_{alpha:.6g}"] = {"alpha": alpha, "replications": r, "critical": critical_count(r, alpha, v2_level)}
    return {
        "generator": "tools/scorer/power_analysis.py validation_critical_values",
        "convention": "a cell FAILS iff its count REACHES (>=) the critical value",
        "level_per_check": VALIDATION_LEVEL,
        "combined_false_fail_bound_V1_plus_V2": 2 * VALIDATION_LEVEL,
        "V1": {
            "replications": V1_REPLICATIONS,
            "cells": V1_CELLS,
            "nominal_fwer": FWER,
            "level_per_cell": v1_level,
            "critical": v1_critical,
            "critical_rate": v1_critical / V1_REPLICATIONS,
            "fail_probability_at_true_fwer": {f"{q:g}": reach_probability(V1_REPLICATIONS, v1_critical, q) for q in V1_ALTERNATIVE_FWER},
        },
        "V2": {"cells": V2_CELLS, "level_per_cell": v2_level, "by_alpha": v2},
    }


def to_markdown(numbers: Mapping[str, Any]) -> str:
    """Compact human-readable rendering of the key tables (the protocol document quotes these)."""
    lines = ["# Gate B v3 power analysis (synthetic counts only)", ""]
    lines.append("Required effective n for k errors (precision >= 99%), by alpha:")
    for name, row in numbers["required_effective_n_by_errors"]["precision_0.99"].items():
        lines.append(f"- {name}: " + ", ".join(f"{k}:{v}" for k, v in enumerate(row)))
    lines.append("")
    lines.append(f"Effective-n target (80% power at 1/3 of the permitted error, Bonferroni, robust): {numbers['n_eff_target']}")
    for language, block in numbers["per_language"].items():
        lines.append(f"{language}: planned symbols (rho 0.3) = {block['planned_symbols_stress_rho_0.3']}")
    return "\n".join(lines)


def main(argv: Sequence[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(description="Gate B v3 power analysis (synthetic counts only).")
    parser.add_argument("--json", action="store_true", help="print the full numbers structure as JSON")
    args = parser.parse_args(argv)
    numbers = protocol_numbers()
    print(json.dumps(numbers, indent=2, sort_keys=True) if args.json else to_markdown(numbers))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
