"""Tests for power_analysis (Gate B v3 sampling protocol). Synthetic counts only; no heldout file is opened."""

import json
import math
import unittest
from pathlib import Path
from typing import Any

import corpus_stats as cs
import power_analysis as pa
import stats

DRAFT = Path(__file__).resolve().parents[2] / "corpus" / "v3" / "PROTOCOL-V3-DRAFT.json"


def _same(a: Any, b: Any, path: str = "") -> None:
    """Structural equality with a float tolerance, raising AssertionError with the path of the first difference."""
    if isinstance(a, dict):
        assert isinstance(b, dict) and a.keys() == b.keys(), f"{path}: keys differ"
        for k in a:
            _same(a[k], b[k], f"{path}/{k}")
    elif isinstance(a, list | tuple):
        assert isinstance(b, list | tuple) and len(a) == len(b), f"{path}: length differs"
        for i, (x, y) in enumerate(zip(a, b, strict=True)):
            _same(x, y, f"{path}[{i}]")
    elif isinstance(a, float) or isinstance(b, float):
        assert math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-12), f"{path}: {a} != {b}"
    else:
        assert a == b, f"{path}: {a!r} != {b!r}"


class RequiredEffectiveN(unittest.TestCase):
    def test_reproduces_the_adr_0005_table(self) -> None:
        self.assertEqual([pa.min_effective_n(k, 0.99, 0.05) for k in range(4)], [299, 473, 628, 773])

    def test_equals_the_existing_n_needed(self) -> None:
        for alpha in (0.05, 0.025, 0.05 / 6):
            for k in range(0, 5):
                self.assertEqual(pa.min_effective_n(k, 0.99, alpha), stats.n_needed(k, 0.01, 1 - alpha), (alpha, k))
                self.assertEqual(pa.min_effective_n(k, 0.95, alpha), stats.n_needed(k, 0.05, 1 - alpha), (alpha, k))

    def test_is_the_exact_boundary_of_the_cp_pvalue_rule(self) -> None:
        for alpha in (0.05, 0.025, 0.05 / 6):
            for k in range(0, 5):
                n = pa.min_effective_n(k, 0.99, alpha)
                self.assertLessEqual(cs.cp_pvalue(n - k, n, 0.99), alpha)
                self.assertGreater(cs.cp_pvalue(n - 1 - k, n - 1, 0.99), alpha)

    def test_error_cdf_matches_the_cp_pvalue(self) -> None:
        for n, k in [(300, 0), (500, 2), (1767, 8)]:
            self.assertAlmostEqual(pa.error_cdf(k, n, 0.99), cs.cp_pvalue(n - k, n, 0.99), places=9)

    def test_reported_bonferroni_row(self) -> None:
        self.assertEqual([pa.min_effective_n(k, 0.99, pa.ALPHA_BONFERRONI) for k in range(4)], [477, 682, 861, 1026])
        self.assertEqual([pa.min_effective_n(k, 0.95, pa.ALPHA_BONFERRONI) for k in range(4)], [94, 135, 170, 203])

    def test_max_errors_inverts_min_effective_n(self) -> None:
        for alpha in (0.05, pa.ALPHA_BONFERRONI):
            self.assertEqual(pa.max_errors_at(476, 0.99, pa.ALPHA_BONFERRONI), -1)
            for k in range(0, 6):
                n = pa.min_effective_n(k, 0.99, alpha)
                self.assertGreaterEqual(pa.max_errors_at(n, 0.99, alpha), k)
                self.assertLess(pa.max_errors_at(n - 1, 0.99, alpha), k)

    def test_800_is_not_a_sufficient_target_under_the_family(self) -> None:
        self.assertEqual(pa.max_errors_at(800, 0.99, pa.ALPHA_BONFERRONI), 1)
        self.assertEqual(pa.max_errors_at(800, 0.99, pa.ALPHA_SINGLE), 3)
        self.assertLess(pa.power_at(800, 0.99, pa.ALPHA_BONFERRONI, 0.01 / 3), 0.3)

    def test_rejects_bad_arguments(self) -> None:
        for bad in [(0, 0.99, 0.6), (0, 1.0, 0.05)]:
            with self.assertRaises(ValueError):
                pa.min_effective_n(*bad)
        with self.assertRaises(ValueError):
            pa.error_cdf(-1, 10, 0.99)


