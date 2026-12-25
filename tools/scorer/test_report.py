import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import report
from corpus_scorer_labels import to_scorer_labels
from test_corpus_labels_artifact import doc

PY = "def f(x):\n    return x\n\nf(1)\nf(2)\nf(3)\nf(4)\ng = f\nclass C: pass\nC()\n"
TS = "function g(x) {\n  return x;\n}\ng(1);\ng(2);\n"


def loc(file, line, token, nth=0):
    return {"file": file, "line": line, "token": token, "nth": nth}


LABELS = {
    "symbols": [
        {  # a: 4 usages, 1 optional site
            "id": "a",
            "lang": "py",
            "kind": "function",
            "split": "dev",
            "def": loc("m.py", 1, "f"),
            "refs": [loc("m.py", n, "f") for n in (4, 5, 6, 7)],
            "optional_refs": [loc("m.py", 8, "f")],
        },
        {  # b: no references, one constructor site (neutral)
            "id": "b",
            "lang": "py",
            "kind": "class",
            "split": "dev",
            "def": loc("m.py", 9, "C"),
            "refs": [],
            "optional_refs": [loc("m.py", 10, "C")],
            "constructor_refs": [loc("m.py", 10, "C")],
        },
        {  # c: no kind
            "id": "c",
            "lang": "ts",
            "split": "heldout",
            "def": loc("n.ts", 1, "g"),
            "refs": [loc("n.ts", 4, "g"), loc("n.ts", 5, "g")],
        },
    ]
}
D_A = "m.py:1:4"
RESULTS = {
    "a": {
        "definitions": {"m.py:4:0": D_A, "m.py:5:0": D_A, "m.py:6:0": "m.py:9:9", "m.py:7:0": None},
        "references": ["m.py:4:0", "m.py:5:0", "m.py:8:4", "m.py:2:11"],  # 8:4 is optional (ignored); 2:11 is a false positive
    },
    # b: absent from the results (unanswered)
    "c": {"definitions": {"n.ts:4:0": "n.ts:1:9", "n.ts:5:0": "n.ts:1:9"}, "references": ["n.ts:4:0", "n.ts:5:0"]},
}
KW = {"generated_at": "2026-12-04T00:00:00Z", "engine_id": "eng-1", "labels_artifact_id": "corpus-labels/1:abc"}


class ReportCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / "m.py").write_text(PY, encoding="utf-8")
        (self.root / "n.ts").write_text(TS, encoding="utf-8")
        self.addCleanup(self.tmp.cleanup)

    def build(self, results=RESULTS, labels=LABELS, **over):
        return report.build_report(self.root, labels, results, **{**KW, **over})

    def test_overall_counts_and_ratios_by_hand(self):
        o = self.build()["overall"]
        # defs: a 2 correct 1 wrong 1 abstained; b none; c 2 correct => 4/1/1 of 6; precision 4/5, coverage 5/6
        self.assertEqual((o["def_total"], o["def_correct"], o["def_wrong"], o["def_abstained"]), (6, 4, 1, 1))
        self.assertAlmostEqual(o["def_precision"], 4 / 5)
        self.assertAlmostEqual(o["def_coverage"], 5 / 6)
        # refs: tp a2 + c2 = 4, fp 1, fn a2 = 2
        self.assertEqual((o["ref_tp"], o["ref_fp"], o["ref_fn"]), (4, 1, 2))
        self.assertAlmostEqual(o["ref_precision"], 4 / 5)
        self.assertAlmostEqual(o["ref_recall"], 4 / 6)

    def test_neutral_and_unanswered_counted_separately(self):
        o = self.build()["overall"]
        self.assertEqual((o["symbols"], o["symbols_unanswered"], o["ref_missing_symbols"]), (3, 1, 1))
        self.assertEqual((o["optional_sites"], o["alias_sites"], o["constructor_sites"]), (2, 0, 1))

    def test_unanswered_symbol_is_never_correct(self):
        r = self.build(results={})["overall"]
        self.assertEqual((r["def_correct"], r["def_unresolved"], r["def_total"]), (0, 6, 6))
        self.assertEqual((r["ref_tp"], r["ref_fn"], r["symbols_unanswered"]), (0, 6, 3))
        self.assertIsNone(r["def_precision"])
        self.assertEqual(r["gates"], {"def_precision": "NO_ANSWERS", "ref_precision": "NO_ANSWERS", "ref_recall": "FAIL"})

    def test_per_language_breakdown(self):
        py = self.build()["by_language"]["py"]
        self.assertEqual((py["symbols"], py["def_total"], py["def_correct"], py["def_wrong"], py["def_abstained"]), (2, 4, 2, 1, 1))
        self.assertAlmostEqual(py["def_precision"], 2 / 3)
        self.assertAlmostEqual(py["def_coverage"], 3 / 4)
        self.assertAlmostEqual(py["ref_precision"], 2 / 3)
        self.assertAlmostEqual(py["ref_recall"], 2 / 4)
        ts = self.build()["by_language"]["ts"]
        self.assertEqual((ts["def_precision"], ts["ref_precision"], ts["ref_recall"]), (1.0, 1.0, 1.0))

    def test_per_kind_breakdown_and_unspecified_kind(self):
        kinds = self.build()["by_kind"]
        self.assertEqual(sorted(kinds), ["class", "function", "unspecified"])
        self.assertEqual((kinds["function"]["symbols"], kinds["function"]["def_correct"], kinds["function"]["ref_fn"]), (1, 2, 2))
        cls = kinds["class"]
        self.assertEqual((cls["constructor_sites"], cls["optional_sites"], cls["symbols_unanswered"]), (1, 1, 1))
        self.assertIsNone(cls["def_precision"])
        self.assertEqual(cls["gates"]["def_precision"], "NO_ANSWERS")
        self.assertEqual(kinds["unspecified"]["symbols"], 1)

    def test_split_and_lang_filters(self):
        dev = self.build(split="dev")
        self.assertEqual(dev["overall"]["symbols"], 2)
        self.assertEqual(sorted(dev["by_language"]), ["py"])
        self.assertEqual(self.build(lang="ts")["overall"]["def_total"], 2)

    def test_constructor_refs_must_be_optional(self):
        bad = json.loads(json.dumps(LABELS))
        bad["symbols"][1]["optional_refs"] = []
        with self.assertRaises(ValueError):
            self.build(labels=bad)

    def test_gate_floors_are_exact(self):
        base = {k: 0 for k in report.COUNTERS}
        ok = report.metrics(base | {"def_correct": 99, "def_wrong": 1, "def_total": 100, "ref_tp": 99, "ref_fp": 1, "ref_fn": 6})
        # A raw ratio at or above its floor is not a pass: the confidence bound is not computed here (CIB-220 CB03-T01).
        self.assertEqual(ok["gates"], {"def_precision": "NOT_VERIFIED", "ref_precision": "NOT_VERIFIED", "ref_recall": "FAIL"})
        self.assertEqual(sorted(ok["gate_reasons"]), ["def_precision", "ref_precision"])
        self.assertIn("confidence", ok["gate_reasons"]["def_precision"])
        low = report.metrics(base | {"def_correct": 98, "def_wrong": 2, "def_total": 100, "ref_tp": 95, "ref_fp": 5, "ref_fn": 5})
        self.assertEqual(low["gates"], {"def_precision": "FAIL", "ref_precision": "FAIL", "ref_recall": "NOT_VERIFIED"})
        self.assertEqual(low["def_precision"], 0.98)  # the raw ratios and the numeric floors are unchanged

    def test_provenance_is_passed_in_and_required(self):
        p = self.build(run_evidence_id=None)["provenance"]
        self.assertEqual(
            (p["scorer_version"], p["engine_id"], p["generated_at"], p["labels_artifact_id"]),
            (report.SCORER_VERSION, "eng-1", "2026-12-04T00:00:00Z", "corpus-labels/1:abc"),
        )
        for key in ("generated_at", "engine_id", "labels_artifact_id"):
            with self.assertRaises(ValueError):
                self.build(**{key: ""})

    def test_verification_label(self):
        self.assertEqual(self.build()["verification"], "NOT_VERIFIED")
        self.assertEqual(self.build(run_evidence_id="run-7")["verification"], "FROM_RUN_EVIDENCE")

    def test_json_is_deterministic_and_markdown_is_labelled(self):
        text = report.to_json(self.build())
        self.assertEqual(text, report.to_json(json.loads(text)))
        self.assertTrue(text.endswith("\n"))
        md = report.to_markdown(self.build())
        self.assertIn("NOT_VERIFIED", md)
        self.assertIn("| overall | 3 | 80.00% | 83.33% | 80.00% | 66.67% | 1 | 1 | 2 | 0 | 1 |", md)
        self.assertIn("| lang:py | 2 | 66.67% | 75.00% | 66.67% | 50.00% | 1 | 1 | 2 | 0 | 1 |", md)
        self.assertIn("| gate | floor | status |", md)
        self.assertIn("| def_precision | >= 99% | FAIL |", md)  # overall def precision is 4/5
        self.assertIn("| ref_precision | >= 99% | FAIL |", md)
        self.assertIn("| ref_recall | >= 95% | FAIL |", md)  # 4/6
        self.assertNotIn("{'", md)
        self.assertIn("| kind:class | 1 | n/a | n/a | n/a | n/a | 0 | 1 | 1 | 0 | 1 |", md)

    def test_labels_artifact_id_tracks_the_content(self):
        a = report.labels_artifact_id([doc()])
        self.assertRegex(a, r"^corpus-labels/1:[0-9a-f]{64}$")
        changed = doc()
        changed["symbols"][0]["def"] = {**changed["symbols"][0]["def"], "line": changed["symbols"][0]["def"]["line"] + 1}
        from corpus_labels_artifact import content_hash

        changed["content_hash"] = content_hash(changed)
        self.assertNotEqual(a, report.labels_artifact_id([changed]))


