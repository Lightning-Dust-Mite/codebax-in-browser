"""Tests for sim_fast: every fast path is BIT-IDENTICAL to the code it replaces (values, random stream, per-replicate outputs, counts).

Small populations and B for CI speed; the real-size evidence (in-flight seeds, B = 4,000) is in the run plan's Optimization section.
"""

import math
import random
import unittest
from collections.abc import Mapping, Sequence
from typing import Any

import corpus_stats as cs
import power_analysis as pa
import sim_fast as sf
import sim_population as sp
import sim_validate as sv
from corpus_stats import SymbolOutcome

SMALL = {
    "TypeScript": sv.LanguageSetup("TypeScript", 700, 25_000, 12),
    "Python": sv.LanguageSetup("Python", 700, 25_000, 12),
}
B = 400
ALPHAS = (0.05 / 6, 0.01, 0.0125, 0.05 / 3, 0.025, 0.05, 0.001)


def fingerprint(results: Mapping[str, cs.MetricResult]) -> list[tuple[Any, ...]]:
    """Every decision-relevant field of `evaluate`, floats as hex so that equality is bit equality."""
    return [
        (k, r.verdict, r.lower_bound.hex(), r.pvalue.hex(), r.alpha_used.hex(), r.deff.hex(), r.effective_n.hex(), r.strongest_claim)
        for k, r in sorted(results.items())
    ]


RECORDED: list[list[tuple[Any, ...]]] = []


def recording_rule(outcomes: Mapping[str, Sequence[SymbolOutcome]], resamples: int, seed: int) -> Mapping[str, bool]:
    """The frozen rule, recording the full fingerprint of every replicate."""
    results = sv.evaluate_frozen(outcomes, resamples=resamples, seed=seed)
    RECORDED.append(fingerprint(results))
    return {k: r.verdict == cs.PASS for k, r in results.items()}


def both(run: Any) -> tuple[Any, Any, list[Any], list[Any]]:
    """`run()` on the reference path and inside `use_fast`, with the recorded fingerprints of each."""
    RECORDED.clear()
    ref = run()
    ref_fp = list(RECORDED)
    RECORDED.clear()
    with sv.use_fast():
        fast = run()
    fast_fp = list(RECORDED)
    RECORDED.clear()
    return ref, fast, ref_fp, fast_fp


class BinomialCdf(unittest.TestCase):
    def test_bit_identical_on_random_inputs_and_every_guard(self) -> None:
        rng = random.Random(1)
        cases = [(-1, 5, 0.3), (5, 5, 0.3), (7, 5, 0.3), (2, 5, 0.0), (2, 5, 1.0), (2, 5, -0.1), (0, 1, 0.5)]
        for _ in range(1500):
            n = rng.choice([rng.randint(1, 60), rng.randint(60, 4000)])
            p = rng.choice([rng.random(), rng.uniform(0.9, 1.0), rng.uniform(0.0, 0.05), rng.uniform(0.98, 0.999999)])
            cases.append((rng.randint(0, n - 1) if n > 1 else 0, n, p))
        for k, n, p in cases:
            self.assertEqual(cs.binom_cdf(k, n, p).hex(), sf.binom_cdf(k, n, p).hex(), (k, n, p))

    def test_terms_below_the_zero_threshold_are_exactly_zero(self) -> None:
        self.assertEqual(math.exp(sf.ZERO_EXP_BELOW), 0.0)
        self.assertEqual(math.exp(-745.2), 0.0)
        self.assertGreater(math.exp(-745.0), 0.0)  # subnormal: such terms are kept


class ClopperPearson(unittest.TestCase):
    def test_bit_identical_on_random_and_near_boundary_inputs(self) -> None:
        rng = random.Random(2)
        cases = [(0, 10, 0.05), (10, 10, 0.05), (1, 1, 0.01), (1, 2, 0.025)]
        for _ in range(80):
            n = rng.randint(1, 1500)
            cases.append((rng.randint(0, n), n, rng.choice(ALPHAS)))
        # near the decision boundary: bounds close to the 0.99 and 0.95 targets (few failures in large n)
        for i, n in enumerate((150, 400, 1000, 1767)):
            for j, fails in enumerate((0, 1, 2, 3, 5, 8, 13, 20, 40, 70)):
                cases += [(n - fails, n, ALPHAS[(i + j + d) % 6]) for d in (0, 3)]
        sf.clear_caches()
        for s, n, a in cases:
            ref = cs.cp_lower(s, n, a).hex()
            self.assertEqual(ref, sf.cp_lower(s, n, a).hex(), (s, n, a))
            self.assertEqual(ref, sf.cp_lower(s, n, a).hex(), (s, n, a))  # the memoised call too

    def test_decisions_at_the_targets_are_identical(self) -> None:
        decided = set()
        for i, n in enumerate(range(100, 1700, 89)):
            for j, fails in enumerate(range(0, 40, 3)):
                a = ALPHAS[(i + j) % 6]
                ref, fast = cs.cp_lower(n - fails, n, a), sf.cp_lower(n - fails, n, a)
                for target in (0.99, 0.95):
                    self.assertEqual(ref >= target, fast >= target, (n, fails, a, target))
                    decided.add(ref >= target)
        self.assertEqual(decided, {True, False})  # the grid straddles both targets

    def test_non_integer_counts_behave_as_the_reference_and_never_reach_the_caches(self) -> None:
        def outcome(f: Any, *args: Any) -> object:
            try:
                return f(*args).hex()
            except TypeError as exc:
                return type(exc)

        sf.clear_caches()
        for args in ((5.0, 9, 0.3), (5, 9.0, 0.3), (True, 4, 0.3)):
            self.assertEqual(outcome(cs.binom_cdf, *args), outcome(sf.binom_cdf, *args), args)
        for args in ((40.0, 50, 0.05), (40, 50.0, 0.05), (True, 3, 0.05)):
            self.assertEqual(outcome(cs.cp_lower, *args), outcome(sf.cp_lower, *args), args)
        self.assertEqual(sf._log_binom_coefficients.cache_info().currsize, 0)
        self.assertEqual(sf._cp_lower_bisection.cache_info().currsize, 0)

    def test_validation_errors_are_the_frozen_ones(self) -> None:
        for args in ((5, 0, 0.05), (-1, 5, 0.05), (6, 5, 0.05), (3, 5, 0.0), (3, 5, 0.5)):
            with self.assertRaises(ValueError):
                cs.cp_lower(*args)
            with self.assertRaises(ValueError):
                sf.cp_lower(*args)


