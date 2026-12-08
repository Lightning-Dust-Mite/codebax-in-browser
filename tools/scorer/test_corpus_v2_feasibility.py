import tempfile
import unittest
from pathlib import Path
from typing import Any

from corpus_v2_feasibility import (
    GROUPS,
    feasibility,
    full_frame,
    p_at_least,
    p_none,
    repo_expectation,
    served_stratified,
    smallest_cap,
    totals,
)
from corpus_v2_feasibility_run import count_repo, utf16_col


def repo(name: str, n: int, s: int, targets: int | None = None) -> dict[str, Any]:
    """One repository whose served sites all sit in the `ident` group, `targets` distinct targets with equal multiplicity."""
    t = s if targets is None else targets
    cells = {g: {"N": 0, "S": 0} for g in GROUPS}
    cells["ident"] = {"N": n, "S": s}
    vectors = [[0, 0, 0, 0] for _ in range(0)]
    if t:
        per = s // t
        rest = s - per * t
        idx = GROUPS.index("ident")
        for m, count in ((per, t - rest), (per + 1, rest)):
            if count and m:
                row = [0] * len(GROUPS)
                row[idx] = m
                vectors.append([*row, count])
    return {"repo": name, "cells": cells, "target_vectors": vectors}


class MathTest(unittest.TestCase):
    def test_p_none(self) -> None:
        self.assertEqual(p_none(10, 0, 5), 1.0)
        self.assertEqual(p_none(10, 6, 5), 0.0)
        self.assertAlmostEqual(p_none(4, 1, 2), 0.5)
        self.assertEqual(p_none(7, 3, 0), 1.0)

    def test_poisson_binomial(self) -> None:
        self.assertAlmostEqual(p_at_least([0.5, 0.5], 1), 0.75)
        self.assertAlmostEqual(p_at_least([1.0, 1.0, 1.0], 3), 1.0)
        self.assertAlmostEqual(p_at_least([0.0, 1.0], 2), 0.0)

    def test_expectation_with_cap_and_without(self) -> None:
        r = repo("a/a", 1000, 100)
        capped = repo_expectation(r["cells"], r["target_vectors"], 60)
        self.assertAlmostEqual(capped["expected_served_sites"], 6.0)
        every = repo_expectation(r["cells"], r["target_vectors"], None)
        self.assertAlmostEqual(every["expected_served_sites"], 100.0)
        self.assertAlmostEqual(every["expected_distinct_targets"], 100.0)
        self.assertLess(capped["expected_distinct_targets"], 6.0 + 1e-9)

    def test_repository_without_served_sites_is_never_drawn_served(self) -> None:
        r = repo("z/zero", 500, 0)
        self.assertEqual(repo_expectation(r["cells"], r["target_vectors"], None)["p_at_least_one_served"], 0.0)

    def test_served_stratified(self) -> None:
        r = repo("a/a", 1000, 100)
        self.assertEqual((served_stratified(r["cells"], 30), served_stratified(r["cells"], None)), (30, 100))


