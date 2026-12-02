import unittest

from corpus_sample import (
    MIN_STRATUM_OCCURRENCES,
    FrameEntry,
    draw,
    frame,
    frame_entries,
    project,
    seed_for,
)
from corpus_sample import (
    _main_order as main_order,
)
from corpus_sample import (
    _supplement_order as supplement_order,
)


def entry(sym: str, stratum: str = "function", k: int = 3, split: str = "dev", repo: str = "o/r") -> FrameEntry:
    return {"sym_id": sym, "repo": repo, "split": split, "stratum": stratum, "k": k}


class Seed(unittest.TestCase):
    def test_seed_is_the_committed_formula_and_depends_on_language(self) -> None:
        import hashlib

        self.assertEqual(seed_for("python"), int(hashlib.sha256(b"CIB-23|python|v1").hexdigest(), 16) % 2**32)
        self.assertEqual(seed_for("python"), 878846706)  # pinned literal: the committed seed must never drift
        self.assertNotEqual(seed_for("python"), seed_for("typescript"))


class Frame(unittest.TestCase):
    ENTRIES = [entry("a", k=1), entry("b", k=150), entry("c", k=151), entry("d", k=0), entry("e", split="heldout"), entry("f", k=400)]

    def test_partition_boundaries_split_filter_and_shares(self) -> None:
        f = frame(self.ENTRIES, "dev")
        self.assertEqual([e["sym_id"] for e in f["eligible"]], ["a", "b"])
        self.assertEqual([e["sym_id"] for e in f["high_fanout"]], ["c", "f"])
        self.assertEqual([e["sym_id"] for e in f["no_candidates"]], ["d"])
        self.assertEqual(f["excluded"]["symbols"], 3)
        self.assertAlmostEqual(f["excluded"]["symbol_share"], 3 / 5)
        self.assertAlmostEqual(f["excluded"]["high_fanout_site_share"], 551 / 702)

    def test_unknown_split_and_duplicate_ids_are_rejected(self) -> None:
        with self.assertRaises(ValueError):
            frame(self.ENTRIES, "train")
        with self.assertRaises(ValueError):
            frame([entry("a"), entry("a")], "dev")

    def test_empty_frame_has_zero_shares(self) -> None:
        self.assertEqual(frame([], "dev")["excluded"]["symbol_share"], 0.0)


class Orders(unittest.TestCase):
    ELIGIBLE = [entry(f"s{i:03d}", stratum=("function", "class", "local")[i % 3]) for i in range(60)]

    def test_orders_are_deterministic_complete_and_seed_dependent(self) -> None:
        a = main_order(self.ELIGIBLE, 1)
        self.assertEqual(a, main_order(list(reversed(self.ELIGIBLE)), 1))  # input order never matters
        self.assertEqual(sorted(e["sym_id"] for e in a), sorted(e["sym_id"] for e in self.ELIGIBLE))
        self.assertNotEqual([e["sym_id"] for e in a], [e["sym_id"] for e in main_order(self.ELIGIBLE, 2)])

    def test_supplement_order_depends_on_the_seed(self) -> None:
        a = [e["sym_id"] for e in supplement_order(self.ELIGIBLE, 1)]
        self.assertEqual(a, [e["sym_id"] for e in supplement_order(self.ELIGIBLE, 1)])
        self.assertNotEqual(a, [e["sym_id"] for e in supplement_order(self.ELIGIBLE, 2)])

    def test_unknown_split_labels_cannot_dodge_the_heldout_guard(self) -> None:
        with self.assertRaises(ValueError):
            draw([entry("x", split="HELD")], 1, "HELD")

    def test_main_and_supplement_orders_differ(self) -> None:
        self.assertNotEqual([e["sym_id"] for e in main_order(self.ELIGIBLE, 1)], [e["sym_id"] for e in supplement_order(self.ELIGIBLE, 1)])

    def test_supplement_interleaves_strata_round_robin(self) -> None:
        order = supplement_order(self.ELIGIBLE, 1)
        self.assertEqual([e["stratum"] for e in order[:6]], ["class", "function", "local", "class", "function", "local"])

    def test_heldout_draw_is_refused_without_a_named_amendment(self) -> None:
        held = [entry("h1", split="heldout")]
        with self.assertRaises(PermissionError):
            draw(held, 1, "heldout")
        with self.assertRaises(PermissionError):
            draw(held, 1, "heldout", heldout_authorised_by="")
        self.assertEqual(len(draw(held, 1, "heldout", heldout_authorised_by="A5")["main"]), 1)

    def test_a_draw_refuses_entries_of_another_split(self) -> None:
        with self.assertRaises(ValueError):
            draw([entry("x", split="heldout")], 1, "dev")


