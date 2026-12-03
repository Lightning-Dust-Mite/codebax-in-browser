"""Tests for corpus_stats (PROTOCOL A11). Worked examples use synthetic data only: no analyzer has been scored on the heldout."""

import math
import random
import unittest

import corpus_stats as cs
import stats


def _outcome(
    repo: str, *, tp: int = 0, fp: int = 0, fn: int = 0, dc: int = 0, dw: int = 0, da: int = 0, role: str = "main"
) -> cs.SymbolOutcome:
    return cs.SymbolOutcome(repo=repo, role=role, def_correct=dc, def_wrong=dw, def_abstained=da, ref_tp=tp, ref_fp=fp, ref_fn=fn)


def _clean_sample(n_symbols: int, n_repos: int, sites: int = 3) -> list[cs.SymbolOutcome]:
    return [_outcome(f"r{i % n_repos}", tp=sites, dc=1) for i in range(n_symbols)]


class ClopperPearson(unittest.TestCase):
    def test_closed_forms(self) -> None:
        self.assertAlmostEqual(cs.cp_lower(10, 10, 0.05), 0.05 ** (1 / 10), places=12)
        self.assertAlmostEqual(cs.cp_upper(0, 10, 0.05), 1 - 0.05 ** (1 / 10), places=12)
        self.assertEqual(cs.cp_lower(0, 10, 0.05), 0.0)
        self.assertEqual(cs.cp_upper(10, 10, 0.05), 1.0)

    def test_99_of_100_satisfies_the_defining_equation(self) -> None:
        lower = cs.cp_lower(99, 100, 0.05)
        tail = lower**100 + 100 * lower**99 * (1 - lower)  # P(X >= 99 | p = lower)
        self.assertAlmostEqual(tail, 0.05, places=10)
        self.assertAlmostEqual(lower, 0.9534, places=3)  # hand check: 0.9534^100 = 0.0085 and 100 * 0.9534^99 * 0.0466 = 0.0415, sum 0.05

    def test_agrees_with_the_existing_stats_module(self) -> None:
        for k, n in [(0, 10), (3, 10), (10, 10), (99, 100), (950, 1000), (1, 400)]:
            for alpha in (0.05, 0.0083):
                self.assertAlmostEqual(cs.cp_lower(k, n, alpha), stats.cp_lower(k, n, 1 - alpha), places=9)
                self.assertAlmostEqual(cs.cp_upper(k, n, alpha), stats.cp_upper(k, n, 1 - alpha), places=9)

    def test_pvalue_and_bound_are_equivalent(self) -> None:
        for k, n, target in [(99, 100, 0.95), (299, 300, 0.99), (298, 300, 0.99), (950, 1000, 0.95), (940, 1000, 0.95)]:
            p = cs.cp_pvalue(k, n, target)
            for alpha in (0.05, 0.01, 0.0083):
                self.assertEqual(cs.cp_lower(k, n, alpha) >= target, p <= alpha, (k, n, target, alpha))

    def test_exact_coverage_is_at_least_nominal(self) -> None:
        # Exact coverage by summing the binomial pmf over every k whose bound covers p (no simulation, deterministic).
        n, alpha = 25, 0.05
        lowers = [cs.cp_lower(k, n, alpha) for k in range(n + 1)]
        for p in [0.02, 0.1, 0.3, 0.5, 0.77, 0.95, 0.99]:
            coverage = sum(math.comb(n, k) * p**k * (1 - p) ** (n - k) for k in range(n + 1) if lowers[k] <= p)
            self.assertGreaterEqual(coverage, 1 - alpha - 1e-12, p)

    def test_rejects_bad_arguments(self) -> None:
        for args in [(1, 0, 0.05), (-1, 5, 0.05), (6, 5, 0.05), (1, 5, 0.0), (1, 5, 0.5)]:
            with self.assertRaises(ValueError):
                cs.cp_lower(*args)


