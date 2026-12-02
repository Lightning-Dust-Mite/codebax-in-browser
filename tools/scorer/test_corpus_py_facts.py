import sys
import tempfile
import time
import unittest
import warnings
from pathlib import Path

from corpus_py_facts import nth_of, py_decls, py_facts, py_imports, py_sites, summarize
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


class BodylessParameters(unittest.TestCase):
    SRC = (
        "from typing import Protocol, overload\n"
        "from abc import abstractmethod\n"
        "\n"
        "@overload\n"
        "def f(a: int) -> int: ...\n"
        "@overload\n"
        "def f(a: str) -> str: ...\n"
        "def f(a): return a\n"
        "class A:\n"
        "    @abstractmethod\n"
        "    def m(self, b): ...\n"
        "    def n(self, c): return lambda d: d\n"
        "class P(Protocol):\n"
        "    def q(self, e) -> int: ...\n"
        "    def r(self, g) -> int:\n"
        "        return g\n"
        "class Q:\n"
        "    def s(self, h): ...\n"
        "import typing\n"
        "class G(typing.Protocol[int]):\n"
        "    def u(self, i): ...\n"
        "class H(Protocol):\n"
        "    def v(self, j): pass\n"
        "class K:\n"
        "    @abstractmethod\n"
        "    def w(self, k): return 1\n"
    )

    def flagged(self) -> dict[str, list[bool]]:
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "m.py").write_text(self.SRC, encoding="utf-8")
            facts = py_facts(Path(tmp), ["m.py"])
        out: dict[str, list[bool]] = {}
        for d in facts["decls"]:
            if d["kind"] == "parameter":
                out.setdefault(d["name"], []).append("bodyless_parameter" in d["flags"])
        return out

    def test_overload_abstract_and_protocol_stub_parameters_are_flagged(self) -> None:
        got = self.flagged()
        self.assertEqual(got["a"], [True, True, False])  # two @overload signatures, then the implementation
        self.assertEqual(got["b"], [True])  # @abstractmethod
        self.assertEqual(got["e"], [True])  # Protocol method with a `...` body
        self.assertEqual(got["i"], [True])  # `typing.Protocol[int]` base is a Subscript
        self.assertEqual(got["k"], [True])  # abstract with a real body: flagged by design, counted in the frame stats

    def test_real_bodies_lambdas_and_plain_classes_are_not_flagged(self) -> None:
        got = self.flagged()
        self.assertEqual((got["c"], got["d"], got["g"], got["h"]), ([False], [False], [False], [False]))
        self.assertEqual(got["j"], [False])  # a `pass` body is not a stub by this rule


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


def all_entries(source: str) -> list[str]:
    return [s["token"] for s in py_sites(source, "m.py") if s["kind"] == "all_entry"]


class AllEntries(unittest.TestCase):
    def test_prefixed_literal_does_not_lose_the_file(self) -> None:
        self.assertEqual(all_entries("__all__ = [u'i', 'j']\n"), ["j"])

    def test_implicit_concatenation_gives_no_false_site(self) -> None:
        self.assertEqual(all_entries("__all__ = ['j' 'k', 'm']\n"), ["m"])

    def test_raw_triple_quoted_and_escaped_literals_are_skipped(self) -> None:
        self.assertEqual(all_entries("__all__ = [r'o', '''tri''', 'a\\x62', 'ok']\n"), ["ok"])

    def test_augmented_annotated_extend_append_and_plus_forms(self) -> None:
        src = (
            "__all__: list[str] = ['a']\n"
            "__all__ += ['b']\n"
            "__all__.extend(['c', 'd'])\n"
            "__all__.append('e')\n"
            "__all__ = ['f'] + ['g']\n"
            "__all__ = ('h',)\n"
        )
        self.assertEqual(sorted(all_entries(src)), ["a", "b", "c", "d", "e", "f", "g", "h"])

    def test_non_literal_entries_are_ignored(self) -> None:
        self.assertEqual(all_entries("names = ['x']\n__all__ = names + ['y']\n"), ["y"])


class Scopes(unittest.TestCase):
    def test_global_assignment_binds_the_module_name(self) -> None:
        src = "G = 0\n\n\ndef f():\n    global G\n    G = 3\n    local = 1\n"
        decls = py_decls(src, "m.py")
        inner = [d for d in decls if d["name"] == "G" and d["line"] == 6][0]
        self.assertEqual(inner["scope"], "module")
        self.assertIn("global_decl", inner["flags"])
        local = [d for d in decls if d["name"] == "local"][0]
        self.assertIsInstance(local["scope"], list)

    def test_nonlocal_is_flagged(self) -> None:
        src = "def f():\n    n = 0\n\n    def g():\n        nonlocal n\n        n = 1\n"
        flagged = [d for d in py_decls(src, "m.py") if d["name"] == "n" and d["line"] == 6][0]
        self.assertIn("nonlocal_decl", flagged["flags"])


