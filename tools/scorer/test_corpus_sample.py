import unittest

from corpus_sample import (
    MIN_STRATUM_OCCURRENCES,
    DrawPlan,
    FrameEntry,
    _key,
    draw,
    frame,
    frame_entries,
    plan_draw,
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


PLAN: DrawPlan = {
    "main_symbols": 10,
    "high_fanout_symbols": 3,
    "high_fanout_site_ceiling": 400,
    "supplement_per_stratum": 2,
    "double_label_share": 0.2,
}


def plan_frame(split: str = "dev") -> dict:
    entries = [entry(f"r|s{i}", stratum="local" if i % 2 else "member", k=2 + i % 5, split=split) for i in range(60)]
    entries += [entry(f"r|h{i}", stratum="member", k=151 + 100 * i, split=split) for i in range(6)]  # 151, 251, ... 651
    entries += [entry("r|rare", stratum="nonbmp", k=3, split=split), entry("r|none", stratum="local", k=0, split=split)]
    return frame(entries, split)


class Plan(unittest.TestCase):
    def test_plan_follows_the_budgets_and_is_deterministic(self) -> None:
        part = plan_frame()
        a = plan_draw(part, 7, PLAN, "dev")
        b = plan_draw(part, 7, PLAN, "dev")
        self.assertEqual(a, b)
        self.assertEqual(len(a["main"]), 10)
        self.assertEqual(a["main_pi"], 10 / len(part["eligible"]))
        self.assertEqual(len(a["double_label"]), 2)  # 20% of 10
        self.assertTrue({e["sym_id"] for e in a["double_label"]} <= {e["sym_id"] for e in a["main"]})
        self.assertNotEqual(a["main"], plan_draw(part, 8, PLAN, "dev")["main"])

    def test_main_prefix_is_the_prefix_of_the_main_order(self) -> None:
        part = plan_frame()
        self.assertEqual(plan_draw(part, 7, PLAN, "dev")["main"], main_order(part["eligible"], 7)[:10])

    def test_high_fanout_takes_whole_symbols_and_skips_those_over_the_ceiling(self) -> None:
        part = plan_frame()
        out = plan_draw(part, 7, PLAN, "dev")
        self.assertLessEqual(out["high_fanout_sites"], 400)
        self.assertEqual(out["high_fanout_sites"], sum(e["k"] for e in out["high_fanout"]))
        self.assertTrue(all(e["k"] <= 400 for e in out["high_fanout"]))
        self.assertTrue(
            all(e["k"] > 400 or out["high_fanout_sites"] + e["k"] > 400 for e in out["high_fanout_skipped"])
            or not out["high_fanout_skipped"]
        )
        names = {e["sym_id"] for e in out["high_fanout"]} | {e["sym_id"] for e in out["high_fanout_skipped"]}
        self.assertFalse({e["sym_id"] for e in out["high_fanout"]} & {e["sym_id"] for e in out["high_fanout_skipped"]})
        self.assertTrue(names <= {e["sym_id"] for e in part["high_fanout"]})
        small = plan_draw(part, 7, {**PLAN, "high_fanout_symbols": 1, "high_fanout_site_ceiling": 100}, "dev")
        self.assertEqual(small["high_fanout"], [])  # every high-fan-out symbol is above the ceiling: skipped, listed, never truncated
        self.assertEqual(len(small["high_fanout_skipped"]), 6)

    def test_supplement_caps_each_stratum_and_marks_small_strata_descriptive(self) -> None:
        part = plan_frame()
        out = plan_draw(part, 7, PLAN, "dev")
        per: dict[str, int] = {}
        for e in out["supplement"]:
            per[e["stratum"]] = per.get(e["stratum"], 0) + 1
        self.assertTrue(all(n <= 2 for n in per.values()))
        self.assertNotIn("nonbmp", per)  # 3 frame occurrences < MIN_STRATUM_OCCURRENCES: descriptive, not drawn
        self.assertIn("nonbmp", out["descriptive_strata"])
        in_main = {e["sym_id"] for e in out["main"]}
        self.assertEqual(out["supplement_also_in_main"], sorted(e["sym_id"] for e in out["supplement"] if e["sym_id"] in in_main))

    def test_heldout_plan_needs_a_named_amendment(self) -> None:
        part = plan_frame("heldout")
        with self.assertRaises(PermissionError):
            plan_draw(part, 7, PLAN, "heldout")
        self.assertEqual(len(plan_draw(part, 7, PLAN, "heldout", "A6")["main"]), 10)

    def test_a_small_frame_gives_a_smaller_main_sample_not_an_error(self) -> None:
        part = frame([entry("r|a", k=2), entry("r|b", k=3)], "dev")
        self.assertEqual(len(plan_draw(part, 7, PLAN, "dev")["main"]), 2)


class PlanProvenance(unittest.TestCase):
    def test_supplement_overlap_with_main_is_reported_by_symbol(self) -> None:
        part = plan_frame()
        out = plan_draw(part, 7, {**PLAN, "main_symbols": 1000, "supplement_per_stratum": 5}, "dev")
        self.assertGreater(len(out["supplement"]), 0)
        self.assertEqual(out["supplement_also_in_main"], sorted(e["sym_id"] for e in out["supplement"]))  # all of the frame is in main

    def test_double_label_subset_is_a_seeded_hash_choice_not_a_prefix_and_changes_with_the_seed(self) -> None:
        part = plan_frame()
        plan: DrawPlan = {**PLAN, "main_symbols": 40, "double_label_share": 0.25}
        a = plan_draw(part, 7, plan, "dev")
        ids = [e["sym_id"] for e in a["double_label"]]
        self.assertEqual(len(ids), 10)
        self.assertNotEqual(ids, [e["sym_id"] for e in a["main"]][:10])  # not the head of the main order
        self.assertNotEqual(set(ids), {e["sym_id"] for e in a["main"]}.intersection(e["sym_id"] for e in a["main"][:10]))
        others = [{e["sym_id"] for e in plan_draw(part, seed, plan, "dev")["double_label"]} for seed in (8, 9, 10)]
        self.assertTrue(any(o != set(ids) for o in others))

    def test_double_label_share_is_a_floor_even_at_awkward_sizes(self) -> None:
        part = frame([entry(f"r|s{i}", k=2) for i in range(7)], "dev")
        self.assertEqual(
            len(plan_draw(part, 7, {**PLAN, "main_symbols": 7, "double_label_share": 0.2}, "dev")["double_label"]), 2
        )  # ceil(1.4)
        big = frame([entry(f"r|s{i}", k=2) for i in range(300)], "dev")
        self.assertEqual(len(plan_draw(big, 7, {**PLAN, "main_symbols": 300, "double_label_share": 0.2}, "dev")["double_label"]), 60)

    def test_high_fanout_ceiling_boundary_symbol_cap_and_seeded_order(self) -> None:
        sizes = [151, 152, 153, 154]
        part = frame([entry(f"r|h{i}", k=k, stratum="member") for i, k in enumerate(sizes)], "dev")
        exact = plan_draw(part, 7, {**PLAN, "high_fanout_symbols": 4, "high_fanout_site_ceiling": sum(sizes)}, "dev")
        self.assertEqual(len(exact["high_fanout"]), 4)  # sites + k == ceiling is taken
        self.assertEqual(exact["high_fanout_skipped"], [])
        tight = plan_draw(part, 7, {**PLAN, "high_fanout_symbols": 4, "high_fanout_site_ceiling": sum(sizes) - 1}, "dev")
        self.assertEqual(len(tight["high_fanout"]) + len(tight["high_fanout_skipped"]), 4)
        self.assertGreaterEqual(len(tight["high_fanout_skipped"]), 1)
        capped = plan_draw(part, 7, {**PLAN, "high_fanout_symbols": 2, "high_fanout_site_ceiling": 10_000}, "dev")
        self.assertEqual(len(capped["high_fanout"]), 2)
        many = frame([entry(f"r|h{i}", k=151 + i % 3, stratum="member") for i in range(60)], "dev")
        one = [
            e["sym_id"]
            for e in plan_draw(many, 7, {**PLAN, "high_fanout_symbols": 30, "high_fanout_site_ceiling": 10_000}, "dev")["high_fanout"]
        ]
        two = [
            e["sym_id"]
            for e in plan_draw(many, 8, {**PLAN, "high_fanout_symbols": 30, "high_fanout_site_ceiling": 10_000}, "dev")["high_fanout"]
        ]
        self.assertEqual(len(one), 30)
        self.assertNotEqual(one, two)
        self.assertNotEqual(one, sorted(e["sym_id"] for e in many["high_fanout"])[:30])
        expected = [e["sym_id"] for e in sorted(many["high_fanout"], key=lambda e: _key(7, "high_fanout", e["sym_id"]))[:30]]
        self.assertEqual(one, expected)  # ordered by the "high_fanout" key, not the main key


if __name__ == "__main__":
    unittest.main()
