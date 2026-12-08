"""Executable validation of the Gate B corpus v3 decision rule (PROTOCOL V3 section 9; CIB-58). Pure Python, deterministic seeds.

SYNTHETIC ONLY: simulated populations from `sim_population`; no label, draw, agreement file, analyzer output or heldout tree is read.

What runs: the ACTUAL frozen decision logic of `corpus_stats.evaluate` (Holm step alphas, the minimum of CP on effective counts and the two
cluster bootstraps, nominal and stress ICC), with ONE substitution: the symbol and repository bootstrap is the grouped bootstrap below
(`grouped_bootstrap_ratios`), which draws the same multinomial over cluster TYPES in O(types) instead of O(clusters). The substitution is
made
by `use_bootstrap`, which swaps `corpus_stats.cluster_bootstrap_ratios` for the duration of one call; `evaluate` itself is not copied or
edited, so the decision logic cannot drift. There is NO screening stage (section 9.5). The grouped bootstrap is a different random stream
from the reference (and replicates are no longer coupled across metrics through a shared seed); distributional equivalence is test V9.

Criteria are exact one-sided binomial tests fixed before running (`power_analysis.validation_critical_values`): a cell FAILS iff its count
REACHES the critical value. A result is "not shown anti-conservative at this resolution", never proof of calibration.
"""

import contextlib
import functools
import math
import random
import subprocess
import time
from collections import Counter
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import Any

import corpus_stats as cs
import corpus_weighted as cw
import power_analysis as pa
import sim_fast
import sim_population as sp
from corpus_stats import METRICS, PASS, SymbolOutcome

Units = Sequence[tuple[int, int]]
Bootstrap = Callable[[Units, int, int], list[float]]
Rule = Callable[[Mapping[str, Sequence[SymbolOutcome]], int, int], Mapping[str, bool]]
Counts = dict[str, int]

UNASSESSABLE: Mapping[str, str] = {"TypeScript:reference_recall": "declared unassessable (A6 item 6, A8, A9): p = 1 in the family"}
ALT_FRACTION = pa.DESIGN_ALTERNATIVE_FRACTION
TARGETS = cs.DEFAULT_TARGETS
BOUNDARY_TEST_K1 = "TypeScript:definition_precision"


# ---------------------------------------------------------------- grouped bootstrap


def grouped_bootstrap_ratios(clusters: Units, resamples: int, seed: int) -> list[float]:
    """Sorted bootstrap replicates of the ratio estimator, resampling cluster TYPES (equal (num, den) pairs) by sequential binomial draws.

    The vector of type counts of one resample of n clusters with replacement is multinomial(n; count_t / n); it is drawn here by the
    standard conditional decomposition x_t ~ Binomial(n - sum of previous, count_t / (n - previous type counts)). Types with no trials
    contribute nothing, so they are never drawn: dropping them leaves the joint law of the other counts unchanged. A replicate with no
    trials
    is recorded as 0.0, as in `cs.cluster_bootstrap_ratios`. When no cluster has an error the ratio is 1.0 whenever any trial is drawn,
    which happens with probability 1 - (z / n)^n for z trial-free clusters: one uniform per resample instead of a multinomial.
    """
    cs._validate_units(clusters)
    if not clusters or resamples < 1:
        raise ValueError("need at least one cluster and one resample")
    rng = random.Random(seed)
    n = len(clusters)
    types = sorted((t for t in Counter(clusters).items() if t[0][1] > 0), key=lambda t: (-t[1], t[0]))
    free = n - sum(c for _, c in types)  # clusters with no trials
    if not types:
        return [0.0] * resamples
    if all(u == d for (u, d), _ in types):
        p_none = (free / n) ** n
        reps = [1.0 if rng.random() >= p_none else 0.0 for _ in range(resamples)]
        reps.sort()
        return reps
    plan: list[tuple[int, int, float]] = []  # (num, den, conditional probability given the previous types were not drawn)
    taken = 0
    for (u, d), c in types:
        plan.append((u, d, c / (n - taken)))
        taken += c
    if _FAST["on"]:  # bit-identical values and stream (sim_fast, item 3)
        reps = sim_fast.grouped_draws(rng, plan, n, resamples)
        reps.sort()
        return reps
    binom = rng.binomialvariate
    reps = []
    for _ in range(resamples):
        left = n
        num = den = 0
        for u, d, q in plan:
            if left == 0:
                break
            x = left if q >= 1.0 else binom(left, q)
            num += x * u
            den += x * d
            left -= x
        reps.append(num / den if den > 0 else 0.0)
    reps.sort()
    return reps


_FAST: dict[str, bool] = {"on": False}


@contextlib.contextmanager
def use_fast() -> Iterator[None]:
    """Run the block on the bit-identical fast paths of `sim_fast`: `corpus_stats.binom_cdf` and `corpus_stats.cp_lower` are swapped for
    the cached ones and the grouped bootstrap inlines its binomial draws. Same values, same random stream, same counts; always restored
    (also on error). Nested use is allowed."""
    module: dict[str, Any] = cs.__dict__
    saved = {name: module[name] for name in ("binom_cdf", "cp_lower")}
    was_on = _FAST["on"]
    module["binom_cdf"], module["cp_lower"] = sim_fast.binom_cdf, sim_fast.cp_lower
    _FAST["on"] = True
    try:
        yield
    finally:
        module.update(saved)
        _FAST["on"] = was_on


@contextlib.contextmanager
def use_bootstrap(bootstrap: Bootstrap) -> Iterator[None]:
    """Swap the bootstrap that `corpus_stats` calls for the duration of the block; always restored (also on error)."""
    module: dict[str, Any] = cs.__dict__
    original = module["cluster_bootstrap_ratios"]
    module["cluster_bootstrap_ratios"] = bootstrap
    try:
        yield
    finally:
        module["cluster_bootstrap_ratios"] = original


