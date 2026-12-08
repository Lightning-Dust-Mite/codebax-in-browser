"""Synthetic clustered population generator for the Gate B corpus v3 validation plan (PROTOCOL V3 section 9.1; CIB-58).

SYNTHETIC ONLY. Nothing here reads a label, a draw, an agreement file, an analyzer output, a per-repository heldout frame count or a
heldout tree.
Inputs are dev-only frame aggregates (`power_analysis.FRAME_PROFILES`), the published aggregate frame sizes, and swept planning parameters.

Model (an assumption set, stated so a reviewer can reprice it; none of it is measured):
- A frame of `frame_symbols` symbols split over repositories (relative `repo_sizes`, largest-remainder allocation). Each symbol has a
  candidate-site count c (dev stratum mixture with a lognormal fit, or a stylised two-point layout) and an answered true-reference count
  m ~ Binomial(c, f * ANSWERED_SHARE): the planning moments of `power_analysis.cluster_moments` (E[m] = f * 0.9 * E[c]).
- `draw_sample` is the section 5.1 threshold rule on a seeded uniform key: select iff u <= pi*, so every symbol has the same inclusion
  probability; the realised sample size is random with sd about sqrt(S).
- `realise` gives each sampled symbol its error counts. Three INDEPENDENT channels (definition error rate e_d, reference false-positive
  odds, reference miss rate q), each a hierarchical Beta-binomial: repository effect with intra-repository correlation `rho_repo`
  (redrawn per call, i.e. a superpopulation over repositories), then a symbol effect with intra-symbol correlation `rho_symbol`
  conditional on
  the repository, then site-level Bernoulli errors. rho = 0 and rho = 1 are explicit edge cases (no effect; all-or-nothing). The marginal
  (ratio-of-expectations) metric of every channel is EXACTLY the requested one: definition error rate e_d; reference precision 1 - e_p via a
  false-positive count Binomial(tp, odds-rate) with mean odds e_p / (1 - e_p); recall 1 - q via missed true references.
- Independence between the three channels and a common correlation structure for all repositories are assumptions; Holm is valid under
  any dependence, so they affect power, not validity.
"""

import bisect
import hashlib
import math
import random
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from statistics import NormalDist
from typing import Literal, NamedTuple

import power_analysis as pa
from corpus_stats import METRICS, SymbolOutcome

ANSWERED_SHARE = pa.PLANNING_COVERAGE  # the planning coverage S was sized with (power_analysis.PLANNING_COVERAGE)
SizeModel = Literal["dev_mixture", "stylised"]
STYLISED_SMALL = (3, 0.95)  # (candidate sites, share of symbols)
STYLISED_LARGE_SITES = 100  # candidate sites of the remaining symbols, scaled by `tail`, capped at the frame cap


def derive_seed(base: int, *parts: object) -> int:
    """Deterministic 63-bit seed from a base seed and labelled parts: the SAME value in a chunked run and a single run."""
    text = "|".join([str(base), *map(str, parts)])
    return int.from_bytes(hashlib.sha256(text.encode()).digest()[:8], "big") >> 1


@dataclass(frozen=True)
class PopulationSpec:
    language: str
    repo_sizes: Sequence[int]  # relative repository sizes (any positive integers); scaled to `frame_symbols`
    frame_symbols: int
    size_model: SizeModel
    target_share: float  # f: share of candidate sites that are answered true references
    tail: float
    error_rate: Mapping[str, float]  # per metric: definition/reference error rate (1 - target) and recall miss rate
    rho_symbol: float
    rho_repo: float
    seed: int


@dataclass(frozen=True)
class Population:
    spec: PopulationSpec
    repo_of: tuple[int, ...]  # repository index of every frame symbol
    candidates: tuple[int, ...]
    answered: tuple[int, ...]  # m: answered true-reference sites of every frame symbol
    n_repos: int


class SampledSymbol(NamedTuple):
    position: int
    repo: int
    candidates: int
    answered: int


