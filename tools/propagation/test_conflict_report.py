"""Offline tests for conflict_report.py on throwaway git repositories built with plumbing (isolated index, no checkout, no file removal)."""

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
BIN1, BIN2 = b"\x00\x01\x02", b"\x00\x09\x09"


def git(repo: str, *args: str, env: dict | None = None, data: bytes | None = None) -> str:
    r = subprocess.run(["git", "-C", repo, *args], check=True, capture_output=True, env=env or ENV, input=data)
    return r.stdout.decode().strip()


class Fx:
    """A fixture repository whose commits are built from trees in an isolated index file: the working tree is never touched, no file is
    unlinked, and every branch is created from independently prepared content."""

    def __init__(self, base: dict[str, object]):
        self.dir = tempfile.mkdtemp(prefix="cbx-conflict-")  # fresh unique dir per test, left in place (no cleanup by design)
        git(self.dir, "init", "-q", "-b", "main")
        self.base = self._commit(None, base, "base")
        git(self.dir, "update-ref", "refs/heads/main", self.base)

    def _commit(self, parent: str | None, changes: dict[str, object], msg: str) -> str:
        idx = os.path.join(self.dir, f".idx-{msg}")
        env = {**ENV, "GIT_INDEX_FILE": idx}
        if parent:
            git(self.dir, "read-tree", parent, env=env)
        for path, spec in changes.items():
            if spec is None:
                git(
                    self.dir, "update-index", "--force-remove", "--", path, env=env
                )  # index entry only; no working file exists or is touched
                continue
            mode, body = ("100644", spec) if not isinstance(spec, tuple) else spec
            if mode == "160000":
                sha = str(body)
            else:
                data = body if isinstance(body, bytes) else str(body).encode()
                sha = git(self.dir, "hash-object", "-w", "--stdin", data=data)
            git(self.dir, "update-index", "--add", "--cacheinfo", f"{mode},{sha},{path}", env=env)
        tree = git(self.dir, "write-tree", env=env)
        args = ["commit-tree", tree, "-m", msg] + (["-p", parent] if parent else [])
        return git(self.dir, *args)

    def branch(self, name: str, changes: dict[str, object]) -> None:
        git(self.dir, "update-ref", f"refs/heads/{name}", self._commit(self.base, changes, name))

    def pair(self, target: dict[str, object], source: dict[str, object]) -> cr.Report:
        self.branch("target", target)
        self.branch("source", source)
        return cr.report(self.dir, "target", "source")


class Proven(unittest.TestCase):
    def test_disjoint_edits_are_clean(self):
        rep = Fx({"a.txt": "a\n", "b.txt": "b\n"}).pair({"a.txt": "a2\n"}, {"b.txt": "b2\n"})
        self.assertEqual((rep.status, rep.files, rep.forbidden), (cr.CLEAN, (), ()))

    def test_a_one_sided_addition_and_an_unchanged_removal_are_clean(self):
        rep = Fx({"a.txt": "a\n", "b.txt": "b\n"}).pair({"new.txt": "n\n"}, {"b.txt": None})
        self.assertEqual(rep.status, cr.CLEAN)

    def test_identical_additions_on_both_sides_are_clean(self):
        self.assertEqual(Fx({"a.txt": "a\n"}).pair({"n.txt": "same\n"}, {"n.txt": "same\n"}).status, cr.CLEAN)

    def test_non_overlapping_hunks_in_one_file_merge_clean(self):
        base = "1\n2\n3\n4\n5\n6\n7\n8\n9\n"
        rep = Fx({"f.txt": base}).pair({"f.txt": "X\n2\n3\n4\n5\n6\n7\n8\n9\n"}, {"f.txt": "1\n2\n3\n4\n5\n6\n7\n8\nY\n"})
        self.assertEqual(rep.status, cr.CLEAN)

    def test_semantic_only_breakage_is_textually_clean_and_says_so(self):
        # target renames a function in one file, source adds a caller of the old name in another: git merges cleanly, CI would fail
        fx = Fx({"lib.py": "def old():\n    return 1\n", "use.py": "# nothing yet\n"})
        rep = fx.pair({"lib.py": "def new():\n    return 1\n"}, {"use.py": "from lib import old\nold()\n"})
        self.assertEqual(rep.status, cr.CLEAN)
        self.assertIn("semantic breakage is only visible to CI", rep.reason)