class InlineBinomial(unittest.TestCase):
    def test_the_self_check_passes_on_this_interpreter(self) -> None:
        self.assertTrue(sf.inline_binomial_matches_stdlib())

    def test_inline_draws_equal_binomialvariate_values_and_state(self) -> None:
        rng = random.Random(3)
        for i in range(300):
            n = rng.choice([1, 2, 3, rng.randint(4, 30), rng.randint(30, 3000)])
            q = rng.choice([rng.random(), rng.uniform(0.0, 0.01), rng.uniform(0.99, 1.0), 0.5, 1e-12, 1.0 - 1e-12])
            self.assertTrue(sf.inline_matches(n, q, i, 20), (n, q))

    def test_grouped_bootstrap_is_identical_with_and_without_the_fast_path(self) -> None:
        rng = random.Random(4)
        for seed in range(40):
            units = [(d - rng.binomialvariate(d, 0.05), d) for d in (rng.choice((0, 1, 1, 2, 3, 5, 9, 30)) for _ in range(300))]
            ref = sv.grouped_bootstrap_ratios(units, 300, seed)
            with sv.use_fast():
                fast = sv.grouped_bootstrap_ratios(units, 300, seed)
            self.assertEqual([x.hex() for x in ref], [x.hex() for x in fast])

    def test_use_fast_is_always_undone(self) -> None:
        originals = cs.binom_cdf, cs.cp_lower
        with self.assertRaises(RuntimeError), sv.use_fast():
            self.assertIs(cs.cp_lower, sf.cp_lower)
            raise RuntimeError
        self.assertEqual((cs.binom_cdf, cs.cp_lower), originals)
        self.assertFalse(sv._FAST["on"])


class PerReplicateIdentity(unittest.TestCase):
    """The simulator's per-replicate outputs (every field of `evaluate`) and counts are identical on both paths."""

    def test_v1_type1(self) -> None:
        for cell in (sv.Type1Cell(0.3, 0.05, 0.5, 5), sv.Type1Cell(0.1, 0.0, 0.9, 1)):
            ref, fast, ref_fp, fast_fp = both(lambda c=cell: sv.run_type1_chunk(c, 0, 3, B, 31, recording_rule, SMALL))
            self.assertEqual(ref, fast)
            self.assertEqual(ref_fp, fast_fp)
            self.assertEqual(len(ref_fp), 3)

    def test_v3b_power_has_both_verdicts_and_is_identical(self) -> None:
        cell = sv.PowerCell(0.1, 0.0, 0.9)
        ref, fast, ref_fp, fast_fp = both(lambda: sv.run_power_chunk(cell, 0, 3, B, 32, recording_rule, SMALL))
        self.assertEqual(ref, fast)
        self.assertEqual(ref_fp, fast_fp)
        verdicts = {row[1] for rep in ref_fp for row in rep}
        self.assertEqual(verdicts, {cs.PASS, cs.NOT_VERIFIED})  # not vacuous: both outcomes occur

    def test_v8_negative_controls(self) -> None:
        for control in sv.NEGATIVE_CONTROLS:
            ref, fast, ref_fp, fast_fp = both(lambda c=control: sv.run_negative_control_chunk(c, 0, 2, B, 33, SMALL, rule=recording_rule))
            self.assertEqual(ref, fast, control)
            self.assertEqual(ref_fp, fast_fp, control)

    def test_v2_coverage_bounds_and_counts(self) -> None:
        cell = sv.CoverageCell(0.3, 0.5, 0.01)
        setup = SMALL["TypeScript"]
        ref, fast, _, _ = both(lambda: sv.run_coverage_chunk(cell, 0, 4, B, 34, setup=setup))
        self.assertEqual(ref, fast)
        rates = {setup.language: {"definition_precision": 0.01, "reference_precision": 0.0033, "reference_recall": 0.0167}}
        for rep in range(4):
            outs = sv.simulate_outcomes({setup.language: setup}, rates, 0.3, 0.0, 0.5, 34, tag=(cell.name, rep))[setup.language]
            seed = sp.derive_seed(34, cell.name, rep, "bootstrap")
            a = sv.lower_bounds(outs, "definition_precision", pa.V2_ALPHAS, resamples=B, seed=seed)
            with sv.use_fast():
                b = sv.lower_bounds(outs, "definition_precision", pa.V2_ALPHAS, resamples=B, seed=seed)
            self.assertEqual([x.hex() for x in a], [x.hex() for x in b])

    def test_v3a_neff_sensitivity(self) -> None:
        ref, fast, _, _ = both(lambda: sv.run_neff_sensitivity([sv.PowerCell(0.3, 0.05, 0.5)], 20, 35, setups=SMALL, label="SMOKE"))
        bits = [[(r.count, r.lower99.hex(), r.upper99.hex()) for r in rs] for rs in (ref, fast)]
        self.assertEqual(bits[0], bits[1])
        self.assertEqual(ref, fast)


if __name__ == "__main__":
    unittest.main()