class Power(unittest.TestCase):
    def test_power_is_a_sawtooth_not_monotone(self) -> None:
        n = pa.min_effective_n(3, 0.99, pa.ALPHA_BONFERRONI)
        before = pa.power_at(n - 1, 0.99, pa.ALPHA_BONFERRONI, 0.0033)
        after = pa.power_at(n, 0.99, pa.ALPHA_BONFERRONI, 0.0033)
        self.assertGreater(after, before)  # one more tolerated error jumps the power up
        self.assertLess(pa.power_at(n + 100, 0.99, pa.ALPHA_BONFERRONI, 0.0033), after)  # and it decays until the next jump

    def test_robust_n_holds_for_every_larger_n_and_first_is_minimal(self) -> None:
        for target, alt in [(0.95, 0.05 / 3), (0.99, 0.01 / 3)]:
            first, robust = pa.n_for_power(target, pa.ALPHA_BONFERRONI, alt, 0.8)
            self.assertLessEqual(first, robust)
            self.assertGreaterEqual(pa.power_at(first, target, pa.ALPHA_BONFERRONI, alt), 0.8)
            self.assertTrue(all(pa.power_at(n, target, pa.ALPHA_BONFERRONI, alt) < 0.8 for n in range(max(first - 60, 1), first)))
            for n in range(robust, robust + 400, 7):
                self.assertGreaterEqual(pa.power_at(n, target, pa.ALPHA_BONFERRONI, alt), 0.8, n)

    def test_registered_effective_n_target(self) -> None:
        first, robust = pa.n_for_power(0.99, pa.ALPHA_BONFERRONI, 0.01 / 3, pa.DESIGN_POWER)
        self.assertEqual((first, robust), (1626, 1767))
        self.assertEqual(pa.protocol_numbers()["n_eff_target"], 1767)

    def test_less_demanding_alternatives_need_less(self) -> None:
        rows = pa.power_table(0.99, pa.ALPHA_BONFERRONI)
        robust = [r["n_eff_robust"] for r in rows]
        self.assertEqual(robust, sorted(robust))

    def test_an_alternative_above_the_permitted_rate_is_rejected(self) -> None:
        with self.assertRaises(ValueError):
            pa.power_at(1000, 0.99, 0.05, 0.02)

    def test_joint_power_bounds(self) -> None:
        self.assertEqual(pa.joint_power_bounds(0.8, 1), (0.8, 0.8))
        low, high = pa.joint_power_bounds(0.95, 5)
        self.assertAlmostEqual(low, 0.75)
        self.assertEqual(high, 0.95)
        with self.assertRaises(ValueError):
            pa.joint_power_bounds(1.2, 3)


class Clustering(unittest.TestCase):
    def test_kish_matches_corpus_stats(self) -> None:
        self.assertEqual(pa.kish(10.0, 0.3), cs.kish_deff(10.0, 0.3))
        self.assertEqual(pa.kish(0.4, 0.3), 1.0)  # floored at one query per cluster

    def test_raw_n_matches_the_review_table(self) -> None:
        self.assertEqual(pa.raw_n(368, 2.0, 0.3), 479)
        self.assertEqual(pa.raw_n(477, 20.0, 0.3), 3196)
        self.assertEqual(pa.raw_n(477, 1.0, 0.3), 477)

    def test_two_level_deff_reduces_to_kish_without_a_repository_term(self) -> None:
        self.assertAlmostEqual(pa.two_level_deff(12.0, 0.3, 1.0, 0.0), pa.kish(12.0, 0.3))
        self.assertGreater(pa.two_level_deff(12.0, 0.3, 500.0, 0.005), pa.kish(12.0, 0.3))
        with self.assertRaises(ValueError):
            pa.two_level_deff(0.5, 0.3, 1.0, 0.0)

    def test_repository_cap(self) -> None:
        self.assertEqual(pa.effective_cap_from_repositories(20, 0.01), 2000.0)
        with self.assertRaises(ValueError):
            pa.effective_cap_from_repositories(20, 0.0)

    def test_symbols_needed_grows_with_rho_and_shrinks_with_coverage(self) -> None:
        a = pa.symbols_needed(1000, 20.0, 5.0, 0.1, 0.9)
        b = pa.symbols_needed(1000, 20.0, 5.0, 0.3, 0.9)
        c = pa.symbols_needed(1000, 20.0, 5.0, 0.3, 1.0)
        self.assertLess(a, b)
        self.assertLess(c, b)
        with self.assertRaises(ValueError):
            pa.symbols_needed(1000, 20.0, 0.0, 0.3, 0.9)