def evaluate_frozen(
    outcomes_by_language: Mapping[str, Sequence[SymbolOutcome]],
    *,
    resamples: int = 4000,
    seed: int = 20261203,
    unassessable: Mapping[str, str] | None = UNASSESSABLE,
    bootstrap: Bootstrap = grouped_bootstrap_ratios,
    **kwargs: Any,
) -> dict[str, cs.MetricResult]:
    """`corpus_stats.evaluate` (the frozen rule) with the given bootstrap. Passing `cs.cluster_bootstrap_ratios` reproduces `evaluate`
    exactly."""
    with use_bootstrap(bootstrap):
        return cs.evaluate(outcomes_by_language, resamples=resamples, seed=seed, unassessable=unassessable, **kwargs)


def frozen_rule(outcomes: Mapping[str, Sequence[SymbolOutcome]], resamples: int, seed: int) -> Mapping[str, bool]:
    """The full frozen rule: PASS flag of every test of the family (V1, V3, V8)."""
    return {k: r.verdict == PASS for k, r in evaluate_frozen(outcomes, resamples=resamples, seed=seed).items()}


def iid_cp_rule(outcomes: Mapping[str, Sequence[SymbolOutcome]], resamples: int, seed: int) -> Mapping[str, bool]:
    """DELIBERATELY ANTI-CONSERVATIVE control rule: exact Clopper-Pearson on the raw site counts at alpha 0.05 per test, ignoring
    clustering,
    Holm and the bootstraps. Valid only for independent sites; used as the negative control of the criterion machinery."""
    del resamples, seed
    flags: dict[str, bool] = {}
    for language, outs in outcomes.items():
        for metric in METRICS:
            units = [cs._pairs(o, metric) for o in outs]
            num, den = sum(u for u, _ in units), sum(d for _, d in units)
            flags[f"{language}:{metric}"] = den > 0 and cs.cp_pvalue(num, den, TARGETS[metric]) <= 0.05
    return flags


def lower_bounds(
    outcomes: Sequence[SymbolOutcome],
    metric: str,
    alphas: Sequence[float],
    *,
    resamples: int,
    seed: int,
    bootstrap: Bootstrap = grouped_bootstrap_ratios,
    icc_symbol: float = 0.1,
    min_symbols: int = 100,
    min_repos: int = 8,
) -> list[float]:
    """The decision bound of `evaluate` for ONE metric at each alpha: min(bound at nominal deff, bound at stress deff), as in `evaluate`."""
    with use_bootstrap(bootstrap):
        p = cs._prepare(
            f"x:{metric}", metric, TARGETS[metric], outcomes, icc_symbol=icc_symbol, resamples=resamples, seed=seed,
            min_symbols=min_symbols, min_repos=min_repos, unassessable=None,
        )  # fmt: skip
    return [min(cs._bound(p, a), cs._bound(p, a, p.deff_stress)) for a in alphas]


# ---------------------------------------------------------------- results and exact criteria


@functools.lru_cache(maxsize=1)
def revision() -> str:
    try:
        out = subprocess.run(
            ["git", "rev-parse", "HEAD"], cwd=Path(__file__).parent, capture_output=True, text=True, timeout=10, check=False
        )
        return out.stdout.strip() or "unknown"
    except (OSError, subprocess.SubprocessError):
        return "unknown"


@dataclass(frozen=True)
class CellResult:
    check: str
    cell: str
    params: Mapping[str, Any]
    replications: int
    resamples: int
    seed: int
    revision: str
    count: int
    estimate: float
    lower99: float
    upper99: float
    critical: int | None
    failed: bool | None
    label: str  # "SMOKE", "PILOT" or "FULL": never blank, so a smoke number cannot be mistaken for a result
    extra: Mapping[str, Any] = field(default_factory=dict)

    def to_json(self) -> dict[str, Any]:
        return asdict(self)


def _cp_pair(count: int, replications: int) -> tuple[float, float]:
    lower = cs.cp_lower(count, replications, 0.01) if count > 0 else 0.0
    upper = cs.cp_upper(count, replications, 0.01) if count < replications else 1.0
    return lower, upper


def make_result(
    check: str,
    cell: str,
    params: Mapping[str, Any],
    count: int,
    replications: int,
    resamples: int,
    seed: int,
    label: str,
    *,
    critical: int | None = None,
    failed: bool | None = None,
    extra: Mapping[str, Any] | None = None,
) -> CellResult:
    if replications < 1:
        raise ValueError("a result needs at least one replication")
    lower, upper = _cp_pair(count, replications)
    return CellResult(check, cell, dict(params), replications, resamples, seed, revision(), count, count / replications, lower, upper,
                      critical, failed, label, dict(extra or {}))  # fmt: skip


def criterion_fails(count: int, replications: int, nominal: float, level: float) -> tuple[int, bool]:
    """(critical count, failed): the exact test at `level`; a cell FAILS iff its count REACHES the critical value."""
    critical = pa.critical_count(replications, nominal, level)
    return critical, count >= critical


def merge_counts(*parts: Mapping[str, int]) -> Counts:
    total: Counts = {}
    for part in parts:
        for k, v in part.items():
            total[k] = total.get(k, 0) + v
    return total


# ---------------------------------------------------------------- languages and cells


@dataclass(frozen=True)
class LanguageSetup:
    language: str
    symbols: int  # planned S
    frame_symbols: int  # N: the published aggregate frame size (used only to express pi* = S / N)
    repos: int

    @property
    def pi_star(self) -> float:
        return pa.sampling_rate(self.symbols, self.frame_symbols)

    def scaled(self, factor: float) -> "LanguageSetup":
        """A proportionally smaller frame and sample (unit tests, smoke): same pi*, floors respected by the caller."""
        return LanguageSetup(self.language, max(1, round(self.symbols * factor)), max(1, round(self.frame_symbols * factor)), self.repos)


LANGUAGES: Mapping[str, LanguageSetup] = {
    "TypeScript": LanguageSetup("TypeScript", 4500, 170214, 20),
    "Python": LanguageSetup("Python", 4000, 297936, 20),
}


