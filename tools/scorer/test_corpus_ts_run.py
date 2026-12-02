import os
import tempfile
import unittest
from pathlib import Path

from corpus_ts_run import ts_repo_facts

TS_DIR = os.environ.get("TS_MODULE_DIR")


class TsRun(unittest.TestCase):
    def test_a_missing_typescript_package_is_an_error_not_an_empty_result(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(FileNotFoundError):
            ts_repo_facts(Path(tmp), ["a.ts"], Path(tmp) / "no-ts-here")

    @unittest.skipIf(TS_DIR is None, "TS_MODULE_DIR not set: NOT_RUN (needs a TypeScript 5.x install outside the repository)")
    def test_extractor_runs_and_returns_facts(self) -> None:
        assert TS_DIR is not None
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "a.ts").write_text("export function f(x: number) { return x; }\nf(1);\n", encoding="utf-8")
            (root / "bad.ts").write_text("function (", encoding="utf-8")
            facts = ts_repo_facts(root, ["a.ts", "bad.ts"], Path(TS_DIR))
        self.assertTrue(facts["tsVersion"].startswith("5."))
        self.assertIn("f", {d["name"] for d in facts["decls"]})
        self.assertGreaterEqual(sum(1 for s in facts["sites"] if s["token"] == "f"), 2)
        self.assertEqual(facts["parse_errors"], ["bad.ts"])


if __name__ == "__main__":
    unittest.main()
