"""Tests for sim_validate (executable validation of the Gate B v3 rule). Synthetic only; small R and B for CI speed, deterministic seeds.

Floors: the small setups keep more than 100 live symbols and 8 repositories per language, and B stays at least 400, so the rule can
actually reject (with a tiny B the bootstrap p-value can never reach the Holm alpha and every control would pass vacuously).
"""

import itertools
import math
import random
import unittest
from collections import Counter

import corpus_stats as cs
import power_analysis as pa
import sim_validate as sv
from corpus_stats import SymbolOutcome

SMALL = {
    "TypeScript": sv.LanguageSetup("TypeScript", 700, 25_000, 12),
    "Python": sv.LanguageSetup("Python", 700, 25_000, 12),
}
B = 400


def random_outcomes(seed: int, n: int = 260, repos: int = 11, p: float = 0.02) -> list[SymbolOutcome]:
    rng = random.Random(seed)
    out = []
    for i in range(n):
        m = rng.choice((0, 1, 1, 2, 3, 5, 8, 13))
        wrong = rng.binomialvariate(m, p) if m else 0
        miss = rng.binomialvariate(m, 2 * p) if m else 0
        repo = f"repo-{i % repos:03d}"
        out.append(SymbolOutcome(repo, "main", def_correct=m - wrong, def_wrong=wrong, ref_tp=m - miss, ref_fp=wrong, ref_fn=miss))
    return out


def ks(a: list[float], b: list[float]) -> float:
    """Two-sample Kolmogorov-Smirnov distance of two sorted samples."""
    d = 0.0
    values = sorted(set(a) | set(b))
    ia = ib = 0
    for v in values:
        while ia < len(a) and a[ia] <= v:
            ia += 1
        while ib < len(b) and b[ib] <= v:
            ib += 1
        d = max(d, abs(ia / len(a) - ib / len(b)))
    return d


class GroupedBootstrap(unittest.TestCase):
    """V9: the grouped bootstrap draws the same distribution as `cluster_bootstrap_ratios`."""

    def test_exact_distribution_on_a_tiny_case(self) -> None:
        clusters = [(1, 2), (2, 2), (0, 0)]
        exact: Counter[float] = Counter()
        for triple in itertools.product(clusters, repeat=3):
            num, den = sum(u for u, _ in triple), sum(d for _, d in triple)
            exact[num / den if den else 0.0] += 1
        reps = sv.grouped_bootstrap_ratios(clusters, 60_000, 1)
        got = Counter(reps)
        self.assertEqual(set(got), set(exact))  # the same support
        for value, count in exact.items():
            p = count / 27
            self.assertLess(abs(got[value] / 60_000 - p), 5 * math.sqrt(p * (1 - p) / 60_000), value)

    def test_distribution_matches_the_reference_on_a_mid_size_case(self) -> None:
        clusters = [(d, d) for d in (1, 2, 3) for _ in range(12)] + [(d - 1, d) for d in (2, 4, 6) for _ in range(4)] + [(0, 0)] * 9
        n_reps = 20_000
        grouped = sv.grouped_bootstrap_ratios(clusters, n_reps, 3)
        reference = cs.cluster_bootstrap_ratios(clusters, n_reps, 4)
        self.assertLess(ks(grouped, reference), 1.63 * math.sqrt(2 / n_reps))  # two-sample KS at level 0.01
        for alpha in (pa.ALPHA_BONFERRONI, 0.025, 0.05):
            q = cs.bootstrap_lower(grouped, alpha)
            # the reference ECDF at the grouped quantile is alpha within the Monte Carlo error of both estimates
            below = sum(1 for r in reference if r < q) / n_reps
            self.assertLess(abs(below - alpha), 4 * math.sqrt(2 * alpha * (1 - alpha) / n_reps), (alpha, below))

    def test_degenerate_cases(self) -> None:
        self.assertEqual(set(sv.grouped_bootstrap_ratios([(5, 5), (3, 3)], 50, 1)), {1.0})  # no error anywhere: always exactly 1
        self.assertEqual(sv.grouped_bootstrap_ratios([(0, 0), (0, 0)], 10, 1), [0.0] * 10)  # no trials at all
        mixed = sv.grouped_bootstrap_ratios([(2, 2)] + [(0, 0)] * 3, 4000, 1)  # all-correct but some clusters trial-free
        self.assertEqual(set(mixed), {0.0, 1.0})
        self.assertAlmostEqual(mixed.count(0.0) / 4000, (3 / 4) ** 4, delta=0.02)  # P(no trial cluster drawn) = (z / n)^n
        with self.assertRaises(ValueError):
            sv.grouped_bootstrap_ratios([], 5, 1)
        with self.assertRaises(ValueError):
            sv.grouped_bootstrap_ratios([(3, 2)], 5, 1)

    def test_sorted_deterministic_and_resampled_clusters_sum_to_n(self) -> None:
        clusters = [(random.Random(i).randint(0, 3), 3) for i in range(30)]
        a = sv.grouped_bootstrap_ratios(clusters, 300, 7)
        self.assertEqual(a, sorted(a))
        self.assertEqual(a, sv.grouped_bootstrap_ratios(clusters, 300, 7))
        self.assertNotEqual(a, sv.grouped_bootstrap_ratios(clusters, 300, 8))
        self.assertTrue(all(0.0 <= x <= 1.0 for x in a))
        # n clusters of equal size 3: every resample has exactly 3 n trials, so the replicate is k / (3 n) for an integer k
        self.assertTrue(all(abs(x * 90 - round(x * 90)) < 1e-9 for x in a))


