import unittest
from typing import Any

from corpus_candidates import site_key
from corpus_labels import cohen_kappa, compare, pilot_report, validated

SITES = [
    {"file": "a.py", "line": 1, "col_cp": 0},
    {"file": "a.py", "line": 2, "col_cp": 4},
    {"file": "b.py", "line": 3, "col_cp": 2},
    {"file": "b.py", "line": 9, "col_cp": 0},
]
KEYS = [site_key(s["file"], s["line"], s["col_cp"]) for s in SITES]


def packet(pid: str = "p1") -> dict[str, Any]:
    return {"packet_id": pid, "sites": SITES}


def response(labels: list[str], pid: str = "p1", minutes: float = 0, rationale: str = "because") -> dict[str, Any]:
    return {"packet_id": pid, "labels": dict(zip(KEYS, labels, strict=True)), "rationale": rationale, "minutes": minutes}


class Kappa(unittest.TestCase):
    def test_perfect_agreement_with_variation_is_one(self) -> None:
        self.assertEqual(cohen_kappa(["target", "not_target"], ["target", "not_target"]), 1.0)

    def test_hand_computed_value(self) -> None:
        # 10 items: A says 6 target / 4 not; B says 5 target / 5 not; 4 target-target, 3 not-not, 2 target-not, 1 not-target
        a = ["target"] * 4 + ["target"] * 2 + ["not_target"] * 3 + ["not_target"]
        b = ["target"] * 4 + ["not_target"] * 2 + ["not_target"] * 3 + ["target"]
        # observed 7/10; expected = (6*5 + 4*5)/100 = 0.5; kappa = 0.2/0.5 = 0.4
        self.assertAlmostEqual(cohen_kappa(a, b) or 0.0, 0.4)

    def test_chance_level_is_zero_and_systematic_disagreement_is_negative(self) -> None:
        chance = cohen_kappa(["target", "target", "not_target", "not_target"], ["target", "not_target", "target", "not_target"])
        self.assertAlmostEqual(chance if chance is not None else 9.0, 0.0)
        flipped = cohen_kappa(["target", "not_target"], ["not_target", "target"])
        self.assertLess(flipped if flipped is not None else 9.0, 0.0)

    def test_undefined_cases_are_none_not_one(self) -> None:
        self.assertIsNone(cohen_kappa([], []))
        self.assertIsNone(cohen_kappa(["target", "target"], ["target", "target"]))  # chance agreement 1: no information

    def test_mismatched_lengths_are_rejected(self) -> None:
        with self.assertRaises(ValueError):
            cohen_kappa(["target"], [])


class Responses(unittest.TestCase):
    def test_invalid_responses_are_never_used(self) -> None:
        bad = response(["target", "maybe", "target", "target"])
        with self.assertRaises(ValueError):
            validated(packet(), bad)
        with self.assertRaises(ValueError):
            validated(packet(), {**response(["target"] * 4), "rationale": ""})

    def test_extra_fields_are_checked(self) -> None:
        ok = {**response(["target", "optional", "not_target", "not_target"]), "undecidable": [KEYS[1]], "constructor_sites": [KEYS[0]]}
        self.assertEqual(validated(packet(), ok)[KEYS[1]], "optional")
        bad_undecidable = {**ok, "undecidable": [KEYS[0]]}  # labelled target, not optional
        with self.assertRaises(ValueError):
            validated(packet(), bad_undecidable)
        for field, value in (("undecidable", ["x.py:1:1"]), ("constructor_sites", "nope"), ("constructor_sites", ["x.py:9:9"])):
            with self.assertRaises(ValueError, msg=field):
                validated(packet(), {**ok, field: value})

    def test_def_alternatives_must_be_labelled_not_target(self) -> None:
        good = {**response(["target", "target", "not_target", "not_target"]), "def_alternatives": [KEYS[2]]}
        self.assertEqual(validated(packet(), good)[KEYS[2]], "not_target")
        with self.assertRaises(ValueError):
            validated(packet(), {**good, "def_alternatives": [KEYS[0]]})  # labelled target
        with self.assertRaises(ValueError):
            validated(packet(), {**good, "def_alternatives": ["z.py:5:5"]})  # not a listed site

    def test_pilot_report_counts_undecidable_and_constructor_sites(self) -> None:
        r = response(["target", "optional", "not_target", "not_target"], "p1", 1)
        r = {**r, "undecidable": [KEYS[1]], "constructor_sites": [KEYS[0], KEYS[3]]}
        rep = pilot_report({"p1": packet("p1")}, {"p1": [r]})
        self.assertEqual((rep["undecidable_sites_first_pass"], rep["constructor_sites_first_pass"]), (1, 2))
        self.assertAlmostEqual(rep["undecidable_rate"], 0.25)

    def test_compare_lists_the_disagreeing_sites_for_the_third_pass(self) -> None:
        a = response(["target", "target", "not_target", "optional"])
        b = response(["target", "not_target", "not_target", "target"])
        cmp = compare(packet(), a, b)
        self.assertEqual((cmp["sites"], cmp["agree"]), (4, 2))
        self.assertEqual([d["site"] for d in cmp["disagreements"]], [KEYS[1], KEYS[3]])
        self.assertEqual(cmp["disagreements"][1], {"site": KEYS[3], "first": "optional", "second": "target"})

    def test_pilot_report_counts_rates_agreement_and_throughput(self) -> None:
        packets = {"p1": packet("p1"), "p2": packet("p2")}
        responses = {
            "p1": [
                response(["target", "target", "not_target", "not_target"], "p1", 6),
                response(["target", "not_target", "not_target", "not_target"], "p1", 6),
            ],
            "p2": [response(["target", "optional", "not_target", "not_target"], "p2", 3)],
        }
        r = pilot_report(packets, responses)
        self.assertEqual((r["packets"], r["doubly_labelled"], r["sites_first_pass"]), (2, 1, 8))
        self.assertEqual(r["label_counts_first_pass"], {"target": 3, "not_target": 4, "optional": 1})
        self.assertAlmostEqual(r["true_reference_rate"], 3 / 8)
        self.assertEqual((r["double_labelled_sites"], r["observed_agreement"]), (4, 0.75))
        self.assertAlmostEqual(r["kappa"], 0.5)
        self.assertEqual(len(r["disagreements"]), 1)
        self.assertEqual(r["adjudicator_minutes"], 15)
        self.assertAlmostEqual(r["decisions_per_hour"], 8 / (15 / 60))

    def test_empty_report_has_no_rates(self) -> None:
        r = pilot_report({}, {})
        self.assertIsNone(r["true_reference_rate"])
        self.assertIsNone(r["kappa"])
        self.assertIsNone(r["decisions_per_hour"])


if __name__ == "__main__":
    unittest.main()
