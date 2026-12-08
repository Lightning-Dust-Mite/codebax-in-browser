"""Tests for corpus_weighted (PROTOCOL V3 section 5.4). Synthetic data only."""

import random
import unittest

import corpus_stats as cs
import corpus_weighted as cw
from corpus_stats import SymbolOutcome


def outcomes(n: int = 240, repos: int = 10, seed: int = 3, p_wrong: float = 0.01) -> list[SymbolOutcome]:
    rng = random.Random(seed)
    out = []
    for i in range(n):
        m = 1 + (i * 7) % 9
        wrong = rng.binomialvariate(m, p_wrong)
        miss = rng.binomialvariate(m, 0.02)
        repo = f"repo-{i % repos}"
        out.append(SymbolOutcome(repo, "main", def_correct=m - wrong, def_wrong=wrong, ref_tp=m - miss, ref_fp=0, ref_fn=miss))
    return out


class Estimator(unittest.TestCase):
    def test_equal_weights_reproduce_the_unweighted_estimator(self) -> None:
        units = [(max(0, d - (i % 5 == 0)), d) for i, d in enumerate(1 + i % 8 for i in range(120))]
        for w in (1.0, 2.5, 40.0):
            weights = [w] * len(units)
            self.assertAlmostEqual(cw.weighted_ratio(units, weights), cs.ratio_estimate(units), places=12)
            self.assertAlmostEqual(cw.weighted_linearised_deff(units, weights), cs.linearised_deff(units), places=12)
            self.assertAlmostEqual(cw.kish_weight_deff(weights, [d for _, d in units]), 1.0, places=12)

    def test_evaluate_weighted_reproduces_point_deff_and_effective_n_with_equal_weights(self) -> None:
        data = {"Python": outcomes(), "TypeScript": outcomes(seed=4)}
        weights = {k: [3.0] * len(v) for k, v in data.items()}
        plain = cs.evaluate(data, resamples=200, seed=1)
        weighted = cw.evaluate_weighted(data, weights)
        for key, r in plain.items():
            w = weighted[key]
            self.assertAlmostEqual(w.point, r.point, places=12)
            self.assertAlmostEqual(w.deff, r.deff, places=9)
            self.assertAlmostEqual(w.effective_n, r.effective_n, places=9)

    def test_kish_weight_deff_closed_form(self) -> None:
        self.assertAlmostEqual(cw.kish_weight_deff([1.0, 2.0, 3.0]), 3 * (1 + 4 + 9) / 36)
        self.assertAlmostEqual(cw.kish_weight_deff([1.0, 3.0], [2, 1]), 3 * (1 * 2 + 9 * 1) / (1 * 2 + 3 * 1) ** 2)
        self.assertGreater(cw.kish_weight_deff([1.0, 10.0]), 1.0)

    def expected(self, outs: list[SymbolOutcome], weights: list[float], metric: str, alpha: float) -> tuple[float, float, float]:
        """(nominal deff, stress deff, bound) of one metric rebuilt from the public pieces, independently of `evaluate_weighted`."""
        units = [cs._pairs(o, metric) for o in outs]
        trials = sum(d for _, d in units)
        ratio = cw.weighted_ratio(units, weights)
        measured = max(cw.weighted_linearised_deff(units, weights), cw.weighted_linearised_deff(units, weights, [o.repo for o in outs]))
        m_star = sum(d * d for _, d in units) / trials
        wdeff = cw.kish_weight_deff(weights, [d for _, d in units])
        nominal = max(measured, cs.kish_deff(m_star, 0.1) * wdeff)
        stress = max(measured, cs.kish_deff(m_star, cs.STRESS_ICC) * wdeff)
        bounds = []
        for deff in (nominal, stress):
            s_eff, n_eff = cw.weighted_effective_counts(ratio, trials, deff)
            bounds.append(cs.cp_lower(s_eff, n_eff, alpha))
        return nominal, stress, min(bounds)

    def unequal(self) -> tuple[dict[str, list[SymbolOutcome]], dict[str, list[float]]]:
        data = {"Python": outcomes(n=500, repos=12, seed=8, p_wrong=0.03), "TypeScript": outcomes(n=500, repos=12, seed=9, p_wrong=0.03)}
        rng = random.Random(2)
        return data, {k: [rng.choice((1.0, 4.0)) for _ in v] for k, v in data.items()}

    def test_deff_bound_and_stress_are_exactly_the_specification(self) -> None:
        """Kills: weights counted twice (measured deff times the weight deff), the stress ICC replaced by the nominal one, and a CP bound on
        the raw counts with the design effect ignored."""
        data, weights = self.unequal()
        result = cw.evaluate_weighted(data, weights)
        for key, r in result.items():
            language, metric = key.split(":")
            nominal, stress, bound = self.expected(data[language], weights[language], metric, r.alpha_used)
            self.assertAlmostEqual(r.deff, nominal, places=9, msg=key)
            self.assertAlmostEqual(r.lower_bound, bound, places=9, msg=key)
            self.assertGreater(stress, nominal)  # the stress term is strictly stricter here, so replacing it by the nominal one is visible
            units = [cs._pairs(o, metric) for o in data[language]]
            raw = cs.cp_lower(sum(round(u) for u, _ in units), sum(d for _, d in units), r.alpha_used)
            self.assertLess(r.lower_bound, raw, key)  # ignoring the design effect would give the (higher) raw bound

    def test_the_stress_bound_is_the_binding_one_somewhere(self) -> None:
        data, weights = self.unequal()
        result = cw.evaluate_weighted(data, weights)
        binding = 0
        for key, r in result.items():
            language, metric = key.split(":")
            nominal, stress, _ = self.expected(data[language], weights[language], metric, r.alpha_used)
            units = [cs._pairs(o, metric) for o in data[language]]
            ratio, trials = cw.weighted_ratio(units, weights[language]), sum(d for _, d in units)
            at_nominal = cs.cp_lower(*cw.weighted_effective_counts(ratio, trials, nominal), r.alpha_used)
            binding += r.lower_bound < at_nominal - 1e-12
        self.assertGreater(binding, 0)

    def test_weights_raise_the_design_effect_and_shrink_the_effective_n_and_bound(self) -> None:
        data = {"Python": outcomes(), "TypeScript": outcomes(seed=4)}
        equal = cw.evaluate_weighted(data, {k: [1.0] * len(v) for k, v in data.items()})
        rng = random.Random(1)
        weights = {k: [rng.choice((1.0, 5.0)) for _ in v] for k, v in data.items()}
        unequal = cw.evaluate_weighted(data, weights)
        for key in equal:
            self.assertGreaterEqual(unequal[key].deff, equal[key].deff)
            self.assertLessEqual(unequal[key].effective_n, equal[key].effective_n + 1e-9)
            language, metric = key.split(":")
            _, _, b_equal = self.expected(data[language], [1.0] * len(data[language]), metric, unequal[key].alpha_used)
            _, _, b_unequal = self.expected(data[language], weights[language], metric, unequal[key].alpha_used)
            self.assertLessEqual(b_unequal, b_equal + 1e-12, key)  # at one alpha, unequal weights never raise the bound

    def test_hand_computed_linearised_deff(self) -> None:
        units = [(1, 2), (2, 2), (0, 2), (2, 2)]
        weights = [1.0, 1.0, 2.0, 2.0]
        ratio = (1 + 2 + 0 + 4) / (2 + 2 + 4 + 4)
        self.assertAlmostEqual(cw.weighted_ratio(units, weights), ratio)
        z = [1 * (1 - ratio * 2), 1 * (2 - ratio * 2), 2 * (0 - ratio * 2), 2 * (2 - ratio * 2)]
        variance = 4 / 3 * sum(x * x for x in z) / 12**2
        expected = max(1.0, variance / (ratio * (1 - ratio) / 8))
        self.assertAlmostEqual(cw.weighted_linearised_deff(units, weights), expected, places=12)

    def test_guards(self) -> None:
        with self.assertRaises(ValueError):
            cw.weighted_ratio([(1, 2)], [0.0])
        with self.assertRaises(ValueError):
            cw.weighted_ratio([(1, 2)], [1.0, 1.0])
        with self.assertRaises(ValueError):
            cw.evaluate_weighted({"Python": [SymbolOutcome("r", "supplement")]}, {"Python": [1.0]})
        with self.assertRaises(ValueError):
            cw.evaluate_weighted({"Python": outcomes()}, {"Python": [1.0]})

    def test_floors_unassessable_and_honest_label(self) -> None:
        data = {"Python": outcomes(n=40, repos=3)}
        r = cw.evaluate_weighted(data, {"Python": [2.0] * 40})
        self.assertTrue(all(x.verdict == cs.NOT_VERIFIED for x in r.values()))
        self.assertTrue(all(x.method != cs.METHOD_EXACT for x in r.values()))
        big = {"Python": outcomes(n=600, repos=12, p_wrong=0.0)}
        blocked = cw.evaluate_weighted(big, {"Python": [1.0] * 600}, unassessable={"Python:reference_recall": "pending"})
        self.assertEqual(blocked["Python:reference_recall"].verdict, cs.NOT_VERIFIED)
        self.assertEqual(blocked["Python:reference_recall"].pvalue, 1.0)

    def test_effective_counts_never_optimistic(self) -> None:
        s, n = cw.weighted_effective_counts(0.99, 1000, 4.0)
        self.assertEqual(n, 250)
        self.assertLessEqual(s, 250 - 3)  # 10 errors / 4 rounds UP to 3 effective failures
        self.assertEqual(cw.weighted_effective_counts(1.0, 1000, 4.0), (250, 250))
        with self.assertRaises(ValueError):
            cw.weighted_effective_counts(0.9, 100, 0.5)


if __name__ == "__main__":
    unittest.main()