class FrozenRuleIsTheRealRule(unittest.TestCase):
    def data(self) -> dict[str, list[SymbolOutcome]]:
        return {"TypeScript": random_outcomes(1), "Python": random_outcomes(2)}

    def test_with_the_reference_bootstrap_evaluate_frozen_is_evaluate(self) -> None:
        data = self.data()
        for seed in (1, 2):
            direct = cs.evaluate(data, resamples=B, seed=seed, unassessable=sv.UNASSESSABLE)
            via = sv.evaluate_frozen(data, resamples=B, seed=seed, bootstrap=cs.cluster_bootstrap_ratios)
            self.assertEqual(direct, via)

    def test_the_patch_is_always_undone(self) -> None:
        original = cs.cluster_bootstrap_ratios
        sv.evaluate_frozen(self.data(), resamples=B, seed=1)
        self.assertIs(cs.cluster_bootstrap_ratios, original)
        with self.assertRaises(ValueError), sv.use_bootstrap(lambda c, b, s: [0.5]):
            raise ValueError("boom")
        self.assertIs(cs.cluster_bootstrap_ratios, original)

    def test_grouped_and_reference_give_the_same_verdicts_and_close_bounds(self) -> None:
        data = self.data()
        fast = sv.evaluate_frozen(data, resamples=2000, seed=3)
        slow = sv.evaluate_frozen(data, resamples=2000, seed=3, bootstrap=cs.cluster_bootstrap_ratios)
        for key in fast:
            self.assertEqual(fast[key].verdict, slow[key].verdict, key)
            self.assertEqual(fast[key].point, slow[key].point)
            self.assertAlmostEqual(fast[key].lower_bound, slow[key].lower_bound, delta=0.01)

    def test_lower_bounds_equal_the_bound_evaluate_reports(self) -> None:
        data = self.data()
        results = sv.evaluate_frozen(data, resamples=B, seed=5)
        for key, r in results.items():
            language, metric = key.split(":")
            if r.caveats and any("floor" in c or "indicative" in c for c in r.caveats):
                continue
            (bound,) = sv.lower_bounds(data[language], metric, [r.alpha_used], resamples=B, seed=5)
            self.assertAlmostEqual(bound, r.lower_bound, places=12, msg=key)

    def test_each_bootstrap_component_can_be_the_binding_bound(self) -> None:
        """The decision bound is the minimum of CP and BOTH cluster bootstraps. Crafted replicates make one component the strict minimum;
        a rule that dropped the repository (or the symbol) bootstrap from the minimum would report a higher bound and be caught."""
        data = {"TypeScript": random_outcomes(1, p=0.0), "Python": random_outcomes(2, p=0.0)}

        def craft(symbol_level: float, repo_level: float) -> sv.Bootstrap:
            def boot(clusters: sv.Units, resamples: int, seed: int) -> list[float]:
                return [
                    symbol_level if seed % 2 == 0 else repo_level
                ] * resamples  # evaluate uses seed (symbols) and seed + 1 (repositories)

            return boot

        def lower(symbol_level: float, repo_level: float) -> dict[str, float]:
            res = sv.evaluate_frozen(data, resamples=B, seed=4, bootstrap=craft(symbol_level, repo_level))
            return {k: r.lower_bound for k, r in res.items() if k != "TypeScript:reference_recall"}

        neither = lower(1.0, 1.0)
        repo_binding = lower(1.0, 0.5)
        symbol_binding = lower(0.5, 1.0)
        for key, value in neither.items():
            self.assertGreater(value, 0.5, key)  # CP alone is above 0.5 on this error-free data
            self.assertEqual(repo_binding[key], 0.5, key)
            self.assertEqual(symbol_binding[key], 0.5, key)

    def test_rule_flags_are_the_verdicts(self) -> None:
        data = self.data()
        flags = sv.frozen_rule(data, B, 4)
        self.assertEqual(set(flags), {f"{lang}:{m}" for lang in data for m in cs.METRICS})
        self.assertFalse(flags["TypeScript:reference_recall"])  # unassessable: p = 1


