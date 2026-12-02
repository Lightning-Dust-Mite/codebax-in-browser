import json
import tempfile
import unittest
from pathlib import Path

from corpus_pipeline import RepoFrame, make_packet, run, screen_files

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

    def test_heldout_frame_counting_is_refused(self) -> None:
        with self.assertRaises(PermissionError):
            run(Path("x"), Path("y"), Path("z"), 5, split="heldout")


if __name__ == "__main__":
    unittest.main()