class FeasibilityTest(unittest.TestCase):
    def heldout(self, served: list[int], n: int = 5000) -> list[dict[str, Any]]:
        return [repo(f"h/r{i}", n, s) for i, s in enumerate(served)]

    def test_zero_served_repository_is_a_structural_shortfall_no_cap_fixes(self) -> None:
        held = self.heldout([900, 900, 900, 900, 900, 900, 900, 0])
        out = feasibility(held, [])
        self.assertFalse(out["structurally_feasible_for_any_draw_rule"])
        self.assertEqual(out["ceiling_if_every_site_labelled"]["repos_with_zero_served_sites"], ["h/r7"])
        spec = out["minimal_larger_draw_rule_specification"]["margin_1.0"]
        self.assertIsNone(spec["uniform_cap_meeting_all_floors"])
        self.assertEqual(spec["blocking_floors_no_draw_can_meet"], ["repos_with_served_site"])
        self.assertIsNotNone(spec["smallest_uniform_cap_per_floor"]["served_sites"])

    def test_current_cap_fails_floor_but_a_larger_cap_meets_it(self) -> None:
        held = self.heldout([900] * 8)  # 8 repos x 900 served of 5000 sites
        out = feasibility(held, [])
        self.assertTrue(out["structurally_feasible_for_any_draw_rule"])
        self.assertFalse(out["current_draw"]["versus_floors"]["served_sites"]["met"])  # 8 * 60 * 0.18 = 86 < 300
        cap = out["minimal_larger_draw_rule_specification"]["margin_1.0"]["uniform_cap_meeting_all_floors"]
        self.assertIsNotNone(cap)
        assert cap is not None
        self.assertGreater(cap, 60)
        self.assertGreaterEqual(totals(held, cap)["expected_served_sites"], 300)
        self.assertLess(totals(held, cap - 1)["expected_served_sites"], 300 + 1e-9)  # minimal over the served-site floor or another floor
        self.assertEqual(
            out["floors_unchanged"], {"served_labelled_sites": 300, "distinct_served_targets": 100, "heldout_repos_with_served_sites": 8}
        )

    def test_served_stratified_draw_reaches_every_repository_that_has_a_served_site(self) -> None:
        held = self.heldout([900, 900, 900, 900, 900, 900, 900, 0])
        spec = feasibility(held, [])["minimal_larger_draw_rule_specification"]["margin_1.0"]
        draw = spec["served_stratified_draw_meeting_site_and_target_floors"]
        self.assertIsNotNone(draw)
        self.assertGreaterEqual(draw["expected_served_sites"], 300)
        self.assertGreaterEqual(draw["expected_distinct_targets"], 100)
        self.assertEqual(draw["k_per_cell"], 43)  # ceil(300 / 7) served sites per repository (one cell each)

    def test_smallest_cap_none_when_floor_unreachable(self) -> None:
        self.assertIsNone(smallest_cap(self.heldout([10] * 8), 1.0, "served_sites"))  # only 80 served sites exist

    def test_full_frame_counts(self) -> None:
        ff = full_frame(self.heldout([3, 0, 4]))
        self.assertEqual((ff["served_sites"], ff["repos_with_served_site"]), (7, 2))
        self.assertEqual(ff["repos_with_zero_served_sites"], ["h/r1"])

    def test_feasible_at_current_cap_when_dense(self) -> None:
        held = [repo(f"h/r{i}", 100, 100) for i in range(8)]  # every site served, 100 distinct targets each
        out = feasibility(held, [])
        self.assertTrue(all(v["met"] for v in out["current_draw"]["versus_floors"].values()))


class CountingTest(unittest.TestCase):
    def test_utf16_col_counts_astral_as_two_units(self) -> None:
        self.assertEqual(utf16_col("a😀b", 2), 3)
        self.assertEqual(utf16_col("abc", 2), 2)

    def test_count_repo_joins_sites_and_served_cells_across_utf16(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "a.ts").write_text("const s = '😀'; foo(); bar();\n", encoding="utf-8")
            # `foo` at code point 15 (UTF-16 16: the emoji is two units), `bar` at 22.
            line = (root / "a.ts").read_text(encoding="utf-8").split("\n")[0]
            self.assertEqual((line.index("foo"), line.index("bar")), (15, 22))
            sites = [
                {"file": "a.ts", "line": 1, "col_cp": 15, "kind": "ident", "token": "foo"},
                {"file": "a.ts", "line": 1, "col_cp": 22, "kind": "ident", "token": "bar"},
                {"file": "a.ts", "line": 1, "col_cp": 6, "kind": "attr", "token": "s"},
            ]
            served = [["a.ts", 1, 16, "b.ts", 3, 0], ["a.ts", 1, 99, "b.ts", 9, 9]]
            out = count_repo(root, ["a.ts"], sites, served)
            self.assertEqual(out["cells"]["ident"], {"N": 2, "S": 1})
            self.assertEqual(out["cells"]["member"], {"N": 1, "S": 0})
            self.assertEqual((out["served_cells_matched_to_a_frame_site"], out["served_cells_without_a_frame_site"]), (1, 1))
            self.assertEqual(sum(v[-1] for v in out["target_vectors"]), 1)


if __name__ == "__main__":
    unittest.main()
