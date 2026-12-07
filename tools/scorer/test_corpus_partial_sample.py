import unittest
from typing import Any

from corpus_partial_sample import (
    CELL_CAP,
    PLAN_ID,
    draw,
    effective_fraction,
    is_synthetic,
    packets,
    seed_for,
    validate_label,
)

DIGEST = "d" * 64
SPLIT: dict[str, Any] = {"assignments": {"o/a": "heldout", "o/b": "dev"}, "split_digest": DIGEST, "assignments_final": True}


def sites(repo: str, n: int, kind: str = "ident", start: int = 0) -> list[dict[str, Any]]:
    return [
        {"repo": repo, "file": f"src/f{i % 3}.ts", "line": i + 1, "col_cp": 4, "kind": kind, "token": "x"} for i in range(start, start + n)
    ]


def good_label(**kw: Any) -> dict[str, Any]:
    label: dict[str, Any] = {
        "site_id": "o/a@src/f0.ts:1:4",
        "split_digest": DIGEST,
        "truth": "definition",
        "def_file": "src/x.ts",
        "def_line": 3,
        "def_col_cp": 0,
        "provenance": {"method": "blind_adjudication", "passes": 2, "blind": True, "real_base_config": True},
    }
    label.update(kw)
    return label


class Draw(unittest.TestCase):
    def test_small_cells_are_taken_whole_with_pi_one(self) -> None:
        s = draw(sites("o/a", 10), SPLIT)
        self.assertEqual(len(s["sites"]), 10)
        self.assertTrue(all(x["pi"] == 1.0 for x in s["sites"]))

    def test_large_cells_are_capped_and_record_pi(self) -> None:
        s = draw(sites("o/a", 600), SPLIT)
        self.assertEqual(len(s["sites"]), CELL_CAP)
        self.assertEqual(s["cells"]["o/a|ident"], {"N": 600, "n": CELL_CAP, "pi": CELL_CAP / 600})
        self.assertAlmostEqual(effective_fraction(s), CELL_CAP / 600)

    def test_deterministic_and_independent_of_input_order(self) -> None:
        data = sites("o/a", 300)
        a = draw(data, SPLIT)
        b = draw(list(reversed(data)), SPLIT)
        self.assertEqual({x["site_id"] for x in a["sites"]}, {x["site_id"] for x in b["sites"]})
        self.assertEqual(a["plan"], PLAN_ID)

    def test_seed_depends_on_the_split_digest(self) -> None:
        self.assertNotEqual(seed_for("a" * 64), seed_for("b" * 64))
        other = {**SPLIT, "split_digest": "e" * 64}
        a = {x["site_id"] for x in draw(sites("o/a", 300), SPLIT)["sites"]}
        b = {x["site_id"] for x in draw(sites("o/a", 300), other)["sites"]}
        self.assertNotEqual(a, b)

    def test_strata_are_per_repo_and_kind_group(self) -> None:
        data = sites("o/a", 5) + sites("o/a", 4, "attr", 100) + sites("o/a", 3, "import_spec", 200)
        s = draw(data, SPLIT)
        self.assertEqual({k: v["N"] for k, v in s["cells"].items()}, {"o/a|ident": 5, "o/a|member": 4, "o/a|import_spec": 3})

    def test_scope_selects_only_its_repositories(self) -> None:
        data = sites("o/a", 4) + sites("o/b", 6)
        self.assertEqual({x["repo"] for x in draw(data, SPLIT)["sites"]}, {"o/a"})
        self.assertEqual({x["repo"] for x in draw(data, SPLIT, scope="dev")["sites"]}, {"o/b"})

    def test_refuses_provisional_split_unless_synthetic(self) -> None:
        provisional = {**SPLIT, "assignments_final": False}
        with self.assertRaises(ValueError):
            draw(sites("o/a", 3), provisional)
        self.assertEqual(len(draw(sites("o/a", 3), provisional, synthetic=True)["sites"]), 3)

    def test_rejects_unknown_repo_kind_and_duplicates(self) -> None:
        with self.assertRaises(ValueError):
            draw(sites("o/zzz", 1), SPLIT)
        with self.assertRaises(ValueError):
            draw(sites("o/a", 1, "weird"), SPLIT)
        with self.assertRaises(ValueError):
            draw(sites("o/a", 1) * 2, SPLIT)

    def test_packets_hide_engine_facing_and_sampling_fields(self) -> None:
        p = packets(draw(sites("o/a", 2), SPLIT), {"o/a": "a" * 40})
        self.assertEqual(len(p), 2)
        for forbidden in ("pi", "stratum", "served", "tier", "target"):
            self.assertTrue(all(forbidden not in x for x in p), forbidden)
        self.assertEqual(p[0]["sha"], "a" * 40)

    def test_is_synthetic(self) -> None:
        self.assertTrue(is_synthetic("Synthetic/rootDirs"))
        self.assertFalse(is_synthetic("o/a"))


class ValidateLabel(unittest.TestCase):
    def test_accepts_a_blind_real_config_label(self) -> None:
        validate_label(good_label(), DIGEST)
        validate_label({**good_label(truth="external"), "def_file": None}, DIGEST)

    def test_rejects_wrong_split_truth_and_incomplete_definitions(self) -> None:
        with self.assertRaises(ValueError):
            validate_label(good_label(split_digest="x"), DIGEST)
        with self.assertRaises(ValueError):
            validate_label(good_label(truth="maybe"), DIGEST)
        with self.assertRaises(ValueError):
            validate_label(good_label(def_line=0), DIGEST)
        with self.assertRaises(ValueError):
            validate_label(good_label(def_file=None), DIGEST)

    def test_rejects_analyzer_derived_non_blind_or_synthetic_config_provenance(self) -> None:
        base = good_label()["provenance"]
        for bad in (
            {**base, "method": "analyzer_output"},
            {**base, "passes": 0},
            {**base, "blind": False},
            {**base, "real_base_config": False},
        ):
            with self.assertRaises(ValueError):
                validate_label(good_label(provenance=bad), DIGEST)
        with self.assertRaises(ValueError):
            validate_label({k: v for k, v in good_label().items() if k != "provenance"}, DIGEST)


if __name__ == "__main__":
    unittest.main()