class ClusterSizeModel(unittest.TestCase):
    def test_candidate_pmf_is_a_distribution_on_the_frame(self) -> None:
        pmf = pa.candidate_pmf(4, 49)
        self.assertEqual(len(pmf), pa.MAX_CANDIDATES)
        self.assertAlmostEqual(sum(pmf), 1.0, places=12)
        self.assertTrue(all(p >= 0 for p in pmf))
        self.assertGreater(pa.candidate_pmf(4, 49, tail=1.25)[-1], pmf[-1])  # a heavier tail puts more mass at the cap

    def test_moments_are_ordered_and_scale_with_the_target_share(self) -> None:
        for profile in pa.FRAME_PROFILES.values():
            lo = pa.cluster_moments(profile, 0.2)
            hi = pa.cluster_moments(profile, 0.9)
            self.assertAlmostEqual(lo.mean_candidates, hi.mean_candidates)
            self.assertLess(lo.mean_m, hi.mean_m)
            self.assertLess(lo.m_star, hi.m_star)
            self.assertGreaterEqual(hi.m_star, hi.mean_m)  # size-weighted mean >= plain mean

    def test_moments_are_deterministic(self) -> None:
        profile = pa.FRAME_PROFILES["TypeScript"]
        self.assertEqual(pa.cluster_moments(profile, 0.5, 1.0), pa.cluster_moments(profile, 0.5, 1.0))

    def test_profiles_are_dev_only_and_sum_to_the_dev_frame(self) -> None:
        self.assertEqual(sum(n for n, _, _ in pa.FRAME_PROFILES["TypeScript"].strata.values()), 218275)
        self.assertEqual(sum(n for n, _, _ in pa.FRAME_PROFILES["Python"].strata.values()), 253577)
        for profile in pa.FRAME_PROFILES.values():
            self.assertIn("dev", profile.source)

    def test_profile_source_files_agree_with_the_committed_dev_aggregates(self) -> None:
        root = Path(__file__).resolve().parents[2] / "corpus"
        for language, profile in pa.FRAME_PROFILES.items():
            frame = json.loads((root / f"frame-stats-{language}-dev.json").read_text())
            cand = json.loads((root / f"candidate-stats-{language}-dev.json").read_text())
            self.assertEqual(frame["split"], "dev")
            for stratum, (count, p50, p90) in profile.strata.items():
                self.assertEqual(frame["strata"][stratum], count, (language, stratum))
                self.assertEqual((cand["strata"][stratum]["p50"], cand["strata"][stratum]["p90"]), (p50, p90), (language, stratum))