class Criteria(unittest.TestCase):
    def test_a_cell_fails_iff_its_count_reaches_the_critical_value(self) -> None:
        critical, failed = sv.criterion_fails(133, 2000, 0.05, 0.01 / 16)
        self.assertEqual((critical, failed), (134, False))
        self.assertEqual(sv.criterion_fails(134, 2000, 0.05, 0.01 / 16), (134, True))
        self.assertEqual(sv.criterion_fails(115, 10000, pa.ALPHA_BONFERRONI, 0.01 / 24), (116, False))
        self.assertTrue(sv.criterion_fails(116, 10000, pa.ALPHA_BONFERRONI, 0.01 / 24)[1])

    def test_make_result_carries_counts_bounds_seed_revision_and_label(self) -> None:
        r = sv.make_result("V1", "cell", {"a": 1}, 100, 2000, 400, 7, "SMOKE", critical=134, failed=False)
        self.assertEqual((r.count, r.replications, r.resamples, r.seed, r.label), (100, 2000, 400, 7, "SMOKE"))
        self.assertAlmostEqual(r.estimate, 0.05)
        self.assertLess(r.lower99, 0.05)
        self.assertGreater(r.upper99, 0.05)
        self.assertEqual(r.lower99, cs.cp_lower(100, 2000, 0.01))
        self.assertEqual(r.upper99, cs.cp_upper(100, 2000, 0.01))
        self.assertTrue(r.revision)
        self.assertEqual(r.to_json()["label"], "SMOKE")
        with self.assertRaises(ValueError):
            sv.make_result("V1", "c", {}, 0, 0, 1, 1, "SMOKE")

    def test_the_bare_machinery_separates_calibrated_from_anti_conservative(self) -> None:
        def count(rate: float, seed: int) -> int:
            rng = random.Random(seed)
            return sum(rng.random() < rate for _ in range(2000))

        calibrated = [sv.criterion_fails(count(0.05, s), 2000, 0.05, 0.01 / 16)[1] for s in range(5)]
        sloppy = [sv.criterion_fails(count(0.10, s), 2000, 0.05, 0.01 / 16)[1] for s in range(5)]
        self.assertFalse(any(calibrated))
        self.assertTrue(all(sloppy))

    def test_grids_have_the_pre_registered_cell_counts(self) -> None:
        self.assertEqual(len(sv.v1_grid()), pa.V1_CELLS)
        self.assertEqual(len(sv.v2_grid()) * len(pa.V2_ALPHAS), pa.V2_CELLS)
        self.assertEqual(len(sv.v3_grid()), 12)
        self.assertTrue(all(c.informative for c in sv.v1_informative_grid()))
        self.assertEqual({c.k for c in sv.v1_grid()}, {5, 1})
        self.assertEqual(sv.null_keys(sv.Type1Cell(0.1, 0.0, 0.2, 1)), [sv.BOUNDARY_TEST_K1])
        self.assertEqual(len(sv.null_keys(sv.Type1Cell(0.1, 0.0, 0.2, 5))), 5)
        self.assertNotIn("TypeScript:reference_recall", sv.null_keys(sv.Type1Cell(0.1, 0.0, 0.2, 5)))

    def test_error_rates_put_nulls_at_target_and_the_rest_at_the_design_alternative(self) -> None:
        r = sv.error_rates(["Python:definition_precision"], "Python")
        self.assertAlmostEqual(r["definition_precision"], 0.01)
        self.assertAlmostEqual(r["reference_precision"], 0.01 / 3)
        self.assertAlmostEqual(r["reference_recall"], 0.05 / 3)