class ConvertedLabelsEndToEnd(unittest.TestCase):
    """Merged records -> corpus_scorer_labels -> report: the kind and constructor columns are filled, not `unspecified`/0."""

    @staticmethod
    def rec(pid, def_site, labels, **over):
        file, line, col = def_site
        base = {
            "packet_id": pid,
            "repo": "o/r",
            "sha": "abc",
            "def": {"file": file, "line": line, "col_cp": col, "token": PY.split("\n")[line - 1][col : col + 1]},
            "labels": labels,
            "def_alternatives": [],
            "undecidable": [],
            "constructor_sites": [],
            "passes": 1,
        }
        return base | over

    def run_report(self, records, results):
        lines = PY.split("\n")
        labels = to_scorer_labels(records, lambda _r, _s: (lambda _f, n: lines[n - 1]), "py")["o/r"]
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "m.py").write_text(PY, encoding="utf-8")
            return report.build_report(Path(tmp), labels, results, **KW)

    def test_kind_and_constructor_counts_reach_the_report(self):
        f_sites = {f"m.py:{n}:0": "target" for n in (4, 5, 6, 7)}
        records = [
            self.rec("pa", ("m.py", 1, 4), f_sites, kind="function"),
            self.rec("pb", ("m.py", 9, 6), {"m.py:10:0": "target"}, constructor_sites=["m.py:10:0"], kind="class"),
            self.rec("pc", ("m.py", 1, 4), {"m.py:4:0": "target"}),  # no kind recorded
        ]
        d_a = "m.py:1:4"
        results = {
            "pa": {"definitions": {s: d_a for s in f_sites}, "references": sorted(f_sites)},
            "pb": {"definitions": {"m.py:10:0": "m.py:9:6"}, "references": []},
            # pc: unanswered
        }
        rep = self.run_report(records, results)
        kinds = rep["by_kind"]
        self.assertEqual(sorted(kinds), ["class", "function", "unspecified"])
        # function: 4 target refs, all answered correctly; no neutral sites
        fn = kinds["function"]
        self.assertEqual((fn["symbols"], fn["def_total"], fn["def_correct"], fn["ref_tp"], fn["ref_fn"]), (1, 4, 4, 4, 0))
        self.assertEqual((fn["optional_sites"], fn["constructor_sites"]), (0, 0))
        # class: its only site is a constructor call, neutral for pooled metrics but counted separately
        cls = kinds["class"]
        self.assertEqual((cls["symbols"], cls["def_total"], cls["ref_tp"], cls["ref_fn"], cls["ref_fp"]), (1, 0, 0, 0, 0))
        self.assertEqual((cls["optional_sites"], cls["constructor_sites"]), (1, 1))
        # no kind recorded: one unanswered symbol with one target ref
        un = kinds["unspecified"]
        self.assertEqual((un["symbols"], un["symbols_unanswered"], un["def_total"], un["def_unresolved"], un["ref_fn"]), (1, 1, 1, 1, 1))
        o = rep["overall"]
        self.assertEqual((o["symbols"], o["optional_sites"], o["constructor_sites"]), (3, 1, 1))
        self.assertEqual((o["def_total"], o["ref_tp"], o["ref_fn"]), (5, 4, 1))

    def test_without_a_recorded_kind_every_symbol_is_unspecified(self):
        rep = self.run_report([self.rec("pa", ("m.py", 1, 4), {"m.py:4:0": "target"})], {})
        self.assertEqual(sorted(rep["by_kind"]), ["unspecified"])




SCORE = Path(__file__).with_name("score.py")


