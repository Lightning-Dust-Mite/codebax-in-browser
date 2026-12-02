import unittest
from typing import Any

from corpus_classify import PRECEDENCE, FileContext, classify, classify_all, stratum_counts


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

    def test_typescript_declarations_have_no_scope_so_are_never_local(self) -> None:
        d = decl("v", "variable", scope=None, file="m.ts")
        del d["scope"]
        self.assertEqual(one(d), "module_binding")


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


if __name__ == "__main__":
    unittest.main()
