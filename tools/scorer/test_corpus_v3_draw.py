"""Tests for corpus_v3_draw (Gate B v3 equal-probability key-threshold draw). Synthetic frames only: no real frame, draw or label is
opened."""

import math
import unittest
from unittest import mock

import corpus_sample as csamp
import corpus_v3_draw as dr
from corpus_sample import FrameEntry


def frame(n_repos: int = 6, per_repo: int = 400, k: int = 3, split: str = "heldout") -> list[FrameEntry]:
    return [
        FrameEntry(sym_id=f"r{r}:sym{i}", repo=f"r{r}", split=split, stratum="function", k=k)
        for r in range(n_repos)
        for i in range(per_repo)
    ]


class Selection(unittest.TestCase):
    def test_selection_is_deterministic_and_in_ascending_key_order(self) -> None:
        entries = frame()
        domain = {f"r{r}" for r in range(6)}
        a = dr.select(entries, 11, 0.05, domain)
        self.assertEqual(a, dr.select(list(reversed(entries)), 11, 0.05, domain))
        keys = [dr.key_int(11, e["sym_id"]) for e in a]
        self.assertEqual(keys, sorted(keys))
        self.assertTrue(all(k <= dr.threshold_int(0.05) for k in keys))

    def test_every_symbol_has_the_same_inclusion_probability_pi(self) -> None:
        entries = frame(n_repos=4, per_repo=250)
        domain = {f"r{r}" for r in range(4)}
        pi, seeds = 0.1, range(1, 81)
        per_repo = {f"r{r}": 0 for r in range(4)}
        total = 0
        for seed in seeds:
            for e in dr.select(entries, seed, pi, domain):
                per_repo[e["repo"]] += 1
                total += 1
        n = len(entries)
        sigma = math.sqrt(n * len(seeds) * pi * (1 - pi))
        self.assertLess(abs(total - pi * n * len(seeds)), 4 * sigma)
        for repo, count in per_repo.items():  # equal pi in EVERY repository, not only in aggregate
            self.assertLess(abs(count - pi * 250 * len(seeds)), 4 * math.sqrt(250 * len(seeds) * pi * (1 - pi)), repo)

    def test_threshold_is_inclusive(self) -> None:
        entries = frame(1, 3)
        limit = dr.threshold_int(0.25)
        fake = {"r0:sym0": limit, "r0:sym1": limit + 1, "r0:sym2": 0}
        with mock.patch.object(dr, "key_int", side_effect=lambda seed, sid: fake[sid]):
            chosen = [e["sym_id"] for e in dr.select(entries, 1, 0.25, {"r0"})]
        self.assertEqual(chosen, ["r0:sym2", "r0:sym0"])  # key == threshold is selected; threshold + 1 is not

    def test_pi_one_selects_the_whole_domain_frame(self) -> None:
        entries = frame(2, 50)
        self.assertEqual(len(dr.select(entries, 3, 1.0, {"r0", "r1"})), 100)

    def test_domain_and_frame_rules(self) -> None:
        entries = frame(3, 100)
        entries += [FrameEntry(sym_id="r0:hi", repo="r0", split="heldout", stratum="member", k=151)]
        entries += [FrameEntry(sym_id="r0:none", repo="r0", split="heldout", stratum="member", k=0)]
        chosen = dr.select(entries, 5, 1.0, {"r0", "r1"})
        ids = {e["sym_id"] for e in chosen}
        self.assertNotIn("r0:hi", ids)  # high fan-out is outside the frame
        self.assertNotIn("r0:none", ids)  # no candidate site is not drawn
        self.assertEqual({e["repo"] for e in chosen}, {"r0", "r1"})  # repositories outside the domain are skipped
        self.assertEqual(len(chosen), 200)

    def test_bad_arguments(self) -> None:
        entries = frame(1, 5)
        for pi in (0.0, -0.1, 1.5):
            with self.assertRaises(ValueError):
                dr.select(entries, 1, pi, {"r0"})
        with self.assertRaises(ValueError):
            dr.select(entries, 1, 0.5, set())
        with self.assertRaises(ValueError):
            dr.select([*entries, entries[0]], 1, 0.5, {"r0"})

    def test_matches_the_committed_v1_main_order(self) -> None:
        entries = frame(5, 200, split="dev")
        order = csamp.draw(entries, 3025989073, "dev")["main"]
        chosen = dr.select(entries, 3025989073, 0.05, {f"r{r}" for r in range(5)})
        self.assertEqual([e["sym_id"] for e in chosen], [e["sym_id"] for e in order[: len(chosen)]])


