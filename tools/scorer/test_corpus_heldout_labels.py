import unittest
from typing import Any

from corpus_heldout_labels import final_label_counts, merge_all, merge_packet


def packet(pid: str = "p1") -> dict[str, Any]:
    return {
        "packet_id": pid,
        "repo": "o/r",
        "sha": "abc",
        "def": {"file": "m.py", "line": 1, "col_cp": 4, "token": "f", "context": []},
        "sites": [{"file": "m.py", "line": 5, "col_cp": 0}, {"file": "m.py", "line": 6, "col_cp": 0}],
    }


def response(a: str, b: str, **extra: Any) -> dict[str, Any]:
    return {"labels": {"m.py:5:0": a, "m.py:6:0": b}, **extra}


class MergePacket(unittest.TestCase):
    def test_single_pass_keeps_first_labels(self) -> None:
        r = merge_packet(packet(), response("target", "not_target"))
        self.assertEqual(r["labels"], {"m.py:5:0": "target", "m.py:6:0": "not_target"})
        self.assertEqual(r["passes"], 1)
        self.assertNotIn("context", r["def"])

    def test_agreement_needs_no_third_pass(self) -> None:
        r = merge_packet(packet(), response("target", "optional"), response("target", "optional"))
        self.assertEqual(r["labels"]["m.py:6:0"], "optional")
        self.assertNotIn("resolved_by_third_pass", r)

    def test_disagreement_without_third_pass_is_an_error(self) -> None:
        with self.assertRaisesRegex(ValueError, "disagree"):
            merge_packet(packet(), response("target", "optional"), response("target", "not_target"))

    def test_third_pass_decides_only_the_disputed_site(self) -> None:
        r = merge_packet(
            packet(),
            response("target", "optional"),
            response("target", "not_target"),
            response("not_target", "not_target"),
        )
        self.assertEqual(r["labels"], {"m.py:5:0": "target", "m.py:6:0": "not_target"})
        self.assertEqual(r["resolved_by_third_pass"], {"m.py:6:0": {"first": "optional", "second": "not_target", "third": "not_target"}})
        self.assertEqual(r["passes"], 3)

    def test_flags_are_the_union_of_all_passes(self) -> None:
        r = merge_packet(
            packet(),
            response("optional", "target", undecidable=["m.py:5:0"], constructor_sites=["m.py:6:0"]),
            response("optional", "target", undecidable=["m.py:6:0"]),
        )
        self.assertEqual(r["undecidable"], ["m.py:5:0", "m.py:6:0"])
        self.assertEqual(r["constructor_sites"], ["m.py:6:0"])
        r3 = merge_packet(
            packet(),
            response("target", "optional"),
            response("target", "not_target"),
            response("target", "not_target", undecidable=["m.py:6:0"], def_alternatives=["m.py:6:0"]),
        )
        self.assertEqual((r3["undecidable"], r3["def_alternatives"]), (["m.py:6:0"], ["m.py:6:0"]))

    def test_def_alternative_must_end_not_target_else_it_is_a_recorded_conflict(self) -> None:
        r = merge_packet(
            packet(),
            response("target", "not_target", def_alternatives=["m.py:6:0"]),
            response("target", "target"),
            response("target", "target"),
        )
        self.assertEqual(r["labels"]["m.py:6:0"], "target")
        self.assertEqual(r["def_alternatives"], [])
        self.assertEqual(r["def_alternatives_conflicts"], {"m.py:6:0": "target"})
        ok = merge_packet(packet(), response("target", "not_target", def_alternatives=["m.py:6:0"]))
        self.assertEqual((ok["def_alternatives"], "def_alternatives_conflicts" in ok), (["m.py:6:0"], False))

    def test_response_must_label_exactly_the_packet_sites(self) -> None:
        short = {"labels": {"m.py:5:0": "target"}}
        with self.assertRaisesRegex(ValueError, "exactly the packet"):
            merge_packet(packet(), short)


class MergeAll(unittest.TestCase):
    def test_sorted_by_packet_id_and_counts(self) -> None:
        packets = {"b": packet("b"), "a": packet("a")}
        first = {"a": response("target", "target"), "b": response("not_target", "optional")}
        records = merge_all(packets, first, {}, {})
        self.assertEqual([r["packet_id"] for r in records], ["a", "b"])
        self.assertEqual(final_label_counts(records), {"not_target": 1, "optional": 1, "target": 2})

    def test_missing_first_pass_and_unknown_packets_are_errors(self) -> None:
        with self.assertRaisesRegex(ValueError, "without a first pass"):
            merge_all({"a": packet("a")}, {}, {}, {})
        with self.assertRaisesRegex(ValueError, "unknown packets"):
            merge_all({"a": packet("a")}, {"a": response("target", "target")}, {"z": response("target", "target")}, {})


if __name__ == "__main__":
    unittest.main()