class Projection(unittest.TestCase):
    ELIGIBLE = [entry(f"s{i:02d}", stratum="function" if i < 8 else "rare", k=10 if i < 8 else 1) for i in range(10)]

    def test_main_prefix_has_equal_pi_m_over_n(self) -> None:
        order = main_order(self.ELIGIBLE, 5)
        p = project(order, self.ELIGIBLE, 4)
        self.assertEqual(set(p["pi"].values()), {0.4})
        self.assertEqual(len(p["pi"]), 4)

    def test_supplement_pi_is_per_stratum_and_small_strata_are_descriptive(self) -> None:
        order = supplement_order(self.ELIGIBLE, 5)
        p = project(order, self.ELIGIBLE, 4, kind="supplement")
        self.assertEqual(p["taken_by_stratum"], {"function": 2, "rare": 2})
        by_id = {e["sym_id"]: e["stratum"] for e in self.ELIGIBLE}
        self.assertTrue(all(v == (0.25 if by_id[s] == "function" else 1.0) for s, v in p["pi"].items()))
        self.assertEqual(p["descriptive_strata"], ["rare"])  # 2 candidate sites < MIN_STRATUM_OCCURRENCES
        self.assertEqual(MIN_STRATUM_OCCURRENCES, 20)

    def test_stop_point_must_lie_inside_the_order(self) -> None:
        order = main_order(self.ELIGIBLE, 5)
        for bad in (-1, 11):
            with self.assertRaises(ValueError):
                project(order, self.ELIGIBLE, bad)

    def test_frame_entries_join_strata_and_counts(self) -> None:
        got = frame_entries({"b": "class", "a": "function"}, {"a": 2, "b": 0}, "o/r", "dev")
        self.assertEqual([(e["sym_id"], e["stratum"], e["k"]) for e in got], [("o/r|a", "function", 2), ("o/r|b", "class", 0)])

    def test_same_extractor_id_in_two_repositories_gives_distinct_frame_ids(self) -> None:
        a = frame_entries({"x.py:1:0:f": "function"}, {"x.py:1:0:f": 2}, "a/b", "dev")
        b = frame_entries({"x.py:1:0:f": "function"}, {"x.py:1:0:f": 2}, "c/d", "dev")
        self.assertEqual(len(frame([*a, *b], "dev")["eligible"]), 2)
        self.assertEqual(len(draw([*a, *b], 1, "dev")["main"]), 2)

    def test_project_rejects_an_order_that_is_not_a_permutation_of_the_frame(self) -> None:
        order = main_order(self.ELIGIBLE, 5)
        with self.assertRaises(ValueError):
            project(order, self.ELIGIBLE[:3], 2)
        with self.assertRaises(ValueError):
            project([order[0], order[0], *order[2:]], self.ELIGIBLE, 2)

    def test_stratum_is_descriptive_below_20_frame_occurrences_and_not_at_20(self) -> None:
        for sites, descriptive in ((19, ["rare"]), (20, []), (21, [])):
            frame_ = [entry(f"f{i}", k=1) for i in range(4)] + [entry("r", stratum="rare", k=sites)]
            p = project(main_order(frame_, 1), frame_, 1)
            self.assertEqual([s for s in p["descriptive_strata"] if s == "rare"], descriptive, sites)


if __name__ == "__main__":
    unittest.main()
