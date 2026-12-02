import unittest
from typing import Any

from corpus_candidates import (
    MAX_CANDIDATES,
    PACKET_FORMAT,
    ImportGraph,
    RepoIndex,
    candidate_sites,
    load_response,
    packet,
    packet_id,
    prunable,
    resolve_module,
    resolve_ts_module,
    site_key,
    validate_response,
)


def site(file: str, line: int, col: int, token: str = "x", kind: str = "ident") -> dict[str, Any]:
    return {"file": file, "line": line, "col_cp": col, "nth": 0, "token": token, "kind": kind}


def decl(
    name: str = "x",
    scope: Any = "module",
    file: str = "a.py",
    line: int = 1,
    col: int = 0,
    kind: str = "variable",
    flags: tuple[str, ...] = (),
) -> dict[str, Any]:
    return {
        "sym_id": f"{file}:{line}:{col}:{name}",
        "name": name,
        "kind": kind,
        "file": file,
        "line": line,
        "col_cp": col,
        "scope": scope,
        "flags": list(flags),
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

    def test_scope_boundaries_are_inclusive_and_sites_before_the_span_are_cut(self) -> None:
        sites = [site("a.py", 1, 3), site("a.py", 2, 0), site("a.py", 4, 0), site("a.py", 5, 0)]
        c = candidate_sites(decl(scope=[2, 4], line=3, col=9), RepoIndex(sites))
        self.assertEqual([s["line"] for s in c["sites"]], [2, 4])

    def test_only_the_declaration_site_itself_is_excluded(self) -> None:
        sites = [site("a.py", 1, 0), site("a.py", 1, 8), site("b.py", 1, 0)]
        c = candidate_sites(decl(), RepoIndex(sites))
        self.assertEqual([(s["file"], s["col_cp"]) for s in c["sites"]], [("a.py", 8), ("b.py", 0)])

    def test_over_cap_starts_above_the_cap(self) -> None:
        at = [site("a.py", n, 0) for n in range(2, MAX_CANDIDATES + 2)]
        self.assertFalse(candidate_sites(decl(), RepoIndex(at))["over_cap"])
        self.assertTrue(candidate_sites(decl(), RepoIndex([*at, site("a.py", 999, 0)]))["over_cap"])

    def test_only_plain_locals_are_pruned_so_escaping_names_keep_every_candidate(self) -> None:
        self.assertTrue(prunable(decl(scope=[1, 5])))
        self.assertTrue(prunable(decl(scope=[1, 5], kind="import")))
        self.assertFalse(prunable(decl()))  # module scope
        self.assertFalse(prunable(decl(scope=[1, 5], flags=("nonlocal_decl",))))  # visible in the enclosing function
        self.assertFalse(prunable(decl(scope=[1, 5], flags=("parameter_property",))))  # `this.x` outside the constructor
        for flag in ("parameter_binding", "walrus", "class_body", "namespace_member"):
            self.assertFalse(prunable(decl(scope=[1, 5], flags=(flag,))), flag)
        self.assertTrue(prunable(decl(scope=[1, 5], kind="parameter")))  # plain parameter: span plus kwarg sites
        for kind in ("class", "function", "method", "attribute"):
            self.assertFalse(prunable(decl(scope=[1, 5], kind=kind)), kind)

    def test_nonlocal_candidates_outside_the_inner_function_are_kept(self) -> None:
        sites = [site("a.py", 2, 4), site("a.py", 5, 8), site("a.py", 7, 11)]
        c = candidate_sites(decl(scope=[3, 5], line=5, col=8, flags=("nonlocal_decl",)), RepoIndex(sites))
        self.assertEqual([s["line"] for s in c["sites"]], [2, 7])

    def test_a_parameter_keeps_keyword_argument_sites_anywhere_but_not_other_outside_sites(self) -> None:
        sites = [
            site("a.py", 2, 4),  # inside the function span
            site("b.py", 9, 4, kind="kwarg"),  # f(x=1) elsewhere: names the parameter
            site("a.py", 90, 0),  # unrelated plain use of the same name
            site("c.py", 3, 0, kind="attr"),
        ]
        c = candidate_sites(decl(scope=[1, 5], line=1, col=9, kind="parameter"), RepoIndex(sites))
        self.assertEqual([(s["file"], s["line"]) for s in c["sites"]], [("a.py", 2), ("b.py", 9)])

    def test_a_plain_local_variable_does_not_keep_kwarg_sites(self) -> None:
        sites = [site("b.py", 9, 4, kind="kwarg")]
        self.assertEqual(candidate_sites(decl(scope=[1, 5]), RepoIndex(sites))["k"], 0)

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
        self.assertEqual(ImportGraph(imports, FILES).alias_names(d), {("pkg/__init__.py", "build"), ("app.py", "b")})

    def test_same_name_import_and_unrelated_import_add_nothing(self) -> None:
        d = decl(name="make", file="pkg/core.py")
        imports = [imp("app.py", "make", "make", "pkg.core"), imp("app.py", "z", "make", "other.mod")]
        self.assertEqual(ImportGraph(imports, FILES).alias_names(d), set())

    def test_star_reexport_links_the_package_name_to_the_defining_module(self) -> None:
        d = decl(name="make", file="pkg/core.py")
        imports = [imp("pkg/__init__.py", "*", "*", "core", 1), imp("app.py", "build", "make", "pkg")]
        self.assertEqual(ImportGraph(imports, FILES).alias_names(d), {("app.py", "build")})

    def test_mutual_reexports_terminate(self) -> None:
        d = decl(name="make", file="pkg/core.py")
        imports = [
            imp("pkg/__init__.py", "a", "make", "core", 1),
            imp("pkg/core.py", "make", "a", "pkg"),  # cycle back to the definition file
            imp("app.py", "z", "a", "pkg"),
        ]
        self.assertEqual(ImportGraph(imports, FILES).alias_names(d), {("pkg/__init__.py", "a"), ("app.py", "z")})

    def test_non_module_level_declarations_have_no_aliases(self) -> None:
        d = decl(name="make", file="pkg/core.py", scope=[1, 3])
        self.assertEqual(ImportGraph([imp("app.py", "m", "make", "pkg.core")], FILES).alias_names(d), set())

    def test_alias_sites_join_the_candidates_and_are_counted(self) -> None:
        d = decl(name="make", file="pkg/core.py")
        sites = [site("pkg/core.py", 1, 0, "make"), site("app.py", 1, 20, "m"), site("app.py", 4, 0, "m"), site("other.py", 2, 0, "m")]
        c = candidate_sites(d, RepoIndex(sites), ImportGraph([imp("app.py", "m", "make", "pkg.core")], FILES))
        self.assertEqual([(s["file"], s["line"]) for s in c["sites"]], [("app.py", 1), ("app.py", 4)])
        self.assertEqual(c["alias_sites"], 2)

    def test_out_of_scope_prunes_are_counted(self) -> None:
        c = candidate_sites(decl(scope=[1, 5]), RepoIndex(SITES))
        self.assertEqual(c["pruned_out_of_scope"], 2)


TS_FILES = ["src/make.ts", "src/index.ts", "src/app.tsx", "lib/util/index.ts", "src/types.d.ts", "src/esm.ts"]


def ts_imp(file: str, local: str, orig: str | None, module: str) -> dict[str, Any]:
    return {"file": file, "line": 1, "col_cp": 0, "local": local, "orig": orig, "module": module}


def ts_graph(imports: list[dict[str, Any]]) -> ImportGraph:
    return ImportGraph(imports, TS_FILES, lambda files, importer, spec, _level: resolve_ts_module(files, importer, spec))


class TypeScriptAliases(unittest.TestCase):
    def test_relative_specifiers_resolve_to_files_and_bare_ones_to_nothing(self) -> None:
        self.assertEqual(resolve_ts_module(TS_FILES, "src/app.tsx", "./make"), {"src/make.ts"})
        self.assertEqual(resolve_ts_module(TS_FILES, "src/app.tsx", "../lib/util"), {"lib/util/index.ts"})
        self.assertEqual(resolve_ts_module(TS_FILES, "src/app.tsx", "./esm.js"), {"src/esm.ts"})
        self.assertEqual(resolve_ts_module(TS_FILES, "src/app.tsx", "./types"), {"src/types.d.ts"})
        self.assertEqual(resolve_ts_module(TS_FILES, "src/app.tsx", "react"), set())
        self.assertEqual(resolve_ts_module(TS_FILES, "src/app.tsx", "@/make"), set())
        self.assertEqual(resolve_ts_module(TS_FILES, "src/app.tsx", "../../outside"), set())
        self.assertEqual(resolve_ts_module(TS_FILES, "src/app.tsx", "./make.ts"), {"src/make.ts"})
        self.assertEqual(resolve_ts_module(TS_FILES, "src/app.tsx", "./types.d.ts"), {"src/types.d.ts"})

    def test_the_repository_root_resolves_to_its_index(self) -> None:
        files = ["index.ts", "a/index.ts", "a/q.ts"]
        self.assertEqual(resolve_ts_module(files, "main.ts", "."), {"index.ts"})
        self.assertEqual(resolve_ts_module(files, "main.ts", "./"), {"index.ts"})
        self.assertEqual(resolve_ts_module(files, "a/q.ts", ".."), {"index.ts"})
        self.assertEqual(resolve_ts_module(files, "a/q.ts", "."), {"a/index.ts"})

    def test_a_local_default_export_of_an_identifier_reaches_default_importers(self) -> None:
        d = decl(name="X", file="src/make.ts")
        graph = ts_graph([ts_imp("src/make.ts", "default", "X", "./make"), ts_imp("src/app.tsx", "Y", "default", "./make")])
        self.assertEqual(graph.alias_names(d), {("src/app.tsx", "Y")})

    def test_named_alias_is_followed_through_a_reexport_chain(self) -> None:
        d = decl(name="make", file="src/make.ts")
        graph = ts_graph([ts_imp("src/index.ts", "build", "make", "./make"), ts_imp("src/app.tsx", "b", "build", "./index")])
        self.assertEqual(graph.alias_names(d), {("src/index.ts", "build"), ("src/app.tsx", "b")})

    def test_default_export_is_bound_under_any_local_name_and_star_reexports_keep_the_name(self) -> None:
        d = decl(name="make", file="src/make.ts", kind="function", flags=("default_export",))
        graph = ts_graph([ts_imp("src/index.ts", "*", "*", "./make"), ts_imp("src/app.tsx", "whatever", "default", "./make")])
        self.assertEqual(graph.alias_names(d), {("src/app.tsx", "whatever")})
        plain = decl(name="make", file="src/make.ts", kind="function")
        self.assertEqual(graph.alias_names(plain), set())  # not a default export: `import whatever from` is another symbol

    def test_namespace_imports_and_unresolved_modules_add_nothing(self) -> None:
        d = decl(name="make", file="src/make.ts")
        graph = ts_graph([ts_imp("src/app.tsx", "ns", None, "./make"), ts_imp("src/app.tsx", "m", "make", "some-package")])
        self.assertEqual(graph.alias_names(d), set())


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
        for forbidden in ("stratum", "pi", "inclusion", "kind", "scope", "flags", "nth", "site_kind", "variable"):
            self.assertNotIn(f"'{forbidden}'", text)
        self.assertNotIn("variable", text)
        self.assertEqual(set(self.make()["sites"][0]), {"file", "line", "col_cp", "token", "context"})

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

    def test_alternatives_must_be_site_keys_and_members_of_the_snapshot_when_known(self) -> None:
        self.assertTrue(validate_response(self.pkt, {**self.good, "def_alternatives": ["hello"]}))
        ok = {**self.good, "def_alternatives": ["a.py:3:4"]}
        self.assertEqual(validate_response(self.pkt, ok), [])
        self.assertEqual(validate_response(self.pkt, ok, known_sites={"a.py:3:4"}), [])
        self.assertTrue(any("not a site" in p for p in validate_response(self.pkt, ok, known_sites={"a.py:9:9"})))

    def test_site_keys_must_be_well_formed_and_the_packet_format_is_pinned(self) -> None:
        for bad in ("a.py:0:1", "a.py:1", "a.py:1:x", ":1:1", "a.py:01:1", "a.py:1:1\n"):
            self.assertTrue(validate_response(self.pkt, {**self.good, "def_alternatives": [bad]}), bad)
        self.assertEqual(self.pkt["format"], "corpus-adjudication-packet/1")
        self.assertEqual(len(self.pkt["packet_id"]), 16)

    def test_non_object_response_is_reported_not_raised(self) -> None:
        self.assertEqual(validate_response(self.pkt, ["x"]), ["response must be an object"])  # type: ignore[arg-type]

    def test_duplicate_keys_in_a_response_are_rejected_at_load(self) -> None:
        with self.assertRaises(ValueError):
            load_response('{"labels": {"a.py:1:0": "target", "a.py:1:0": "not_target"}}')
        self.assertEqual(load_response('{"a": 1}'), {"a": 1})

    def test_labels_must_be_an_object(self) -> None:
        self.assertTrue(validate_response(self.pkt, {**self.good, "labels": ["target"]}))


if __name__ == "__main__":
    unittest.main()


class EndToEndPrunedParameters(unittest.TestCase):
    """Extractor output through `candidate_sites`: a parameter's references outside its span must survive."""

    @staticmethod
    def candidates(src: str, name: str) -> list[tuple[int, str]]:
        from corpus_py_facts import py_decls, py_sites

        decls = [d for d in py_decls(src, "m.py") if d["name"] == name and d["kind"] == "parameter"]
        index = RepoIndex(py_sites(src, "m.py"))
        return [(s["line"], s["kind"]) for d in decls for s in candidate_sites(d, index)["sites"]]

    def test_lambda_parameter_in_a_decorator_keeps_its_body_reference(self) -> None:
        self.assertEqual(self.candidates("@deco(lambda a: a + 1)\ndef f(): pass\n", "a"), [(1, "ident")])

    def test_multiline_decorator_lambda_and_nested_decorated_function(self) -> None:
        self.assertEqual(self.candidates("@deco(\n    lambda a:\n        a + 1)\ndef f(): pass\n", "a"), [(3, "ident")])
        self.assertEqual(self.candidates("def outer():\n    @deco(lambda a: a)\n    def g(): pass\n", "a"), [(2, "ident")])

    def test_keyword_argument_outside_the_function_is_kept_and_plain_outside_use_is_cut(self) -> None:
        src = "def f(a):\n    return a\n\n\nf(a=1)\nx = a\n"
        self.assertEqual(self.candidates(src, "a"), [(2, "ident"), (5, "kwarg")])