@functools.lru_cache(maxsize=64)
def _population(setup: LanguageSetup, target_share: float, seed: int) -> sp.Population:
    rates = {m: 0.0 for m in METRICS}  # the frame does not depend on error rates
    spec = sp.PopulationSpec(
        setup.language,
        tuple(sp.synthetic_repo_sizes(setup.repos)),
        setup.frame_symbols,
        "dev_mixture",
        target_share,
        1.0,
        rates,
        0.0,
        0.0,
        seed,
    )
    return sp.build_population(spec)


def error_rates(null_keys: Sequence[str], language: str, fraction: float = ALT_FRACTION) -> dict[str, float]:
    """Per metric: exactly at the target (error 1 - target) when `language:metric` is in `null_keys`, else at `fraction` of the permitted
    error."""
    return {m: (1.0 - TARGETS[m]) if f"{language}:{m}" in null_keys else fraction * (1.0 - TARGETS[m]) for m in METRICS}


def simulate_outcomes(
    setups: Mapping[str, LanguageSetup],
    rates: Mapping[str, Mapping[str, float]],
    rho_symbol: float,
    rho_repo: float,
    target_share: float,
    seed: int,
    *,
    tag: object = "",
    pop_seed: int = 1,
) -> dict[str, list[SymbolOutcome]]:
    """One simulated replicate: a threshold draw and error counts for every language (all seeds derived from `seed` and `tag`)."""
    out: dict[str, list[SymbolOutcome]] = {}
    for language, setup in setups.items():
        pop = _population(setup, target_share, pop_seed)
        spec = sp.PopulationSpec(
            language, tuple(sp.synthetic_repo_sizes(setup.repos)), setup.frame_symbols, "dev_mixture", target_share, 1.0, rates[language],
            rho_symbol, rho_repo, seed,
        )  # fmt: skip
        sample = sp.draw_sample(pop, setup.pi_star, sp.derive_seed(seed, tag, language, "draw"))
        out[language] = sp.realise(sample, spec, sp.derive_seed(seed, tag, language, "realise"))
    return out


# ---------------------------------------------------------------- V1: type-I error of the full rule


@dataclass(frozen=True)
class Type1Cell:
    rho_symbol: float
    rho_repo: float
    target_share: float
    k: int  # 5: global null over every assessable test; 1: only BOUNDARY_TEST_K1 at target, the rest at the design alternative
    informative: bool = False  # reported, not part of the 16-cell criterion

    @property
    def name(self) -> str:
        return f"k{self.k}|rs{self.rho_symbol:g}|rr{self.rho_repo:g}|f{self.target_share:g}" + ("|info" if self.informative else "")


def v1_grid() -> list[Type1Cell]:
    """The 16 criterion cells: rho_symbol {0.1, 0.3} x rho_repo {0, 0.05} x f {0.2, 0.9} x k {5, 1}."""
    return [Type1Cell(rs, rr, f, k) for k in (5, 1) for rs in (0.1, 0.3) for rr in (0.0, 0.05) for f in (0.2, 0.9)]


def v1_informative_grid() -> list[Type1Cell]:
    """Reported as informative only: rho_symbol 0 and {0.5, 1.0} at rho_repo 0, global null."""
    return [Type1Cell(rs, 0.0, f, 5, True) for rs in (0.0, 0.5, 1.0) for f in (0.2, 0.9)]


def null_keys(cell: Type1Cell) -> list[str]:
    assessable = [f"{lang}:{m}" for lang in sorted(LANGUAGES) for m in METRICS if f"{lang}:{m}" not in UNASSESSABLE]
    if cell.k == 5:
        return assessable
    if cell.k == 1:
        return [BOUNDARY_TEST_K1]
    raise ValueError("k must be 5 or 1")


def run_type1_chunk(
    cell: Type1Cell,
    start: int,
    stop: int,
    resamples: int,
    seed: int,
    rule: Rule = frozen_rule,
    setups: Mapping[str, LanguageSetup] = LANGUAGES,
) -> Counts:
    """Replicates [start, stop) of one V1 cell. Every seed derives from (seed, cell, replicate), so any chunking gives identical counts."""
    nulls = null_keys(cell)
    rates = {lang: error_rates(nulls, lang) for lang in setups}
    counts: Counts = {"reps": 0, "fwer": 0}
    for rep in range(start, stop):
        outcomes = simulate_outcomes(setups, rates, cell.rho_symbol, cell.rho_repo, cell.target_share, seed, tag=(cell.name, rep))
        flags = rule(outcomes, resamples, sp.derive_seed(seed, cell.name, rep, "bootstrap"))
        counts["reps"] += 1
        counts["fwer"] += any(flags.get(k, False) for k in nulls)
        for key, passed in flags.items():
            name = f"{'null' if key in nulls else 'alt'}:{key}"
            counts[name] = counts.get(name, 0) + int(passed)
    return counts


def type1_result(
    cell: Type1Cell, counts: Mapping[str, int], resamples: int, seed: int, label: str, n_cells: int = pa.V1_CELLS
) -> CellResult:
    reps = counts["reps"]
    critical, failed = criterion_fails(counts["fwer"], reps, pa.FWER, pa.VALIDATION_LEVEL / n_cells)
    marginals = {k.removeprefix("null:"): v for k, v in counts.items() if k.startswith("null:")}
    power = {k.removeprefix("alt:"): v / reps for k, v in counts.items() if k.startswith("alt:")}
    extra = {
        "marginal_pass_counts_true_nulls_DIAGNOSTIC": marginals,
        "power_of_non_null_tests": power,
        "marginal_never_exceeds_fwer_count": all(v <= counts["fwer"] for v in marginals.values()),
    }
    return make_result("V1", cell.name, asdict(cell), counts["fwer"], reps, resamples, seed, label,
                       critical=critical, failed=None if cell.informative else failed, extra=extra)  # fmt: skip


