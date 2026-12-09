"""Bit-identical fast paths for the Gate B v3 simulator (CIB-58). Simulator only; the frozen rule is not edited.

Every function here returns the SAME value, bit for bit, as the code it replaces, and consumes the SAME random stream; it changes no
decision, no seed and no count. `sim_validate.use_fast` installs it for a block; outside that block the reference code runs.

1. `binom_cdf` (replaces `corpus_stats.binom_cdf` inside the block). The frozen term is
   `lgamma(n + 1) - lgamma(i + 1) - lgamma(n - i + 1) + i * log_p + (n - i) * log_q`, evaluated left to right. Its first three terms do
   not depend on p, so `(lgamma(n + 1) - lgamma(i + 1)) - lgamma(n - i + 1)` is cached per n: the same operations in the same order give
   the same double. Every term is still computed. `exp(t - top)` is skipped only where `t < top - 800`, where it is exactly 0.0 (IEEE
   `exp` underflows to 0.0 below about -745.2), and adding 0.0 leaves the float `sum` and its compensation unchanged.
2. `cp_lower` (replaces `corpus_stats.cp_lower` inside the block): the frozen 100-step bisection, stopped early only when an iteration
   leaves (lo, hi) unchanged; the next midpoint and comparison, and so every later iteration, are then identical, so the returned `lo` is
   the same. Results are memoised on (successes, n, alpha): the function is pure, so a repeated call (equal effective counts at the
   nominal and the stress deff, a Holm step alpha equal to the Bonferroni alpha, the same counts in another replicate) returns the stored
   value.
3. `grouped_draws`: the multinomial loop of `sim_validate.grouped_bootstrap_ratios` with `random.Random.binomialvariate` inlined for its
   two cheap branches (n == 1, and Devroye's geometric method when n * p < 10 after the p <= 0.5 symmetry), with log2(1 - p) computed
   once per cluster type instead of once per draw. The BTRS branch (n * p >= 10) is delegated to `binomialvariate` itself, which draws
   nothing before choosing that branch, so the stream is the same. `inline_binomial_matches_stdlib` checks the inlined branches against
   this interpreter's `binomialvariate` (values and generator state) on first use; if it ever disagrees, `grouped_draws` calls
   `binomialvariate` for every draw instead.

`test_sim_fast` checks 1 and 2 bit for bit on random and near-boundary inputs and 3 on random (n, p, seed), and that the simulator's
per-replicate outputs are identical with and without the block for V1, V2, V3(a), V3(b) and V8.
"""

import functools
import random
from math import exp, floor, lgamma, log, log1p, log2

import corpus_stats as cs

ZERO_EXP_BELOW = -800.0  # exp(x) == 0.0 for every x < -745.2 in IEEE double; -800 leaves a wide margin
CP_CACHE_SIZE = 1 << 16

# The frozen functions, captured before any swap: non-integer counts are delegated to them, so the caches (which would conflate 5 and 5.0)
# only ever see ints and a float count behaves exactly as in the reference.
_REFERENCE_BINOM_CDF = cs.binom_cdf
_REFERENCE_CP_LOWER = cs.cp_lower

Plan = list[tuple[int, int, float]]  # (num, den, conditional probability) per cluster type, as built by grouped_bootstrap_ratios
# (num, den, q, flipped (q > 0.5), p after the symmetry, log2(1 - p after the symmetry))
PlanRow = tuple[int, int, float, bool, float, float]


# ---------------------------------------------------------------- 1. binomial CDF


@functools.lru_cache(maxsize=64)
def _log_binom_coefficients(n: int) -> tuple[float, ...]:
    """`(lgamma(n + 1) - lgamma(i + 1)) - lgamma(n - i + 1)` for i = 0..n, grouped exactly as the frozen expression."""
    top = lgamma(n + 1)
    return tuple(top - lgamma(i + 1) - lgamma(n - i + 1) for i in range(n + 1))


def binom_cdf(k: int, n: int, p: float) -> float:
    """Bit-identical to `corpus_stats.binom_cdf` (same guards, same terms, same summation order)."""
    if type(k) is not int or type(n) is not int:
        return _REFERENCE_BINOM_CDF(k, n, p)
    if k < 0:
        return 0.0
    if k >= n:
        return 1.0
    if p <= 0.0:
        return 1.0
    if p >= 1.0:
        return 0.0
    log_p, log_q = log(p), log1p(-p)
    coef = _log_binom_coefficients(n)
    terms = [coef[i] + i * log_p + (n - i) * log_q for i in range(k + 1)]
    top = max(terms)
    floor_ = top + ZERO_EXP_BELOW
    return min(1.0, exp(top) * sum(exp(t - top) for t in terms if t >= floor_))


def _upper_tail(k: int, n: int, p: float) -> float:
    """`corpus_stats.binom_upper_tail` on the fast `binom_cdf` (same guards)."""
    if k <= 0:
        return 1.0
    if k > n:
        return 0.0
    return max(0.0, 1.0 - binom_cdf(k - 1, n, p))


# ---------------------------------------------------------------- 2. Clopper-Pearson lower bound