class Type1(unittest.TestCase):
    def test_chunked_runs_equal_a_single_run(self) -> None:
        cell = sv.Type1Cell(0.3, 0.05, 0.5, 5)
        whole = sv.run_type1_chunk(cell, 0, 6, B, 11, sv.iid_cp_rule, SMALL)
        parts = sv.merge_counts(
            sv.run_type1_chunk(cell, 0, 2, B, 11, sv.iid_cp_rule, SMALL), sv.run_type1_chunk(cell, 2, 6, B, 11, sv.iid_cp_rule, SMALL)
        )
        self.assertEqual(whole, parts)
        self.assertEqual(whole["reps"], 6)

    def test_the_full_frozen_rule_runs_and_marginals_never_exceed_the_fwer_count(self) -> None:
        cell = sv.Type1Cell(0.3, 0.0, 0.5, 5)
        counts = sv.run_type1_chunk(cell, 0, 3, B, 21, sv.frozen_rule, SMALL)
        (result,) = sv.run_type1([cell], 3, B, 21, setups=SMALL, label="SMOKE")
        self.assertEqual(result.count, counts["fwer"])
        self.assertEqual(result.label, "SMOKE")
        self.assertTrue(result.extra["marginal_never_exceeds_fwer_count"])
        self.assertEqual(set(result.extra["marginal_pass_counts_true_nulls_DIAGNOSTIC"]), set(sv.null_keys(cell)))

    def test_informative_cells_are_reported_not_judged(self) -> None:
        cell = sv.v1_informative_grid()[0]
        (r,) = sv.run_type1([cell], 4, B, 5, rule=sv.iid_cp_rule, setups=SMALL)
        self.assertIsNone(r.failed)

    def test_a_deliberately_anti_conservative_rule_FAILS_the_v1_criterion_and_a_calibrated_one_passes(self) -> None:
        """Negative control of the criterion itself. Raw iid Clopper-Pearson ignores clustering: with errors that are all-or-nothing
        within a
        symbol (rho = 1) and large symbols it is badly anti-conservative; on independent sites (rho = 0) the same rule is exact and
        passes."""
        reps = 150
        bad = sv.type1_result(
            sv.Type1Cell(1.0, 0.0, 0.9, 1),
            sv.run_type1_chunk(sv.Type1Cell(1.0, 0.0, 0.9, 1), 0, reps, B, 2, sv.iid_cp_rule, SMALL),
            B, 2, "SMOKE",
        )  # fmt: skip
        good = sv.type1_result(
            sv.Type1Cell(0.0, 0.0, 0.9, 1),
            sv.run_type1_chunk(sv.Type1Cell(0.0, 0.0, 0.9, 1), 0, reps, B, 2, sv.iid_cp_rule, SMALL),
            B, 2, "SMOKE",
        )  # fmt: skip
        self.assertTrue(bad.failed, (bad.count, bad.critical))
        self.assertGreater(bad.estimate, 0.2)
        self.assertFalse(good.failed, (good.count, good.critical))
        self.assertLess(good.estimate, 0.06)

    def test_the_frozen_rule_holds_where_the_iid_rule_fails(self) -> None:
        cell = sv.Type1Cell(1.0, 0.0, 0.9, 1)
        reps = 60
        iid = sv.type1_result(cell, sv.run_type1_chunk(cell, 0, reps, B, 3, sv.iid_cp_rule, SMALL), B, 3, "SMOKE")
        frozen = sv.type1_result(cell, sv.run_type1_chunk(cell, 0, reps, B, 3, sv.frozen_rule, SMALL), B, 3, "SMOKE")
        self.assertTrue(iid.failed)
        self.assertFalse(frozen.failed)
        self.assertLess(frozen.count, iid.count)