class Normalisation(unittest.TestCase):
    def test_nfkc_normalised_names_keep_their_raw_spelling(self) -> None:
        src = "class \ufb01x:\n    pass\n\n\ndef \ufb02y(\ufb01le):\n    return \ufb01le\n"
        decls = py_decls(src, "m.py")
        names = {d["name"] for d in decls}
        self.assertEqual(names, {"\ufb01x", "\ufb02y", "\ufb01le"})
        self.assertTrue(all("nfkc_normalized" in d["flags"] for d in decls))
        tokens = {s["token"] for s in py_sites(src, "m.py")}
        self.assertTrue(names <= tokens)


class Performance(unittest.TestCase):
    def test_long_single_line_is_linear_not_quadratic(self) -> None:
        source = "x = [" + ", ".join(f"name{i}" for i in range(4000)) + "]\n"
        started = time.monotonic()
        sites = py_sites(source, "m.py")
        self.assertGreaterEqual(len(sites), 4000)
        self.assertLess(time.monotonic() - started, 3.0)

    def test_facts_record_the_interpreter_version(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "a.py").write_text("x = 1\n", encoding="utf-8")
            self.assertEqual(py_facts(Path(tmp), ["a.py"])["python"], sys.version.split()[0])


class MoreScopes(unittest.TestCase):
    def test_nested_global_does_not_leak_to_the_outer_function(self) -> None:
        src = "def outer():\n    x = 1\n\n    def inner():\n        global x\n        x = 2\n"
        decls = [d for d in py_decls(src, "m.py") if d["name"] == "x"]
        outer_x = [d for d in decls if d["line"] == 2][0]
        inner_x = [d for d in decls if d["line"] == 6][0]
        self.assertNotIn("global_decl", outer_x["flags"])
        self.assertIsInstance(outer_x["scope"], list)
        self.assertEqual(inner_x["scope"], "module")

    def test_def_class_and_import_under_global_bind_module_names(self) -> None:
        src = "def f():\n    global h, K, G\n    def h(): pass\n    class K: pass\n    import G\n"
        by = {d["name"]: d for d in py_decls(src, "m.py") if d["name"] in ("h", "K", "G")}
        for name in ("h", "K", "G"):
            self.assertEqual(by[name]["scope"], "module", name)
            self.assertIn("global_decl", by[name]["flags"], name)


class Marks(unittest.TestCase):
    def test_combining_mark_identifiers_keep_their_raw_spelling(self) -> None:
        src = "e\u0301a = 1\n\n\nclass C\u0301x:\n    pass\n"
        decls = py_decls(src, "m.py")
        names = {d["name"] for d in decls}
        self.assertEqual(names, {"e\u0301a", "C\u0301x"})
        tokens = {s["token"] for s in py_sites(src, "m.py")}
        self.assertTrue(names <= tokens)


class LongLines(unittest.TestCase):
    def test_declarations_on_one_long_line_are_not_quadratic(self) -> None:
        source = "; ".join(f"name{i} = {i}" for i in range(4000)) + "\n"
        started = time.monotonic()
        decls = py_decls(source, "m.py")
        self.assertEqual(len(decls), 4000)
        self.assertLess(time.monotonic() - started, 3.0)

    def test_non_ascii_long_line_is_also_fast(self) -> None:
        source = "\u00e9 = 0; " + "; ".join(f"name{i} = {i}" for i in range(4000)) + "\n"
        started = time.monotonic()
        decls = py_decls(source, "m.py")
        self.assertEqual(len(decls), 4001)
        self.assertLess(time.monotonic() - started, 3.0)


class Quiet(unittest.TestCase):
    def test_invalid_escape_sequences_in_repo_code_raise_no_warnings(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "w.py").write_text(
                "import re\npattern = re.compile('\\d+\\s')\nbad = '\\d'\nname = 1\nf = f\"\\{name}\\d\"\n", encoding="utf-8"
            )
            with warnings.catch_warnings(record=True) as caught:
                warnings.simplefilter("always")
                facts = py_facts(Path(tmp), ["w.py"])
            self.assertEqual([str(w.message) for w in caught if issubclass(w.category, SyntaxWarning)], [])
            self.assertEqual(facts["unparsed"], [])
            self.assertTrue(any(d["name"] == "bad" for d in facts["decls"]))