def sparse_fixture(root: Path, wrong: int = 1, total: int = 100) -> Path:
    """`total` usages of one function, `wrong` of them resolved to another definition; every reference found."""
    (root / "m.py").write_text("def f(x):\n    return x\n\ng = 0\n" + "f(1)\n" * total, encoding="utf-8")
    first = 5
    labels = {
        "symbols": [
            {
                "id": "a",
                "lang": "py",
                "kind": "function",
                "split": "dev",
                "def": loc("m.py", 1, "f"),
                "refs": [loc("m.py", first + i, "f") for i in range(total)],
            }
        ]
    }
    (root / "labels.json").write_text(json.dumps(labels), encoding="utf-8")
    defs = {f"m.py:{first + i}:0": ("m.py:4:0" if i < wrong else "m.py:1:4") for i in range(total)}
    refs = [f"m.py:{first + i}:0" for i in range(total)]
    results = root.parent / (root.name + "-results.json")
    results.write_text(json.dumps({"a": {"definitions": defs, "references": refs}}), encoding="utf-8")
    return results


class ScoreCliReportCase(unittest.TestCase):
    """The real score.py command line, JSON and Markdown report, with no symbol repository or role mapping available."""

    def run_cli(self, wrong: int, total: int, evidence_id: str | None):
        # A fresh retained root per run (never removed): the fixtures, the command output and the JSON and Markdown receipts stay for inspection.
        tmp = Path(tempfile.mkdtemp(prefix="cib-score-cli-"))
        root = tmp / "fx"
        root.mkdir()
        results = sparse_fixture(root, wrong, total)
        out_json, out_md = tmp / "r.json", tmp / "r.md"
        cmd = [sys.executable, "-B", str(SCORE), str(root), str(results), "--report-json", str(out_json), "--report-md", str(out_md)]
        cmd += ["--engine-id", "eng-1", "--generated-at", "2026-12-25T00:00:00Z", "--labels-artifact-id", "corpus-labels/1:abc"]
        if evidence_id is not None:
            cmd += ["--run-evidence-id", evidence_id]
        done = subprocess.run(cmd, capture_output=True, text=True)
        (tmp / "stdout.txt").write_text(done.stdout, encoding="utf-8")
        (tmp / "stderr.txt").write_text(done.stderr, encoding="utf-8")
        (tmp / "exit.txt").write_text(f"{done.returncode}\n", encoding="utf-8")
        self.assertEqual(done.returncode, 0, f"score.py failed; outputs retained in {tmp}")
        return json.loads(out_json.read_text(encoding="utf-8")), out_md.read_text(encoding="utf-8")

    def test_99_of_100_with_a_run_evidence_id_is_not_a_pass_in_json_or_markdown(self):
        doc, md = self.run_cli(wrong=1, total=100, evidence_id="run-7")
        overall = doc["overall"]
        self.assertEqual(overall["def_precision"], 0.99)  # the raw ratio is preserved
        self.assertEqual(doc["gate_thresholds"], report.GATES)  # so are the numeric floors
        self.assertEqual(doc["verification"], "FROM_RUN_EVIDENCE")  # the run evidence is still named
        self.assertEqual(overall["gates"]["def_precision"], "NOT_VERIFIED")
        self.assertNotIn("PASS", overall["gates"].values())
        self.assertIn("mappings", overall["gate_reasons"]["def_precision"])
        self.assertNotIn("PASS", md)
        self.assertIn("| def_precision | >= 99% | NOT_VERIFIED |", md)
        self.assertIn("repository and main-sample role", md)

    def test_the_same_numbers_without_a_run_evidence_id_are_not_verified_too(self):
        doc, md = self.run_cli(wrong=1, total=100, evidence_id=None)
        self.assertEqual(doc["verification"], "NOT_VERIFIED")
        self.assertNotIn("PASS", doc["overall"]["gates"].values())
        self.assertNotIn("PASS", md)

    def test_a_large_clean_control_is_still_not_a_pass_without_the_mappings(self):
        doc, md = self.run_cli(wrong=0, total=400, evidence_id="run-8")
        self.assertEqual(doc["overall"]["def_precision"], 1.0)
        self.assertEqual(set(doc["overall"]["gates"].values()), {"NOT_VERIFIED"})
        self.assertNotIn("PASS", md)

    def test_a_ratio_below_the_floor_stays_a_fail_with_its_raw_value(self):
        doc, md = self.run_cli(wrong=5, total=100, evidence_id="run-7")
        self.assertEqual(doc["overall"]["def_precision"], 0.95)
        self.assertEqual(doc["overall"]["gates"]["def_precision"], "FAIL")
        self.assertIn("| def_precision | >= 99% | FAIL |", md)


if __name__ == "__main__":
    unittest.main()
