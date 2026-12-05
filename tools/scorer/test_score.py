import json
import tempfile
import unittest
from pathlib import Path

import report
from engine_results import EngineLocation, ScriptedEngine, collect_results, report_run_evidence_id, to_engine_location, to_site
from lsp_eval import from_u16, u16
from score import resolve, score, validate_labels

REAL = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "semantic"

# Synthetic mini corpus with hand-computed expectations (independent of the real fixtures).
SRC = "def f(x):\n    return x\n\n\nf(1)\nf(2)\nf(3)\n"
#        line1 def f   | line5..7 are the three usages of f
LABELS = {
    "symbols": [
        {
            "id": "s.f",
            "lang": "py",
            "split": "dev",
            "def": {"file": "m.py", "line": 1, "token": "f", "nth": 0},
            "refs": [
                {"file": "m.py", "line": 5, "token": "f", "nth": 0},
                {"file": "m.py", "line": 6, "token": "f", "nth": 0},
                {"file": "m.py", "line": 7, "token": "f", "nth": 0},
            ],
        },
        {
            "id": "s.x",
            "lang": "ts",
            "split": "heldout",
            "def": {"file": "n.ts", "line": 1, "token": "x", "nth": 0},
            "refs": [{"file": "n.ts", "line": 2, "token": "x", "nth": 0}],
        },
    ]
}
D, R5, R6, R7 = "m.py:1:4", "m.py:5:0", "m.py:6:0", "m.py:7:0"


class MiniCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / "m.py").write_text(SRC, encoding="utf-8")
        (self.root / "n.ts").write_text("function g(x) {\n  return x;\n}\n", encoding="utf-8")
        self.addCleanup(self.tmp.cleanup)

    def run_score(self, results, **kw):
        return score(self.root, LABELS, results, **kw)

    def test_label_positions_are_what_the_tests_assume(self):
        self.assertEqual(resolve(self.root, LABELS["symbols"][0]["def"]), D)
        self.assertEqual(resolve(self.root, LABELS["symbols"][0]["refs"][2]), R7)

    def test_exact_counts_all_correct(self):
        r = self.run_score({"s.f": {"definitions": {R5: D, R6: D, R7: D}, "references": [R5, R6, R7]}}, lang="py")
        self.assertEqual((r["def_total"], r["def_correct"], r["def_wrong"], r["def_unresolved"]), (3, 3, 0, 0))
        self.assertEqual((r["ref_tp"], r["ref_fp"], r["ref_fn"]), (3, 0, 0))
        self.assertEqual((r["def_precision"], r["def_coverage"], r["ref_precision"], r["ref_recall"]), (1.0, 1.0, 1.0, 1.0))

    def test_wrong_definition_lowers_precision_exactly(self):
        r = self.run_score({"s.f": {"definitions": {R5: D, R6: "m.py:9:9", R7: D}, "references": [R5, R6, R7]}}, lang="py")
        self.assertEqual((r["def_correct"], r["def_wrong"]), (2, 1))
        self.assertAlmostEqual(r["def_precision"], 2 / 3)
        self.assertEqual(r["per_symbol"]["s.f"]["wrong_defs"], [{"at": R6, "got": ["m.py:9:9"]}])

    def test_abstention_lowers_coverage_not_precision(self):
        r = self.run_score({"s.f": {"definitions": {R5: D, R6: None, R7: None}, "references": [R5, R6, R7]}}, lang="py")
        self.assertEqual((r["def_correct"], r["def_wrong"], r["def_unresolved"]), (1, 0, 2))
        self.assertEqual(r["def_precision"], 1.0)
        self.assertAlmostEqual(r["def_coverage"], 1 / 3)

    def test_declaration_echo_earns_no_credit(self):
        r = self.run_score({"s.f": {"definitions": {D: D}, "references": []}}, lang="py")
        self.assertEqual((r["def_total"], r["def_correct"], r["decl_echo_correct"]), (3, 0, 1))
        self.assertEqual(r["status"]["def_precision"], "NO_ANSWERS")

    def test_candidate_list_is_correct_only_if_every_candidate_is_accepted(self):
        labels = json.loads(json.dumps(LABELS))
        labels["symbols"][0]["def_alternatives"] = [{"file": "m.py", "line": 2, "token": "x", "nth": 0}]
        alt = "m.py:2:11"
        good = score(self.root, labels, {"s.f": {"definitions": {R5: [D, alt, D]}}}, lang="py")  # dedupe too
        self.assertEqual((good["def_correct"], good["def_wrong"]), (1, 0))
        bad = score(self.root, labels, {"s.f": {"definitions": {R5: [D, "m.py:9:9"]}}}, lang="py")
        self.assertEqual((bad["def_correct"], bad["def_wrong"]), (0, 1))

    def test_legacy_ambiguous_string_is_wrong_not_free(self):
        r = self.run_score({"s.f": {"definitions": {R5: "ambiguous"}}}, lang="py")
        self.assertEqual((r["def_wrong"], r["def_ambiguous_unjudged"]), (1, 1))

    def test_alternative_not_listed_is_wrong_and_implementation_not_accepted(self):
        labels = json.loads(json.dumps(LABELS))
        labels["symbols"][0]["def_alternatives"] = [{"file": "m.py", "line": 2, "token": "x", "nth": 0}]
        r = score(self.root, labels, {"s.f": {"definitions": {R5: "m.py:6:0"}}}, lang="py")  # some other overload/impl
        self.assertEqual(r["def_wrong"], 1)

    def test_reference_false_positive_and_false_negative_exact(self):
        r = self.run_score({"s.f": {"references": [R5, "m.py:3:0"]}}, lang="py")
        self.assertEqual((r["ref_tp"], r["ref_fp"], r["ref_fn"]), (1, 1, 2))
        self.assertAlmostEqual(r["ref_precision"], 0.5)
        self.assertAlmostEqual(r["ref_recall"], 1 / 3)
        self.assertEqual(r["per_symbol"]["s.f"]["false_positives"], ["m.py:3:0"])

    def test_optional_refs_are_neutral(self):
        labels = json.loads(json.dumps(LABELS))
        labels["symbols"][0]["optional_refs"] = [{"file": "m.py", "line": 2, "token": "x", "nth": 0}]
        r = score(self.root, labels, {"s.f": {"references": [R5, R6, R7, "m.py:2:11"]}}, lang="py")
        self.assertEqual((r["ref_tp"], r["ref_fp"], r["ref_fn"]), (3, 0, 0))

    def alias_labels(self):
        labels = json.loads(json.dumps(LABELS))
        labels["symbols"][0]["alias_refs"] = [{"file": "m.py", "line": 2, "token": "x", "nth": 0}]
        return labels

    def test_alias_ref_counts_in_definition_metrics_and_is_neutral_for_references(self):
        alias = "m.py:2:11"
        res = {"definitions": {R5: D, R6: D, R7: D, alias: D}, "references": [R5, R6, R7]}
        r = score(self.root, self.alias_labels(), {"s.f": res}, lang="py")
        self.assertEqual(
            (r["def_total"], r["def_correct"], r["def_wrong"]),
            (
                4,
                4,
                0,
            ),
        )
        self.assertEqual((r["ref_tp"], r["ref_fp"], r["ref_fn"]), (3, 0, 0))  # omitted alias site: no false negative
        res["references"] = [R5, R6, R7, alias]
        r = score(self.root, self.alias_labels(), {"s.f": res}, lang="py")
        self.assertEqual((r["ref_tp"], r["ref_fp"], r["ref_fn"]), (3, 0, 0))  # reported alias site: no false positive

    def test_alias_ref_that_stops_at_the_alias_is_a_wrong_definition(self):
        alias = "m.py:2:11"
        res = {"definitions": {R5: D, R6: D, R7: D, alias: "m.py:9:9"}, "references": [R5, R6, R7]}
        r = score(self.root, self.alias_labels(), {"s.f": res}, lang="py")
        self.assertEqual((r["def_total"], r["def_correct"], r["def_wrong"]), (4, 3, 1))
        res["definitions"].pop(alias)
        r = score(self.root, self.alias_labels(), {"s.f": res}, lang="py")
        self.assertEqual((r["def_correct"], r["def_wrong"], r["def_unresolved"]), (3, 0, 1))

    def test_alias_refs_must_be_disjoint_and_unique(self):
        for other in ("refs", "optional_refs", "def_alternatives"):
            labels = self.alias_labels()
            labels["symbols"][0][other] = [*labels["symbols"][0].get(other, []), labels["symbols"][0]["alias_refs"][0]]
            with self.assertRaises(ValueError, msg=other):
                validate_labels(self.root, labels)
        dup = self.alias_labels()
        dup["symbols"][0]["alias_refs"] *= 2
        with self.assertRaises(ValueError):
            validate_labels(self.root, dup)
        as_def = self.alias_labels()
        as_def["symbols"][0]["alias_refs"] = [dict(as_def["symbols"][0]["def"])]
        with self.assertRaises(ValueError):
            validate_labels(self.root, as_def)

    def test_missing_symbol_result_counts_everything_missed(self):
        r = self.run_score({}, lang="py")
        self.assertEqual((r["def_unresolved"], r["ref_fn"], r["ref_missing_symbols"]), (3, 3, 1))
        self.assertEqual(r["status"]["ref_precision"], "NO_ANSWERS")

    def test_lang_and_split_filters(self):
        self.assertEqual(self.run_score({}, lang="ts")["def_total"], 1)
        self.assertEqual(self.run_score({}, split="dev")["def_total"], 3)
        self.assertEqual(self.run_score({}, split="heldout")["def_total"], 1)
        self.assertEqual(self.run_score({})["def_total"], 4)
        with self.assertRaises(ValueError):
            self.run_score({}, split="bogus")

    def test_invalid_labels_fail_loudly(self):
        bad_split = json.loads(json.dumps(LABELS))
        bad_split["symbols"][0]["split"] = "held-out"
        with self.assertRaises(ValueError):
            validate_labels(self.root, bad_split)
        missing_split = json.loads(json.dumps(LABELS))
        del missing_split["symbols"][0]["split"]
        with self.assertRaises(ValueError):
            validate_labels(self.root, missing_split)
        overlap = json.loads(json.dumps(LABELS))
        overlap["symbols"][0]["optional_refs"] = [overlap["symbols"][0]["refs"][0]]
        with self.assertRaises(ValueError):
            validate_labels(self.root, overlap)
        dup = json.loads(json.dumps(LABELS))
        dup["symbols"].append(dup["symbols"][0])
        with self.assertRaises(ValueError):
            validate_labels(self.root, dup)


