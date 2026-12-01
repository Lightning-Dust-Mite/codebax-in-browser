import json
import unittest
from pathlib import Path

from score import resolve, score

FIX = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "semantic"
LABELS = json.loads((FIX / "labels.json").read_text(encoding="utf-8"))


def perfect():
    res = {}
    for s in LABELS["symbols"]:
        d = resolve(FIX, s["def"])
        occ = [d] + [resolve(FIX, r) for r in s["refs"]]
        res[s["id"]] = {"definitions": {o: d for o in occ}, "references": occ[1:]}
    return res


class ScorerTest(unittest.TestCase):
    def test_labels_resolve_to_real_tokens(self):
        for s in LABELS["symbols"]:
            for loc in [s["def"], *s["refs"]]:
                resolve(FIX, loc)

    def test_perfect(self):
        r = score(FIX, LABELS, perfect())
        self.assertEqual(r["def_precision"], 1.0)
        self.assertEqual(r["ref_recall"], 1.0)
        self.assertEqual(r["ref_precision"], 1.0)

    def test_name_match_shadowing_is_penalized(self):
        res = perfect()
        s = next(x for x in LABELS["symbols"] if x["id"] == "py.shadowing.param_value")
        g = next(x for x in LABELS["symbols"] if x["id"] == "py.shadowing.global_value")
        gdef = resolve(FIX, g["def"])
        for o in res[s["id"]]["definitions"]:
            res[s["id"]]["definitions"][o] = gdef
        r = score(FIX, LABELS, res)
        self.assertLess(r["def_precision"], 1.0)

    def test_abstention_lowers_coverage_not_precision(self):
        res = perfect()
        for v in res["ts.reexport.util"]["definitions"]:
            res["ts.reexport.util"]["definitions"][v] = None
        r = score(FIX, LABELS, res)
        self.assertEqual(r["def_precision"], 1.0)
        self.assertLess(r["def_coverage"], 1.0)

    def test_alternatives_accept_overload_decls(self):
        res = perfect()
        s = next(x for x in LABELS["symbols"] if x["id"] == "ts.generics.over")
        alt = resolve(FIX, s["def_alternatives"][0])
        for o in res[s["id"]]["definitions"]:
            res[s["id"]]["definitions"][o] = alt
        self.assertEqual(score(FIX, LABELS, res)["def_wrong"], 0)

    def test_optional_refs_are_neutral(self):
        res = perfect()
        s = next(x for x in LABELS["symbols"] if x["id"] == "py.inherit.Base_run")
        res[s["id"]]["references"] = res[s["id"]]["references"] + [resolve(FIX, s["optional_refs"][0])]
        self.assertEqual(score(FIX, LABELS, res)["ref_fp"], 0)

    def test_split_filter(self):
        held = score(FIX, LABELS, perfect(), split="heldout")
        dev = score(FIX, LABELS, perfect(), split="dev")
        self.assertEqual(held["def_total"] + dev["def_total"], score(FIX, LABELS, perfect())["def_total"])
        self.assertGreater(held["def_total"], 0)

    def test_missing_refs_counts_false_negatives(self):
        res = perfect()
        res["ts.reexport.util2"]["references"] = None
        r = score(FIX, LABELS, res)
        self.assertLess(r["ref_recall"], 1.0)


if __name__ == "__main__":
    unittest.main()