def run_type1(
    cells: Sequence[Type1Cell],
    replications: int,
    resamples: int,
    seed: int,
    rule: Rule = frozen_rule,
    setups: Mapping[str, LanguageSetup] = LANGUAGES,
    label: str = "FULL",
) -> list[CellResult]:
    """V1 over `cells`: the FULL rule (no screening stage). A cell fails iff its FWER count reaches the exact critical value."""
    return [type1_result(c, run_type1_chunk(c, 0, replications, resamples, seed, rule, setups), resamples, seed, label) for c in cells]


# ---------------------------------------------------------------- V2: coverage of the lower bound


@dataclass(frozen=True)
class CoverageCell:
    rho_symbol: float
    target_share: float
    true_error: float  # 0.01 (the target) or 0.005
    rho_repo: float = 0.0

    @property
    def name(self) -> str:
        return f"rs{self.rho_symbol:g}|f{self.target_share:g}|err{self.true_error:g}|rr{self.rho_repo:g}"


def v2_grid() -> list[CoverageCell]:
    """Eight data-generating cells; each is evaluated at the three alphas, giving the 24 criterion cells."""
    return [CoverageCell(rs, f, e) for rs in (0.1, 0.3) for f in (0.2, 0.9) for e in (0.01, 0.005)]


def _alpha_key(alpha: float) -> str:
    return f"{alpha:.6g}"


def run_coverage_chunk(
    cell: CoverageCell,
    start: int,
    stop: int,
    resamples: int,
    seed: int,
    alphas: Sequence[float] = pa.V2_ALPHAS,
    reps_for: Mapping[float, int] = pa.V2_REPLICATIONS,
    setup: LanguageSetup = LANGUAGES["TypeScript"],
) -> Counts:
    """Replicates [start, stop) of one V2 data cell: TypeScript definition precision, ONE bootstrap per replicate, the decision bound at
    each
    alpha. A replicate counts for an alpha only below that alpha's own replication count (4,000, 4,000 and 10,000)."""
    rates = {setup.language: {"definition_precision": cell.true_error, "reference_precision": 0.0033, "reference_recall": 0.0167}}
    counts: Counts = {}
    for rep in range(start, stop):
        outcomes = simulate_outcomes(
            {setup.language: setup}, rates, cell.rho_symbol, cell.rho_repo, cell.target_share, seed, tag=(cell.name, rep)
        )
        bounds = lower_bounds(outcomes[setup.language], "definition_precision", alphas, resamples=resamples,
                              seed=sp.derive_seed(seed, cell.name, rep, "bootstrap"))  # fmt: skip
        true_value = 1.0 - cell.true_error
        for a, lower in zip(alphas, bounds, strict=True):
            if rep < reps_for[a]:
                key = _alpha_key(a)
                counts[f"reps:{key}"] = counts.get(f"reps:{key}", 0) + 1
                counts[f"miss:{key}"] = counts.get(f"miss:{key}", 0) + int(lower > true_value)
    return counts


def coverage_results(
    cell: CoverageCell, counts: Mapping[str, int], resamples: int, seed: int, label: str, alphas: Sequence[float] = pa.V2_ALPHAS
) -> list[CellResult]:
    out = []
    for a in alphas:
        key = _alpha_key(a)
        reps = counts.get(f"reps:{key}", 0)
        if reps == 0:
            continue
        critical, failed = criterion_fails(counts[f"miss:{key}"], reps, a, pa.VALIDATION_LEVEL / pa.V2_CELLS)
        params = {**asdict(cell), "alpha": a}
        out.append(
            make_result(
                "V2",
                f"{cell.name}|alpha{key}",
                params,
                counts[f"miss:{key}"],
                reps,
                resamples,
                seed,
                label,
                critical=critical,
                failed=failed,
            )
        )
    return out


def run_coverage(
    cells: Sequence[CoverageCell],
    replications: int,
    resamples: int,
    seed: int,
    label: str = "FULL",
    setup: LanguageSetup = LANGUAGES["TypeScript"],
) -> list[CellResult]:
    """V2 over `cells`; `replications` caps each alpha's own replication count (the full run uses 4,000 / 4,000 / 10,000)."""
    reps_for = {a: min(r, replications) for a, r in pa.V2_REPLICATIONS.items()}
    out: list[CellResult] = []
    for c in cells:
        counts = run_coverage_chunk(c, 0, max(reps_for.values()), resamples, seed, reps_for=reps_for, setup=setup)
        out += coverage_results(c, counts, resamples, seed, label)
    return out


# ---------------------------------------------------------------- V3: power of the full rule and effective-n sensitivity


@dataclass(frozen=True)
class PowerCell:
    rho_symbol: float
    rho_repo: float
    target_share: float

    @property
    def name(self) -> str:
        return f"rs{self.rho_symbol:g}|rr{self.rho_repo:g}|f{self.target_share:g}"


def v3_grid() -> list[PowerCell]:
    return [PowerCell(rs, rr, f) for rs in (0.1, 0.3) for rr in (0.0, 0.01, 0.05) for f in (0.2, 0.9)]


def run_power_chunk(
    cell: PowerCell,
    start: int,
    stop: int,
    resamples: int,
    seed: int,
    rule: Rule = frozen_rule,
    setups: Mapping[str, LanguageSetup] = LANGUAGES,
) -> Counts:
    """Replicates [start, stop): every test at the design alternative; counts PASS per test."""
    rates = {lang: error_rates([], lang) for lang in setups}
    counts: Counts = {"reps": 0}
    for rep in range(start, stop):
        outcomes = simulate_outcomes(setups, rates, cell.rho_symbol, cell.rho_repo, cell.target_share, seed, tag=(cell.name, rep))
        flags = rule(outcomes, resamples, sp.derive_seed(seed, cell.name, rep, "bootstrap"))
        counts["reps"] += 1
        for key, passed in flags.items():
            counts[f"pass:{key}"] = counts.get(f"pass:{key}", 0) + int(passed)
    return counts


