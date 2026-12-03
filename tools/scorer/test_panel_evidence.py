import json
import unittest
from pathlib import Path

from panel_evidence import FORMAT, to_results

EVIDENCE = Path(__file__).resolve().parents[2] / "benchmarks/mvp0/evidence/github-native-main/github_native.json"
F = "src/blinker/base.py"


def panel(case_id: str) -> str:
    return next(r["panelText"] for r in json.loads(EVIDENCE.read_text(encoding="utf-8")) if r["id"] == case_id)


def q(kind: str, status: str, **kw):
    base = {"packet_id": "p1", "kind": kind, "file": F, "line": 162, "col_cp": 13, "token": "connect", "status": status}
    if kind == "def":
        base["site"] = f"{F}:162:13"
    return {**base, **kw}


def doc(*queries):
    return {"format": FORMAT, "queries": list(queries)}


class ToResults(unittest.TestCase):
    def test_definition_and_references_from_recorded_panels(self):
        text = panel("py.self_connect")
        results, cov = to_results(doc(q("def", "panel", panelText=text), q("refs", "panel", panelText=text)))
        self.assertEqual(results["p1"]["definitions"][f"{F}:162:13"], f"{F}:91:8")
        self.assertEqual(len(results["p1"]["references"]), 6)
        self.assertEqual(cov, {"def": {"answered": 1}, "refs": {"answered": 1}, "queries": 2})

    def test_import_site_counts_as_no_definition(self):
        _, cov = to_results(doc(q("def", "panel", panelText=panel("py.import_Signal"))))
        self.assertEqual(cov["def"], {"no-definition": 1})

    def test_singular_reference_header_is_answered_not_a_missing_section(self):
        text = (
            "All symbols\nconstant\n\u200eGuard.NO_INTERPRETER\u200e\nDefinitionSearch\n\u200eIn this file\u200e\n283\n"
            "    NO_INTERPRETER = (\n1 ReferenceSearch\n\u200eIn this file\u200e\n336\n"
            "        **dict.fromkeys(INTERPRETER_NAMES, NO_INTERPRETER),\nSearch for this symbol"
        )
        results, cov = to_results(doc(q("refs", "panel", panelText=text, file="h.py", token="NO_INTERPRETER")))
        self.assertEqual(results["p1"]["references"], ["h.py:336:43"])
        self.assertEqual(cov["refs"], {"answered": 1})

    def test_other_scope_is_a_cross_file_abstention_not_a_wrong_answer(self):
        text = (
            "All symbols\nclass\n‎A‎\nDefinitionSearch\n‎In other files‎\n3\nclass A: pass\n"
            "1 ReferencesSearch\n‎In other files‎\n9\nA()\nSearch for this symbol"
        )
        results, cov = to_results(doc(q("def", "panel", panelText=text), q("refs", "panel", panelText=text)))
        self.assertIsNone(results["p1"]["definitions"][f"{F}:162:13"])
        self.assertIsNone(results["p1"]["references"])
        self.assertEqual(cov["def"], {"cross-file-scope-abstained": 1})
        self.assertEqual(cov["refs"], {"cross-file-scope-abstained": 1})

    def test_failed_queries_abstain_and_keep_their_reason(self):
        results, cov = to_results(doc(q("def", "rate-limited"), q("refs", "no-panel")))
        self.assertIsNone(results["p1"]["definitions"][f"{F}:162:13"])
        self.assertIsNone(results["p1"]["references"])
        self.assertEqual(cov["def"], {"fetch-failed:rate-limited": 1})
        self.assertEqual(cov["refs"], {"no-panel": 1})

    def test_unparseable_panel_is_counted_not_fatal(self):
        results, cov = to_results(
            doc(q("def", "panel", panelText="All symbols\nweird\nthree\nlines"), q("refs", "panel", panelText="All symbols\n"))
        )
        self.assertIsNone(results["p1"]["definitions"][f"{F}:162:13"])
        self.assertEqual(cov["def"], {"unparseable-panel": 1})
        self.assertEqual(cov["refs"], {"unparseable-panel": 1})

    def test_wrong_format_is_refused(self):
        with self.assertRaises(ValueError):
            to_results({"format": "x", "queries": []})


if __name__ == "__main__":
    unittest.main()
