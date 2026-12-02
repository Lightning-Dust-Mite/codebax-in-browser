import datetime
import io
import tarfile
import tempfile
import unittest
from pathlib import Path

from corpus_fetch import cache_tree, fetch, keep, kept_files, safe_relative, tree_hash

TODAY = datetime.date(2026, 12, 2)


def make_tarball(dest: Path, members: dict[str, bytes], symlink: tuple[str, str] | None = None) -> None:
    with tarfile.open(dest, "w:gz") as tf:
        for name, data in members.items():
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
        rec = fetch("o/r", "abc123", "Python", self.cache, TODAY, self.downloader)
        tree = cache_tree(self.cache, "o/r", "abc123")
        self.assertEqual(
            kept_files(tree, "Python"),
            ["node_modules/z.py", "pkg/a.py", "pkg/b.pyi", "pyproject.toml", "tsconfig.json"],
        )
        self.assertFalse((tree / "pkg" / "link.py").exists())
        self.assertEqual(rec["files"], 5)
        self.assertEqual(rec["fetched_on"], "2026-12-02")

    def test_second_fetch_reuses_the_cache(self) -> None:
        first = fetch("o/r", "abc123", "Python", self.cache, TODAY, self.downloader)
        second = fetch("o/r", "abc123", "Python", self.cache, TODAY, self.downloader)
        self.assertEqual(first, second)
        self.assertEqual(self.calls, 1)

    def test_tampered_cache_is_refused(self) -> None:
        fetch("o/r", "abc123", "Python", self.cache, TODAY, self.downloader)
        (cache_tree(self.cache, "o/r", "abc123") / "pkg" / "a.py").write_text("x = 999\n")
        with self.assertRaises(RuntimeError):
            fetch("o/r", "abc123", "Python", self.cache, TODAY, self.downloader)

    def test_typescript_tree_has_its_own_files(self) -> None:
        fetch("o/r", "abc123", "TypeScript", self.cache, TODAY, self.downloader)
        self.assertEqual(kept_files(cache_tree(self.cache, "o/r", "abc123"), "TypeScript"), ["pyproject.toml", "src/c.ts", "tsconfig.json"])


if __name__ == "__main__":
    unittest.main()