class Sizing(unittest.TestCase):
    def test_planned_symbols_cover_the_whole_sweep_and_round_up(self) -> None:
        for language in ("TypeScript", "Python"):
            s = pa.planned_symbols(language, 1767)
            worst = max(r["symbols"] for r in pa.sizing_grid(language, 1767, (pa.ICC_STRESS,)))
            self.assertEqual(s % 250, 0)
            self.assertGreaterEqual(s, worst)
            self.assertLess(s - worst, 250)
        self.assertEqual((pa.planned_symbols("TypeScript", 1767), pa.planned_symbols("Python", 1767)), (4500, 4000))

    def test_the_v1_300_symbol_draw_is_far_below_every_requirement(self) -> None:
        for language in ("TypeScript", "Python"):
            self.assertGreater(pa.planned_symbols(language, pa.min_effective_n(0, 0.99, pa.ALPHA_BONFERRONI)), 4 * 300)

    def test_sampling_rate_and_nesting(self) -> None:
        self.assertAlmostEqual(pa.sampling_rate(4500, 170_000), 4500 / 170_000)
        with self.assertRaises(ValueError):
            pa.sampling_rate(5000, 4000)
        self.assertTrue(pa.v1_prefix_nesting(300, 170_214, pa.sampling_rate(4500, 170_000)))
        self.assertFalse(pa.v1_prefix_nesting(300, 170_214, 0.001))

    def test_partial_budget_rung_is_the_smallest_sufficient_rung(self) -> None:
        self.assertEqual(pa.PARTIAL_BUDGET_LADDER, (2750, 5500, 11000))
        self.assertEqual(pa.partial_budget_rung(1.0, 1182), 2750)
        self.assertEqual(pa.partial_budget_rung(5.4, 1182), 2750)  # 1,182 x 2.32 = 2,742
        self.assertEqual(pa.partial_budget_rung(6.0, 1182), 5500)
        self.assertEqual(pa.partial_budget_rung(10.0, 1182), 5500)
        self.assertIsNone(pa.partial_budget_rung(40.0, 1182))  # beyond the top rung: infeasible for power, floors never lowered

    def test_partial_sizing_and_census_rule(self) -> None:
        rows = pa.partial_served_sizing(299, 1182, (1.0, 3.0))
        self.assertEqual([r["sites_zero_error"] for r in rows], [299, 479])
        self.assertEqual(pa.partial_census_or_sample(2000, 2750), {"mode": "census", "pi": 1.0, "labelled": 2000})
        sample = pa.partial_census_or_sample(11000, 2750)
        self.assertEqual(sample["mode"], "equal_probability_sample")
        self.assertAlmostEqual(sample["pi"], 0.25)
        with self.assertRaises(ValueError):
            pa.partial_census_or_sample(-1, 10)


class DraftAgreesWithTheScript(unittest.TestCase):
    def test_draft_json_is_a_draft_and_matches_the_generated_numbers(self) -> None:
        draft = json.loads(DRAFT.read_text())
        self.assertEqual(draft["status"], "DRAFT_PENDING_VALIDATION")
        self.assertIs(draft["frozen"], False)
        self.assertIs(draft["labelling_allowed"], False)
        self.assertEqual(draft["gate_b_status"], "NOT_VERIFIED")
        self.assertEqual(draft["decision_rule"]["family"]["size"], 6)
        self.assertIsNone(draft["decision_rule"]["effective_n"]["enforced_floor"])
        generated = json.loads(json.dumps(pa.protocol_numbers()))
        _same(generated, draft["numbers"])
        self.assertEqual(
            draft["sampling"]["S_symbols"]["TypeScript"], generated["per_language"]["TypeScript"]["planned_symbols_stress_rho_0.3"]
        )
        self.assertEqual(draft["sampling"]["S_symbols"]["Python"], generated["per_language"]["Python"]["planned_symbols_stress_rho_0.3"])
        self.assertEqual(draft["decision_rule"]["effective_n"]["design_target"], generated["n_eff_target"])

    def test_disclosure_never_claims_a_human_statistician(self) -> None:
        text = DRAFT.read_text().lower()
        self.assertIn("not reviewed or approved by a human statistician", text)
        doc = (DRAFT.parents[2] / "docs" / "engineering" / "GATE-B-SAMPLING-PROTOCOL-V3.md").read_text().lower()
        self.assertIn("no human statistician has reviewed", doc)
        self.assertIn("human-unverified", doc)

    def test_doc_pins_the_key_numbers_and_withdraws_the_invalid_screen(self) -> None:
        doc = (DRAFT.parents[2] / "docs" / "engineering" / "GATE-B-SAMPLING-PROTOCOL-V3.md").read_text()
        for needle in (
            "1,767",
            "4,500",
            "4,000",
            "477",
            "13.2",
            "28.7",
            "158.4",
            "structurally_feasible_for_any_draw_rule",
            "CLAIM_RESTRICTED",
        ):
            self.assertIn(needle, doc, needle)
        self.assertNotIn("rigorous upper bound by Holm", doc.replace("withdrawn", "").split("There is no screening stage")[0])
        self.assertIn("There is no screening stage", doc)

    def test_rung_coverage_closed_form(self) -> None:
        for rung, limit in ((2750, 5.4219), (5500, 13.1771), (11000, 28.6875)):
            self.assertAlmostEqual(1 + (rung / 1182 - 1) / 0.3, limit, places=3)
            self.assertEqual(pa.partial_budget_rung(limit - 0.001, 1182), rung)

    def test_joint_power_lower_bound_is_exactly_zero(self) -> None:
        self.assertEqual(pa.joint_power_bounds(0.8, 5)[0], 0.0)

    def test_numbers_are_deterministic(self) -> None:
        self.assertEqual(json.dumps(pa.protocol_numbers(), sort_keys=True), json.dumps(pa.protocol_numbers(), sort_keys=True))