class Coverage(unittest.TestCase):
    def test_runs_and_reports_three_alphas_with_their_own_replication_counts(self) -> None:
        cell = sv.CoverageCell(0.3, 0.5, 0.01)
        reps_for = {0.05: 6, 0.025: 6, pa.ALPHA_BONFERRONI: 9}
        counts = sv.run_coverage_chunk(cell, 0, 9, B, 4, reps_for=reps_for, setup=SMALL["TypeScript"])
        self.assertEqual([counts[f"reps:{k}"] for k in ("0.05", "0.025", "0.00833333")], [6, 6, 9])
        results = sv.coverage_results(cell, counts, B, 4, "SMOKE")
        self.assertEqual(len(results), 3)
        self.assertTrue(all(r.critical is not None and r.check == "V2" for r in results))
        again = sv.run_coverage_chunk(cell, 0, 9, B, 4, reps_for=reps_for, setup=SMALL["TypeScript"])
        self.assertEqual(counts, again)

    def test_a_bound_is_conservative_at_a_true_value_above_the_target(self) -> None:
        cell = sv.CoverageCell(0.3, 0.5, 0.005)
        counts = sv.run_coverage_chunk(cell, 0, 25, B, 6, alphas=(0.05,), reps_for={0.05: 25}, setup=SMALL["TypeScript"])
        self.assertLessEqual(counts["miss:0.05"], 4)  # a 95% lower bound miscovers rarely, well under its 25 x 0.05 + 4 sigma

    def test_split_chunks_equal_one_run(self) -> None:
        cell = sv.CoverageCell(0.1, 0.2, 0.01)
        kw = {"alphas": (0.05,), "reps_for": {0.05: 10}, "setup": SMALL["TypeScript"]}
        whole = sv.run_coverage_chunk(cell, 0, 10, B, 8, **kw)  # type: ignore[arg-type]
        parts = sv.merge_counts(sv.run_coverage_chunk(cell, 0, 4, B, 8, **kw), sv.run_coverage_chunk(cell, 4, 10, B, 8, **kw))  # type: ignore[arg-type]
        self.assertEqual(whole, parts)


class PowerAndNeff(unittest.TestCase):
    def test_power_cells_count_passes_per_assessable_test(self) -> None:
        cell = sv.PowerCell(0.3, 0.0, 0.5)
        counts = sv.run_power_chunk(cell, 0, 3, B, 2, setups=SMALL)
        results = sv.power_results(cell, counts, B, 2, "SMOKE")
        self.assertEqual(len(results), 5)  # TypeScript recall is unassessable and not judged
        self.assertTrue(all(r.extra["threshold"] == 0.70 for r in results))
        low = sv.power_results(sv.PowerCell(0.1, 0.0, 0.5), counts, B, 2, "SMOKE")
        self.assertTrue(all(r.extra["threshold"] == 0.85 for r in low))

    def test_neff_sensitivity_reports_the_rule_deff_against_the_simulated_deff(self) -> None:
        out = sv.run_neff_sensitivity([sv.PowerCell(0.3, 0.0, 0.5)], 30, 3, setups=SMALL, label="SMOKE")
        self.assertEqual(len(out), 6)
        for r in out:
            self.assertGreater(r.extra["simulated_deff"], 0.0)
            self.assertGreaterEqual(r.extra["mean_rule_stress_deff"], 1.0)
        self.assertEqual(out, sv.run_neff_sensitivity([sv.PowerCell(0.3, 0.0, 0.5)], 30, 3, setups=SMALL, label="SMOKE"))
        for r in out:  # Monte Carlo comparisons use the one-sided 99% bound, never the bare fraction
            self.assertEqual(r.failed, r.lower99 < 0.95)
            self.assertLessEqual(r.lower99, r.estimate)


class Weights(unittest.TestCase):
    def test_v4_checks_all_pass(self) -> None:
        r = sv.run_sampling_weights_checks()
        self.assertTrue(r["passed"], r)
        self.assertLess(abs(r["c_bias_over_sd"]), 0.1)  # section 9.2: bias / SD of the estimator < 0.1
        self.assertEqual((r["replications"], r["inclusion_seeds"]), (400, 200))
        small = sv.run_sampling_weights_checks(replications=20, inclusion_seeds=20)
        self.assertEqual((small["replications"], small["inclusion_seeds"]), (20, 20))


