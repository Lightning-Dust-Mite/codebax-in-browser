import json
import unittest
from pathlib import Path

from native_panel import definition_pred, parse_panel, references_pred, short_name

EVIDENCE = Path(__file__).resolve().parents[2] / "benchmarks/mvp0/evidence/github-native-main/github_native.json"
F = "src/blinker/base.py"


def real(case_id: str) -> str:
    for rec in json.loads(EVIDENCE.read_text(encoding="utf-8")):
        if rec["id"] == case_id:
            return rec["panelText"]
    raise KeyError(case_id)


class ParseRealPanels(unittest.TestCase):
    def test_method_panel(self):
        p = parse_panel(real("py.self_connect"))
        self.assertEqual((p.kind, p.symbol, p.definition_scope), ("function", "Signal.connect", "In this file"))
        self.assertEqual([e.line for e in p.definitions], [91])
        self.assertEqual(p.reference_count, 6)
        self.assertEqual([e.line for e in p.references], [43, 45, 101, 152, 162, 184])

    def test_import_site_has_no_definition(self):
        p = parse_panel(real("py.import_Signal"))
        self.assertEqual(p.definitions, [])
        self.assertIsNone(p.kind)
        self.assertEqual([e.line for e in p.references], [7, 15])

    def test_import_reference_text_is_kept(self):
        p = parse_panel(real("py.import_Signal"))
        self.assertEqual(p.references[0].text, "from .base import Signal")


class Predictions(unittest.TestCase):
    def test_definition_column_is_zero_based_code_point(self):
        p = parse_panel(real("py.self_connect"))
        self.assertEqual(definition_pred(p, F), f"{F}:91:8")

    def test_import_site_abstains(self):
        p = parse_panel(real("py.import_Signal"))
        self.assertIsNone(definition_pred(p, "src/blinker/__init__.py"))

    def test_references_are_name_based_and_include_docstring_hits(self):
        p = parse_panel(real("py.self_connect"))
        refs = references_pred(p, F)
        assert refs is not None
        # Line 43 is a docstring mention: native lists it, so it is reported (and will score as a false positive).
        self.assertIn(f"{F}:43:", "".join(refs))
        self.assertEqual(len(refs), 6)

    def test_ambiguous_definition_line_abstains(self):
        text = "All symbols\nfunction\n‎f‎\nDefinitionSearch\n‎In this file‎\n3\n    def f(f): pass\nSearch for this symbol"
        self.assertIsNone(definition_pred(parse_panel(text), F))

    def test_other_scope_abstains(self):
        text = "All symbols\nclass\n‎A‎\nDefinitionSearch\n‎In other files‎\n3\nclass A: pass\nSearch for this symbol"
        self.assertIsNone(definition_pred(parse_panel(text), F))

    def test_short_name(self):
        self.assertEqual(short_name("Signal.__init__"), "__init__")
        self.assertEqual(short_name("NamedSignal"), "NamedSignal")


def panel_text(defs: str = "", refs: str = "", header: str = "function\n\u200ef\u200e\n") -> str:
    return f"All symbols\n{header}{defs}{refs}Search for this symbol"


DEF = "DefinitionSearch\n\u200eIn this file\u200e\n3\ndef f(): pass\n"
REFS = "1 ReferencesSearch\n\u200eIn this file\u200e\n5\nf()\n"


class AbstentionAndShape(unittest.TestCase):
    def test_references_abstain_outside_this_file(self):
        other = REFS.replace("In this file", "In other files")
        self.assertIsNone(references_pred(parse_panel(panel_text(DEF, other)), F))
        self.assertEqual(references_pred(parse_panel(panel_text(DEF, REFS)), F), [f"{F}:5:0"])

    def test_references_abstain_without_reference_section(self):
        self.assertIsNone(references_pred(parse_panel(panel_text(DEF)), F))

    def test_several_definitions_return_a_list(self):
        two = DEF + "9\ndef f(): ...\n"
        self.assertEqual(definition_pred(parse_panel(panel_text(two)), F), [f"{F}:3:4", f"{F}:9:4"])

    def test_multiline_entry_text_abstains_instead_of_wrong_column(self):
        defs = "DefinitionSearch\n\u200eIn this file\u200e\n3\nx = (\n    f)\n"
        self.assertIsNone(definition_pred(parse_panel(panel_text(defs)), F))
        refs = "1 ReferencesSearch\n\u200eIn this file\u200e\n5\nx = (\n    f)\n"
        self.assertIsNone(references_pred(parse_panel(panel_text(DEF, refs)), F))


class Rejects(unittest.TestCase):
    def test_truncated_header_raises(self):
        with self.assertRaises(ValueError):
            parse_panel("All symbols")

    def test_oversized_header_raises(self):
        with self.assertRaises(ValueError):
            parse_panel(panel_text(header="a\nb\nc\n"))

    def test_not_a_panel(self):
        with self.assertRaises(ValueError):
            parse_panel("NO PANEL")

    def test_reference_count_mismatch_fails_loudly(self):
        text = "All symbols\n‎X‎\n3 ReferencesSearch\n‎In this file‎\n1\nX\nSearch for this symbol"
        with self.assertRaises(ValueError):
            parse_panel(text)


if __name__ == "__main__":
    unittest.main()