class Conflicts(unittest.TestCase):
    def test_a_crlf_file_conflict_is_a_conflict(self):
        rep = Fx({"f.txt": "a\r\nb\r\nc\r\n"}).pair({"f.txt": "a\r\nA\r\nc\r\n"}, {"f.txt": "a\r\nB\r\nc\r\n"})
        self.assertEqual((rep.status, rep.files), (cr.CONFLICT, ("f.txt",)))

    def test_a_crlf_marker_line_parses_as_a_conflict(self):
        sha = "a" * 40
        head = f"changed in both\n  base   100644 {sha} f\n  our    100644 {sha} f\n  their  100644 {sha} f\n"
        self.assertEqual(cr.parse(head + "@@ -1 +1,5 @@\n+<<<<<<< .our\r\n x\r\n")[0], ("f",))
        self.assertEqual(cr.parse(head + "@@ -1 +1,5 @@\n+<<< .our\r\n x\r\n")[0], ("f",))

    def test_a_textual_conflict_lists_the_file(self):
        rep = Fx({"f.txt": "a\nb\nc\n"}).pair({"f.txt": "a\nA\nc\n"}, {"f.txt": "a\nB\nc\n"})
        self.assertEqual((rep.status, rep.files, rep.forbidden), (cr.CONFLICT, ("f.txt",), ()))

    def test_a_conflict_in_a_forbidden_path_is_reported_separately(self):
        fx = Fx({".github/workflows/ci.yml": "a\n", "src/x.py": "a\n"})
        rep = fx.pair({".github/workflows/ci.yml": "t\n", "src/x.py": "t\n"}, {".github/workflows/ci.yml": "s\n", "src/x.py": "s\n"})
        self.assertEqual(rep.status, cr.CONFLICT)
        self.assertEqual((rep.files, rep.forbidden), ((".github/workflows/ci.yml", "src/x.py"), (".github/workflows/ci.yml",)))

    def test_a_lock_file_conflict_is_forbidden(self):
        rep = Fx({"pnpm-lock.yaml": "a\n"}).pair({"pnpm-lock.yaml": "t\n"}, {"pnpm-lock.yaml": "s\n"})
        self.assertEqual(rep.forbidden, ("pnpm-lock.yaml",))

    def test_delete_versus_modify_is_a_conflict_in_both_directions(self):
        for target, source in (({"f.txt": None}, {"f.txt": "changed\n"}), ({"f.txt": "changed\n"}, {"f.txt": None})):
            rep = Fx({"f.txt": "a\n", "g.txt": "g\n"}).pair(target, source)
            self.assertEqual((rep.status, rep.files), (cr.CONFLICT, ("f.txt",)))

    def test_text_add_add_is_a_conflict(self):
        rep = Fx({"a.txt": "a\n"}).pair({"n.txt": "one\n"}, {"n.txt": "two\n"})
        self.assertEqual((rep.status, rep.files), (cr.CONFLICT, ("n.txt",)))


