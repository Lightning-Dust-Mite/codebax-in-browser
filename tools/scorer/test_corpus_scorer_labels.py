import tempfile
import unittest
from pathlib import Path
from typing import Any

from corpus_scorer_labels import locator, site_token, to_scorer_labels, to_scorer_symbol, validate_provenance
from score import resolve, score, validate_labels

SRC = "def f(x):\n    return x\n\n\nf(1)\nf(2)\nC = f(3) + f(4)\n"


def reader(text: str):
    lines = text.split("\n")
    return lambda _file, line: lines[line - 1]


def record(**over: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "packet_id": "p1",
        "repo": "o/r",
        "sha": "abc",
        "def": {"file": "m.py", "line": 1, "col_cp": 4, "token": "f"},
        "labels": {"m.py:5:0": "target", "m.py:6:0": "target", "m.py:7:4": "target", "m.py:7:11": "optional", "m.py:2:11": "not_target"},
        "def_alternatives": [],
        "undecidable": ["m.py:7:11"],
        "constructor_sites": [],
        "passes": 2,
    }
    base.update(over)
    return base


class Locators(unittest.TestCase):
    def test_token_must_start_at_the_column(self) -> None:
        self.assertEqual(site_token("  foo.bar", 6), "bar")
        for col in (0, 3, 20):  # whitespace, inside an identifier, past the end
            with self.assertRaises(ValueError):
                site_token("  foo.bar", col)

    def test_nth_counts_whole_word_matches_on_the_line(self) -> None:
        text = "f(f(1)) + xf(1) + f"
        read = reader(text)
        self.assertEqual(locator(read, "m.py:1:0")["nth"], 0)
        self.assertEqual(locator(read, "m.py:1:2")["nth"], 1)
        self.assertEqual(locator(read, "m.py:1:18")["nth"], 2)  # `xf` is not a whole-word match

    def test_astral_characters_count_as_one_code_point_column(self) -> None:
        text = 'print("😀", größe)'
        col = text.index("größe")
        self.assertEqual(col, 11)  # the emoji is one Python code point, two UTF-16 units
        self.assertEqual(locator(reader(text), f"m.py:1:{col}"), {"file": "m.py", "line": 1, "token": "größe", "nth": 0})

    def test_dollar_identifiers_are_whole_words(self) -> None:
        text = "$x + a$x + $x"
        read = reader(text)
        self.assertEqual([locator(read, f"m.py:1:{c}")["nth"] for c in (0, 11)], [0, 1])
        with self.assertRaises(ValueError):
            locator(read, "m.py:1:6")  # `x` inside `a$x` is not the start of an identifier

    def test_alias_token_differing_from_the_def_token(self) -> None:
        text = "from m import f as h; h(1)"
        loc = locator(reader(text), f"m.py:1:{text.index('h(1)')}")
        self.assertEqual((loc["token"], loc["nth"]), ("h", 1))

    def test_carriage_return_is_not_part_of_the_token_or_the_match(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "m.py").write_bytes(b"f = 1\r\nf\r\n")
            lines = (root / "m.py").read_text(encoding="utf-8").split("\n")
            loc = locator(lambda _f, n: lines[n - 1].rstrip("\r"), "m.py:2:0")
            self.assertEqual(resolve(root, loc), "m.py:2:0")