def synthetic_repo_sizes(n_repos: int, spread: float = 1.0) -> list[int]:
    """Deterministic skewed relative sizes (lognormal quantiles). Synthetic by assumption; NOT the per-repository heldout frame counts."""
    if n_repos < 1 or spread < 0.0:
        raise ValueError("require n_repos >= 1 and spread >= 0")
    sizes = []
    for i in range(n_repos):
        z = NormalDist().inv_cdf((i + 0.5) / n_repos)
        sizes.append(max(1, round(1000.0 * math.exp(0.8 * spread * z))))
    return sizes


def _check_spec(spec: PopulationSpec) -> None:
    if spec.size_model not in ("dev_mixture", "stylised"):
        raise ValueError(f"unknown size_model {spec.size_model!r}")
    if spec.size_model == "dev_mixture" and spec.language not in pa.FRAME_PROFILES:
        raise ValueError(f"no dev profile for language {spec.language!r}")
    if not spec.repo_sizes or any(s < 1 for s in spec.repo_sizes):
        raise ValueError("repo_sizes must be positive")
    if spec.frame_symbols < len(spec.repo_sizes):
        raise ValueError("frame_symbols must be at least the number of repositories")
    if not 0.0 < spec.target_share <= 1.0 or spec.tail <= 0.0:
        raise ValueError("require 0 < target_share <= 1 and tail > 0")
    if not (0.0 <= spec.rho_symbol <= 1.0 and 0.0 <= spec.rho_repo <= 1.0):
        raise ValueError("require rho_symbol and rho_repo in [0, 1]")
    for metric in METRICS:
        rate = spec.error_rate.get(metric)
        if rate is None or not 0.0 <= rate < 1.0:
            raise ValueError(f"error_rate[{metric!r}] must be in [0, 1)")


def _allocate(total: int, weights: Sequence[int]) -> list[int]:
    """Largest-remainder allocation of `total` over relative `weights`, at least one each."""
    n = len(weights)
    base = [1] * n
    left = total - n
    scale = sum(weights)
    raw = [left * w / scale for w in weights]
    floor = [int(x) for x in raw]
    order = sorted(range(n), key=lambda i: (-(raw[i] - floor[i]), i))
    extra = left - sum(floor)
    for i in order[:extra]:
        floor[i] += 1
    return [b + f for b, f in zip(base, floor, strict=True)]


def _candidate_sampler(spec: PopulationSpec) -> tuple[list[float], list[list[float]]]:
    """(cumulative stratum weights, per-stratum cumulative candidate pmf over c = 1..cap) for the dev mixture."""
    profile = pa.FRAME_PROFILES[spec.language]
    total = sum(n for n, _, _ in profile.strata.values())
    stratum_cum: list[float] = []
    pmf_cum: list[list[float]] = []
    run = 0.0
    for name in sorted(profile.strata):
        n, p50, p90 = profile.strata[name]
        run += n / total
        stratum_cum.append(run)
        cum: list[float] = []
        acc = 0.0
        for p in pa.candidate_pmf(p50, p90, spec.tail):
            acc += p
            cum.append(acc)
        pmf_cum.append(cum)
    return stratum_cum, pmf_cum


def build_population(spec: PopulationSpec) -> Population:
    """The frame: repository, candidate count and answered true-reference count of every symbol. Deterministic in `spec.seed`."""
    _check_spec(spec)
    rng = random.Random(derive_seed(spec.seed, "population", spec.language))
    counts = _allocate(spec.frame_symbols, spec.repo_sizes)
    repo_of = [r for r, n in enumerate(counts) for _ in range(n)]
    rate = spec.target_share * ANSWERED_SHARE
    candidates: list[int] = []
    answered: list[int] = []
    if spec.size_model == "dev_mixture":
        stratum_cum, pmf_cum = _candidate_sampler(spec)
        for _ in repo_of:
            s = min(bisect.bisect_left(stratum_cum, rng.random()), len(pmf_cum) - 1)
            c = min(bisect.bisect_left(pmf_cum[s], rng.random()), len(pmf_cum[s]) - 1) + 1
            candidates.append(c)
            answered.append(rng.binomialvariate(c, rate))
    else:
        large = max(1, min(pa.MAX_CANDIDATES, round(STYLISED_LARGE_SITES * spec.tail)))
        for _ in repo_of:
            c = STYLISED_SMALL[0] if rng.random() < STYLISED_SMALL[1] else large
            candidates.append(c)
            answered.append(rng.binomialvariate(c, rate))
    return Population(spec, tuple(repo_of), tuple(candidates), tuple(answered), len(counts))