@functools.lru_cache(maxsize=CP_CACHE_SIZE)
def _cp_lower_bisection(successes: int, n: int, alpha: float) -> float:
    lo, hi = 0.0, successes / n
    for _ in range(100):  # P(X >= k | p) is increasing in p
        mid = (lo + hi) / 2
        if _upper_tail(successes, n, mid) > alpha:
            new_lo, new_hi = lo, mid
        else:
            new_lo, new_hi = mid, hi
        if new_lo == lo and new_hi == hi:  # fixed point: every remaining iteration repeats this one
            break
        lo, hi = new_lo, new_hi
    return lo


def cp_lower(successes: int, n: int, alpha: float) -> float:
    """Bit-identical to `corpus_stats.cp_lower`, including its argument validation."""
    if type(successes) is not int or type(n) is not int:
        return _REFERENCE_CP_LOWER(successes, n, alpha)
    cs._check_counts(successes, n)
    cs._check_alpha(alpha)
    if successes == 0:
        return 0.0
    return _cp_lower_bisection(successes, n, alpha)


def clear_caches() -> None:
    _log_binom_coefficients.cache_clear()
    _cp_lower_bisection.cache_clear()


# ---------------------------------------------------------------- 3. grouped bootstrap draws


def plan_rows(plan: Plan) -> list[PlanRow]:
    """Per cluster type, the constants `binomialvariate` would otherwise recompute on every call."""
    rows: list[PlanRow] = []
    for u, d, q in plan:
        flipped = q > 0.5
        p = 1.0 - q if flipped else q
        c = log2(1.0 - p) if 0.0 < p < 1.0 else 0.0
        rows.append((u, d, q, flipped, p, c))
    return rows


def _draws_inline(rng: random.Random, rows: list[PlanRow], n: int, resamples: int) -> list[float]:
    rand = rng.random
    binom = rng.binomialvariate
    floor_, log2_ = floor, log2  # local names: this loop is the hottest code of the simulator
    reps: list[float] = []
    for _ in range(resamples):
        left = n
        num = den = 0
        for u, d, q, flipped, p, c in rows:
            if left == 0:
                break
            if q >= 1.0:
                x = left
            elif left == 1:  # binomialvariate's n == 1 fast path (taken before the symmetry)
                x = int(rand() < q)
            elif left * p < 10.0:  # Devroye's geometric method on p <= 0.5, exactly as binomialvariate runs it
                x = 0
                if c:
                    y = 0
                    while True:
                        r = rand()
                        if r == 0.0:  # binomialvariate rejects random() == 0.0 (log2 raises) and draws again
                            continue
                        y += floor_(log2_(r) / c) + 1
                        if y > left:
                            break
                        x += 1
                if flipped:
                    x = left - x
            else:  # BTRS: delegated; binomialvariate draws nothing before reaching it
                x = binom(left, q)
            num += x * u
            den += x * d
            left -= x
        reps.append(num / den if den > 0 else 0.0)
    return reps


def _draws_stdlib(rng: random.Random, rows: list[PlanRow], n: int, resamples: int) -> list[float]:
    """The reference loop of `sim_validate.grouped_bootstrap_ratios` (the fallback)."""
    binom = rng.binomialvariate
    reps: list[float] = []
    for _ in range(resamples):
        left = n
        num = den = 0
        for u, d, q, *_ in rows:
            if left == 0:
                break
            x = left if q >= 1.0 else binom(left, q)
            num += x * u
            den += x * d
            left -= x
        reps.append(num / den if den > 0 else 0.0)
    return reps


SELF_CHECK_CASES: tuple[tuple[int, float], ...] = tuple(
    (n, q) for n in (1, 2, 3, 7, 19, 40, 400, 5000) for q in (1e-9, 0.001, 0.02, 0.2, 0.4999, 0.5, 0.5001, 0.8, 0.98, 0.999, 1.0 - 1e-9)
)


def inline_matches(n: int, q: float, seed: int, draws: int) -> bool:
    """One binomial(n, q) per draw through the inlined loop and through `binomialvariate`: same values and same generator state after.

    The plan [(1, 1, q), (0, 1, 1.0)] makes the ratio x / n of the first type's count x, so the comparison sees x itself."""
    rows = plan_rows([(1, 1, q), (0, 1, 1.0)])
    a, b = random.Random(seed), random.Random(seed)
    got = _draws_inline(a, rows, n, draws)
    want = [b.binomialvariate(n, q) / n for _ in range(draws)]
    return got == want and a.getstate() == b.getstate()


@functools.lru_cache(maxsize=1)
def inline_binomial_matches_stdlib() -> bool:
    """The self-check behind `grouped_draws`: the inlined branches reproduce this interpreter's `binomialvariate` on a fixed battery."""
    return all(inline_matches(n, q, i, 25) for i, (n, q) in enumerate(SELF_CHECK_CASES))


def grouped_draws(rng: random.Random, plan: Plan, n: int, resamples: int) -> list[float]:
    """Unsorted bootstrap ratios of `sim_validate.grouped_bootstrap_ratios`: identical values, identical stream."""
    rows = plan_rows(plan)
    if inline_binomial_matches_stdlib():
        return _draws_inline(rng, rows, n, resamples)
    return _draws_stdlib(rng, rows, n, resamples)