class NewFlags(unittest.TestCase):
    def test_comprehension_targets_get_their_own_span_scope(self) -> None:
        src = "k = 1\nxs = [k for k in range(3)]\n"
        decls = [d for d in py_decls(src, "m.py") if d["name"] == "k"]
        self.assertEqual(sorted(str(d["scope"]) for d in decls), sorted(["module", "[2, 2]"]))

    def test_for_targets_are_flagged_loop_targets_but_assignments_are_not(self) -> None:
        src = "for i, (j, k) in []:\n    pass\nm = 1\n"
        flags = {d["name"]: d["flags"] for d in py_decls(src, "m.py")}
        for name in ("i", "j", "k"):
            self.assertIn("loop_target", flags[name])
        self.assertNotIn("loop_target", flags["m"])

    def test_reexport_idiom_flags_on_imports(self) -> None:
        src = "from .m import a as a\nfrom . import b\nimport c as d\nfrom x import e\n"
        flags = {d["name"]: d["flags"] for d in py_decls(src, "m.py")}
        self.assertIn("alias_same", flags["a"])
        self.assertIn("relative", flags["a"])
        self.assertIn("relative", flags["b"])
        self.assertNotIn("alias_same", flags["d"])
        self.assertEqual(flags["e"], ["imported"])


class Walrus(unittest.TestCase):
    def test_walrus_in_a_comprehension_binds_in_the_enclosing_function(self) -> None:
        src = "def f(items):\n    total = [x for x in items if (w := x)]\n    return w\n"
        decls = {d["name"]: d for d in py_decls(src, "m.py")}
        self.assertEqual(decls["w"]["scope"], [1, 3])
        self.assertEqual(decls["x"]["scope"], [2, 2])

    def test_walrus_targets_are_flagged_because_they_may_bind_outside_their_span(self) -> None:
        src = "def f(a=(y := 1)):\n    return a\n\n\nprint(y)\n"
        decls = {d["name"]: d for d in py_decls(src, "m.py")}
        self.assertIn("walrus", decls["y"]["flags"])
        self.assertNotIn("walrus", decls["a"]["flags"])


class KeywordArguments(unittest.TestCase):
    def test_keyword_argument_names_are_kwarg_sites_and_other_uses_are_not(self) -> None:
        src = "def f(a, b):\n    return a\n\n\nf(a=1, b=2)\ng = dict(a=3)\nx = a\n"
        kinds = {(s["line"], s["token"]): s["kind"] for s in py_sites(src, "m.py")}
        self.assertEqual(kinds[(5, "a")], "kwarg")
        self.assertEqual(kinds[(5, "b")], "kwarg")
        self.assertEqual(kinds[(6, "a")], "kwarg")
        self.assertEqual(kinds[(2, "a")], "ident")
        self.assertEqual(kinds[(7, "a")], "ident")
        self.assertEqual(kinds[(1, "a")], "ident")  # the parameter declaration itself is not a keyword argument

    def test_double_star_unpacking_is_not_a_keyword_argument_and_unicode_columns_hold(self) -> None:
        src = "f(**opts)\nf('名前', größe=1)\n"
        kinds = {(s["line"], s["token"]): s["kind"] for s in py_sites(src, "m.py")}
        self.assertEqual(kinds[(1, "opts")], "ident")
        self.assertEqual(kinds[(2, "größe")], "kwarg")


class ClassBodyImports(unittest.TestCase):
    def test_import_in_a_class_body_is_flagged_but_function_local_import_is_not(self) -> None:
        src = "def g():\n    import json\n    class C:\n        import os\n    return C\n"
        decls = {d["name"]: d for d in py_decls(src, "m.py")}
        self.assertIn("class_body", decls["os"]["flags"])
        self.assertNotIn("class_body", decls["json"]["flags"])


class Imports(unittest.TestCase):
    SRC = (
        "import os.path as osp\nfrom . import sibling\nfrom ..pkg.mod import (\n    make as build,\n    other,\n)\n"
        "from x import *\nimport a.b\n"
    )

    def test_import_bindings_record_local_original_module_and_level(self) -> None:
        got = {(r["local"], r["orig"], r["module"], r["level"], r["line"], r["col_cp"]) for r in py_imports(self.SRC, "m.py")}
        self.assertEqual(
            got,
            {
                ("osp", None, "os.path", 0, 1, 18),
                ("sibling", "sibling", "", 1, 2, 14),
                ("build", "make", "pkg.mod", 2, 4, 12),
                ("other", "other", "pkg.mod", 2, 5, 4),
                ("a", None, "a.b", 0, 8, 7),
                ("*", "*", "x", 0, 7, 14),
            },
        )


if __name__ == "__main__":
    unittest.main()