class Mapping(unittest.TestCase):
    def test_target_optional_and_not_target(self) -> None:
        s = to_scorer_symbol(record(), reader(SRC), "py")
        self.assertEqual((s["id"], s["lang"], s["split"]), ("p1", "py", "heldout"))
        self.assertEqual([(r["line"], r["nth"]) for r in s["refs"]], [(5, 0), (6, 0), (7, 0)])
        self.assertEqual([(r["line"], r["nth"]) for r in s["optional_refs"]], [(7, 1)])
        self.assertNotIn("def_alternatives", s)  # the not_target site is dropped

    def test_constructor_targets_become_neutral(self) -> None:
        s = to_scorer_symbol(record(constructor_sites=["m.py:6:0"]), reader(SRC), "py")
        self.assertEqual([r["line"] for r in s["refs"]], [5, 7])
        self.assertEqual(sorted(r["line"] for r in s["optional_refs"]), [6, 7])  # unchanged: still neutral, pooled metrics ignore it
        self.assertEqual([(r["line"], r["nth"]) for r in s["constructor_refs"]], [(6, 0)])  # additionally listed, separately countable

    def test_no_constructor_sites_means_no_constructor_refs_key(self) -> None:
        self.assertNotIn("constructor_refs", to_scorer_symbol(record(), reader(SRC), "py"))

    def test_constructor_refs_is_a_subset_of_optional_refs_and_skips_not_target(self) -> None:
        # 6:0 is target, 7:11 is optional, 2:11 is not_target: the first two are constructor sites the labels keep, the third is dropped
        s = to_scorer_symbol(record(constructor_sites=["m.py:6:0", "m.py:7:11", "m.py:2:11"]), reader(SRC), "py")
        optional = {(r["line"], r["nth"]) for r in s["optional_refs"]}
        constructors = {(r["line"], r["nth"]) for r in s["constructor_refs"]}
        self.assertEqual(constructors, {(6, 0), (7, 1)})
        self.assertTrue(constructors <= optional)
        self.assertEqual(optional, {(6, 0), (7, 1)})
        self.assertFalse(constructors & {(r["line"], r["nth"]) for r in s["refs"]})

    def test_kind_is_passed_through_only_when_present(self) -> None:
        self.assertEqual(to_scorer_symbol(record(kind="function"), reader(SRC), "py")["kind"], "function")
        self.assertNotIn("kind", to_scorer_symbol(record(), reader(SRC), "py"))  # never invented

    def test_malformed_kind_fails_loudly(self) -> None:
        for kind in ("", 3, ["class"], None):
            with self.assertRaisesRegex(ValueError, "p1: kind must be a non-empty string"):
                to_scorer_symbol(record(kind=kind), reader(SRC), "py")

    def test_def_alternatives_carry_over(self) -> None:
        s = to_scorer_symbol(record(def_alternatives=["m.py:2:11"]), reader(SRC), "py")
        self.assertEqual([(a["line"], a["token"]) for a in s["def_alternatives"]], [(2, "x")])

    def test_def_alternative_that_is_not_not_target_fails_loudly(self) -> None:
        with self.assertRaisesRegex(ValueError, "def_alternatives must be labelled not_target"):
            to_scorer_symbol(record(def_alternatives=["m.py:5:0"]), reader(SRC), "py")

    def test_grouped_by_repo_with_the_matching_reader(self) -> None:
        seen: list[tuple[str, str]] = []

        def read_line_for(repo: str, sha: str):
            seen.append((repo, sha))
            return reader(SRC)

        out = to_scorer_labels([record(), record(packet_id="p2", repo="a/b")], read_line_for, "py")
        self.assertEqual(list(out), ["a/b", "o/r"])
        self.assertEqual(sorted(seen), [("a/b", "abc"), ("o/r", "abc")])

    def test_converted_labels_validate_and_score_against_the_tree(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "m.py").write_text(SRC, encoding="utf-8")
            labels = to_scorer_labels([record()], lambda _r, _s: reader(SRC), "py")["o/r"]
            validate_labels(root, labels)
            d = resolve(root, labels["symbols"][0]["def"])
            refs = [resolve(root, r) for r in labels["symbols"][0]["refs"]]
            res = {"p1": {"definitions": {o: d for o in refs}, "references": refs}}
            self.assertNotIn("constructor_refs", labels["symbols"][0])
            r = score(root, labels, res, split="heldout", lang="py")
            self.assertEqual((r["def_total"], r["def_correct"], r["ref_tp"], r["ref_fp"], r["ref_fn"]), (3, 3, 3, 0, 0))


class Provenance(unittest.TestCase):
    def test_every_converted_symbol_records_blind_adjudication(self) -> None:
        s = to_scorer_symbol(record(), reader(SRC), "py")
        self.assertEqual(s["provenance"], {"method": "blind_adjudication", "passes": 2})

    def test_converted_labels_pass_the_provenance_check(self) -> None:
        validate_provenance(to_scorer_labels([record()], lambda _r, _s: reader(SRC), "py")["o/r"])

    def test_missing_provenance_is_rejected(self) -> None:
        labels = to_scorer_labels([record()], lambda _r, _s: reader(SRC), "py")["o/r"]
        del labels["symbols"][0]["provenance"]
        with self.assertRaisesRegex(ValueError, "p1: provenance is required"):
            validate_provenance(labels)

    def test_analyzer_derived_labels_are_rejected(self) -> None:
        labels = to_scorer_labels([record()], lambda _r, _s: reader(SRC), "py")["o/r"]
        for method in ("analyzer_output", "pyright", "", None):
            labels["symbols"][0]["provenance"] = {"method": method, "passes": 1}
            with self.assertRaisesRegex(ValueError, "p1: provenance method"):
                validate_provenance(labels)

    def test_pass_count_must_be_a_positive_integer(self) -> None:
        labels = to_scorer_labels([record()], lambda _r, _s: reader(SRC), "py")["o/r"]
        for passes in (0, -1, "2", True, None):
            labels["symbols"][0]["provenance"] = {"method": "blind_adjudication", "passes": passes}
            with self.assertRaisesRegex(ValueError, "p1: provenance passes"):
                validate_provenance(labels)

    def test_record_without_a_pass_count_cannot_be_converted(self) -> None:
        rec = record()
        del rec["passes"]
        with self.assertRaises(KeyError):
            to_scorer_symbol(rec, reader(SRC), "py")


if __name__ == "__main__":
    unittest.main()
