import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from typing import Any

from corpus_classify import PRECEDENCE, FileContext, classify, classify_all, stratum_counts
from corpus_py_facts import py_facts


def decl(name: str, kind: str, flags: list[str] | None = None, scope: Any = "module", file: str = "m.py", line: int = 1) -> dict[str, Any]:
    return {
        "sym_id": f"{file}:{line}:0:{name}",
        "name": name,
        "kind": kind,
        "file": file,
        "line": line,
        "col_cp": 0,
        "scope": scope,
        "flags": flags or [],
    }


def site(token: str, kind: str, file: str = "m.py") -> dict[str, Any]:
    return {"file": file, "line": 1, "col_cp": 0, "nth": 0, "token": token, "kind": kind}


def one(d: dict[str, Any], decls: list[dict[str, Any]] | None = None, sites: list[dict[str, Any]] | None = None) -> str:
    return classify(d, FileContext(decls if decls is not None else [d], sites or []))


class Precedence(unittest.TestCase):
    def test_each_stratum_is_reachable(self) -> None:
        self.assertEqual(one(decl("a", "variable", ["nonbmp_line"])), "nonbmp")
        self.assertEqual(one(decl("f", "function", ["overload"])), "overload")
        self.assertEqual(one(decl("x", "import", ["imported"]), sites=[site("x", "all_entry")]), "reexport")
        self.assertEqual(one(decl("t", "import"), sites=[site("t", "export_spec")]), "reexport")
        self.assertEqual(one(decl("d", "function", ["decorated"])), "decorated")
        self.assertEqual(one(decl("C", "class")), "class")
        self.assertEqual(one(decl("i", "import", ["imported"])), "imported")
        self.assertEqual(one(decl("m", "method")), "member")
        self.assertEqual(one(decl("f", "function")), "function")
        self.assertEqual(one(decl("v", "variable", scope=[3, 9])), "local")
        self.assertEqual(one(decl("V", "variable")), "module_binding")
        self.assertEqual(one(decl("o", "object_property", scope=[2, 4], file="m.ts")), "object_property")
        self.assertEqual(one(decl("z", "weird")), "other")

    def test_rarest_wins(self) -> None:
        self.assertEqual(one(decl("C", "class", ["decorated", "nonbmp_line"])), "nonbmp")
        self.assertEqual(one(decl("C", "class", ["decorated"])), "decorated")
        self.assertEqual(one(decl("f", "function", ["decorated", "overload"])), "overload")

    def test_shadowing_is_a_local_hiding_a_module_level_name_in_the_same_file(self) -> None:
        module_x = decl("x", "variable", line=1)
        local_x = decl("x", "variable", scope=[3, 9], line=4)
        self.assertEqual(one(local_x, [module_x, local_x]), "shadowed")
        other_file = decl("x", "variable", file="n.py", line=1)
        self.assertEqual(one(local_x, [other_file, local_x]), "local")

    def test_repeated_parameter_names_are_not_shadowing(self) -> None:
        a = decl("self", "parameter", scope=[1, 3], line=1)
        b = decl("self", "parameter", scope=[5, 7], line=5)
        self.assertEqual(one(a, [a, b]), "local")

    def test_a_declaration_without_a_scope_is_a_module_binding(self) -> None:
        d = decl("v", "variable", file="m.ts")
        del d["scope"]
        self.assertEqual(one(d), "module_binding")

    def test_typescript_function_locals_are_local_and_can_shadow(self) -> None:
        top = decl("v", "variable", file="m.ts", line=1)
        loc = decl("v", "variable", scope=[3, 6], file="m.ts", line=4)
        arg = decl("a", "parameter", scope=[3, 6], file="m.ts", line=3)
        self.assertEqual(one(loc, [top, loc]), "shadowed")
        self.assertEqual(one(arg, [top, loc, arg]), "local")

    def test_inner_scope_hiding_an_enclosing_function_name_is_shadowed(self) -> None:
        outer = decl("x", "variable", scope=[1, 9], line=2)
        inner = decl("x", "variable", scope=[4, 6], line=5)
        sibling = decl("x", "variable", scope=[11, 13], line=12)
        decls = [outer, inner, sibling]
        self.assertEqual(one(inner, decls), "shadowed")
        self.assertEqual(one(outer, decls), "local")
        self.assertEqual(one(sibling, decls), "local")

    def test_equal_spans_are_one_scope_not_shadowing(self) -> None:
        a = decl("x", "variable", scope=[1, 5], line=2)
        b = decl("x", "variable", scope=[1, 5], line=3)
        self.assertEqual(one(a, [a, b]), "local")

    def test_module_level_loop_targets_do_not_make_locals_shadowed(self) -> None:
        loop = decl("i", "variable", ["loop_target"], line=1)
        local = decl("i", "parameter", scope=[3, 5], line=3)
        self.assertEqual(one(local, [loop, local]), "local")

    def test_reexport_idioms(self) -> None:
        self.assertEqual(one(decl("x", "reexport", file="m.ts")), "reexport")
        self.assertEqual(one(decl("x", "import", ["imported", "alias_same"])), "reexport")
        init = decl("rel", "import", ["imported", "relative"], file="pkg/__init__.py")
        self.assertEqual(one(init), "reexport")
        not_init = decl("rel", "import", ["imported", "relative"], file="pkg/mod.py")
        self.assertEqual(one(not_init), "imported")

    def test_constructor_parameter_properties_are_members(self) -> None:
        self.assertEqual(one(decl("p", "parameter", ["parameter_property"], scope=[1, 3], file="m.ts")), "member")