class Utf16Conversion(unittest.TestCase):
    def test_astral_characters_take_two_utf16_units(self):
        line = 'print("😀", größe)'
        cp = line.index("größe")
        self.assertEqual(u16(line, cp), cp + 1)
        self.assertEqual(from_u16(line, u16(line, cp)), cp)

    def test_bmp_text_is_unchanged(self):
        line = "名前 = größe"
        self.assertEqual(u16(line, 5), 5)
        self.assertEqual(from_u16(line, 5), 5)

    def test_emoji_fixture_columns_match_labels(self):
        text = (REAL / "py" / "uni" / "m.py").read_text(encoding="utf-8").split("\n")[8]
        cp = text.index("größe")
        self.assertEqual(u16(text, cp), cp + 1)  # one astral char before the token
        labels = json.loads((REAL / "labels.json").read_text(encoding="utf-8"))
        sym = next(s for s in labels["symbols"] if s["id"] == "py.uni.grosse_global")
        self.assertEqual(resolve(REAL, sym["refs"][0]), f"py/uni/m.py:9:{cp}")


class RealCorpus(unittest.TestCase):
    """Sanity of the committed corpus, not of any analyzer."""

    def setUp(self):
        self.labels = json.loads((REAL / "labels.json").read_text(encoding="utf-8"))

    def test_labels_validate_and_resolve(self):
        validate_labels(REAL, self.labels)

    def test_perfect_predictions_score_one_with_no_free_echo(self):
        res = {}
        for s in self.labels["symbols"]:
            d = resolve(REAL, s["def"])
            refs = [resolve(REAL, r) for r in s["refs"]]
            aliases = [resolve(REAL, r) for r in s.get("alias_refs", [])]
            res[s["id"]] = {"definitions": {o: d for o in [*refs, *aliases]}, "references": refs}
        r = score(REAL, self.labels, res)
        self.assertEqual(r["def_precision"], 1.0)
        self.assertEqual(r["def_coverage"], 1.0)
        self.assertEqual(r["ref_recall"], 1.0)
        self.assertEqual(r["ref_fp"], 0)
        self.assertEqual(r["decl_echo_correct"], 0)


