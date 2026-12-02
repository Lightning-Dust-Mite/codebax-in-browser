import datetime
import io
import tarfile
import tempfile
import time
import unittest
from pathlib import Path

import corpus_fetch
from corpus_fetch import ArchiveRejected, cache_tree, fetch, keep, kept_files, register_name, safe_relative, tree_hash

TODAY = datetime.date(2026, 12, 2)
SHA = "0123456789abcdef0123456789abcdef01234567"


def make_tarball(dest: Path, members: dict[str, bytes] | list[tuple[str, bytes]], symlink: tuple[str, str] | None = None) -> None:
    items = list(members.items()) if isinstance(members, dict) else members
    with tarfile.open(dest, "w:gz") as tf:
        for name, data in items:
            info = tarfile.TarInfo(f"o-r-abc123/{name}")
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))
        if symlink:
            link = tarfile.TarInfo(f"o-r-abc123/{symlink[0]}")
            link.type = tarfile.SYMTYPE
            link.linkname = symlink[1]
            tf.addfile(link)


MEMBERS = {
    "pkg/a.py": b"x = 1\n",
    "pkg/b.pyi": b"x: int\n",
    "src/c.ts": b"export const c = 1;\n",
    "README.md": b"hello\n",
    "tsconfig.json": b"{}\n",
    "pyproject.toml": b"[project]\n",
    "node_modules/z.py": b"y = 2\n",
}


class Keep(unittest.TestCase):
    def test_python_keeps_python_and_config_only(self) -> None:
        self.assertTrue(keep("pkg/a.py", "Python"))
        self.assertTrue(keep("pkg/a.pyi", "Python"))
        self.assertTrue(keep("pyproject.toml", "Python"))
        self.assertTrue(keep("sub/tsconfig.base.json", "Python"))
        self.assertFalse(keep("src/c.ts", "Python"))
        self.assertFalse(keep("README.md", "Python"))

    def test_typescript_keeps_declaration_files_too(self) -> None:
        self.assertTrue(keep("a/b.ts", "TypeScript"))
        self.assertTrue(keep("a/b.d.ts", "TypeScript"))
        self.assertTrue(keep("a/b.tsx", "TypeScript"))
        self.assertFalse(keep("a/b.js", "TypeScript"))
        self.assertFalse(keep("a/b.py", "TypeScript"))

    def test_unknown_language_is_an_error(self) -> None:
        with self.assertRaises(ValueError):
            keep("a.py", "Rust")


class SafeRelative(unittest.TestCase):
    def test_strips_top_directory_and_rejects_unsafe_names(self) -> None:
        self.assertEqual(safe_relative("o-r-abc/pkg/a.py"), "pkg/a.py")
        self.assertIsNone(safe_relative("o-r-abc"))
        self.assertIsNone(safe_relative("o-r-abc/../evil.py"))
        self.assertIsNone(safe_relative("o-r-abc//evil.py"))
        self.assertIsNone(safe_relative("o-r-abc/a/./b.py"))


class TreeHash(unittest.TestCase):
    def test_depends_on_paths_and_contents_not_order(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "a.py").write_text("1")
            (root / "b.py").write_text("2")
            h = tree_hash(root, ["a.py", "b.py"])
            self.assertEqual(h, tree_hash(root, ["b.py", "a.py"]))
            (root / "b.py").write_text("3")
            self.assertNotEqual(h, tree_hash(root, ["a.py", "b.py"]))
            self.assertNotEqual(h, tree_hash(root, ["a.py"]))