class ValidationCriticalValues(unittest.TestCase):
    """The V1 and V2 critical counts and the criterion's power figures are pinned BEFORE any validation result exists."""

    def test_pinned_values(self) -> None:
        v = pa.validation_critical_values()
        self.assertEqual(v["V1"]["critical"], 134)
        self.assertEqual(v["V1"]["replications"], 2000)
        self.assertEqual(v["V1"]["cells"], 16)
        self.assertEqual(
            {k: x["critical"] for k, x in v["V2"]["by_alpha"].items()}, {"alpha_0.05": 249, "alpha_0.025": 136, "alpha_0.00833333": 116}
        )
        power = v["V1"]["fail_probability_at_true_fwer"]
        self.assertAlmostEqual(power["0.07"], 0.71, places=2)
        self.assertAlmostEqual(power["0.065"], 0.37, places=2)
        self.assertAlmostEqual(power["0.055"], 0.01, places=2)
        self.assertEqual(v["combined_false_fail_bound_V1_plus_V2"], 0.02)

    def test_reaches_convention_is_the_exact_boundary(self) -> None:
        for r, nominal, level in ((2000, 0.05, 0.01 / 16), (4000, 0.05, 0.01 / 24), (4000, 0.025, 0.01 / 24), (10000, 0.05 / 6, 0.01 / 24)):
            c = pa.critical_count(r, nominal, level)
            self.assertLessEqual(cs.binom_upper_tail(c, r, nominal), level)  # reaching c is significant
            self.assertGreater(cs.binom_upper_tail(c - 1, r, nominal), level)  # one fewer is not

    def test_a_calibrated_rule_false_fails_with_probability_at_most_the_level(self) -> None:
        c = pa.critical_count(2000, 0.05, 0.01 / 16)
        self.assertLessEqual(pa.reach_probability(2000, c, 0.05), 0.01 / 16)
        self.assertLessEqual(16 * pa.reach_probability(2000, c, 0.05), 0.01)

    def test_rejects_bad_arguments(self) -> None:
        for bad in ((0, 0.05, 0.01), (10, 0.0, 0.01), (10, 0.05, 1.0)):
            with self.assertRaises(ValueError):
                pa.critical_count(*bad)

    def test_draft_json_carries_exactly_the_generated_values(self) -> None:
        draft = json.loads(DRAFT.read_text())
        _same(json.loads(json.dumps(pa.validation_critical_values())), draft["validation"]["critical_values"])

    def test_doc_states_the_reaches_convention_and_the_budget(self) -> None:
        doc = (DRAFT.parents[2] / "docs" / "engineering" / "GATE-B-SAMPLING-PROTOCOL-V3.md").read_text()
        for needle in ("**249**", "**136**", "**116**", "134", "REACHES", "at most 0.02", "POWER_SHORTFALL_AT_SMAX"):
            self.assertIn(needle, doc, needle)
        self.assertNotIn("exceeds the exact critical value", doc)
        self.assertNotIn('stage: "screen"', doc)


if __name__ == "__main__":
    unittest.main()