class DesignEffect(unittest.TestCase):
    def test_singleton_clusters_have_deff_one(self) -> None:
        units = [(1, 1)] * 90 + [(0, 1)] * 10
        self.assertEqual(cs.linearised_deff(units), 1.0)
        self.assertEqual(cs.kish_deff(1.0, 0.5), 1.0)

    def test_kish_hand_value(self) -> None:
        self.assertAlmostEqual(cs.kish_deff(11.0, 0.1), 2.0)

    def test_between_cluster_variation_inflates_deff(self) -> None:
        # Two kinds of clusters of 10 trials each: all-correct or half-correct. Pooled p = 0.75; clusters vary a lot.
        units = [(10, 10), (5, 10)] * 10
        self.assertGreater(cs.linearised_deff(units), 1.5)
        homogeneous = [(8, 10)] * 20
        self.assertEqual(cs.linearised_deff(homogeneous), 1.0)  # no between-cluster variance: floored at 1

    def test_no_events_gives_one(self) -> None:
        self.assertEqual(cs.linearised_deff([(10, 10)] * 5), 1.0)

    def test_effective_counts_never_optimistic(self) -> None:
        self.assertEqual(cs.effective_counts(90, 100, 1.0), (90, 100))
        # deff 4: 100 trials -> 25; 10 failures -> ceil(2.5) = 3
        self.assertEqual(cs.effective_counts(90, 100, 4.0), (22, 25))
        self.assertEqual(cs.effective_counts(100, 100, 4.0), (25, 25))
        self.assertAlmostEqual(cs.effective_n(100, 4.0), 25.0)
        with self.assertRaises(ValueError):
            cs.effective_counts(1, 2, 0.5)


class Bootstrap(unittest.TestCase):
    def test_deterministic_with_seed_and_sorted(self) -> None:
        units = [(3, 4), (4, 4), (1, 4), (4, 4), (2, 4)]
        a = cs.cluster_bootstrap_ratios(units, 200, seed=7)
        b = cs.cluster_bootstrap_ratios(units, 200, seed=7)
        c = cs.cluster_bootstrap_ratios(units, 200, seed=8)
        self.assertEqual(a, b)
        self.assertNotEqual(a, c)
        self.assertEqual(a, sorted(a))
        self.assertTrue(all(0.0 <= r <= 1.0 for r in a))

    def test_zero_errors_is_degenerate_and_cannot_be_trusted_alone(self) -> None:
        reps = cs.cluster_bootstrap_ratios([(5, 5)] * 20, 300, seed=1)
        self.assertEqual(set(reps), {1.0})
        self.assertEqual(cs.bootstrap_lower(reps, 0.01), 1.0)  # the percentile bound claims certainty: hence the min() in evaluate

    def test_pvalue_and_bound_are_equivalent(self) -> None:
        reps = cs.cluster_bootstrap_ratios([(9, 10), (10, 10), (7, 10), (10, 10), (8, 10), (10, 10)], 999, seed=3)
        for target in (0.5, 0.8, 0.9, 0.95):
            p = cs.bootstrap_pvalue(reps, target)
            for alpha in (0.05, 0.0083):
                self.assertEqual(cs.bootstrap_lower(reps, alpha) >= target, p <= alpha, (target, alpha))

    def test_unresolvable_alpha_is_conservative(self) -> None:
        self.assertEqual(cs.bootstrap_lower([1.0] * 10, 0.01), 0.0)


class Holm(unittest.TestCase):
    def test_adjusted_hand_values(self) -> None:
        self.assertEqual([round(x, 12) for x in cs.holm_adjust([0.01, 0.04, 0.03])], [0.03, 0.06, 0.06])
        self.assertEqual(cs.holm_adjust([0.5, 0.9]), [1.0, 1.0])
        self.assertEqual(cs.holm_adjust([]), [])

    def test_step_alphas_and_rejection_agree(self) -> None:
        pvals = [0.001, 0.2, 0.004, 0.0005, 0.9, 0.012]
        alphas = cs.holm_step_alphas(pvals, 0.05)
        adjusted = cs.holm_adjust(pvals)
        for p, a, adj in zip(pvals, alphas, adjusted, strict=True):
            self.assertEqual(p <= a, adj <= 0.05, (p, a, adj))

    def test_step_alphas_hand_values(self) -> None:
        # sorted p: 0.001 (alpha/3), 0.02 (alpha/2 = 0.025, rejected), 0.04 (alpha/1 = 0.05, rejected)
        self.assertEqual(cs.holm_step_alphas([0.04, 0.001, 0.02], 0.05), [0.05, 0.05 / 3, 0.025])
        # first sorted p fails its step: every test is judged at that step's alpha
        self.assertEqual(cs.holm_step_alphas([0.9, 0.5], 0.05), [0.025, 0.025])


