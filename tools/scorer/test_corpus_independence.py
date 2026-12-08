"""Independence guard (ADR-0005 principle 1, PROTOCOL section 6): ground truth must not be derived from any scored analyzer.

Modules that enumerate declarations, candidate sites, strata or packets must not import the scoring/evaluation modules or
anything that runs an analyzer, a subprocess or the network, and may use an exempt module only through allow-listed names (the
exempt module itself reaches `subprocess` transitively, so a plain import of it would not be safe). This is an accident
tripwire, not an adversarial defence: dynamic imports (`importlib` is banned, `__import__` is not callable here) and attribute
tricks such as `os.system` are not analysed. Every `corpus_*.py` module must be classified here, so a new module cannot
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
    "corpus_pipeline",
    "corpus_labels",
    "corpus_heldout_labels",
    "corpus_scorer_labels",
    "corpus_labels_artifact",
    "corpus_split",
    "corpus_admit",
    "corpus_eligibility",
    "corpus_stats",
    "corpus_partial_frame",
    "corpus_partial_split",
    "corpus_partial_sample",
    "corpus_partial_score",
    "corpus_partial_dryrun",
    "corpus_partial_scan",
    "corpus_v2",
    "corpus_v2_build",
    "corpus_v2_freeze2",
    "corpus_v2_continuation",
    "corpus_v2_feasibility",
    "corpus_v3_draw",
    "corpus_weighted",
}
# Modules allowed to touch the network or run tools, with the reason. They select and fetch repositories; they never see
# labels, candidates or analyzer output.
EXEMPT = {
    "corpus_query": "GitHub search ranking via `gh` (subprocess)",
    "corpus_eligibility_run": "runs scc and `gh` to measure repositories (subprocess)",
    "corpus_fetch": "downloads and extracts pinned tarballs",
    "corpus_ts_run": "launches `node` to run the TypeScript fact extractor (subprocess); parses text only",
    "corpus_v2_collect": "token-less curl download of pinned codeload tarballs (subprocess); extracts data files only",
    "corpus_v2_freeze2_run": "driver: collection plus the planProjects harness (subprocess); reads no label or score",
    "corpus_v2_continuation_run": "driver: collection plus the planProjects harness (subprocess); reads no label or score",
    "corpus_v2_feasibility_run": "driver: ts_facts site frames plus served-flag harness (subprocess); counts only",
}
# A blind module may use these names of an exempt module and nothing else of it (the exempt module reaches `subprocess` itself:
# `corpus_fetch` imports the downloader of `corpus_eligibility_run`), so the check is by imported NAME, not by module.
ALLOWED_FROM_EXEMPT = {
    "corpus_fetch": {"cache_tree", "default_cache", "kept_files", "tree_hash"},
    "corpus_ts_run": {"ts_repo_facts"},
}
BANNED = {
    "lsp_eval",
    "ts_eval",
    "score",
    "subprocess",
    "pyright",
    "jedi",
    "pylsp",
    "pygls",
    "importlib",
    "builtins",
    "socket",
    "urllib",
    "http",
    "multiprocessing",
    "asyncio",
}


def imported_pairs(path: Path) -> set[tuple[str, str | None]]:
    """`(module root, imported name)` for every import anywhere in the file, including function-local and relative ones."""
    out: set[tuple[str, str | None]] = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            out |= {(alias.name.split(".")[0], None) for alias in node.names}
        elif isinstance(node, ast.ImportFrom):
            root = (node.module or "").split(".")[0]
            for alias in node.names:
                out.add((root if root else alias.name.split(".")[0], alias.name if root else None))
    return out


def imported_roots(path: Path) -> set[str]:
    return {root for root, _ in imported_pairs(path)}


def violations(path: Path) -> list[str]:
    """Banned imports, and imports of an exempt module outside its allow-list, found in one file."""
    found = [f"imports {root}" for root, _ in sorted(imported_pairs(path), key=str) if root in BANNED]
    for root, imported in sorted(imported_pairs(path), key=str):
        if root in EXEMPT and imported not in ALLOWED_FROM_EXEMPT.get(root, set()):
            found.append(f"imports {root}.{imported}, which is not on the allow-list")
    return found


class Independence(unittest.TestCase):
    def test_every_corpus_module_is_classified(self) -> None:
        found = {p.stem for p in HERE.glob("corpus_*.py")}
        self.assertEqual(found - BLIND - set(EXEMPT), set(), "classify new corpus modules in test_corpus_independence.py")
        self.assertEqual((BLIND | set(EXEMPT)) - found, set(), "stale entries in test_corpus_independence.py")

    def test_blind_modules_import_no_analyzer_scorer_or_subprocess(self) -> None:
        for name in sorted(BLIND):
            bad = imported_roots(HERE / f"{name}.py") & BANNED
            self.assertEqual(bad, set(), f"{name} imports {sorted(bad)}")

    def test_blind_modules_use_exempt_modules_only_through_their_allowed_names(self) -> None:
        for name in sorted(BLIND):
            self.assertEqual(violations(HERE / f"{name}.py"), [], name)

    def test_the_policy_itself_is_pinned(self) -> None:
        # The detector tests iterate BANNED, so shrinking it would weaken them silently: pin the minimum and the allow-list.
        self.assertLessEqual({"lsp_eval", "ts_eval", "score", "subprocess", "pyright"}, BANNED)
        self.assertEqual(
            ALLOWED_FROM_EXEMPT,
            {"corpus_fetch": {"cache_tree", "default_cache", "kept_files", "tree_hash"}, "corpus_ts_run": {"ts_repo_facts"}},
        )

    def test_the_allow_list_check_rejects_unlisted_names_of_exempt_modules(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "x.py"
            p.write_text(
                "from corpus_fetch import kept_files, download_tarball\nimport corpus_query\nimport subprocess\n", encoding="utf-8"
            )
            found = violations(p)
            self.assertEqual(len(found), 3)
            self.assertTrue(any("imports subprocess" in f for f in found))
            self.assertTrue(any("corpus_fetch.download_tarball" in f for f in found))
            self.assertTrue(any("corpus_query" in f for f in found))

    def test_blind_and_exempt_do_not_overlap(self) -> None:
        self.assertEqual(BLIND & set(EXEMPT), set())

    def test_guard_detects_every_banned_name_in_any_import_form(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            for banned in sorted(BANNED):
                forms = [
                    f"import {banned}\n",
                    f"from {banned} import x\n",
                    f"import {banned}.sub as y\n",
                    f"def f():\n    import {banned}\n",
                    f"def f():\n    from {banned} import x\n",
                    f"from . import {banned}\n",
                    f"from .{banned} import x\n",
                ]
                for form in forms:
                    p = Path(tmp) / "x.py"
                    p.write_text(form, encoding="utf-8")
                    self.assertIn(banned, imported_roots(p), form)
            p = Path(tmp) / "ok.py"
            p.write_text("import os.path\nfrom typing import Any\n", encoding="utf-8")
            self.assertEqual(imported_roots(p) & BANNED, set())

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
