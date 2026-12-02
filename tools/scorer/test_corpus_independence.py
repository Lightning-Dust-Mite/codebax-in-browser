"""Independence guard (ADR-0005 principle 1, PROTOCOL section 6): ground truth must not be derived from any scored analyzer.

Modules that enumerate declarations, candidate sites, strata or packets must not import the scoring/evaluation modules or
anything that runs an analyzer or a subprocess. Every `corpus_*.py` module must be classified here, so a new module cannot
skip the check by being forgotten.
"""

import ast
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent

# Modules that build the corpus from repository text only.
BLIND = {
    "corpus_py_facts",
    "corpus_classify",
    "corpus_candidates",
    "corpus_sample",
    "corpus_candidate_stats",
    "corpus_split",
    "corpus_admit",
}
# Modules allowed to touch the network or run tools, with the reason. They select and fetch repositories; they never see
# labels, candidates or analyzer output.
EXEMPT = {
    "corpus_query": "GitHub search ranking via `gh` (subprocess)",
    "corpus_eligibility": "pure eligibility rules (no analyzer); lives with its runner",
    "corpus_eligibility_run": "runs scc and `gh` to measure repositories (subprocess)",
    "corpus_fetch": "downloads and extracts pinned tarballs",
}
BANNED = {"lsp_eval", "ts_eval", "score", "subprocess", "pyright", "jedi", "pylsp", "pygls"}


def imported_roots(path: Path) -> set[str]:
    out: set[str] = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            out |= {alias.name.split(".")[0] for alias in node.names}
        elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
            out.add(node.module.split(".")[0])
    return out


class Independence(unittest.TestCase):
    def test_every_corpus_module_is_classified(self) -> None:
        found = {p.stem for p in HERE.glob("corpus_*.py") if not p.stem.startswith("test_")}
        self.assertEqual(found - BLIND - set(EXEMPT), set(), "classify new corpus modules in test_corpus_independence.py")
        self.assertEqual((BLIND | set(EXEMPT)) - found, set(), "stale entries in test_corpus_independence.py")

    def test_blind_modules_import_no_analyzer_scorer_or_subprocess(self) -> None:
        for name in sorted(BLIND):
            bad = imported_roots(HERE / f"{name}.py") & BANNED
            self.assertEqual(bad, set(), f"{name} imports {sorted(bad)}")

    def test_guard_detects_a_banned_import(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "x.py"
            p.write_text("import subprocess\nfrom lsp_eval import u16\nimport os.path\n", encoding="utf-8")
            self.assertEqual(imported_roots(p) & BANNED, {"subprocess", "lsp_eval"})

    def test_blind_modules_do_not_exec_or_eval(self) -> None:
        for name in sorted(BLIND):
            tree = ast.parse((HERE / f"{name}.py").read_text(encoding="utf-8"))
            calls = {
                n.func.id
                for n in ast.walk(tree)
                if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in {"exec", "eval", "compile", "__import__"}
            }
            self.assertEqual(calls, set(), f"{name} calls {sorted(calls)}")


if __name__ == "__main__":
    unittest.main()
