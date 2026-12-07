import hashlib
import json
import unittest
from pathlib import Path

from corpus_partial_split import MIN_DEV, MIN_HELDOUT, RULE, assign, rank_key, split_digest

ROOT = Path(__file__).resolve().parents[2]


def members(n: int, exposed: tuple[str, ...] = ()) -> list[dict[str, object]]:
    return [{"repo": f"o/r{i}", "design_exposed": f"o/r{i}" in exposed} for i in range(n)]


class Rule(unittest.TestCase):
    def test_rank_key_is_salted_sha256_of_the_lower_cased_name(self) -> None:
        self.assertEqual(rank_key("O/Repo"), hashlib.sha256(b"gateb-partial-v1|o/repo").hexdigest())

    def test_independent_of_input_order_and_case(self) -> None:
        a = assign(members(20))
        b = assign([{"repo": m["repo"].upper(), "design_exposed": False} for m in reversed(members(20))])  # type: ignore[union-attr]
        self.assertEqual(a["assignments"], b["assignments"])
        self.assertEqual(a["split_digest"], b["split_digest"])

    def test_heldout_is_half_of_the_pool_but_at_least_the_minimum(self) -> None:
        self.assertEqual(assign(members(30))["counts"], {"heldout": 15, "dev": 15})
        self.assertEqual(assign(members(12))["counts"], {"heldout": MIN_HELDOUT, "dev": 4})

    def test_design_exposed_repositories_are_always_dev(self) -> None:
        s = assign(members(20, exposed=("o/r3", "o/r7")))
        self.assertEqual((s["assignments"]["o/r3"], s["assignments"]["o/r7"]), ("dev", "dev"))
        self.assertTrue(all(r["forced_dev"] for r in s["rank_order"] if r["repo"] in ("o/r3", "o/r7")))

    def test_insufficient_frames_are_reported_and_never_allow_labelling(self) -> None:
        for n in (0, 5, 8, 9):
            s = assign(members(n))
            self.assertEqual(s["status"], "INSUFFICIENT_FRAME", n)
            self.assertFalse(s["assignments_final"])
            self.assertFalse(s["labelling_allowed"])
        self.assertEqual(assign(members(MIN_HELDOUT + MIN_DEV + 1, exposed=("o/r0",)))["status"], "SUFFICIENT")

    def test_sufficient_split_still_waits_for_indexer_confirmation(self) -> None:
        s = assign(members(24))
        self.assertTrue(s["assignments_final"])
        self.assertFalse(s["labelling_allowed"])

    def test_digest_changes_with_any_assignment_and_pins_the_rule(self) -> None:
        base = {"o/a": "heldout", "o/b": "dev"}
        self.assertNotEqual(split_digest(base), split_digest({"o/a": "dev", "o/b": "dev"}))
        self.assertEqual(split_digest(base), split_digest({"o/b": "dev", "o/a": "heldout"}))
        self.assertEqual(assign(members(3))["rule"], RULE)

    def test_duplicates_and_bad_names_are_rejected(self) -> None:
        with self.assertRaises(ValueError):
            assign([{"repo": "o/a"}, {"repo": "O/A"}])
        with self.assertRaises(ValueError):
            assign([{"repo": "https://github.com/o/a"}])

    def test_committed_split_matches_the_committed_frame(self) -> None:
        frame = json.loads((ROOT / "corpus/partial/frame-v1.json").read_text(encoding="utf-8"))
        committed = json.loads((ROOT / "corpus/partial/split-v1.json").read_text(encoding="utf-8"))
        self.assertEqual(assign(frame["members"]), committed)
        self.assertEqual(committed["status"], "INSUFFICIENT_FRAME")
        self.assertFalse(committed["labelling_allowed"])


if __name__ == "__main__":
    unittest.main()