class Holm(unittest.TestCase):
    def test_hand_computed_holm_cases_including_an_unassessable_test(self) -> None:
        self.assertEqual(cs.holm_adjust([0.01, 0.04, 1.0]), [0.03, 0.08, 1.0])
        self.assertEqual(cs.holm_adjust([0.04, 0.01, 0.03]), [0.06, 0.03, 0.06])
        self.assertEqual(cs.holm_step_alphas([0.001, 0.2, 1.0], 0.05), [0.05 / 3, 0.05 / 2, 0.05 / 2])
        self.assertEqual(cs.holm_step_alphas([1.0, 0.001, 0.001], 0.05), [0.05, 0.05 / 3, 0.05 / 2])

    def test_exact_fwer_of_holm_on_exact_binomial_pvalues(self) -> None:
        for n in (1767, 2000, 3000, 4500):
            self.assertLessEqual(sv.holm_exact_fwer(n), 0.05 + 1e-12, n)
        self.assertGreater(sv.holm_exact_fwer(1767), 0.0)
        self.assertEqual(sv.holm_exact_fwer(200), 0.0)  # too small for any rejection


class LabelError(unittest.TestCase):
    def test_noise_conserves_counts_and_zero_noise_is_identity(self) -> None:
        clean = random_outcomes(4)
        same = sv.apply_label_noise(clean, 0.0, 0.0, random.Random(1))
        self.assertEqual(clean, same)
        noisy = sv.apply_label_noise(clean, 0.05, 0.05, random.Random(1))
        for a, b in zip(clean, noisy, strict=True):
            self.assertEqual(a.def_correct + a.def_wrong, b.def_correct + b.def_wrong)
            self.assertEqual(a.ref_tp + a.ref_fp, b.ref_tp + b.ref_fp)
            self.assertEqual(a.ref_fn, b.ref_fn)
        self.assertNotEqual(clean, noisy)

    def test_table_claims_agreement_never_true_precision(self) -> None:
        rows = sv.run_label_error([0.0, 0.005], 4, B, 3, setup=SMALL["TypeScript"], label="SMOKE")
        self.assertEqual(len(rows), 2)
        for r in rows:
            self.assertIn("agreement", r.extra["claim"])
            self.assertFalse(sv.asserts_true_precision(r.extra["claim"]))
            self.assertIsNone(r.failed)  # disclosure, not a pass/fail check
        self.assertTrue(sv.asserts_true_precision("true precision is 99.5%"))
        self.assertFalse(sv.asserts_true_precision("this is not a statement of true precision"))
        results = sv.evaluate_frozen({"TypeScript": random_outcomes(3), "Python": random_outcomes(4)}, resamples=B)
        for r in results.values():
            self.assertFalse(sv.asserts_true_precision(r.strongest_claim), r.strongest_claim)


class Enumeration(unittest.TestCase):
    def test_placements_put_exactly_k_errors_where_described(self) -> None:
        sites = sv.build_layout(SMALL["TypeScript"], "dev_mixture")
        for placement in ("spread", "one_symbol", "one_repo"):
            for k in (0, 1, 7):
                outs = sv.place_errors(sites, k, placement)
                self.assertEqual(sum(o.def_wrong for o in outs), k, (placement, k))
        spread = sv.place_errors(sites, 7, "spread")
        self.assertEqual(max(o.def_wrong for o in spread), 1)
        self.assertEqual(len({o.repo for o in spread if o.def_wrong}), 7)  # one per repository while repositories remain
        one_repo = sv.place_errors(sites, 7, "one_repo")
        self.assertEqual(len({o.repo for o in one_repo if o.def_wrong}), 1)
        self.assertEqual(max(o.def_wrong for o in one_repo), 1)
        one_symbol = sv.place_errors(sites, 7, "one_symbol")
        self.assertEqual(sum(o.def_wrong > 0 for o in one_symbol), 1 if max(m for _, m in sites) >= 7 else 2)
        with self.assertRaises(ValueError):
            sv.place_errors(sites, 3, "nope")

    def test_verdict_is_monotone_in_k_and_clustered_never_beats_spread_at_the_planned_size(self) -> None:
        rows = sv.run_enumeration([0, 4, 150], 200, 7, label="SMOKE", layouts=("dev_mixture",), placements=("spread", "one_repo"))
        checks = sv.enumeration_checks(rows)
        self.assertTrue(checks["monotone"], checks)
        self.assertTrue(checks["clustered_never_passes_when_spread_fails"], checks)
        self.assertTrue(checks["k0_passes_dev_mixture"], checks)  # zero errors pass at the planned S on the dev-mixture layout
        self.assertTrue(checks["caveat_below_5"], checks)
        self.assertTrue(checks["spread_passes_up_to_tolerated"], checks)
        table = {(r.params["layout"], r.params["placement"], r.params["k"]): r for r in rows}
        self.assertEqual(table[("dev_mixture", "spread", 150)].count, 0)  # 150 errors in about 19,000 trials (0.8%) cannot pass