class NeverCleanWhenUnproven(unittest.TestCase):
    """Cases the legacy merge-tree prints no conflict marker for: all must be held (PROVISIONAL), never CLEAN."""

    def held(self, rep: cr.Report) -> None:
        self.assertNotEqual(rep.status, cr.CLEAN, rep)
        self.assertIn(rep.status, (cr.PROVISIONAL, cr.CONFLICT))

    def test_a_binary_file_changed_differently_on_both_sides(self):
        rep = Fx({"b.dat": BIN1}).pair({"b.dat": b"\x00\x01\x03"}, {"b.dat": BIN2})
        self.assertEqual(rep.status, cr.PROVISIONAL)
        self.assertIn("binary", rep.reason)

    def test_binary_add_add(self):
        self.held(Fx({"a.txt": "a\n"}).pair({"n.dat": BIN1}, {"n.dat": BIN2}))

    def test_add_add_with_identical_content_but_different_modes(self):
        self.held(Fx({"a.txt": "a\n"}).pair({"n.sh": ("100755", "x\n")}, {"n.sh": ("100644", "x\n")}))

    def test_an_executable_bit_against_a_symlink(self):
        fx = Fx({"f": "x\n"})
        self.held(fx.pair({"f": ("100755", "x\n")}, {"f": ("120000", "target")}))

    def test_rename_rename_to_different_names(self):
        rep = Fx({"a.txt": "a\nb\nc\n"}).pair({"a.txt": None, "b.txt": "a\nb\nc\n"}, {"a.txt": None, "c.txt": "a\nb\nc\n"})
        self.assertEqual(rep.status, cr.PROVISIONAL)
        self.assertIn("removed on both sides", rep.reason)

    def test_a_file_against_a_directory(self):
        rep = Fx({"a.txt": "a\n"}).pair({"p": "file\n"}, {"p/q": "inner\n"})
        self.assertEqual(rep.status, cr.PROVISIONAL)
        self.assertIn("directory/file clash", rep.reason)

    def test_a_submodule_pointer_moved_differently(self):
        sha1, sha2 = "1" * 40, "2" * 40
        self.held(Fx({"a.txt": "a\n", "sub": ("160000", "3" * 40)}).pair({"sub": ("160000", sha1)}, {"sub": ("160000", sha2)}))

    def test_a_path_with_a_newline_is_held(self):
        rep = Fx({"a.txt": "a\n"}).pair({"x\ny.txt": "one\n"}, {"b.txt": "b\n"})
        self.assertEqual(rep.status, cr.PROVISIONAL)
        self.assertIn("newline", rep.reason)

    def test_unrecognised_or_misplaced_output_is_never_clean(self):
        files, unproven = cr.parse("something unexpected\nchanged in both\n")
        self.assertEqual(files, ())
        self.assertTrue(unproven)
        _, unproven = cr.parse("+<<<<<<< .our\n")
        self.assertTrue(unproven)

    def test_a_clean_looking_section_without_a_hunk_is_not_proof(self):
        text = (
            "changed in both\n  base   100644 " + "a" * 40 + " f\n  our    100644 " + "b" * 40 + " f\n  their  100644 " + "c" * 40 + " f\n"
        )
        self.assertTrue(cr.parse(text)[1])

    def test_delete_versus_mode_change_is_held_in_both_directions(self):
        for target, source in (({"f.sh": None}, {"f.sh": ("100755", "x\n")}), ({"f.sh": ("100755", "x\n")}, {"f.sh": None})):
            rep = Fx({"f.sh": "x\n", "g.txt": "g\n"}).pair(target, source)
            self.assertNotEqual(rep.status, cr.CLEAN, rep)
            self.assertIn("mode changed", rep.reason)

    def test_a_removal_of_an_unchanged_file_with_an_unchanged_mode_is_still_clean(self):
        for target, source in (({"f.sh": None}, {"g.txt": "g2\n"}), ({"g.txt": "g2\n"}, {"f.sh": None})):
            self.assertEqual(Fx({"f.sh": "x\n", "g.txt": "g\n"}).pair(target, source).status, cr.CLEAN)

    def test_a_removed_section_parse_distinguishes_mode_from_content(self):
        base, other = "a" * 40, "b" * 40
        mode_only = f"removed in remote\n  base   100644 {base} f\n  our    100755 {base} f\n"
        self.assertEqual(cr.parse(mode_only)[0], ())
        self.assertTrue(cr.parse(mode_only)[1])
        content = f"removed in remote\n  base   100644 {base} f\n  our    100644 {other} f\n"
        self.assertEqual(cr.parse(content)[0], ("f",))
        unchanged = f"removed in remote\n  base   100644 {base} f\n  our    100644 {base} f\n"
        self.assertEqual(cr.parse(unchanged), ((), ()))

    def test_a_conflict_marker_of_any_size_is_a_conflict(self):
        sha = "a" * 40
        for marker in ("<<<<<<<", "<<<", "<", "<<<<<<<<<<<<<<<<"):
            head = f"changed in both\n  base   100644 {sha} f\n  our    100644 {sha} f\n  their  100644 {sha} f\n"
            text = head + f"@@ -1 +1,5 @@\n+{marker} .our\n x\n"
            self.assertEqual(cr.parse(text)[0], ("f",), marker)
        plain = (
            f"changed in both\n  base   100644 {sha} f\n  our    100644 {sha} f\n  their  100644 {sha} f\n@@ -1 +1 @@\n+<<< not a label\n"
        )
        self.assertEqual(cr.parse(plain)[0], ())

    def test_a_merged_section_with_differing_modes_is_not_proof(self):
        sha = "a" * 40
        text = f"merged\n  result 100755 {sha} f\n  our    100644 {sha} f\n@@ -1 +1 @@\n-a\n+b\n"
        self.assertEqual(cr.parse(text)[0], ())
        self.assertTrue(cr.parse(text)[1])
        same = text.replace("100755", "100644")
        self.assertEqual(cr.parse(same), ((), ()))

    def test_a_stderr_warning_alone_holds_an_otherwise_clean_merge(self):
        fx = Fx({"a.txt": "a\n"})
        fx.branch("target", {"a.txt": "a2\n"})
        fx.branch("source", {"n.txt": "n\n"})

        def runner(cmd, **kw):
            res = subprocess.run(cmd, **kw)
            if "merge-tree" in cmd:
                return subprocess.CompletedProcess(res.args, res.returncode, res.stdout, b"warning: something\n")
            return res

        rep = cr.report(fx.dir, "target", "source", runner=runner)
        self.assertEqual(rep.status, cr.PROVISIONAL)
        self.assertIn("stderr", rep.reason)


