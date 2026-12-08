"""Tests for sim_population (synthetic clustered population generator for the Gate B v3 validation). Deterministic seeds; no heldout
file."""

import math
import random
import unittest
from collections.abc import Mapping
from dataclasses import replace

import power_analysis as pa
import sim_population as sp

RATES: Mapping[str, float] = {"definition_precision": 0.01, "reference_precision": 0.01, "reference_recall": 0.05}


def spec(**kw: object) -> sp.PopulationSpec:
    base = {
        "language": "TypeScript",
        "repo_sizes": tuple(sp.synthetic_repo_sizes(12)),
        "frame_symbols": 60_000,
        "size_model": "dev_mixture",
        "target_share": 0.5,
        "tail": 1.0,
        "error_rate": RATES,
        "rho_symbol": 0.3,
        "rho_repo": 0.0,
        "seed": 5,
    }
    base.update(kw)
    return sp.PopulationSpec(**base)  # type: ignore[arg-type]


def totals(outcomes: list) -> tuple[float, float, float]:
    dd = sum(o.def_correct + o.def_wrong for o in outcomes)
    rd = sum(o.ref_tp + o.ref_fp for o in outcomes)
    rr = sum(o.ref_tp + o.ref_fn for o in outcomes)
    return (
        sum(o.def_wrong for o in outcomes) / dd,
        sum(o.ref_fp for o in outcomes) / rd,
        sum(o.ref_fn for o in outcomes) / rr,
    )


class Seeds(unittest.TestCase):
    def test_derived_seeds_are_stable_and_distinct(self) -> None:
        self.assertEqual(sp.derive_seed(1, "a", 2), 6026482661502375245)  # pinned: a change would silently change every simulation
        self.assertEqual(sp.derive_seed(20261208, ("V1", 3), "TypeScript"), 1544905715602801104)
        self.assertNotEqual(sp.derive_seed(1, "a", 2), sp.derive_seed(1, "a", 3))
        self.assertNotEqual(sp.derive_seed(1, "a", 2), sp.derive_seed(2, "a", 2))


class Population(unittest.TestCase):
    def test_deterministic_and_repository_sizes_sum_to_the_frame(self) -> None:
        a = sp.build_population(spec())
        b = sp.build_population(spec())
        self.assertEqual((a.repo_of, a.candidates, a.answered), (b.repo_of, b.candidates, b.answered))
        self.assertEqual(len(a.repo_of), 60_000)
        self.assertEqual(a.n_repos, 12)
        self.assertNotEqual(a.answered, sp.build_population(spec(seed=6)).answered)
        sizes = [a.repo_of.count(r) for r in range(12)]
        self.assertTrue(all(s >= 1 for s in sizes))
        self.assertGreater(max(sizes), 3 * min(sizes))  # skewed, by assumption

    def test_planning_moments_are_reproduced(self) -> None:
        for f in (0.2, 0.5, 0.9):
            pop = sp.build_population(spec(frame_symbols=120_000, target_share=f))
            mo = pa.cluster_moments(pa.FRAME_PROFILES["TypeScript"], f, 1.0)
            mean_m = sum(pop.answered) / len(pop.answered)
            self.assertAlmostEqual(mean_m / (mo.mean_m * sp.ANSWERED_SHARE), 1.0, delta=0.08)
            m_star = sum(m * m for m in pop.answered) / sum(pop.answered)
            # the answered share thins the count, so m* sits slightly below the planning value: the plan is not optimistic
            self.assertLessEqual(m_star, mo.m_star * 1.10)
            self.assertGreaterEqual(m_star, mo.m_star * 0.70)

    def test_stylised_layout_has_two_cluster_sizes(self) -> None:
        pop = sp.build_population(spec(size_model="stylised", frame_symbols=20_000))
        self.assertEqual(set(pop.candidates), {3, 100})
        self.assertAlmostEqual(pop.candidates.count(100) / 20_000, 0.05, delta=0.01)

    def test_validation(self) -> None:
        for bad in (
            {"size_model": "nope"},
            {"repo_sizes": ()},
            {"frame_symbols": 3},
            {"target_share": 0.0},
            {"tail": 0.0},
            {"rho_symbol": 1.5},
            {"rho_repo": -0.1},
            {"error_rate": {"definition_precision": 0.01}},
            {"error_rate": {**RATES, "reference_recall": 1.0}},
            {"language": "Rust"},
        ):
            with self.assertRaises(ValueError, msg=str(bad)):
                sp.build_population(spec(**bad))