class EnumerationCriteria(unittest.TestCase):
    """`enumeration_checks` on hand-made rows: each sub-criterion can fail."""

    def rows(self, passes: dict[int, int], n_eff: float = 1000.0, alpha: float = 0.025) -> list[sv.CellResult]:
        extra = {"effective_n_stress": n_eff, "alpha_used": alpha, "caveat_fewer_than_5": True}
        return [
            sv.make_result(
                "V7", f"x|spread|k{k}", {"layout": "dev_mixture", "placement": "spread", "k": k}, p, 1, 1, 1, "SMOKE", extra=extra
            )
            for k, p in passes.items()
        ]

    def test_spread_must_pass_up_to_the_tolerated_count(self) -> None:
        tolerated = pa.max_errors_at(1000, 0.99, 0.025)
        self.assertGreaterEqual(tolerated, 2)
        good = self.rows({0: 1, tolerated: 1, tolerated + 1: 0})
        self.assertTrue(sv.enumeration_checks(good)["spread_passes_up_to_tolerated"])
        bad = self.rows({0: 1, 1: 0, tolerated: 0})  # fails at k = 1, below the tolerated count
        checks = sv.enumeration_checks(bad)
        self.assertFalse(checks["spread_passes_up_to_tolerated"])
        self.assertTrue(checks["monotone"])

    def test_non_monotone_and_clustered_beating_spread_are_caught(self) -> None:
        self.assertFalse(sv.enumeration_checks(self.rows({0: 0, 1: 1}))["monotone"])
        rows = self.rows({0: 1, 20: 0})
        extra = {"effective_n_stress": 1000.0, "alpha_used": 0.025, "caveat_fewer_than_5": True}
        for k in (0, 20):
            params = {"layout": "dev_mixture", "placement": "one_symbol", "k": k}
            rows.append(sv.make_result("V7", f"x|one_symbol|k{k}", params, 1, 1, 1, 1, "SMOKE", extra=extra))
        self.assertFalse(sv.enumeration_checks(rows)["clustered_never_passes_when_spread_fails"])


class NegativeControls(unittest.TestCase):
    def test_every_control_is_never_verified_by_the_frozen_rule(self) -> None:
        for control in sv.NEGATIVE_CONTROLS:
            counts = sv.run_negative_control_chunk(control, 0, 3, B, 5, SMALL)
            self.assertEqual(counts, {"reps": 3, "viol": 0}, control)

    def test_the_controls_can_detect_a_rule_that_passes_everything(self) -> None:
        def always_pass(outcomes, resamples, seed):  # type: ignore[no-untyped-def]
            return {f"{lang}:{m}": True for lang in outcomes for m in cs.METRICS}

        for control in sv.NEGATIVE_CONTROLS:
            counts = sv.run_negative_control_chunk(control, 0, 2, B, 5, SMALL, rule=always_pass)
            self.assertEqual(counts["viol"], 2, control)

    def test_high_fanout_and_supplement_symbols_are_refused(self) -> None:
        r = sv.high_fanout_check(20, 1, "SMOKE")
        self.assertEqual((r.count, r.failed), (0, False))

    def test_run_negative_controls_returns_the_five_checks(self) -> None:
        out = sv.run_negative_controls(2, B, 5, SMALL, "SMOKE")
        self.assertEqual([r.cell for r in out][:4], list(sv.NEGATIVE_CONTROLS))
        self.assertEqual(len(out), 5)
        self.assertTrue(all(r.failed is False for r in out))

    def test_unknown_control_is_rejected(self) -> None:
        with self.assertRaises(ValueError):
            sv.run_negative_control_chunk("zzz", 0, 1, B, 1)


class Pilot(unittest.TestCase):
    def test_timing_helper_reports_cpu_per_replicate(self) -> None:
        t = sv.time_replicate(sv.Type1Cell(0.3, 0.0, 0.5, 5), B, 1, reps=1, setups=SMALL)
        self.assertEqual(t["reps"], 1.0)
        self.assertGreater(t["cpu_seconds_per_replicate"], 0.0)


if __name__ == "__main__":
    unittest.main()
