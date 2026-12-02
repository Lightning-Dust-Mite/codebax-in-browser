import tempfile
import unittest
from pathlib import Path

from corpus_py_facts import nth_of, py_decls, py_facts, py_sites, summarize
from score import resolve

SRC = '''\
"""doc"""
from typing import overload
import os.path as osp
from . import helper as h

__all__ = ["Widget", "make"]


class Widget(Base):
    size = 1

    def area(self, scale):
        total = scale * self.size
        return total

    @overload
    def grow(self, n: int) -> int: ...
    @overload
    def grow(self, n: str) -> str: ...
    def grow(self, n): return n


def make(name="x"):
    label = f"{name}-{Widget}"
    return Widget(label)


emoji = "😀"; größe = make(größe if False else 1)
'''


def by_name(decls: list, name: str) -> list:
    return [d for d in decls if d["name"] == name]


class Decls(unittest.TestCase):
    def setUp(self) -> None:
        self.decls = py_decls(SRC, "m.py")

    def test_function_class_method_and_attribute_kinds(self) -> None:
        self.assertEqual(by_name(self.decls, "Widget")[0]["kind"], "class")
        self.assertEqual(by_name(self.decls, "make")[0]["kind"], "function")
        self.assertEqual(by_name(self.decls, "area")[0]["kind"], "method")
        self.assertEqual(by_name(self.decls, "size")[0]["kind"], "attribute")

    def test_name_position_is_the_identifier_not_the_keyword(self) -> None:
        w = by_name(self.decls, "Widget")[0]
        self.assertEqual((w["line"], w["col_cp"]), (9, 6))
        self.assertEqual(SRC.split("\n")[8][6:12], "Widget")

    def test_overloads_and_bases_are_flagged(self) -> None:
        grows = by_name(self.decls, "grow")
        self.assertEqual(len(grows), 3)
        self.assertEqual(sum("overload" in d["flags"] for d in grows), 2)
        self.assertIn("has_bases", by_name(self.decls, "Widget")[0]["flags"])

    def test_locals_and_parameters_carry_their_function_scope(self) -> None:
        total = by_name(self.decls, "total")[0]
        scale = by_name(self.decls, "scale")[0]
        self.assertEqual(total["kind"], "variable")
        self.assertEqual(scale["kind"], "parameter")
        self.assertIsInstance(total["scope"], list)
        self.assertEqual(by_name(self.decls, "emoji")[0]["scope"], "module")

    def test_import_aliases_bind_the_alias_name(self) -> None:
        self.assertEqual(by_name(self.decls, "osp")[0]["kind"], "import")
        h = by_name(self.decls, "h")[0]
        self.assertEqual(SRC.split("\n")[h["line"] - 1][h["col_cp"] :], "h")
        self.assertEqual(by_name(self.decls, "overload")[0]["flags"], ["imported"])

    def test_columns_are_code_points_after_astral_characters(self) -> None:
        d = by_name(self.decls, "größe")[0]
        line = SRC.split("\n")[d["line"] - 1]
        self.assertEqual(line[d["col_cp"] : d["col_cp"] + 5], "größe")
        self.assertIn("nonbmp_line", d["flags"])


class Sites(unittest.TestCase):
    def setUp(self) -> None:
        self.sites = py_sites(SRC, "m.py")

    def test_keywords_are_not_sites_but_soft_names_and_fstring_names_are(self) -> None:
        tokens = {s["token"] for s in self.sites}
        self.assertNotIn("def", tokens)
        self.assertNotIn("class", tokens)
        self.assertIn("name", tokens)
        fstring_line = [s for s in self.sites if s["line"] == 24 and s["token"] == "Widget"]
        self.assertEqual(len(fstring_line), 1)

    def test_attribute_names_are_marked(self) -> None:
        attr = [s for s in self.sites if s["token"] == "size" and s["line"] == 13][0]
        self.assertEqual(attr["kind"], "attr")

    def test_all_entries_are_sites_at_the_string_content(self) -> None:
        entries = [s for s in self.sites if s["kind"] == "all_entry"]
        self.assertEqual([(e["token"], e["col_cp"]) for e in entries], [("Widget", 12), ("make", 22)])

    def test_every_site_round_trips_through_score_resolve(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "m.py").write_text(SRC, encoding="utf-8")
            for s in self.sites:
                loc = {"file": "m.py", "line": s["line"], "token": s["token"], "nth": s["nth"]}
                self.assertEqual(resolve(Path(tmp), loc), f"m.py:{s['line']}:{s['col_cp']}", s)


class Repo(unittest.TestCase):
    def test_unparsable_files_are_listed_not_dropped(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "ok.py").write_text("x = 1\n", encoding="utf-8")
            (root / "bad.py").write_text("def (:\n", encoding="utf-8")
            (root / "bin.py").write_bytes(b"\xff\xfe\x00bad")
            facts = py_facts(root, ["ok.py", "bad.py", "bin.py"])
            self.assertEqual(facts["unparsed"], ["bad.py", "bin.py"])
            self.assertEqual(summarize(facts)["decls"], 1)

    def test_nth_counts_comment_and_string_matches_like_the_scorer(self) -> None:
        line = 'x = "x"  # x\nx'.split("\n")[0]
        self.assertEqual(nth_of(line, "x", 0), 0)
        self.assertEqual(nth_of(line, "x", 5), 1)
        with self.assertRaises(ValueError):
            nth_of(line, "x", 1)


if __name__ == "__main__":
    unittest.main()