def power_results(cell: PowerCell, counts: Mapping[str, int], resamples: int, seed: int, label: str) -> list[CellResult]:
    """Criterion V3(b): lower99 of the simulated power >= 0.70 per assessable test at rho_symbol 0.3 and >= 0.85 at rho_symbol 0.1."""
    reps = counts["reps"]
    threshold = 0.85 if cell.rho_symbol <= 0.1 else 0.70
    out = []
    for key in sorted(k.removeprefix("pass:") for k in counts if k.startswith("pass:")):
        if key in UNASSESSABLE:
            continue
        r = make_result(
            "V3b", f"{cell.name}|{key}", asdict(cell), counts[f"pass:{key}"], reps, resamples, seed, label, extra={"threshold": threshold}
        )
        out.append(replace(r, failed=r.lower99 < threshold))
    return out


def run_power(
    cells: Sequence[PowerCell], replications: int, resamples: int, seed: int, rule: Rule = frozen_rule,
    setups: Mapping[str, LanguageSetup] = LANGUAGES, label: str = "FULL",
) -> list[CellResult]:  # fmt: skip
    out: list[CellResult] = []
    for c in cells:
        out += power_results(c, run_power_chunk(c, 0, replications, resamples, seed, rule, setups), resamples, seed, label)
    return out


def _no_bootstrap(clusters: Units, resamples: int, seed: int) -> list[float]:
    return []


def run_neff_sensitivity(
    cells: Sequence[PowerCell], replications: int, seed: int, setups: Mapping[str, LanguageSetup] = LANGUAGES, label: str = "FULL"
) -> list[CellResult]:
    """V3(a): the rule's stress deff against the simulated true design effect var(estimate) / (p (1 - p) / n) of the ratio estimator.

    Errors sit exactly at the target. The simulated deff is a single number per (cell, test) estimated over `replications` independent
    samples;
    the criterion is that the rule's stress deff is at least that number in at least 95% of replications. No bootstrap is needed (deff
    only).
    """
    out: list[CellResult] = []
    for cell in cells:
        nulls = [f"{lang}:{m}" for lang in setups for m in METRICS]
        rates = {lang: error_rates(nulls, lang) for lang in setups}
        points: dict[str, list[float]] = {}
        trials: dict[str, list[int]] = {}
        rule_deff: dict[str, list[float]] = {}
        for rep in range(replications):
            outcomes = simulate_outcomes(
                setups, rates, cell.rho_symbol, cell.rho_repo, cell.target_share, seed, tag=(cell.name, rep, "neff")
            )
            with use_bootstrap(_no_bootstrap):
                for lang, outs in outcomes.items():
                    for m in METRICS:
                        p = cs._prepare(f"{lang}:{m}", m, TARGETS[m], outs, icc_symbol=0.1, resamples=1, seed=0, min_symbols=1, min_repos=1,
                                        unassessable=None)  # fmt: skip
                        key = f"{lang}:{m}"
                        points.setdefault(key, []).append(p.num / p.den if p.den else 0.0)
                        trials.setdefault(key, []).append(p.den)
                        rule_deff.setdefault(key, []).append(p.deff_stress)
        for key in sorted(points):
            truth = TARGETS[key.split(":")[1]]
            mean_p = sum(points[key]) / replications
            var = sum((x - mean_p) ** 2 for x in points[key]) / (replications - 1)
            n_mean = sum(trials[key]) / replications
            sim_deff = var / (truth * (1.0 - truth) / n_mean)
            ok = sum(1 for d in rule_deff[key] if d >= sim_deff)
            r = make_result("V3a", f"{cell.name}|{key}", asdict(cell), ok, replications, 0, seed, label,
                            extra={"simulated_deff": sim_deff, "mean_rule_stress_deff": sum(rule_deff[key]) / replications})  # fmt: skip
            out.append(replace(r, failed=r.lower99 < 0.95))
    return out


# ---------------------------------------------------------------- V4 / V6: weights and Holm


def run_sampling_weights_checks(seed: int = 20261208, replications: int = 400, inclusion_seeds: int = 200) -> dict[str, Any]:
    """V4 (a) to (d), synthetic. (a) uses `inclusion_seeds` draws; (c) uses `replications` simulated unequal-pi samples and checks
    |bias| / SD < 0.1 with SD the standard deviation of the estimator across the replications (section 9.2 as interpreted there)."""
    setup = LANGUAGES["Python"]
    pop = _population(setup, 0.5, 1)
    pi = setup.pi_star
    sizes = [len(sp.draw_sample(pop, pi, s)) for s in range(inclusion_seeds)]
    expected = pi * len(pop.repo_of)
    sigma = math.sqrt(len(pop.repo_of) * pi * (1 - pi) / len(sizes))
    mean_inclusion = sum(sizes) / len(sizes) / len(pop.repo_of)
    # (b) equal weights reproduce the unweighted ratio and deff
    rng = random.Random(seed)
    units = [(rng.randint(0, d), d) for d in (rng.randint(1, 9) for _ in range(300))]
    units = [(min(u, d), d) for u, d in units]
    equal = [2.5] * len(units)
    b_point = abs(cw.weighted_ratio(units, equal) - cs.ratio_estimate(units))
    b_deff = abs(cw.weighted_linearised_deff(units, equal) - cs.linearised_deff(units))
    # (c) unbiasedness in a simulated unequal-pi design: Horvitz-Thompson-style ratio over two strata with pi 0.5 and 0.1
    truth_num = truth_den = 0.0
    estimates = []
    for rep in range(replications):
        r2 = random.Random(sp.derive_seed(seed, "unequal", rep))
        num = den = 0.0
        for i in range(2000):
            stratum_pi = 0.5 if i % 2 == 0 else 0.1
            d = 1 + (i % 7)
            u = r2.binomialvariate(d, 0.9 if i % 2 == 0 else 0.99)
            if rep == 0:
                truth_num += d * (0.9 if i % 2 == 0 else 0.99)
                truth_den += d
            if r2.random() <= stratum_pi:
                num += u / stratum_pi
                den += d / stratum_pi
        estimates.append(num / den)
    truth = truth_num / truth_den
    mean_est = sum(estimates) / len(estimates)
    sd = math.sqrt(sum((x - mean_est) ** 2 for x in estimates) / (len(estimates) - 1))
    # (d) Kish weight deff closed form on a three-weight example: weights 1, 2, 3 with one trial each: 3 * 14 / 36
    d_closed = cw.kish_weight_deff([1.0, 2.0, 3.0]) - 3 * 14 / 36
    return {
        "a_mean_inclusion_within_4_sigma": abs(sum(sizes) / len(sizes) - expected) <= 4 * sigma,
        "a_mean_inclusion": mean_inclusion,
        "a_pi_star": pi,
        "b_equal_weights_point_diff": b_point,
        "b_equal_weights_deff_diff": b_deff,
        "c_bias_over_sd": (mean_est - truth) / sd,
        "replications": replications,
        "inclusion_seeds": inclusion_seeds,
        "d_kish_weight_diff": d_closed,
        "passed": (
            abs(sum(sizes) / len(sizes) - expected) <= 4 * sigma and b_point < 1e-12 and b_deff < 1e-12
            and abs(mean_est - truth) / sd < 0.1 and abs(d_closed) < 1e-12
        ),
    }  # fmt: skip


