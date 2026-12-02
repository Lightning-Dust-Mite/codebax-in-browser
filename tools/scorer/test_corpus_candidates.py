import unittest
from typing import Any

from corpus_candidates import (
    MAX_CANDIDATES,
    PACKET_FORMAT,
    RepoIndex,
    alias_names,
    candidate_sites,
    packet,
    packet_id,
    resolve_module,
    site_key,
    validate_response,
)


def site(file: str, line: int, col: int, token: str = "x", kind: str = "ident") -> dict[str, Any]:
    return {"file": file, "line": line, "col_cp": col, "nth": 0, "token": token, "kind": kind}


def decl(name: str = "x", scope: Any = "module", file: str = "a.py", line: int = 1, col: int = 0) -> dict[str, Any]:
    return {
        "sym_id": f"{file}:{line}:{col}:{name}",
        "name": name,
        "kind": "variable",
        "file": file,
        "line": line,
        "col_cp": col,
        "scope": scope,
        "flags": [],
    }


SITES = [
    site("a.py", 1, 0),
    site("a.py", 3, 4),
    site("b.py", 2, 0),
    site("a.py", 9, 2),
    site("a.py", 5, 1, token="y"),
]


class Candidates(unittest.TestCase):
    def test_module_level_symbol_gets_every_other_site_with_its_name_in_the_repository(self) -> None:
        c = candidate_sites(decl(), RepoIndex(SITES))
        self.assertEqual([(s["file"], s["line"]) for s in c["sites"]], [("a.py", 3), ("a.py", 9), ("b.py", 2)])
        self.assertEqual((c["k"], c["over_cap"], c["scoped"]), (3, False, False))

    def test_the_declaration_site_itself_is_excluded(self) -> None:
        c = candidate_sites(decl(), RepoIndex(SITES))
        self.assertNotIn(("a.py", 1, 0), [(s["file"], s["line"], s["col_cp"]) for s in c["sites"]])

    def test_local_symbols_are_pruned_to_their_own_scope_span_in_their_own_file(self) -> None:
        c = candidate_sites(decl(scope=[1, 5]), RepoIndex(SITES))
        self.assertEqual([(s["file"], s["line"]) for s in c["sites"]], [("a.py", 3)])
        self.assertTrue(c["scoped"])

    def test_a_different_token_is_never_a_candidate(self) -> None:
        c = candidate_sites(decl(name="y", line=5, col=1), RepoIndex(SITES))
        self.assertEqual(c["k"], 0)

    def test_high_fan_out_is_flagged_not_truncated(self) -> None:
        many = [site("a.py", n, 0) for n in range(2, MAX_CANDIDATES + 5)]
        c = candidate_sites(decl(), RepoIndex(many))
        self.assertTrue(c["over_cap"])
        self.assertEqual(c["k"], len(many))
        self.assertEqual(len(c["sites"]), len(many))


def imp(file: str, local: str, orig: str | None, module: str, level: int = 0) -> dict[str, Any]:
    return {"file": file, "line": 1, "col_cp": 0, "local": local, "orig": orig, "module": module, "level": level}


FILES = ["pkg/__init__.py", "pkg/core.py", "pkg/sub/__init__.py", "src/lib/util.py", "app.py"]


class Aliases(unittest.TestCase):
    def test_module_resolution_absolute_relative_and_src_layout(self) -> None:
        self.assertEqual(resolve_module(FILES, "app.py", "pkg.core", 0), {"pkg/core.py"})
        self.assertEqual(resolve_module(FILES, "app.py", "lib.util", 0), {"src/lib/util.py"})
        self.assertEqual(resolve_module(FILES, "pkg/sub/x.py", "core", 2), {"pkg/core.py"})
        self.assertEqual(resolve_module(FILES, "pkg/core.py", "", 1), {"pkg/__init__.py"})
        self.assertEqual(resolve_module(FILES, "app.py", "os.path", 0), set())

    def test_from_import_alias_is_followed_through_a_reexport(self) -> None:
        d = decl(name="make", file="pkg/core.py")
        imports = [imp("pkg/__init__.py", "build", "make", "core", 1), imp("app.py", "b", "build", "pkg")]
        self.assertEqual(alias_names(d, imports, FILES), {("pkg/__init__.py", "build"), ("app.py", "b")})

    def test_same_name_import_and_unrelated_import_add_nothing(self) -> None:
        d = decl(name="make", file="pkg/core.py")
        imports = [imp("app.py", "make", "make", "pkg.core"), imp("app.py", "z", "make", "other.mod")]
        self.assertEqual(alias_names(d, imports, FILES), set())

    def test_non_module_level_declarations_have_no_aliases(self) -> None:
        d = decl(name="make", file="pkg/core.py", scope=[1, 3])
        self.assertEqual(alias_names(d, [imp("app.py", "m", "make", "pkg.core")], FILES), set())

    def test_alias_sites_join_the_candidates_and_are_counted(self) -> None:
        d = decl(name="make", file="pkg/core.py")
        sites = [site("pkg/core.py", 1, 0, "make"), site("app.py", 1, 20, "m"), site("app.py", 4, 0, "m"), site("other.py", 2, 0, "m")]
        c = candidate_sites(d, RepoIndex(sites), [imp("app.py", "m", "make", "pkg.core")], FILES)
        self.assertEqual([(s["file"], s["line"]) for s in c["sites"]], [("app.py", 1), ("app.py", 4)])
        self.assertEqual(c["alias_sites"], 2)

    def test_out_of_scope_prunes_are_counted(self) -> None:
        c = candidate_sites(decl(scope=[1, 5]), RepoIndex(SITES))
        self.assertEqual(c["pruned_out_of_scope"], 2)