class Draw(unittest.TestCase):
    def test_threshold_rule_gives_equal_inclusion_probability(self) -> None:
        pop = sp.build_population(spec(frame_symbols=20_000))
        pi = 0.04
        hits = [0] * len(pop.repo_of)
        sizes = []
        for seed in range(150):
            chosen = sp.draw_sample(pop, pi, seed)
            sizes.append(len(chosen))
            for s in chosen:
                hits[s.position] += 1
        n = len(hits)
        self.assertLess(abs(sum(sizes) / len(sizes) - pi * n), 4 * math.sqrt(n * pi * (1 - pi) / len(sizes)))
        by_repo: dict[int, list[int]] = {}
        for i, h in enumerate(hits):
            by_repo.setdefault(pop.repo_of[i], []).append(h)
        for repo, hs in by_repo.items():  # every repository, whatever its size, is sampled at pi
            self.assertAlmostEqual(sum(hs) / (len(hs) * 150), pi, delta=5 * math.sqrt(pi * (1 - pi) / (len(hs) * 150)), msg=str(repo))

    def test_determinism_and_extremes(self) -> None:
        pop = sp.build_population(spec(frame_symbols=5_000))
        self.assertEqual(sp.draw_sample(pop, 0.1, 3), sp.draw_sample(pop, 0.1, 3))
        self.assertNotEqual(sp.draw_sample(pop, 0.1, 3), sp.draw_sample(pop, 0.1, 4))
        self.assertEqual(len(sp.draw_sample(pop, 1.0, 1)), 5_000)
        for bad in (0.0, 1.5):
            with self.assertRaises(ValueError):
                sp.draw_sample(pop, bad, 1)


