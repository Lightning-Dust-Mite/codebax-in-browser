import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from corpus_pipeline import FRAME_EXCLUDED_STRATA, RepoFrame, make_packet, run, screen_files

SRC = {
    "pkg/core.py": "def make(x):\n    y = x\n    return y\n",
    "pkg/__init__.py": "from .core import make as build\n",
    "app.py": "from pkg import build\n\nbuild(1)\nbuild(x=2)\n",
    "vendor/lib.py": "def hidden():\n    pass\n",
}


class Pipeline(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        for rel, text in SRC.items():
            (self.root / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.root / rel).write_text(text, encoding="utf-8")

    def test_vendored_and_gitattributes_paths_are_screened_out(self) -> None:
        (self.root / ".gitattributes").write_text("app.py linguist-vendored\n", encoding="utf-8")
        kept, excluded = screen_files(self.root, sorted(SRC))
        self.assertEqual(sorted(excluded), ["app.py", "vendor/lib.py"])
        self.assertNotIn("vendor/lib.py", kept)

    def test_frame_ids_are_repo_prefixed_and_candidates_follow_aliases(self) -> None:
        rf = RepoFrame(self.root, sorted(SRC), "o/r", "dev")
        make = next(e for e in rf.entries if e["sym_id"].endswith(":make"))
        self.assertTrue(make["sym_id"].startswith("o/r|pkg/core.py:"))
        cand = rf.candidates(make["sym_id"])
        files = {s["file"] for s in cand["sites"]}
        self.assertIn("app.py", files)  # reached through `make as build` in the package and `build(...)` in the app
        self.assertNotIn("vendor/lib.py", {e["sym_id"].split("|", 1)[1].split(":")[0] for e in rf.entries})

    def test_packet_is_blind_and_names_the_frame_id_only_through_the_opaque_packet_id(self) -> None:
        rf = RepoFrame(self.root, sorted(SRC), "o/r", "dev")
        entry = rf.entries[0]
        pkt = make_packet(rf, entry["sym_id"], 7, "a" * 40, "t" * 64)
        text = json.dumps(pkt)
        for forbidden in ("stratum", '"pi"', "inclusion", "scope", "flags", "kind"):
            self.assertNotIn(forbidden, text)
        self.assertNotIn(entry["sym_id"], text)

    def test_packet_has_exactly_the_agreed_keys_and_does_not_depend_on_classification(self) -> None:
        rf = RepoFrame(self.root, sorted(SRC), "o/r", "dev")
        entry = rf.entries[0]
        before = make_packet(rf, entry["sym_id"], 7, "a" * 40, "t" * 64)
        self.assertEqual(set(before), {"format", "packet_id", "repo", "sha", "tree_hash", "def", "sites"})
        self.assertEqual(set(before["def"]), {"file", "line", "col_cp", "token", "context"})
        for site in before["sites"]:
            self.assertEqual(set(site), {"file", "line", "col_cp", "token", "context"})
        rf.strata = {k: "overload" for k in rf.strata}  # a different stratifier must not change a single packet byte
        self.assertEqual(before, make_packet(rf, entry["sym_id"], 7, "a" * 40, "t" * 64))

    def test_type_level_declarations_are_dropped_from_the_frame_and_counted(self) -> None:
        # The Python extractor never emits `type_level` (only the TypeScript one does), so force the stratum for one declaration.
        base = RepoFrame(self.root, sorted(SRC), "o/r", "dev")
        victim = base.facts["decls"][0]["sym_id"]
        forced = {**base.strata, victim: "type_level"}
        with mock.patch("corpus_pipeline.classify_all", return_value=forced):
            rf = RepoFrame(self.root, sorted(SRC), "o/r", "dev")
        self.assertEqual(FRAME_EXCLUDED_STRATA, {"type_level"})
        self.assertEqual(rf.dropped, 1)
        self.assertNotIn(f"o/r|{victim}", [e["sym_id"] for e in rf.entries])
        self.assertEqual(len(rf.entries), len(base.entries) - 1)

    def test_missing_or_empty_tree_is_an_error_not_a_smaller_frame(self) -> None:
        with self.assertRaises(FileNotFoundError):
            RepoFrame(self.root / "absent", ["a.py"], "o/r", "dev")
        with self.assertRaises(FileNotFoundError):
            RepoFrame(self.root, [], "o/r", "dev")

    def test_per_repo_counts_are_reported(self) -> None:
        counts = RepoFrame(self.root, sorted(SRC), "o/r", "dev").counts()
        self.assertEqual(counts["excluded_files"], 1)  # vendor/lib.py
        self.assertEqual(counts["files"], 3)
        self.assertGreater(counts["entries"], 0)

    def test_heldout_is_refused_by_run_and_by_repoframe(self) -> None:
        with self.assertRaises(PermissionError):
            run(Path("x"), Path("y"), Path("z"), 5, split="heldout")
        with self.assertRaises(PermissionError):
            RepoFrame(self.root, sorted(SRC), "o/r", "heldout")


if __name__ == "__main__":
    unittest.main()