class Packets(unittest.TestCase):
    LINES = {"a.py": [f"line {n}" for n in range(1, 12)], "b.py": ["one", "two", "three"]}

    def make(self) -> dict[str, Any]:
        d = decl()
        c = candidate_sites(d, RepoIndex(SITES))
        return packet(d, c["sites"], repo="o/r", sha="a" * 40, tree_hash="t" * 64, seed=7, read_lines=lambda f: self.LINES[f])

    def test_packet_has_the_agreed_shape_and_context(self) -> None:
        p = self.make()
        self.assertEqual(p["format"], PACKET_FORMAT)
        self.assertEqual(p["def"]["context"][0], {"line": 1, "text": "line 1"})
        self.assertEqual([c["line"] for c in p["sites"][0]["context"]], [1, 2, 3, 4, 5])
        self.assertEqual([c["line"] for c in p["sites"][2]["context"]], [1, 2, 3])  # clipped at the file end

    def test_packet_never_leaks_strata_probabilities_or_declaration_kind(self) -> None:
        text = repr(self.make())
        for forbidden in ("stratum", "pi", "inclusion", "kind': 'variable"):
            self.assertNotIn(f"'{forbidden}'", text)
        self.assertNotIn("variable", text)

    def test_packet_id_is_reproducible_and_depends_on_seed_and_symbol(self) -> None:
        self.assertEqual(packet_id(7, "a:1:0:x"), packet_id(7, "a:1:0:x"))
        self.assertNotEqual(packet_id(7, "a:1:0:x"), packet_id(8, "a:1:0:x"))
        self.assertNotEqual(packet_id(7, "a:1:0:x"), packet_id(7, "a:1:0:y"))


class Responses(unittest.TestCase):
    def setUp(self) -> None:
        d = decl()
        self.pkt = packet(
            d,
            candidate_sites(d, RepoIndex(SITES))["sites"],
            repo="o/r",
            sha="a" * 40,
            tree_hash="t" * 64,
            seed=7,
            read_lines=lambda f: ["x"] * 20,
        )
        self.good = {
            "packet_id": self.pkt["packet_id"],
            "labels": {site_key(s["file"], s["line"], s["col_cp"]): "target" for s in self.pkt["sites"]},
            "rationale": "all three use the module variable",
        }

    def test_a_complete_response_is_valid(self) -> None:
        self.assertEqual(validate_response(self.pkt, self.good), [])

    def test_missing_extra_and_invalid_labels_are_reported(self) -> None:
        bad = dict(self.good)
        labels = dict(self.good["labels"])
        removed = next(iter(labels))
        del labels[removed]
        labels["z.py:1:1"] = "target"
        labels[site_key("a.py", 9, 2)] = "maybe"
        bad["labels"] = labels
        problems = validate_response(self.pkt, bad)
        self.assertTrue(any("missing label" in p for p in problems))
        self.assertTrue(any("unknown site" in p for p in problems))
        self.assertTrue(any("invalid label" in p for p in problems))

    def test_wrong_packet_empty_rationale_and_bad_alternatives_are_reported(self) -> None:
        bad = {**self.good, "packet_id": "nope", "rationale": "  ", "def_alternatives": [1]}
        problems = validate_response(self.pkt, bad)
        self.assertIn("packet_id does not match", problems)
        self.assertIn("rationale is required", problems)
        self.assertTrue(any("def_alternatives" in p for p in problems))

    def test_labels_must_be_an_object(self) -> None:
        self.assertTrue(validate_response(self.pkt, {**self.good, "labels": ["target"]}))


if __name__ == "__main__":
    unittest.main()
