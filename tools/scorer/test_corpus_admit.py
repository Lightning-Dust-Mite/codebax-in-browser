import unittest
from typing import Any

from corpus_admit import admit


def rec(rank: int, eligible: bool, root: str = "") -> dict[str, Any]:
    return {"rank": rank, "eligible": eligible, "full_name": f"o/r{rank}", "root_commit": root or f"root{rank}"}


class Admit(unittest.TestCase):
    def test_takes_first_eligible_in_rank_order_and_stops(self) -> None:
        rows = [rec(3, True), rec(1, True), rec(2, False), rec(4, True), rec(5, True)]
        admitted, skipped = admit(rows, target=2)
        self.assertEqual([r["rank"] for r in admitted], [1, 3])
        self.assertEqual(skipped, [])

    def test_shared_root_commit_skips_the_later_rank(self) -> None:
        rows = [rec(1, True, "a"), rec(2, True, "a"), rec(3, True, "b")]
        admitted, skipped = admit(rows, target=2)
        self.assertEqual([r["rank"] for r in admitted], [1, 3])
        self.assertEqual([r["rank"] for r in skipped], [2])

    def test_gap_in_ranks_is_rejected(self) -> None:
        with self.assertRaises(ValueError):
            admit([rec(1, True), rec(3, True)], target=1)

    def test_too_few_eligible_is_an_error_not_a_short_list(self) -> None:
        with self.assertRaises(ValueError):
            admit([rec(1, True), rec(2, False)], target=2)

    def test_eligible_without_root_commit_is_rejected(self) -> None:
        bad = rec(1, True)
        bad["root_commit"] = None
        with self.assertRaises(ValueError):
            admit([bad], target=1)


if __name__ == "__main__":
    unittest.main()