class V1Prefix(unittest.TestCase):
    def test_nesting(self) -> None:
        entries = frame(5, 400)
        u300 = dr.key_fraction(7, dr.select(entries, 7, 1.0, {f"r{r}" for r in range(5)})[299]["sym_id"])
        self.assertTrue(dr.nesting_ok(entries, 7, 300, u300 * 1.05))
        self.assertTrue(dr.nesting_ok(entries, 7, 300, 0.5))
        self.assertFalse(dr.nesting_ok(entries, 7, 300, u300 * 0.95))
        with self.assertRaises(ValueError):
            dr.nesting_ok(entries, 7, 0, 0.5)
        with self.assertRaises(ValueError):
            dr.nesting_ok(entries, 7, 10_000, 0.5)

    def test_prefix_is_a_subset_of_the_larger_draw(self) -> None:
        entries = frame(5, 400)
        domain = {f"r{r}" for r in range(5)}
        pi = 0.2
        prefix = {e["sym_id"] for e in dr.select(entries, 9, 1.0, domain)[:300]}
        self.assertTrue(dr.nesting_ok(entries, 9, 300, pi))
        self.assertLessEqual(prefix, {e["sym_id"] for e in dr.select(entries, 9, pi, domain)})

    def test_id_check_detects_equality_and_any_difference(self) -> None:
        entries = frame(5, 400)
        first = [e["sym_id"] for e in dr.select(entries, 7, 1.0, {f"r{r}" for r in range(5)})[:300]]
        ok = dr.v1_main_ids_check(entries, 7, first, 300)
        self.assertTrue(ok["match"])
        swapped = [*first[:-1], "r0:not_in_prefix"]
        bad = dr.v1_main_ids_check(entries, 7, swapped, 300)
        self.assertFalse(bad["match"])
        self.assertEqual(bad["only_recomputed"], [first[-1]])
        self.assertEqual(bad["only_committed"], ["r0:not_in_prefix"])
        self.assertFalse(dr.v1_main_ids_check(entries, 7, [*first, first[0]], 300)["match"])  # a duplicated committed id
        self.assertFalse(dr.v1_main_ids_check(entries, 8, first, 300)["match"])  # a different seed

    def test_band_exclusion_keeps_equal_probability(self) -> None:
        entries = frame(5, 400)
        domain = {f"r{r}" for r in range(5)}
        band = dr.prefix_key(entries, 7, 300)
        kept = dr.select_excluding_band(entries, 7, 0.2, domain, band)
        self.assertTrue(all(dr.key_int(7, e["sym_id"]) > band for e in kept))
        everyone = dr.select(entries, 7, 0.2, domain)
        self.assertEqual(len(everyone) - len(kept), 300)  # the whole band, labelled or not, in every repository

    def test_summary_is_counts_only(self) -> None:
        s = dr.inclusion_summary(frame(3, 100), 4, 0.2, {"r0", "r1"})
        self.assertEqual(s["frame_symbols"], 200)
        self.assertAlmostEqual(s["expected"], 40.0)
        self.assertEqual(set(s), {"frame_symbols", "selected", "expected", "repositories_with_selected"})


if __name__ == "__main__":
    unittest.main()