def holm_exact_fwer(n_eff: int, tests: int = 5, family: int = 6, target: float = 0.99, alpha: float = pa.FWER) -> float:
    """Exact FWER of Holm over `family` tests when `tests` of them are independent true nulls with exact binomial p-values at `n_eff`.

    Holm rejects at least one hypothesis iff the smallest p-value is <= alpha / family, so under the global null of `tests` independent
    tests FWER = 1 - (1 - q)^tests with q = P(p <= alpha / family) = P(errors <= c) at the largest c that still passes."""
    c = pa.max_errors_at(n_eff, target, alpha / family)
    q = cs.binom_cdf(c, n_eff, 1.0 - target) if c >= 0 else 0.0
    return 1.0 - (1.0 - q) ** tests


# ---------------------------------------------------------------- V5: label-error sensitivity


def apply_label_noise(
    outcomes: Sequence[SymbolOutcome], eps_correct_to_wrong: float, eps_wrong_to_correct: float, rng: random.Random
) -> list[SymbolOutcome]:
    """Symmetric (or asymmetric) label noise on the precision channels: a correct answer labelled wrong (epsilon_1), a wrong answer labelled
    right (epsilon_2). Recall counts are unchanged (noise there is a different mechanism); the claim stays "agreement with labels"."""
    noisy = []
    for o in outcomes:
        flip_dw = rng.binomialvariate(o.def_wrong, eps_wrong_to_correct) if o.def_wrong else 0
        flip_dc = rng.binomialvariate(o.def_correct, eps_correct_to_wrong) if o.def_correct else 0
        flip_fp = rng.binomialvariate(o.ref_fp, eps_wrong_to_correct) if o.ref_fp else 0
        flip_tp = rng.binomialvariate(o.ref_tp, eps_correct_to_wrong) if o.ref_tp else 0
        noisy.append(SymbolOutcome(o.repo, o.role, def_correct=o.def_correct - flip_dc + flip_dw, def_wrong=o.def_wrong - flip_dw + flip_dc,
                                   ref_tp=o.ref_tp - flip_tp + flip_fp, ref_fp=o.ref_fp - flip_fp + flip_tp, ref_fn=o.ref_fn))  # fmt: skip
    return noisy


def run_label_error(
    epsilons: Sequence[float], replications: int, resamples: int, seed: int, true_error: float = 0.01 * ALT_FRACTION,
    setup: LanguageSetup = LANGUAGES["TypeScript"], label: str = "FULL", target_share: float = 0.5, rho_symbol: float = 0.3,
) -> list[CellResult]:  # fmt: skip
    """V5: TypeScript definition precision with the true error at `true_error`, noise epsilon on both mislabel directions; the decision is
    the single-metric bound at the Bonferroni alpha (the planning alpha, not the family verdict). Also reports how often the ADR-0005 sum
    rule
    "true error <= measured error upper bound + epsilon_2" holds. Disclosure only; no numerical consequence."""
    out = []
    rates = {setup.language: {"definition_precision": true_error, "reference_precision": 0.0033, "reference_recall": 0.0167}}
    for eps in epsilons:
        passes = covered = 0
        for rep in range(replications):
            clean = simulate_outcomes({setup.language: setup}, rates, rho_symbol, 0.0, target_share, seed, tag=("V5", rep))[setup.language]
            noisy = apply_label_noise(clean, eps, eps, random.Random(sp.derive_seed(seed, "V5noise", eps, rep)))
            boot_seed = sp.derive_seed(seed, "V5boot", eps, rep)
            lower = lower_bounds(noisy, "definition_precision", [pa.ALPHA_BONFERRONI], resamples=resamples, seed=boot_seed)[0]
            passes += lower >= TARGETS["definition_precision"]
            wrong = sum(o.def_wrong for o in clean)
            den = sum(o.def_correct + o.def_wrong for o in clean)
            covered += (wrong / den) <= (1.0 - lower) + eps
        extra = {
            "sum_rule_holds_fraction": covered / replications,
            "claim": "agreement with agent-adjudicated labels; no statement of true precision",
        }
        params = {"epsilon": eps, "true_error": true_error}
        out.append(make_result("V5", f"eps{eps:g}", params, passes, replications, resamples, seed, label, extra=extra))
    return out


NO_TRUE_PRECISION_CLAIM = ("true precision", "verified ground truth", "ground-truth precision")


def asserts_true_precision(text: str) -> bool:
    """True if a result string asserts true precision or verified ground truth (V5 unit-test helper)."""
    low = text.lower()
    return any(p in low for p in NO_TRUE_PRECISION_CLAIM) and "not " not in low and "no " not in low


# ---------------------------------------------------------------- V7: small-error-count enumeration