class Realise(unittest.TestCase):
    def sample(self, frame: int = 120_000, pi: float = 0.5, **kw: object) -> tuple[sp.PopulationSpec, list]:
        sp_ = spec(frame_symbols=frame, **kw)
        pop = sp.build_population(sp_)
        return sp_, sp.draw_sample(pop, pi, 9)

    def test_marginal_metrics_hit_their_targets_for_every_correlation_structure(self) -> None:
        # with a repository effect the marginal is a ratio of expectations over the redrawn effects: average many independent repetitions
        for rho_s, rho_r, reps, delta in ((0.0, 0.0, 6, 0.12), (0.3, 0.0, 6, 0.12), (1.0, 0.0, 6, 0.12), (0.3, 0.05, 300, 0.25)):
            spec_, smp = self.sample(frame=12_000 if rho_r else 60_000, pi=0.25 if rho_r else 0.5, rho_symbol=rho_s, rho_repo=rho_r)
            acc = [0.0, 0.0, 0.0]
            for r in range(reps):
                for i, v in enumerate(totals(sp.realise(smp, spec_, 100 + r))):
                    acc[i] += v / reps
            for got, want in zip(acc, (0.01, 0.01, 0.05), strict=True):
                self.assertAlmostEqual(got / want, 1.0, delta=delta, msg=f"rho {rho_s}, {rho_r}: {acc}")

    def test_deterministic_and_seed_dependent(self) -> None:
        spec_, smp = self.sample(frame=20_000)
        self.assertEqual(sp.realise(smp, spec_, 1), sp.realise(smp, spec_, 1))
        self.assertNotEqual(sp.realise(smp, spec_, 1), sp.realise(smp, spec_, 2))

    def test_rho_one_makes_errors_all_or_nothing_within_a_symbol(self) -> None:
        spec_, smp = self.sample(frame=40_000, rho_symbol=1.0, error_rate={**RATES, "definition_precision": 0.05})
        out = sp.realise(smp, spec_, 3)
        live = [(o, s) for o, s in zip(out, smp, strict=True) if s.answered > 0]
        self.assertTrue(all(o.def_wrong in (0, s.answered) for o, s in live))
        self.assertGreater(sum(o.def_wrong > 0 for o, _ in live), 0)

    def test_rho_zero_is_binomial_and_dispersion_grows_with_rho_symbol(self) -> None:
        def dispersion(rho: float) -> float:
            spec_, smp = self.sample(frame=80_000, rho_symbol=rho, error_rate={**RATES, "definition_precision": 0.05})
            out = sp.realise(smp, spec_, 5)
            big = [(o.def_wrong, s.answered) for o, s in zip(out, smp, strict=True) if s.answered >= 8]
            p = sum(w for w, _ in big) / sum(m for _, m in big)
            var = sum((w - m * p) ** 2 for w, m in big)
            return var / sum(m * p * (1 - p) for _, m in big)

        d0, d3, d10 = dispersion(0.0), dispersion(0.3), dispersion(1.0)
        self.assertAlmostEqual(d0, 1.0, delta=0.15)  # plain binomial
        self.assertGreater(d3, 1.5 * d0)
        self.assertGreater(d10, d3)

    def test_repository_correlation_adds_between_repository_variance(self) -> None:
        def spread(rho_repo: float) -> float:
            vals = []
            for seed in range(10):
                rates = {**RATES, "definition_precision": 0.05}
                spec_, smp = self.sample(frame=20_000, rho_symbol=0.0, rho_repo=rho_repo, error_rate=rates)
                out = sp.realise(smp, spec_, seed)
                per: dict[str, list[int]] = {}
                for o in out:
                    t = per.setdefault(o.repo, [0, 0])
                    t[0] += o.def_wrong
                    t[1] += o.def_correct + o.def_wrong
                rates = [w / d for w, d in per.values() if d > 100]
                mean = sum(rates) / len(rates)
                vals.append(sum((r - mean) ** 2 for r in rates) / (len(rates) - 1))
            return sum(vals) / len(vals)

        self.assertGreater(spread(0.1), 5 * spread(0.0))

    def test_beta_rate_edge_cases_and_mean(self) -> None:
        rng = random.Random(1)
        self.assertEqual(sp.beta_rate(rng, 0.0, 0.3), 0.0)
        self.assertEqual(sp.beta_rate(rng, 1.0, 0.3), 1.0)
        self.assertEqual(sp.beta_rate(rng, 0.2, 0.0), 0.2)
        self.assertTrue(all(sp.beta_rate(rng, 0.2, 1.0) in (0.0, 1.0) for _ in range(50)))
        draws = [sp.beta_rate(rng, 0.01, 0.3) for _ in range(40_000)]
        self.assertAlmostEqual(sum(draws) / len(draws), 0.01, delta=0.0015)
        self.assertTrue(all(0.0 <= d <= 1.0 for d in draws))

    def test_zero_error_rates_give_error_free_outcomes_and_the_spec_is_validated(self) -> None:
        zero = {m: 0.0 for m in RATES}
        spec_, smp = self.sample(frame=10_000, error_rate=zero)
        out = sp.realise(smp, spec_, 1)
        self.assertTrue(all(o.def_wrong == o.ref_fp == o.ref_fn == 0 for o in out))
        with self.assertRaises(ValueError):
            sp.realise(smp, replace(spec_, rho_symbol=2.0), 1)

    def test_synthetic_repository_sizes_are_deterministic_and_validated(self) -> None:
        self.assertEqual(sp.synthetic_repo_sizes(5), sp.synthetic_repo_sizes(5))
        self.assertEqual(len(sp.synthetic_repo_sizes(20)), 20)
        with self.assertRaises(ValueError):
            sp.synthetic_repo_sizes(0)


if __name__ == "__main__":
    unittest.main()