class Labels(unittest.TestCase):
    def test_exact_label_is_refused_for_clustered_data(self) -> None:
        with self.assertRaises(ValueError):
            cs.require_honest_label(cs.METHOD_EXACT, clustered=True)
        self.assertEqual(cs.require_honest_label(cs.METHOD_EXACT, clustered=False), cs.METHOD_EXACT)
        for method in cs.APPROXIMATE_METHODS:
            self.assertEqual(cs.require_honest_label(method, clustered=True), method)
            self.assertNotIn("exact", method.replace("approximate", ""))
        with self.assertRaises(ValueError):
            cs.require_honest_label("made up", clustered=False)

    def test_kappa_hand_values(self) -> None:
        self.assertAlmostEqual(cs.cohen_kappa(50, 0, 0, 50), 1.0)
        self.assertAlmostEqual(cs.cohen_kappa(25, 25, 25, 25), 0.0)
        # observed 0.9, expected 0.5 -> kappa 0.8
        self.assertAlmostEqual(cs.cohen_kappa(45, 5, 5, 45), 0.8)


class Evaluate(unittest.TestCase):
    def _family(self, errors: int = 0, n: int = 300, repos: int = 15) -> dict[str, list[cs.SymbolOutcome]]:
        sample = _clean_sample(n, repos)
        for i in range(errors):
            sample[i] = _outcome(sample[i].repo, tp=2, fp=1, dc=0, dw=1)
        return {"Python": sample, "TypeScript": _clean_sample(n, repos)}

    def test_clean_large_sample_passes_with_approximate_label(self) -> None:
        res = cs.evaluate(self._family(), resamples=400)
        self.assertEqual(len(res), 6)
        py = res["Python:reference_precision"]
        self.assertEqual(py.verdict, cs.PASS)
        self.assertEqual(py.point, 1.0)
        self.assertGreaterEqual(py.lower_bound, 0.99)
        self.assertEqual(py.method, cs.METHOD_COMBINED)  # clustered (3 sites per symbol): never exact
        self.assertGreater(py.deff, 1.0)
        self.assertLess(py.effective_n, py.trials)
        self.assertIn("agent-adjudicated", py.claim_scope)
        self.assertTrue(py.caveats and "repository-level clustering" in py.caveats[0])

    def test_errors_give_not_verified_and_a_narrower_claim(self) -> None:
        res = cs.evaluate(self._family(errors=12), resamples=400)
        r = res["Python:reference_precision"]
        self.assertEqual(r.verdict, cs.NOT_VERIFIED)
        self.assertLess(r.lower_bound, 0.99)
        self.assertIn("NOT_VERIFIED", r.strongest_claim)
        self.assertIn(f"{r.lower_bound:.4f}", r.strongest_claim)
        self.assertEqual(res["TypeScript:reference_precision"].target, 0.99)  # the target is never weakened

    def test_floors_block_pass_but_report_the_bound(self) -> None:
        res = cs.evaluate({"Python": _clean_sample(90, 12), "TypeScript": _clean_sample(300, 5)}, resamples=300)
        self.assertEqual(res["Python:reference_recall"].verdict, cs.NOT_VERIFIED)
        self.assertTrue(any("fewer than 100" in c for c in res["Python:reference_recall"].caveats))
        self.assertTrue(any("fewer than 8 repositories" in c for c in res["TypeScript:reference_recall"].caveats))

    def test_non_main_roles_are_refused(self) -> None:
        for role in ("high_fanout", "supplement", "other"):
            fam = self._family()
            fam["Python"][0] = _outcome("r0", tp=1, role=role)
            with self.assertRaises(ValueError):
                cs.evaluate(fam, resamples=300)

    def test_unassessable_keeps_family_size_and_never_passes(self) -> None:
        res = cs.evaluate(self._family(), resamples=300, unassessable={"TypeScript:reference_recall": "restricted claim pending A8/A9"})
        r = res["TypeScript:reference_recall"]
        self.assertEqual(r.verdict, cs.NOT_VERIFIED)
        self.assertEqual(r.pvalue, 1.0)
        self.assertIn("restricted claim pending A8/A9", r.caveats)
        self.assertEqual(len(res), 6)

    def test_independent_singleton_data_gets_the_exact_label(self) -> None:
        sample = [_outcome(f"r{i}", tp=1, dc=1) for i in range(600)]
        res = cs.evaluate({"Python": sample}, resamples=300, min_repos=8)
        r = res["Python:reference_precision"]
        self.assertEqual(r.method, cs.METHOD_EXACT)
        self.assertEqual(r.deff, 1.0)
        alphas_ok = r.lower_bound == cs.cp_lower(600, 600, r.alpha_used)
        self.assertTrue(alphas_ok)

    def test_abstention_is_reported_separately_and_recall_charges_it(self) -> None:
        sample = [
            cs.SymbolOutcome(
                repo=f"r{i % 10}", role="main", def_correct=1, def_abstained=1, ref_tp=2, ref_fn=2, ref_queries=1, ref_abstained=1
            )
            for i in range(200)
        ]
        res = cs.evaluate({"Python": sample}, resamples=300)
        self.assertAlmostEqual(res["Python:definition_precision"].coverage, 0.5)
        self.assertAlmostEqual(res["Python:definition_precision"].abstention_rate, 0.5)
        self.assertEqual(res["Python:definition_precision"].point, 1.0)  # precision is over answered queries only
        self.assertAlmostEqual(res["Python:reference_recall"].point, 0.5)  # abstained true references count as misses
        self.assertAlmostEqual(res["Python:reference_recall"].coverage, 0.0)

    def test_pass_iff_bound_meets_target_over_synthetic_cases(self) -> None:
        saw = {cs.PASS: 0, cs.NOT_VERIFIED: 0}
        for seed in range(12):
            rng = random.Random(seed)
            error_rate = [0.0, 0.0005, 0.002, 0.004, 0.01, 0.03][seed % 6]
            sample: list[cs.SymbolOutcome] = []
            for i in range(240):
                sites = rng.randint(1, 6)
                fp = sum(1 for _ in range(sites) if rng.random() < error_rate)
                sample.append(_outcome(f"r{i % 12}", tp=sites - fp, fp=fp, dc=1, dw=0))
            res = cs.evaluate({"Python": sample, "TypeScript": sample}, resamples=400, seed=seed)
            for r in res.values():
                saw[r.verdict] += 1
                self.assertEqual(r.verdict == cs.PASS, r.lower_bound >= r.target, (seed, r.key, r.lower_bound))
        self.assertGreater(saw[cs.PASS], 0)
        self.assertGreater(saw[cs.NOT_VERIFIED], 0)

    def test_evaluate_is_deterministic(self) -> None:
        a = cs.evaluate(self._family(errors=5), resamples=300, seed=11)
        b = cs.evaluate(self._family(errors=5), resamples=300, seed=11)
        self.assertEqual(a, b)