def build_layout(setup: LanguageSetup, layout: str, seed: int = 7) -> list[tuple[int, int]]:
    """Deterministic (repository, answered sites m) of `setup.symbols` symbols: the first S frame symbols of a seeded dev-mixture or
    stylised population, spread over the repositories round-robin by position."""
    if layout not in ("dev_mixture", "stylised"):
        raise ValueError(f"unknown layout {layout!r}")
    sizes = tuple(sp.synthetic_repo_sizes(setup.repos))
    spec = sp.PopulationSpec(setup.language, sizes, setup.symbols, layout, 0.5, 1.0, dict.fromkeys(METRICS, 0.0), 0.0, 0.0, seed)
    pop = sp.build_population(spec)
    return [(i % setup.repos, m) for i, m in enumerate(pop.answered)]


def place_errors(sites: Sequence[tuple[int, int]], k: int, placement: str) -> list[SymbolOutcome]:
    """Definition outcomes with exactly `k` wrong answers placed as `spread` (one per symbol, repositories round-robin), `one_symbol` (all
    in the
    largest symbol, then the next largest) or `one_repo` (one per symbol inside the single repository with most answered sites)."""
    wrong = [0] * len(sites)
    live = [i for i, (_, m) in enumerate(sites) if m > 0]
    if placement == "spread":
        by_repo: dict[int, list[int]] = {}
        for i in live:
            by_repo.setdefault(sites[i][0], []).append(i)
        order = []
        for round_ in range(max((len(v) for v in by_repo.values()), default=0)):
            order += [by_repo[r][round_] for r in sorted(by_repo) if round_ < len(by_repo[r])]
        for i in order[:k]:
            wrong[i] = 1
    elif placement == "one_symbol":
        left = k
        for i in sorted(live, key=lambda j: (-sites[j][1], j)):
            take = min(left, sites[i][1])
            wrong[i], left = take, left - take
            if left == 0:
                break
    elif placement == "one_repo":
        totals: dict[int, int] = {}
        for i in live:
            totals[sites[i][0]] = totals.get(sites[i][0], 0) + sites[i][1]
        repo = max(totals, key=lambda r: (totals[r], -r))
        for i in [j for j in live if sites[j][0] == repo][:k]:
            wrong[i] = 1
    else:
        raise ValueError(f"unknown placement {placement!r}")
    if sum(wrong) != k:
        raise ValueError(f"cannot place {k} errors with placement {placement!r} in this layout")
    return [
        SymbolOutcome(f"repo-{r:03d}", "main", def_correct=m - w, def_wrong=w, ref_tp=m, ref_fp=0, ref_fn=0)
        for (r, m), w in zip(sites, wrong, strict=True)
    ]


def run_enumeration(
    ks: Sequence[int],
    resamples: int,
    seed: int,
    setups: Mapping[str, LanguageSetup] = LANGUAGES,
    label: str = "FULL",
    layouts: Sequence[str] = ("dev_mixture", "stylised"),
    placements: Sequence[str] = ("spread", "one_symbol", "one_repo"),
) -> list[CellResult]:
    """V7: for each layout and placement, the verdict of TypeScript definition precision as the number of errors k grows. Errors are placed
    only in TypeScript definition answers; every other test is error-free (the full six-test family is evaluated)."""
    out: list[CellResult] = []
    for layout in layouts:
        ts_sites = build_layout(setups["TypeScript"], layout)
        py = place_errors(build_layout(setups["Python"], layout), 0, "spread")
        for placement in placements:
            for k in ks:
                ts = place_errors(ts_sites, k, placement)
                results = evaluate_frozen(
                    {"TypeScript": ts, "Python": py}, resamples=resamples, seed=sp.derive_seed(seed, layout, placement, k)
                )
                r = results[BOUNDARY_TEST_K1]
                live = [d for d in (o.def_correct + o.def_wrong for o in ts) if d > 0]
                m_star = sum(d * d for d in live) / sum(live)
                extra = {
                    "verdict": r.verdict,
                    "effective_n": r.effective_n,
                    "effective_n_stress": r.trials / max(r.deff, cs.kish_deff(max(m_star, 1.0), cs.STRESS_ICC)),
                    "deff": r.deff,
                    "lower_bound": r.lower_bound,
                    "alpha_used": r.alpha_used,
                    "caveat_fewer_than_5": any("fewer than 5" in c for c in r.caveats),
                }
                params = {"layout": layout, "placement": placement, "k": k}
                out.append(
                    make_result("V7", f"{layout}|{placement}|k{k}", params, int(r.verdict == PASS), 1, resamples, seed, label, extra=extra)
                )
    return out


def enumeration_checks(results: Sequence[CellResult]) -> dict[str, bool]:
    """V7 criteria over the `run_enumeration` output; a missing layout fails the check that needs it.

    `spread_passes_up_to_tolerated`: for every layout, the spread placement PASSES for every simulated k up to the tolerated count
    `pa.max_errors_at(n_eff, 0.99, alpha)`, with n_eff the rule's own STRESS effective n at k = 0 and alpha the Holm step alpha the
    rule used there (raw errors k >= effective errors, so k <= tolerated is conservative)."""
    table = {(r.params["layout"], r.params["placement"], r.params["k"]): r for r in results}
    ks = sorted({k for _, _, k in table})
    monotone = True
    clustered_ok = True
    for layout, placement in {(a, b) for a, b, _ in table}:
        passes = [table[(layout, placement, k)].count for k in ks]
        monotone &= all(x >= y for x, y in zip(passes, passes[1:], strict=False))
        if placement != "spread" and (layout, "spread", ks[0]) in table:
            clustered_ok &= all(not (table[(layout, placement, k)].count and not table[(layout, "spread", k)].count) for k in ks)
    caveat = all(table[key].extra["caveat_fewer_than_5"] for key in table if 0 < key[2] < 5)
    zero_passes = table[("dev_mixture", "spread", 0)].count == 1 if ("dev_mixture", "spread", 0) in table else False
    tolerated_ok = True
    for layout in {a for a, _, _ in table}:
        base = table.get((layout, "spread", 0))
        if base is None:
            tolerated_ok = False
            continue
        tolerated = pa.max_errors_at(math.floor(base.extra["effective_n_stress"]), 0.99, base.extra["alpha_used"])
        tolerated_ok &= all(table[(layout, "spread", k)].count == 1 for k in ks if k <= tolerated and (layout, "spread", k) in table)
    return {
        "monotone": monotone,
        "clustered_never_passes_when_spread_fails": clustered_ok,
        "caveat_below_5": caveat,
        "k0_passes_dev_mixture": zero_passes,
        "spread_passes_up_to_tolerated": tolerated_ok,
    }