class NoApiPlan(unittest.TestCase):
    def test_conflict_and_provisional_both_become_a_needs_human_hold(self):
        for rep in (
            cr.Report(cr.CONFLICT, ("a.py", ".github/x.yml"), (".github/x.yml",), "2 conflicted file(s)"),
            cr.Report(cr.PROVISIONAL, (), (), "unproven, held: binary"),
            cr.Report("???", (), (), ""),
        ):
            d = cr.plan_no_api(rep)
            self.assertEqual((d.status, d.hold), ("NEEDS_HUMAN", "sync:needs-human"), rep.status)

    def test_the_conflict_plan_names_files_and_forbidden_paths(self):
        d = cr.plan_no_api(cr.Report(cr.CONFLICT, ("a.py", ".github/x.yml"), (".github/x.yml",), "2"))
        self.assertIn("a.py", " ".join(d.reasons))
        self.assertIn("never auto-resolved", " ".join(d.reasons))

    def test_a_clean_merge_carries_no_hold(self):
        d = cr.plan_no_api(cr.Report(cr.CLEAN, (), (), "textually clean; semantic breakage is only visible to CI on the merged head"))
        self.assertEqual((d.status, d.hold), (cr.CLEAN, None))


class Guards(unittest.TestCase):
    def test_only_the_read_only_commands_run(self):
        g = cr._Git(".")
        for cmd in ("merge", "checkout", "update-ref", "push", "commit", "reset", "clean", "branch", "rm", "update-index"):
            with self.assertRaises(PermissionError):
                g.run(cmd)
        with self.assertRaises(PermissionError):
            g.run()

    def test_a_ref_that_is_not_a_plain_name_or_commit_is_refused(self):
        fx = Fx({"f.txt": "a\n"})
        for bad in ("--help", "a b", "", "x;y", "no-such-ref", None, 5):
            with self.assertRaises(ValueError):
                cr.report(fx.dir, bad, "main")  # type: ignore[arg-type]

    def test_unrelated_histories_are_refused(self):
        fx = Fx({"f.txt": "a\n"})
        island = fx._commit(None, {"z.txt": "z\n"}, "island")
        git(fx.dir, "update-ref", "refs/heads/island", island)
        with self.assertRaises(ValueError):
            cr.report(fx.dir, "main", "island")

    def test_the_report_changes_no_ref_and_no_file(self):
        fx = Fx({"f.txt": "a\nb\nc\n"})
        fx.branch("target", {"f.txt": "a\nA\nc\n"})
        fx.branch("source", {"f.txt": "a\nB\nc\n"})
        before = (git(fx.dir, "for-each-ref"), sorted(os.listdir(fx.dir)))
        cr.report(fx.dir, "target", "source")
        self.assertEqual(before, (git(fx.dir, "for-each-ref"), sorted(os.listdir(fx.dir))))

    def test_the_module_imports_only_read_only_helpers(self):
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