class IndependentReviewFixes(unittest.TestCase):
    def test_floors_count_only_units_with_trials(self) -> None:
        live = _clean_sample(107, 1)
        idle = [_outcome(f"q{i}", da=1) for i in range(7)]  # abstain-only repositories contribute no trials
        r = cs.evaluate({"Python": live + idle}, resamples=200)["Python:definition_precision"]
        self.assertEqual((r.n_symbols, r.n_repos), (107, 1))
        self.assertEqual(r.verdict, cs.NOT_VERIFIED)
        self.assertTrue(any("repositories with trials (1)" in c for c in r.caveats))

    def test_unequal_clusters_use_the_size_weighted_kish_factor(self) -> None:
        sample = [_outcome(f"r{i % 8}", tp=1, dc=1) for i in range(140)] + [_outcome(f"r{i % 8}", tp=40, dc=1) for i in range(10)]
        r = cs.evaluate({"Python": sample}, resamples=200)["Python:reference_recall"]
        self.assertGreater(r.deff, 1 + (29.0 - 1) * 0.1 - 1e-9)  # size-weighted mean 29.9, not the plain mean 3.6

    def test_claim_names_its_approximate_basis_and_the_stress_bound(self) -> None:
        r = cs.evaluate({"Python": _clean_sample(300, 8)}, resamples=200)["Python:definition_precision"]
        for part in ("approximate", "site-weighted", "among answered", f"ICC {cs.STRESS_ICC}"):
            self.assertIn(part, r.strongest_claim)

    def test_a_pass_must_survive_the_stress_icc(self) -> None:
        sample = _clean_sample(300, 8)
        nominal = cs.evaluate({"Python": sample}, resamples=200, icc_symbol=0.1)["Python:reference_precision"]
        stressed = cs.evaluate({"Python": sample}, resamples=200, icc_symbol=0.5)["Python:reference_precision"]
        self.assertLessEqual(stressed.lower_bound, nominal.lower_bound)

    def test_bonferroni_bound_in_the_claim_never_exceeds_the_stress_bound(self) -> None:
        sample = _clean_sample(300, 8)
        sample[0] = _outcome("r0", tp=2, fp=1, dc=1)
        r = cs.evaluate({"Python": sample}, resamples=200)["Python:reference_precision"]
        shown = float(r.strongest_claim.split("Holm-step alpha")[1].split(",")[1].split()[0])
        self.assertLessEqual(shown, r.lower_bound + 1e-4)  # 4 printed decimals


if __name__ == "__main__":
    unittest.main()
