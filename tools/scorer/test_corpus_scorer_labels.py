import tempfile
import unittest
from pathlib import Path
from typing import Any

from corpus_scorer_labels import locator, site_token, to_scorer_labels, to_scorer_symbol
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
        self.assertEqual(locator(reader(text), f"m.py:1:{col}")["token"], "größe")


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
        self.assertEqual(sorted(r["line"] for r in s["optional_refs"]), [6, 7])

    def test_def_alternatives_carry_over(self) -> None:
        s = to_scorer_symbol(record(def_alternatives=["m.py:2:11"]), reader(SRC), "py")
        self.assertEqual([(a["line"], a["token"]) for a in s["def_alternatives"]], [(2, "x")])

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
            r = score(root, labels, res, split="heldout", lang="py")
            self.assertEqual((r["def_total"], r["def_correct"], r["ref_tp"], r["ref_fp"], r["ref_fn"]), (3, 3, 3, 0, 0))


if __name__ == "__main__":
    unittest.main()
