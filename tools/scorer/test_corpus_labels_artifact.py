import copy
import json
import unittest
from pathlib import Path
from typing import Any

import corpus_labels_artifact as art

SHA_A = "a" * 40
SHA_B = "b" * 40


def record(pid: str = "p1", repo: str = "o/r", sha: str = SHA_A, **over: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "packet_id": pid,
        "repo": repo,
        "sha": sha,
        "def": {"file": "m.py", "line": 1, "col_cp": 4, "token": "f"},
        "labels": {"m.py:6:0": "target", "m.py:5:0": "target", "m.py:7:11": "optional", "m.py:2:11": "not_target"},
        "def_alternatives": [],
        "undecidable": ["m.py:7:11"],
        "constructor_sites": ["m.py:5:0"],
        "passes": 2,
    }
    base.update(over)
    return base


def doc(records: list[dict[str, Any]] | None = None, language: str = "Python", split: str = "heldout") -> dict[str, Any]:
    return art.build(records or [record()], language, split, "agent adjudicators (blind)")


class BuildTest(unittest.TestCase):
    def test_document_shape_and_provenance(self) -> None:
        d = doc([record("p2"), record("p1")])
        self.assertEqual(d["format"], "corpus-labels/1")
        self.assertEqual([s["packet_id"] for s in d["symbols"]], ["p1", "p2"])
        self.assertEqual(d["repos"], {"o/r": SHA_A})
        self.assertEqual(d["symbols"][0]["provenance"], {"method": "blind_adjudication", "passes": 2})
        self.assertEqual(list(d["symbols"][0]["labels"]), sorted(d["symbols"][0]["labels"]))

    def test_optional_audit_fields_are_carried_when_present(self) -> None:
        d = doc(
            [
                record(
                    rationale_first_pass="why",
                    resolved_by_third_pass={"m.py:6:0": {"first": "optional", "second": "target", "third": "target"}},
                )
            ]
        )
        self.assertEqual(d["symbols"][0]["rationale_first_pass"], "why")
        self.assertIn("resolved_by_third_pass", d["symbols"][0])
        self.assertNotIn("category", d["symbols"][0])
        self.assertNotIn("kind", d["symbols"][0])  # never defaulted

    def test_kind_recorded_by_the_builder_is_carried(self) -> None:
        d = doc([record(kind="class")])
        self.assertEqual(d["symbols"][0]["kind"], "class")
        self.assertEqual(art.problems(d), [])

    def test_undecidable_flag_on_a_site_decided_otherwise_becomes_a_conflict_record(self) -> None:
        d = doc([record(undecidable=["m.py:7:11", "m.py:6:0"])])
        self.assertEqual(d["symbols"][0]["undecidable"], ["m.py:7:11"])
        self.assertEqual(d["symbols"][0]["undecidable_conflicts"], {"m.py:6:0": "target"})

    def test_bytes_are_deterministic_and_input_order_free(self) -> None:
        a = doc([record("p1"), record("p2")])
        b = doc([record("p2"), record("p1")])
        self.assertEqual(art.canonical_bytes(a), art.canonical_bytes(b))
        self.assertEqual(art.canonical_bytes(a), art.canonical_bytes(json.loads(art.canonical_bytes(a))))
        self.assertTrue(art.canonical_bytes(a).endswith(b"}\n"))

    def test_build_rejects_an_invalid_record(self) -> None:
        with self.assertRaisesRegex(ValueError, "40-character"):
            doc([record(sha="abc")])


class HashTest(unittest.TestCase):
    def test_content_hash_changes_with_any_label(self) -> None:
        a = doc()
        b = copy.deepcopy(a)
        b["symbols"][0]["labels"]["m.py:6:0"] = "optional"
        self.assertNotEqual(art.content_hash(a), art.content_hash(b))

    def test_stale_hash_is_a_problem(self) -> None:
        d = doc()
        d["symbols"][0]["labels"]["m.py:6:0"] = "optional"
        self.assertIn("content_hash does not match the document", art.problems(d))

    def test_corpus_hash_is_order_free_and_sensitive(self) -> None:
        py = doc(language="Python")
        ts = doc([record(repo="o/t")], language="TypeScript")
        self.assertEqual(art.corpus_hash([py, ts]), art.corpus_hash([ts, py]))
        self.assertNotEqual(art.corpus_hash([py, ts]), art.corpus_hash([py]))


def rehash(d: dict[str, Any]) -> dict[str, Any]:
    d["content_hash"] = art.content_hash(d)
    return d


