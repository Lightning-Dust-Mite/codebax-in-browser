import unittest

from stats import cp_lower, cp_upper, design_effect, effective, gate_deff, kish_deff, n_needed, passes_precision_gate


class ClopperPearson(unittest.TestCase):
    def test_zero_errors_in_300_is_just_under_one_percent(self) -> None:
        self.assertAlmostEqual(cp_upper(0, 300), 0.00994, places=5)

    def test_three_errors_in_300(self) -> None:
        self.assertAlmostEqual(cp_upper(3, 300), 0.0256, places=4)

    def test_known_values_against_closed_form(self) -> None:
        # k = 0: upper bound = 1 - (1 - confidence) ** (1 / n)
        self.assertAlmostEqual(cp_upper(0, 59, 0.95), 1 - 0.05 ** (1 / 59), places=9)
        self.assertEqual(cp_upper(5, 5), 1.0)
        self.assertEqual(cp_lower(0, 10), 0.0)
        self.assertAlmostEqual(cp_lower(10, 10, 0.95), 0.05 ** (1 / 10), places=9)

    def test_bounds_bracket_the_point_estimate_and_are_monotone(self) -> None:
        for n in (20, 100, 300):
            for k in (0, 1, 3):
                self.assertLessEqual(cp_lower(k, n), k / n)
                self.assertGreaterEqual(cp_upper(k, n), k / n)
        self.assertLess(cp_upper(1, 300), cp_upper(2, 300))
        self.assertLess(cp_upper(2, 600), cp_upper(2, 300))

    def test_invalid_input(self) -> None:
        for args in ((-1, 10), (11, 10), (0, 0)):
            with self.assertRaises(ValueError):
                cp_upper(*args)


class SampleSizes(unittest.TestCase):
    def test_precision_table_from_adr_0005(self) -> None:
        self.assertEqual([n_needed(k, 0.01) for k in range(4)], [299, 473, 628, 773])

    def test_recall_and_label_error_tables(self) -> None:
        self.assertEqual([n_needed(k, 0.05) for k in range(4)], [59, 93, 124, 153])
        self.assertEqual(n_needed(0, 0.02), 149)

    def test_invalid_arguments(self) -> None:
        with self.assertRaises(ValueError):
            n_needed(0, 1.5)


class DesignEffect(unittest.TestCase):
    def test_independent_clusters_have_deff_near_one(self) -> None:
        clusters = [(1, 100)] * 30  # identical clusters: bootstrap variance ~ 0 -> clamped to 1
        self.assertEqual(design_effect(clusters), 1.0)

    def test_clustered_errors_inflate_deff(self) -> None:
        # all errors concentrated in 2 of 20 clusters of 40 trials
        clusters = [(10, 40), (10, 40)] + [(0, 40)] * 18
        self.assertGreater(design_effect(clusters, seed=1), 3.0)

    def test_deterministic_for_a_seed_and_validates_input(self) -> None:
        clusters = [(2, 40), (0, 40), (1, 40), (0, 40)]
        self.assertEqual(design_effect(clusters, seed=7), design_effect(clusters, seed=7))
        with self.assertRaises(ValueError):
            design_effect([])
        with self.assertRaises(ValueError):
            design_effect([(5, 3)])

    def test_no_events_or_single_cluster_gives_one(self) -> None:
        self.assertEqual(design_effect([(0, 10), (0, 10)]), 1.0)
        self.assertEqual(design_effect([(1, 10)]), 1.0)


class StructuralDesignEffect(unittest.TestCase):
    def test_kish_formula(self) -> None:
        self.assertEqual(kish_deff(1.0, 0.5), 1.0)
        self.assertAlmostEqual(kish_deff(11.0, 0.1), 2.0)
        with self.assertRaises(ValueError):
            kish_deff(0.5, 0.1)
        with self.assertRaises(ValueError):
            kish_deff(2.0, 1.5)

    def test_gate_deff_is_not_fooled_by_zero_errors(self) -> None:
        clusters = [(0, 10)] * 20  # no errors: the bootstrap alone says deff = 1
        self.assertEqual(design_effect(clusters), 1.0)
        self.assertAlmostEqual(gate_deff(clusters, icc=0.1), 1.9)

    def test_gate_deff_takes_the_larger_term(self) -> None:
        clusters = [(10, 40), (10, 40)] + [(0, 40)] * 18
        self.assertEqual(gate_deff(clusters, icc=0.0), design_effect(clusters))
        self.assertGreater(gate_deff(clusters, icc=0.5), design_effect(clusters))


class Gate(unittest.TestCase):
    def test_effective_sample_rounds_events_up(self) -> None:
        self.assertEqual(effective(3, 900, 3.0), (1, 300))
        self.assertEqual(effective(0, 900, 3.0), (0, 300))
        with self.assertRaises(ValueError):
            effective(1, 10, 0.5)

    def test_gate_zero_errors_needs_299_effective(self) -> None:
        self.assertFalse(passes_precision_gate(0, 298))
        self.assertTrue(passes_precision_gate(0, 299))

    def test_gate_tolerates_three_errors_only_at_773(self) -> None:
        self.assertFalse(passes_precision_gate(3, 772))
        self.assertTrue(passes_precision_gate(3, 773))

    def test_clustering_makes_the_gate_harder(self) -> None:
        self.assertTrue(passes_precision_gate(0, 900, deff=1.0))
        self.assertFalse(passes_precision_gate(0, 900, deff=4.0))
        self.assertFalse(passes_precision_gate(0, 0))


if __name__ == "__main__":
    unittest.main()