class Fetch(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cache = Path(self.tmp.name) / "cache"
        self.calls = 0

    def downloader(self, _full: str, _sha: str, dest: Path) -> None:
        self.calls += 1
        make_tarball(dest, MEMBERS, symlink=("pkg/link.py", "/etc/passwd"))

    def test_keeps_only_language_files_and_skips_symlinks(self) -> None:
        rec = fetch("o/r", SHA, "Python", self.cache, TODAY, self.downloader)
        tree = cache_tree(self.cache, "o/r", SHA, "Python")
        self.assertEqual(
            kept_files(tree, "Python"),
            ["node_modules/z.py", "pkg/a.py", "pkg/b.pyi", "pyproject.toml", "tsconfig.json"],
        )
        self.assertFalse((tree / "pkg" / "link.py").exists())
        self.assertEqual(rec["files"], 5)
        self.assertEqual(rec["fetched_on"], "2026-12-02")

    def test_second_fetch_reuses_the_cache(self) -> None:
        first = fetch("o/r", SHA, "Python", self.cache, TODAY, self.downloader)
        second = fetch("o/r", SHA, "Python", self.cache, TODAY, self.downloader)
        self.assertEqual(first, second)
        self.assertEqual(self.calls, 1)

    def test_tampered_cache_is_refused(self) -> None:
        fetch("o/r", SHA, "Python", self.cache, TODAY, self.downloader)
        (cache_tree(self.cache, "o/r", SHA, "Python") / "pkg" / "a.py").write_text("x = 999\n")
        with self.assertRaises(RuntimeError):
            fetch("o/r", SHA, "Python", self.cache, TODAY, self.downloader)

    def test_typescript_tree_has_its_own_files(self) -> None:
        fetch("o/r", SHA, "TypeScript", self.cache, TODAY, self.downloader)
        self.assertEqual(
            kept_files(cache_tree(self.cache, "o/r", SHA, "TypeScript"), "TypeScript"), ["pyproject.toml", "src/c.ts", "tsconfig.json"]
        )


class Hardening(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cache = Path(self.tmp.name) / "cache"

    def fetch_with(self, members: list[tuple[str, bytes]], language: str = "Python") -> dict:
        def dl(_f: str, _s: str, dest: Path) -> None:
            make_tarball(dest, members)

        return fetch("o/r", SHA, language, self.cache, TODAY, dl)

    def assert_clean_after_failure(self) -> None:
        parent = self.cache / "o__r" / SHA
        self.assertFalse((parent / "Python").exists())
        self.assertEqual([p.name for p in parent.iterdir()], [])

    def test_duplicate_members_are_rejected_and_do_not_wedge_the_cache(self) -> None:
        with self.assertRaises(ArchiveRejected):
            self.fetch_with([("a.py", b"1"), ("a.py", b"2")])
        self.assert_clean_after_failure()
        rec = self.fetch_with([("a.py", b"1")])
        self.assertEqual(rec["files"], 1)

    def test_case_colliding_names_are_rejected(self) -> None:
        with self.assertRaises(ArchiveRejected):
            self.fetch_with([("A.py", b"1"), ("a.py", b"2")])
        self.assert_clean_after_failure()

    def test_directory_case_collision_is_rejected(self) -> None:
        with self.assertRaises(ArchiveRejected):
            self.fetch_with([("Src/a.py", b"1"), ("src/b.py", b"2")])
        self.assert_clean_after_failure()

    def test_collision_check_scales_to_many_names(self) -> None:
        files: dict[str, str] = {}
        dirs: dict[str, str] = {}
        started = time.monotonic()
        for i in range(60_000):
            register_name(files, dirs, f"d{i % 200}/sub{i % 7}/f{i}.py")
        self.assertEqual(len(files), 60_000)
        self.assertLess(time.monotonic() - started, 5.0)

    def test_corrupt_record_is_a_clear_refusal(self) -> None:
        base = self.cache / "o__r" / SHA / "Python"
        base.mkdir(parents=True)
        (base / "record.json").write_text("{not json")
        with self.assertRaisesRegex(RuntimeError, "unreadable"):
            self.fetch_with([("a.py", b"1")])

    def test_file_versus_directory_collision_is_rejected(self) -> None:
        with self.assertRaises(ArchiveRejected):
            self.fetch_with([("x.py", b"1"), ("x.py/y.py", b"2")])
        self.assert_clean_after_failure()

    def test_download_failure_leaves_nothing_behind(self) -> None:
        def boom(_f: str, _s: str, _d: Path) -> None:
            raise RuntimeError("network down")

        with self.assertRaises(RuntimeError):
            fetch("o/r", SHA, "Python", self.cache, TODAY, boom)
        self.assert_clean_after_failure()

    def test_tree_without_record_is_refused_not_deleted(self) -> None:
        tree = cache_tree(self.cache, "o/r", SHA, "Python")
        tree.mkdir(parents=True)
        (tree / "keep.py").write_text("x = 1\n")
        with self.assertRaisesRegex(RuntimeError, "without a record"):
            self.fetch_with([("a.py", b"1")])
        self.assertTrue((tree / "keep.py").exists())

    def test_oversize_file_is_skipped_and_reported(self) -> None:
        old = corpus_fetch.MAX_FILE_BYTES
        corpus_fetch.MAX_FILE_BYTES = 10
        self.addCleanup(setattr, corpus_fetch, "MAX_FILE_BYTES", old)
        rec = self.fetch_with([("small.py", b"x = 1"), ("big.py", b"y" * 100)])
        self.assertEqual(rec["skipped_oversize"], ["big.py"])
        self.assertEqual(rec["files"], 1)

    def test_total_size_over_the_bound_rejects_the_archive(self) -> None:
        old = corpus_fetch.MAX_TOTAL_BYTES
        corpus_fetch.MAX_TOTAL_BYTES = 10
        self.addCleanup(setattr, corpus_fetch, "MAX_TOTAL_BYTES", old)
        with self.assertRaises(ArchiveRejected):
            self.fetch_with([("a.py", b"123456"), ("b.py", b"123456")])

    def test_languages_have_separate_cache_entries(self) -> None:
        py = self.fetch_with([("a.py", b"1"), ("c.ts", b"2")], "Python")
        ts = self.fetch_with([("a.py", b"1"), ("c.ts", b"2")], "TypeScript")
        self.assertEqual((py["files"], ts["files"]), (1, 1))
        self.assertNotEqual(py["tree_hash"], ts["tree_hash"])

    def test_inputs_are_validated(self) -> None:
        with self.assertRaises(ValueError):
            cache_tree(self.cache, "o/r", "abc123", "Python")
        with self.assertRaises(ValueError):
            cache_tree(self.cache, "../x", SHA, "Python")
        with self.assertRaises(ValueError):
            cache_tree(self.cache, "o/r", SHA, "Rust")

    def test_leading_slash_member_is_contained(self) -> None:
        self.assertEqual(safe_relative("/etc/x.py"), "etc/x.py")
        rec = self.fetch_with([("../../outside.py", b"1"), ("ok.py", b"2")])
        self.assertEqual(rec["files"], 1)
        self.assertFalse((Path(self.tmp.name) / "outside.py").exists())


if __name__ == "__main__":
    unittest.main()