class Review(unittest.TestCase):
    def test_only_lexical_bindings_can_shadow(self) -> None:
        module_name = decl("name", "variable", file="m.ts", line=1)
        member = decl("name", "object_property", scope=[3, 6], file="m.ts", line=4)
        param = decl("name", "parameter", scope=[3, 6], file="m.ts", line=3)
        self.assertEqual(one(member, [module_name, member]), "object_property")
        self.assertEqual(one(param, [module_name, param]), "shadowed")
        outer = decl("id", "parameter", scope=[1, 9], file="m.ts", line=1)
        method = decl("id", "method", scope=[3, 5], file="m.ts", line=3)
        self.assertEqual(one(method, [outer, method]), "member")

    def test_bodyless_parameters_get_their_own_stratum(self) -> None:
        p = decl("a", "parameter", ["bodyless_parameter"], scope=[1, 1], file="m.ts")
        self.assertEqual(one(p), "bodyless_parameter")

    def test_type_level_parameters_get_their_own_stratum(self) -> None:
        d = decl("cb", "parameter", ["type_level"], scope="module", file="m.ts")
        self.assertEqual(one(d), "type_level")

    def test_touching_spans_are_not_nested(self) -> None:
        a = decl("x", "variable", scope=[1, 5], line=2)
        b = decl("x", "variable", scope=[5, 9], line=6)
        self.assertEqual(one(b, [a, b]), "local")
        inner = decl("x", "variable", scope=[2, 4], line=3)
        self.assertEqual(one(inner, [a, inner]), "shadowed")


class Batch(unittest.TestCase):
    def test_counts_include_empty_strata_in_fixed_order(self) -> None:
        decls = [decl("C", "class"), decl("f", "function", line=2)]
        counts = stratum_counts(classify_all(decls, []))
        self.assertEqual(list(counts), list(PRECEDENCE))
        self.assertEqual((counts["class"], counts["function"], counts["local"]), (1, 1, 0))

    def test_duplicate_symbol_ids_are_rejected(self) -> None:
        with self.assertRaises(ValueError):
            classify_all([decl("a", "variable"), decl("a", "variable")], [])

    def test_unknown_stratum_is_rejected(self) -> None:
        with self.assertRaises(ValueError):
            stratum_counts({"x": "bogus"})


PY_SRC = """\
from . import rel
from .m import thing as thing
import os

__all__ = ["exported"]

k = 1
for i in range(3):
    pass


def exported(a, b):
    k = [k for k in range(a)]
    i = a

    def inner(a):
        return a

    return k, i, inner, os, b


class C:
    def m(self):
        self.x = 1
"""


class Integration(unittest.TestCase):
    """Producer output through the stratifier, so the two cannot drift apart (the TypeScript scope gap was found this way)."""

    def test_python_facts_flow_through_the_classifier(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "pkg").mkdir()
            (Path(tmp) / "pkg" / "__init__.py").write_text(PY_SRC, encoding="utf-8")
            facts = py_facts(Path(tmp), ["pkg/__init__.py"])
        strata = classify_all(facts["decls"], facts["sites"])
        by = {}
        for d in facts["decls"]:
            by.setdefault(d["name"], []).append(strata[d["sym_id"]])
        self.assertEqual(by["rel"], ["reexport"])
        self.assertEqual(by["thing"], ["reexport"])
        self.assertEqual(by["os"], ["imported"])
        self.assertEqual(by["C"], ["class"])
        self.assertEqual(by["exported"], ["function"])
        self.assertIn("shadowed", by["k"])  # the comprehension variable hides module-level k
        self.assertEqual(by["i"].count("shadowed"), 0)  # module-level `for i` is a throwaway target
        self.assertEqual(by["inner"], ["function"])  # a nested function is still a function
        self.assertEqual(sorted(by["a"]), ["local", "shadowed"])  # inner(a) hides the enclosing a
        self.assertTrue(set(strata.values()) <= set(PRECEDENCE))

    @unittest.skipUnless(os.environ.get("TS_MODULE_DIR"), "needs TS_MODULE_DIR (TypeScript 5.x); reported as skipped, never passed")
    def test_typescript_facts_flow_through_the_classifier(self) -> None:
        src = (
            "const top = 1;\n"
            "export function f(top: number) {\n"
            "  const inner = top;\n"
            "  return inner;\n"
            "}\n"
            "class K { constructor(private p: number) {} }\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "m.ts").write_text(src, encoding="utf-8")
            (Path(tmp) / "files.json").write_text(json.dumps(["m.ts"]), encoding="utf-8")
            script = Path(__file__).resolve().parent / "ts_facts.ts"
            out = subprocess.run(["node", str(script), tmp, str(Path(tmp) / "files.json")], capture_output=True, text=True, check=True)
        facts = json.loads(out.stdout)
        strata = classify_all(facts["decls"], facts["sites"])
        by = {d["name"]: strata[d["sym_id"]] for d in facts["decls"]}
        self.assertEqual(by["inner"], "local")
        self.assertEqual(by["p"], "member")
        self.assertEqual(by["K"], "class")
        shadowing = [strata[d["sym_id"]] for d in facts["decls"] if d["name"] == "top"]
        self.assertEqual(sorted(shadowing), ["module_binding", "shadowed"])


if __name__ == "__main__":
    unittest.main()