# ---------------------------------------------------------------- V8: negative controls


def constant_wrong_outcomes(sample: Sequence[sp.SampledSymbol]) -> list[SymbolOutcome]:
    """An analyzer that is always wrong: every answered definition wrong, every reported reference a false positive, every true reference
    missed."""
    return [SymbolOutcome(f"repo-{s.repo:03d}", "main", def_wrong=s.answered, ref_fp=s.answered, ref_fn=s.answered) for s in sample]


def abstaining_outcomes(sample: Sequence[sp.SampledSymbol]) -> list[SymbolOutcome]:
    return [SymbolOutcome(f"repo-{s.repo:03d}", "main", def_abstained=s.answered, ref_fn=s.answered, ref_abstained=1) for s in sample]


NEGATIVE_CONTROLS = ("a_precision_0.98", "b_shuffled_labels", "c_always_abstains", "d_constant_wrong")


def run_negative_control_chunk(
    control: str,
    start: int,
    stop: int,
    resamples: int,
    seed: int,
    setups: Mapping[str, LanguageSetup] = LANGUAGES,
    target_share: float = 0.5,
    rule: Rule = frozen_rule,
) -> Counts:
    """Runs [start, stop) of one control through the full rule; `viol` counts runs in which any asserted test PASSED (must be 0)."""
    if control not in NEGATIVE_CONTROLS:
        raise ValueError(f"unknown control {control!r}")
    precision_keys = [f"{lang}:{m}" for lang in setups for m in ("definition_precision", "reference_precision")]
    all_keys = [f"{lang}:{m}" for lang in setups for m in METRICS if f"{lang}:{m}" not in UNASSESSABLE]
    counts: Counts = {"reps": 0, "viol": 0}
    for rep in range(start, stop):
        tag = (control, rep)
        if control == "a_precision_0.98":
            rates = {lang: {"definition_precision": 0.02, "reference_precision": 0.02, "reference_recall": 0.05} for lang in setups}
            outcomes = simulate_outcomes(setups, rates, 0.3, 0.0, target_share, seed, tag=tag)
            asserted = precision_keys
        elif control == "b_shuffled_labels":
            rates = {lang: dict.fromkeys(METRICS, 0.5) for lang in setups}
            outcomes = simulate_outcomes(setups, rates, 0.3, 0.0, target_share, seed, tag=tag)
            asserted = all_keys
        else:
            outcomes = {}
            for lang, setup in setups.items():
                sample = sp.draw_sample(_population(setup, target_share, 1), setup.pi_star, sp.derive_seed(seed, tag, lang, "draw"))
                outcomes[lang] = abstaining_outcomes(sample) if control == "c_always_abstains" else constant_wrong_outcomes(sample)
            asserted = all_keys
        flags = rule(outcomes, resamples, sp.derive_seed(seed, tag, "bootstrap"))
        counts["reps"] += 1
        counts["viol"] += any(flags.get(k, False) for k in asserted)
    return counts


def negative_control_result(control: str, counts: Mapping[str, int], resamples: int, seed: int, label: str) -> CellResult:
    return make_result(
        "V8", control, {"runs": counts["reps"]}, counts["viol"], counts["reps"], resamples, seed, label, failed=counts["viol"] > 0
    )


def high_fanout_check(runs: int, seed: int, label: str) -> CellResult:
    """V8(e): a high-fan-out or supplement symbol passed to `evaluate` raises ValueError in every one of `runs` runs."""
    raised = 0
    for rep in range(runs):
        bad = SymbolOutcome("repo-000", ("high_fanout", "supplement")[rep % 2])
        try:
            cs.evaluate({"TypeScript": [bad]}, resamples=1)
        except ValueError:
            raised += 1
    return make_result(
        "V8", "e_high_fanout_or_supplement_raises", {"runs": runs}, runs - raised, runs, 0, seed, label, failed=raised != runs
    )


def run_negative_controls(
    runs: int,
    resamples: int,
    seed: int,
    setups: Mapping[str, LanguageSetup] = LANGUAGES,
    label: str = "FULL",
    target_share: float = 0.5,
    rule: Rule = frozen_rule,
) -> list[CellResult]:
    """V8: `runs` randomised runs of each control through the full rule; every run must be NOT_VERIFIED for the asserted tests."""
    out = [
        negative_control_result(
            c, run_negative_control_chunk(c, 0, runs, resamples, seed, setups, target_share, rule), resamples, seed, label
        )
        for c in NEGATIVE_CONTROLS
    ]
    return [*out, high_fanout_check(runs, seed, label)]


# ---------------------------------------------------------------- timing


def time_replicate(
    cell: Type1Cell, resamples: int, seed: int, reps: int = 1, setups: Mapping[str, LanguageSetup] = LANGUAGES
) -> dict[str, float]:
    """CPU seconds of `reps` full six-test V1 replicates (population build excluded by a warm-up): the PILOT measurement."""
    run_type1_chunk(cell, 0, 0, resamples, seed, frozen_rule, setups)
    for setup in setups.values():
        _population(setup, cell.target_share, 1)
    t0 = time.process_time()
    run_type1_chunk(cell, 0, reps, resamples, seed, frozen_rule, setups)
    cpu = time.process_time() - t0
    return {"reps": float(reps), "cpu_seconds": cpu, "cpu_seconds_per_replicate": cpu / reps}
