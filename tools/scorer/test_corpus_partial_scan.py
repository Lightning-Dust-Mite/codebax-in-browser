import json
import tempfile
import unittest
from pathlib import Path

from corpus_partial_frame import CANDIDATE_UNVERIFIED
from corpus_partial_scan import jsonc_loads, record_from_tree, scan_admitted

SHA = "a" * 40


class Jsonc(unittest.TestCase):
    def test_comments_trailing_commas_and_bom(self) -> None:
        text = '﻿{\n // c\n "extends": "@x/base", /* b */ "a": ["u//rl", "q\\"/*x*/",],\n}'
        self.assertEqual(jsonc_loads(text), {"extends": "@x/base", "a": ["u//rl", 'q"/*x*/']})

    def test_invalid_json_raises_value_error(self) -> None:
        with self.assertRaises(ValueError):
            jsonc_loads("{ nope")


class Tree(unittest.TestCase):
    def make(self, files: dict[str, str]) -> Path:
        root = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: __import__("shutil").rmtree(root, ignore_errors=True))
        for rel, text in files.items():
            p = root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(text, encoding="utf-8")
        return root

    def test_record_lists_extends_and_failures_and_ignores_node_modules(self) -> None:
        tree = self.make(
            {
                "tsconfig.json": '{"extends": ["./a.json", "@x/base"]}',
                "sub/tsconfig.app.json": '{"extends": "./../tsconfig.json"}',
                "bad/tsconfig.json": "{",
                "node_modules/p/tsconfig.json": '{"extends": "evil"}',
                "src/index.ts": "export {}",
            }
        )
        r = record_from_tree("o/a", SHA, tree)
        self.assertEqual((r["n_tsconfig_total"], r["n_fetched"], r["parse_fail"]), (3, 2, ["bad/tsconfig.json"]))
        self.assertEqual([c["path"] for c in r["configs"]], ["sub/tsconfig.app.json", "tsconfig.json"])
        self.assertIsNone(r["workspace_packages"])

    def test_scan_admitted_reports_candidates_only_and_missing_trees(self) -> None:
        cache = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: __import__("shutil").rmtree(cache, ignore_errors=True))
        tree = cache / "o__a" / SHA / "TypeScript" / "tree"
        tree.mkdir(parents=True)
        (tree / "tsconfig.json").write_text(json.dumps({"extends": "@x/base"}), encoding="utf-8")
        out = scan_admitted([{"full_name": "o/a", "pinned_sha": SHA}, {"full_name": "o/b", "pinned_sha": SHA}], cache)
        self.assertEqual(out["not_cached"], ["o/b"])
        self.assertEqual([m["status"] for m in out["with_package_extends"]], [CANDIDATE_UNVERIFIED])


if __name__ == "__main__":
    unittest.main()