class ValidateTest(unittest.TestCase):
    def broken(self, mutate: Any) -> list[str]:
        d = doc()
        mutate(d)
        return art.problems(rehash(d))

    def test_valid_document_has_no_problems(self) -> None:
        self.assertEqual(art.problems(doc()), [])

    def test_unpinned_sha(self) -> None:
        got = self.broken(lambda d: d["symbols"][0].update(sha="main"))
        self.assertTrue(any("40-character" in p for p in got), got)

    def test_two_shas_for_one_repo(self) -> None:
        def mutate(d: dict[str, Any]) -> None:
            d["symbols"].append({**copy.deepcopy(d["symbols"][0]), "packet_id": "p2", "sha": SHA_B})

        self.assertTrue(any("more than one sha" in p for p in self.broken(mutate)))

    def test_symbol_split_must_match_document(self) -> None:
        self.assertTrue(any("split" in p for p in self.broken(lambda d: d["symbols"][0].update(split="dev"))))

    def test_unknown_label(self) -> None:
        got = self.broken(lambda d: d["symbols"][0]["labels"].update({"m.py:6:0": "yes"}))
        self.assertTrue(any("not one of" in p for p in got), got)

    def test_undecidable_must_be_optional(self) -> None:
        got = self.broken(lambda d: d["symbols"][0].update(undecidable=["m.py:6:0"]))
        self.assertTrue(any("must be labelled optional" in p for p in got), got)

    def test_def_alternative_must_be_not_target(self) -> None:
        got = self.broken(lambda d: d["symbols"][0].update(def_alternatives=["m.py:6:0"]))
        self.assertTrue(any("must be labelled not_target" in p for p in got), got)

    def test_listed_site_must_be_labelled(self) -> None:
        got = self.broken(lambda d: d["symbols"][0].update(constructor_sites=["m.py:9:9"]))
        self.assertTrue(any("not a labelled site" in p for p in got), got)

    def test_site_must_be_repo_relative(self) -> None:
        got = self.broken(lambda d: d["symbols"][0]["labels"].update({"../x.py:1:0": "target"}))
        self.assertTrue(any("repo-relative" in p for p in got), got)

    def test_missing_or_analyzer_provenance_is_rejected(self) -> None:
        self.assertTrue(any("provenance" in p for p in self.broken(lambda d: d["symbols"][0].pop("provenance"))))
        got = self.broken(lambda d: d["symbols"][0]["provenance"].update(method="analyzer"))
        self.assertTrue(any("provenance method" in p for p in got), got)

    def test_symbols_must_be_unique(self) -> None:
        def mutate(d: dict[str, Any]) -> None:
            d["symbols"].append({**copy.deepcopy(d["symbols"][0]), "packet_id": "p1"})

        self.assertTrue(any("unique" in p for p in self.broken(mutate)))

    def test_symbols_must_be_sorted(self) -> None:
        d = doc([record("p1"), record("p2")])
        d["symbols"].reverse()
        self.assertIn("symbols must be sorted by packet_id", art.problems(rehash(d)))

    def test_repos_index_must_match_symbols(self) -> None:
        self.assertTrue(any("repos" in p for p in self.broken(lambda d: d["repos"].update({"x/y": SHA_A}))))

    def test_validate_raises_with_every_problem(self) -> None:
        d = doc()
        d["format"] = "corpus-labels/0"
        with self.assertRaisesRegex(ValueError, "format must be"):
            art.validate(d)


