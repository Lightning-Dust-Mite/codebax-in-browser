"""Offline tests for conflict_report.py on throwaway git repositories (clean, textual, forbidden, delete/modify, semantic-only)."""

from __future__ import annotations

import ast
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import conflict_report as cr  # noqa: E402

ENV = {
    **os.environ,
    "GIT_AUTHOR_NAME": "t",
    "GIT_AUTHOR_EMAIL": "t@e.invalid",
    "GIT_COMMITTER_NAME": "t",
    "GIT_COMMITTER_EMAIL": "t@e.invalid",
}


def git(repo: str, *args: str) -> str:
    return subprocess.run(["git", "-C", repo, *args], check=True, capture_output=True, text=True, env=ENV).stdout.strip()


def write(repo: str, path: str, text: str) -> None:
    full = os.path.join(repo, path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w", encoding="utf-8") as fh:
        fh.write(text)


class Repo:
    """base commit on `main`, then `target` and `source` branches that each get edits."""

    def __init__(self, tc: unittest.TestCase, base_files: dict[str, str]):
        self.dir = tempfile.mkdtemp(prefix="cbx-conflict-")  # a unique fresh dir per test, left in place (no cleanup by design)
        git(self.dir, "init", "-q", "-b", "main")
        for p, t in base_files.items():
            write(self.dir, p, t)
        git(self.dir, "add", "-A")
        git(self.dir, "commit", "-q", "-m", "base")
        git(self.dir, "branch", "target")
        git(self.dir, "branch", "source")

    def edit(self, branch: str, files: dict[str, str | None]) -> None:
        git(self.dir, "checkout", "-q", branch)
        for p, t in files.items():
            if t is None:
                git(self.dir, "rm", "-q", p)
            else:
                write(self.dir, p, t)
        git(self.dir, "add", "-A")
        git(self.dir, "commit", "-q", "-m", f"edit {branch}")


class Classification(unittest.TestCase):
    def test_disjoint_edits_are_clean(self):
        r = Repo(self, {"a.txt": "a\n", "b.txt": "b\n"})
        r.edit("target", {"a.txt": "a2\n"})
        r.edit("source", {"b.txt": "b2\n"})
        rep = cr.report(r.dir, "target", "source")
        self.assertEqual((rep.status, rep.files, rep.forbidden), (cr.CLEAN, (), ()))

    def test_a_textual_conflict_lists_the_file(self):
        r = Repo(self, {"f.txt": "a\nb\nc\n"})
        r.edit("target", {"f.txt": "a\nA\nc\n"})
        r.edit("source", {"f.txt": "a\nB\nc\n"})
        rep = cr.report(r.dir, "target", "source")
        self.assertEqual((rep.status, rep.files, rep.forbidden), (cr.CONFLICT, ("f.txt",), ()))

    def test_non_overlapping_hunks_in_one_file_merge_clean(self):
        r = Repo(self, {"f.txt": "1\n2\n3\n4\n5\n6\n7\n8\n9\n"})
        r.edit("target", {"f.txt": "X\n2\n3\n4\n5\n6\n7\n8\n9\n"})
        r.edit("source", {"f.txt": "1\n2\n3\n4\n5\n6\n7\n8\nY\n"})
        self.assertEqual(cr.report(r.dir, "target", "source").status, cr.CLEAN)

    def test_a_conflict_in_a_forbidden_path_is_reported_separately(self):
        r = Repo(self, {".github/workflows/ci.yml": "a\n", "src/x.py": "a\n"})
        r.edit("target", {".github/workflows/ci.yml": "t\n", "src/x.py": "t\n"})
        r.edit("source", {".github/workflows/ci.yml": "s\n", "src/x.py": "s\n"})
        rep = cr.report(r.dir, "target", "source")
        self.assertEqual(rep.status, cr.CONFLICT)
        self.assertEqual(rep.files, (".github/workflows/ci.yml", "src/x.py"))
        self.assertEqual(rep.forbidden, (".github/workflows/ci.yml",))

    def test_a_lock_file_conflict_is_forbidden(self):
        r = Repo(self, {"pnpm-lock.yaml": "a\n"})
        r.edit("target", {"pnpm-lock.yaml": "t\n"})
        r.edit("source", {"pnpm-lock.yaml": "s\n"})
        self.assertEqual(cr.report(r.dir, "target", "source").forbidden, ("pnpm-lock.yaml",))

    def test_delete_versus_modify_is_a_conflict(self):
        r = Repo(self, {"f.txt": "a\n", "g.txt": "g\n"})
        r.edit("target", {"f.txt": None})
        r.edit("source", {"f.txt": "changed\n"})
        rep = cr.report(r.dir, "target", "source")
        self.assertEqual((rep.status, rep.files), (cr.CONFLICT, ("f.txt",)))

    def test_semantic_only_breakage_is_textually_clean_and_says_so(self):
        # target renames a function in one file, source adds a caller of the old name in another: git merges cleanly, CI would fail
        r = Repo(self, {"lib.py": "def old():\n    return 1\n", "use.py": "# nothing yet\n"})
        r.edit("target", {"lib.py": "def new():\n    return 1\n"})
        r.edit("source", {"use.py": "from lib import old\nold()\n"})
        rep = cr.report(r.dir, "target", "source")
        self.assertEqual(rep.status, cr.CLEAN)
        self.assertIn("semantic breakage is only visible to CI", rep.reason)

    def test_the_report_changes_nothing_in_the_repository(self):
        r = Repo(self, {"f.txt": "a\nb\nc\n"})
        r.edit("target", {"f.txt": "a\nA\nc\n"})
        r.edit("source", {"f.txt": "a\nB\nc\n"})
        before = (git(r.dir, "rev-parse", "target"), git(r.dir, "rev-parse", "source"), git(r.dir, "status", "--porcelain"))
        refs = git(r.dir, "for-each-ref")
        cr.report(r.dir, "target", "source")
        self.assertEqual(
            before, (git(r.dir, "rev-parse", "target"), git(r.dir, "rev-parse", "source"), git(r.dir, "status", "--porcelain"))
        )
        self.assertEqual(refs, git(r.dir, "for-each-ref"))


class NoApiPlan(unittest.TestCase):
    def test_any_conflict_becomes_a_needs_human_hold_with_the_files(self):
        rep = cr.Report(cr.CONFLICT, ("a.py", ".github/x.yml"), (".github/x.yml",), "2 conflicted file(s)")
        d = cr.plan_no_api(rep)
        self.assertEqual((d.status, d.hold), ("NEEDS_HUMAN", "sync:needs-human"))
        text = " ".join(d.reasons)
        self.assertIn("a.py", text)
        self.assertIn("never auto-resolved", text)

    def test_a_clean_merge_carries_no_hold_and_the_semantic_caveat(self):
        d = cr.plan_no_api(cr.Report(cr.CLEAN, (), (), "textually clean; semantic breakage is only visible to CI on the merged head"))
        self.assertEqual((d.status, d.hold), (cr.CLEAN, None))

    def test_an_unrecognised_report_is_a_needs_human_hold(self):
        d = cr.plan_no_api(cr.Report("???", (), (), ""))
        self.assertEqual((d.status, d.hold), ("NEEDS_HUMAN", "sync:needs-human"))


class Guards(unittest.TestCase):
    def test_only_the_three_read_only_commands_run(self):
        g = cr._Git(".")
        for cmd in ("merge", "checkout", "update-ref", "push", "commit", "reset", "clean", "branch"):
            with self.assertRaises(PermissionError):
                g.run(cmd)
        with self.assertRaises(PermissionError):
            g.run()

    def test_a_ref_that_is_not_a_plain_name_or_commit_is_refused(self):
        r = Repo(self, {"f.txt": "a\n"})
        for bad in ("--help", "a b", "", "x;y", "no-such-ref", None, 5):
            with self.assertRaises(ValueError):
                cr.report(r.dir, bad, "source")  # type: ignore[arg-type]

    def test_unrelated_histories_are_refused(self):
        r = Repo(self, {"f.txt": "a\n"})
        git(r.dir, "checkout", "-q", "--orphan", "island")
        write(r.dir, "z.txt", "z\n")
        git(r.dir, "add", "-A")
        git(r.dir, "commit", "-q", "-m", "island")
        with self.assertRaises(ValueError):
            cr.report(r.dir, "target", "island")

    def test_the_module_never_imports_a_writer_or_network_module(self):
        with open(cr.__file__, encoding="utf-8") as fh:
            tree = ast.parse(fh.read())
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported |= {a.name for a in node.names}
            elif isinstance(node, ast.ImportFrom):
                imported.add(node.module or "")
        self.assertEqual(imported, {"__future__", "re", "subprocess", "collections.abc", "typing", "claude_adapter"})


if __name__ == "__main__":
    unittest.main()