class EngineResultsAdapter(unittest.TestCase):
    """engine_results: fake-engine plumbing tests. A fake engine is NOT accuracy evidence (Gate B stays NOT_RUN)."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / "m.py").write_text(SRC, encoding="utf-8")
        (self.root / "n.ts").write_text("function g(x) {\n  return x;\n}\n", encoding="utf-8")
        (self.root / "u.py").write_text("s = '\U0001f600'; f = 1\nf\n", encoding="utf-8")  # a non-BMP character before `f`
        self.addCleanup(self.tmp.cleanup)

    def loc(self, line, character, file="m.py"):
        return EngineLocation(file, line, character)

    def engine(self, definitions, references, engine_id="FAKE:unit"):
        return ScriptedEngine(engine_id, definitions, references)

    def test_columns_convert_between_utf16_and_code_points(self):
        # `f` in line 1 of u.py is code point 8 but UTF-16 unit 9 (the emoji is a surrogate pair)
        self.assertEqual(to_engine_location(self.root, "u.py:1:8"), EngineLocation("u.py", 1, 9))
        self.assertEqual(to_site(self.root, EngineLocation("u.py", 1, 9)), "u.py:1:8")

    def test_single_candidate_several_candidates_and_abstention(self):
        engine = self.engine(
            {
                ("m.py", 5, 0): [self.loc(1, 4)],
                ("m.py", 6, 0): [self.loc(1, 4), self.loc(1, 4), self.loc(7, 0)],  # a duplicate is deduplicated
                ("m.py", 7, 0): [],
            },
            {("m.py", 1, 4): [self.loc(5, 0)]},
        )
        res = collect_results(self.root, LABELS, engine, lang="py")["s.f"]
        self.assertEqual(res["definitions"][R5], D)
        self.assertEqual(res["definitions"][R6], [D, R7])
        self.assertIsNone(res["definitions"][R7])
        self.assertEqual(res["references"], [R5])

    def test_scoring_adapted_output_matches_hand_computed_counts(self):
        engine = self.engine(
            {("m.py", 5, 0): [self.loc(1, 4)], ("m.py", 6, 0): [self.loc(1, 4)], ("m.py", 7, 0): [self.loc(5, 0)]},
            {("m.py", 1, 4): [self.loc(5, 0), self.loc(6, 0), self.loc(3, 0)]},
        )
        r = score(self.root, LABELS, collect_results(self.root, LABELS, engine, lang="py"), lang="py")
        self.assertEqual((r["def_correct"], r["def_wrong"], r["def_unresolved"]), (2, 1, 0))
        self.assertEqual((r["ref_tp"], r["ref_fp"], r["ref_fn"]), (2, 1, 1))

    def test_unanswered_references_are_null_and_count_as_missing(self):
        res = collect_results(self.root, LABELS, self.engine({}, {}), lang="py")
        self.assertIsNone(res["s.f"]["references"])
        r = score(self.root, LABELS, res, lang="py")
        self.assertEqual((r["ref_missing_symbols"], r["ref_fn"], r["def_unresolved"]), (1, 3, 3))

    def test_split_and_lang_select_symbols(self):
        engine = self.engine({}, {})
        self.assertEqual(set(collect_results(self.root, LABELS, engine)), {"s.f", "s.x"})
        self.assertEqual(set(collect_results(self.root, LABELS, engine, split="heldout")), {"s.x"})
        self.assertEqual(set(collect_results(self.root, LABELS, engine, lang="py")), {"s.f"})
        with self.assertRaises(ValueError):
            collect_results(self.root, LABELS, engine, split="train")

    def test_a_location_outside_the_root_scores_as_wrong_not_as_an_abort(self):
        engine = self.engine({("m.py", 5, 0): [EngineLocation("../typeshed/builtins.pyi", 3, 0)]}, {})
        res = collect_results(self.root, LABELS, engine, lang="py")
        self.assertEqual(res["s.f"]["definitions"][R5], "EXTERNAL:../typeshed/builtins.pyi:3:0")
        self.assertEqual(score(self.root, LABELS, res, lang="py")["def_wrong"], 1)

    def test_external_stub_answer_is_wrong_while_abstaining_is_unresolved(self):
        # ADR-0004 (CIB-24): an external stub location is never an acceptable target; abstaining is.
        engine = self.engine(
            {("m.py", 5, 0): [EngineLocation("../typeshed/builtins.pyi", 3, 0)], ("m.py", 6, 0): [], ("m.py", 7, 0): [self.loc(1, 4)]},
            {},
        )
        r = score(self.root, LABELS, collect_results(self.root, LABELS, engine, lang="py"), lang="py")
        self.assertEqual((r["def_correct"], r["def_wrong"], r["def_unresolved"]), (1, 1, 1))

    def test_a_line_outside_an_in_root_file_is_an_error(self):
        with self.assertRaises(ValueError):
            to_site(self.root, EngineLocation("m.py", 99, 0))

    def test_a_fake_engine_id_must_say_so(self):
        with self.assertRaises(ValueError):
            ScriptedEngine("pyright-overlay", {}, {})

    def test_fake_guard_does_not_trust_the_is_fake_flag_alone(self):
        class Impostor(ScriptedEngine):
            pass

        liar = Impostor("FAKE:liar", {}, {})
        liar.is_fake = False  # overwritten flag; the FAKE: id still blocks run evidence
        with self.assertRaises(ValueError):
            report_run_evidence_id(liar, "run-1")

        class Plain:
            engine_id = "FAKE:plain"
            is_fake = False

        with self.assertRaises(ValueError):
            report_run_evidence_id(Plain(), "run-1")  # type: ignore[arg-type]
        Plain.is_fake = None  # type: ignore[assignment]
        with self.assertRaises(ValueError):
            report_run_evidence_id(Plain(), None)  # type: ignore[arg-type]

        class Real:
            engine_id = "pyright-overlay"
            is_fake = False

        self.assertEqual(report_run_evidence_id(Real(), "run-1"), "run-1")  # type: ignore[arg-type]

    def test_columns_in_a_surrogate_pair_and_past_end_of_line(self):
        self.assertEqual(to_site(self.root, EngineLocation("u.py", 1, 10)), "u.py:1:9")  # inside the pair: snaps to the next code point
        self.assertEqual(to_site(self.root, EngineLocation("u.py", 2, 5)), "u.py:2:1")  # past end of line clamps to its length

    def test_a_fake_run_cannot_carry_run_evidence_and_its_report_is_not_verified(self):
        engine = self.engine({}, {})
        with self.assertRaises(ValueError):
            report_run_evidence_id(engine, "run-123")
        evidence = report_run_evidence_id(engine, None)
        doc = report.build_report(
            self.root,
            LABELS,
            collect_results(self.root, LABELS, engine),
            generated_at="2026-12-05T00:00:00Z",
            engine_id=engine.engine_id,
            labels_artifact_id="test-labels",
            run_evidence_id=evidence,
        )
        self.assertEqual(doc["verification"], "NOT_VERIFIED")
        self.assertTrue(doc["provenance"]["engine_id"].startswith("FAKE:"))


if __name__ == "__main__":
    unittest.main()