class StrictnessTest(unittest.TestCase):
    """Each check below fails if the corresponding validator rule is removed: documents are built, mutated, then re-hashed."""

    def with_audit(self) -> dict[str, Any]:
        r = record(
            undecidable=["m.py:7:11", "m.py:6:0"],
            def_alternatives=["m.py:2:11"],
            rationale_first_pass="why",
            resolved_by_third_pass={"m.py:6:0": {"first": "optional", "second": "target", "third": "target"}},
            category="plain function and method call",
            adjudicators=["a1", "a2"],
            kind="function",
        )
        return doc([r])

    def bad(self, mutate: Any, needle: str) -> None:
        d = self.with_audit()
        self.assertEqual(art.problems(d), [])
        mutate(d)
        got = art.problems(rehash(d))
        self.assertTrue(any(needle in p for p in got), got)

    def test_unknown_keys_everywhere(self) -> None:
        self.bad(lambda d: d.update(extra=1), "unknown document keys")
        self.bad(lambda d: d["symbols"][0].update(extra=1), "unknown keys")
        self.bad(lambda d: d["symbols"][0]["def"].update(extra=1), "def needs exactly")
        self.bad(lambda d: d["symbols"][0]["provenance"].update(extra=1), "provenance needs exactly")

    def test_def_field_types(self) -> None:
        for key, value in (("line", True), ("line", 1.5), ("line", "x"), ("line", 0), ("col_cp", False), ("col_cp", 2.0), ("col_cp", -1)):
            self.bad(lambda d, k=key, v=value: d["symbols"][0]["def"].update({k: v}), f"def.{key}")
        self.bad(lambda d: d["symbols"][0]["def"].update(file=3), "def.file")
        self.bad(lambda d: d["symbols"][0]["def"].update(token=""), "def.token")

    def test_audit_fields_are_checked(self) -> None:
        self.bad(lambda d: d["symbols"][0].update(rationale_first_pass=5), "rationale_first_pass must be a string")
        self.bad(
            lambda d: d["symbols"][0].update(resolved_by_third_pass={"zz:1:1": {"first": "target", "second": "target", "third": "target"}}),
            "not a labelled",
        )
        self.bad(lambda d: d["symbols"][0].update(resolved_by_third_pass={"m.py:6:0": 1.5}), "needs first, second, third")
        self.bad(lambda d: d["symbols"][0]["resolved_by_third_pass"]["m.py:6:0"].update(third="optional"), "differs from the final label")
        self.bad(lambda d: d["symbols"][0].update(category=""), "category must be")
        self.bad(lambda d: d["symbols"][0].update(kind=""), "kind must be")
        self.bad(lambda d: d["symbols"][0].update(kind=3), "kind must be")
        self.bad(lambda d: d["symbols"][0].update(adjudicators=[]), "adjudicators must be")
        self.bad(lambda d: d["symbols"][0].update(adjudicators=[1]), "adjudicators must be")

    def test_undecidable_conflicts_are_checked(self) -> None:
        self.bad(lambda d: d["symbols"][0].update(undecidable_conflicts={"zz:1:1": "target"}), "not a labelled site")
        self.bad(lambda d: d["symbols"][0].update(undecidable_conflicts={"m.py:6:0": "not_target"}), "final label")
        self.bad(lambda d: d["symbols"][0].update(undecidable_conflicts={"m.py:7:11": "optional"}), "must not be optional")
        self.bad(lambda d: d["symbols"][0].update(undecidable_conflicts={}), "non-empty object")
        self.bad(lambda d: d["symbols"][0].update(undecidable_conflicts={"m.py:6:0": "bogus"}), "final label")

    def test_def_alternatives_conflicts_are_checked(self) -> None:
        self.bad(lambda d: d["symbols"][0].update(def_alternatives_conflicts={"m.py:6:0": "optional"}), "final label")
        self.bad(lambda d: d["symbols"][0].update(def_alternatives_conflicts={"m.py:2:11": "not_target"}), "must not be not_target")

    def test_language_labels_passes_and_constructors(self) -> None:
        self.bad(lambda d: d.update(language="Go"), "language must be")
        self.bad(lambda d: d["symbols"][0].update(labels={}), "labels must be a non-empty object")
        for passes in (0, 4, True):
            self.bad(lambda d, n=passes: d["symbols"][0]["provenance"].update(passes=n), "passes")
        self.bad(lambda d: d["symbols"][0].update(constructor_sites=["m.py:9:9"]), "constructor_sites entry")
        self.bad(lambda d: d["symbols"][0].update(constructor_sites=["m.py:6:0", "m.py:5:0"]), "constructor_sites must be sorted")
        self.bad(lambda d: d["symbols"][0].update(constructor_sites="m.py:5:0"), "constructor_sites must be a list")

    def test_build_raises_value_error_not_key_error(self) -> None:
        incomplete = record()
        del incomplete["def"]["col_cp"]
        with self.assertRaisesRegex(ValueError, "def needs"):
            doc([incomplete])
        missing = record()
        del missing["labels"]
        with self.assertRaisesRegex(ValueError, "missing"):
            doc([missing])

    def test_build_rejects_an_undecidable_site_that_is_not_labelled(self) -> None:
        with self.assertRaisesRegex(ValueError, "not labelled"):
            doc([record(undecidable=["m.py:7:11", "zz.py:1:1"])])


class CorpusTest(unittest.TestCase):
    def test_disjoint_dev_and_heldout_pass(self) -> None:
        art.validate_corpus([doc(split="dev"), doc([record(repo="o/t")], split="heldout")])

    def test_repo_in_both_splits_is_rejected(self) -> None:
        with self.assertRaisesRegex(ValueError, "both dev and heldout"):
            art.validate_corpus([doc(split="dev"), doc(language="TypeScript", split="heldout")])

    def test_repo_with_two_shas_across_documents_is_rejected(self) -> None:
        a = doc([record(repo="o/t")], language="Python")
        b = doc([record(repo="o/t", sha=SHA_B)], language="TypeScript")
        with self.assertRaisesRegex(ValueError, "more than one sha"):
            art.validate_corpus([a, b])

    def test_duplicate_language_split_is_rejected(self) -> None:
        with self.assertRaisesRegex(ValueError, "second document"):
            art.validate_corpus([doc(), doc([record(repo="o/t")])])


class HeldoutCorpusTest(unittest.TestCase):
    """The committed blind-labelled heldout merges convert into valid, deterministic artifacts."""

    def test_committed_heldout_labels_build_valid_documents(self) -> None:
        root = Path(__file__).resolve().parents[2] / "corpus" / "heldout"
        docs = []
        for language in art.LANGUAGES:
            merged = json.loads((root / f"labels-{language}.json").read_text(encoding="utf-8"))
            built = art.build(merged["symbols"], language, "heldout", merged["labelled_by"])
            flipped = art.build(list(reversed(merged["symbols"])), language, "heldout", merged["labelled_by"])
            self.assertEqual(art.canonical_bytes(built), art.canonical_bytes(flipped))
            self.assertEqual(len(built["symbols"]), len(merged["symbols"]))
            docs.append(built)
        art.validate_corpus(docs)
        self.assertEqual(len(art.corpus_hash(docs)), 64)


if __name__ == "__main__":
    unittest.main()