def draw_sample(pop: Population, pi_star: float, seed: int) -> list[SampledSymbol]:
    """Section 5.1: every frame symbol gets a seeded uniform key u and is selected iff u <= pi*: equal inclusion probability pi* for all."""
    if not 0.0 < pi_star <= 1.0:
        raise ValueError("require 0 < pi_star <= 1")
    rnd = random.Random(derive_seed(seed, "draw")).random
    picked = [i for i in range(len(pop.repo_of)) if rnd() <= pi_star]
    return [SampledSymbol(i, pop.repo_of[i], pop.candidates[i], pop.answered[i]) for i in picked]


def beta_rate(rng: random.Random, mean: float, rho: float) -> float:
    """One draw from a Beta with the given mean and intra-class correlation rho. rho = 0: the mean; rho = 1: Bernoulli(mean) (0 or 1)."""
    if mean <= 0.0:
        return 0.0
    if mean >= 1.0:
        return 1.0
    if rho <= 0.0:
        return mean
    if rho >= 1.0:
        return 1.0 if rng.random() < mean else 0.0
    scale = (1.0 - rho) / rho
    return rng.betavariate(mean * scale, (1.0 - mean) * scale)


def channel_means(error_rate: Mapping[str, float]) -> tuple[float, float, float]:
    """(definition error rate, false-positive odds rate per true positive, miss rate) whose ratios of expectations are the requested
    metrics."""
    e_d = error_rate["definition_precision"]
    e_p = error_rate["reference_precision"]
    q = error_rate["reference_recall"]
    return e_d, e_p / (1.0 - e_p), q


def realise(sample: Sequence[SampledSymbol], spec: PopulationSpec, seed: int) -> list[SymbolOutcome]:
    """Error counts of every sampled symbol: hierarchical Beta-binomial per channel (see the module docstring)."""
    _check_spec(spec)
    rng = random.Random(derive_seed(seed, "realise"))
    e_d, odds_fp, miss = channel_means(spec.error_rate)
    n_repos = max((s.repo for s in sample), default=-1) + 1
    n_repos = max(n_repos, len(spec.repo_sizes))
    repo_def = [beta_rate(rng, e_d, spec.rho_repo) for _ in range(n_repos)]
    repo_fp = [beta_rate(rng, odds_fp, spec.rho_repo) for _ in range(n_repos)]
    repo_miss = [beta_rate(rng, miss, spec.rho_repo) for _ in range(n_repos)]
    out: list[SymbolOutcome] = []
    for s in sample:
        name = f"repo-{s.repo:03d}"
        m = s.answered
        if m == 0:
            out.append(SymbolOutcome(name, "main"))
            continue
        wrong = rng.binomialvariate(m, beta_rate(rng, repo_def[s.repo], spec.rho_symbol))
        fn = rng.binomialvariate(m, beta_rate(rng, repo_miss[s.repo], spec.rho_symbol))
        tp = m - fn
        fp = rng.binomialvariate(tp, beta_rate(rng, repo_fp[s.repo], spec.rho_symbol)) if tp > 0 else 0
        out.append(SymbolOutcome(name, "main", def_correct=m - wrong, def_wrong=wrong, ref_tp=tp, ref_fp=fp, ref_fn=fn))
    return out
