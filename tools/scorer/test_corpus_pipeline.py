import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from corpus_fetch import cache_tree, kept_files, tree_hash
from corpus_pipeline import FRAME_EXCLUDED_STRATA, RepoFrame, draw_heldout, frame_counts, load_plan, make_packet, run, screen_files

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
        victim = next(d["sym_id"] for d in base.facts["decls"] if base.strata[d["sym_id"]] not in FRAME_EXCLUDED_STRATA)
        forced = {**base.strata, victim: "type_level"}
        with mock.patch("corpus_pipeline.classify_all", return_value=forced):
            rf = RepoFrame(self.root, sorted(SRC), "o/r", "dev")
        self.assertEqual(FRAME_EXCLUDED_STRATA, {"type_level", "bodyless_parameter", "object_property", "imported"})
        self.assertEqual(rf.dropped_by_stratum["type_level"], 1)
        self.assertEqual(rf.dropped, base.dropped + 1)
        self.assertNotIn(f"o/r|{victim}", [e["sym_id"] for e in rf.entries])
        self.assertEqual(len(rf.entries), len(base.entries) - 1)

    def test_imported_names_are_counted_and_not_in_the_frame(self) -> None:
        rf = RepoFrame(self.root, sorted(SRC), "o/r", "dev")
        self.assertGreater(rf.dropped_by_stratum["imported"], 0)
        self.assertTrue(all(e["stratum"] != "imported" for e in rf.entries))

    def test_every_frame_excluded_stratum_is_dropped_and_counted_by_name(self) -> None:
        base = RepoFrame(self.root, sorted(SRC), "o/r", "dev")
        victims = [d["sym_id"] for d in base.facts["decls"] if base.strata[d["sym_id"]] not in FRAME_EXCLUDED_STRATA][:2]
        forced = {**base.strata, victims[0]: "object_property", victims[1]: "bodyless_parameter"}
        with mock.patch("corpus_pipeline.classify_all", return_value=forced):
            rf = RepoFrame(self.root, sorted(SRC), "o/r", "dev")
        self.assertEqual(rf.dropped_by_stratum["object_property"], 1)
        self.assertEqual(rf.dropped_by_stratum["bodyless_parameter"], 1)
        self.assertEqual(rf.counts()["dropped_by_stratum"], rf.dropped_by_stratum)
        self.assertEqual(len(rf.entries), len(base.entries) - 2)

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


class TypeScriptFrame(unittest.TestCase):
    TS_DIR = os.environ.get("TS_MODULE_DIR")
    SRC = {"a.ts": "export function f(x: number) { return x; }\n", "b.ts": "import { f as g } from './a';\ng(1);\ng(2);\n"}

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        for rel, text in self.SRC.items():
            (self.root / rel).write_text(text, encoding="utf-8")

    def test_typescript_frame_requires_a_module_dir(self) -> None:
        with self.assertRaises(ValueError):
            RepoFrame(self.root, sorted(self.SRC), "o/r", "dev", "TypeScript")

    def test_unknown_language_is_refused_and_typescript_heldout_too(self) -> None:
        with self.assertRaises(ValueError):
            RepoFrame(self.root, sorted(self.SRC), "o/r", "dev", "Rust")
        with self.assertRaises(PermissionError):
            RepoFrame(self.root, sorted(self.SRC), "o/r", "heldout", "TypeScript", Path("."))

    @unittest.skipIf(TS_DIR is None, "TS_MODULE_DIR not set: NOT_RUN (needs a TypeScript 5.x install outside the repository)")
    def test_typescript_frame_has_entries_candidates_and_a_blind_packet(self) -> None:
        rf = RepoFrame(self.root, sorted(self.SRC), "o/r", "dev", "TypeScript", Path(self.TS_DIR or "."))
        self.assertIsNotNone(rf.graph)
        f = next(e for e in rf.entries if e["sym_id"].startswith("o/r|a.ts:") and e["k"] >= 2)
        self.assertEqual(rf.candidates(f["sym_id"])["alias_sites"], 3)  # `g` in the import specifier and its two calls
        text = json.dumps(make_packet(rf, f["sym_id"], 7, "a" * 40, "t" * 64))
        for forbidden in ("stratum", '"pi"', "inclusion", "kind", "flags", "scope"):
            self.assertNotIn(forbidden, text)


class EndToEnd(unittest.TestCase):
    """`run()` over a tiny cached tree: dev only, hash-verified, blind packets plus a separate draw.json."""

    SHA = "a" * 40

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cache = Path(self.tmp.name) / "cache"
        self.tree = cache_tree(self.cache, "o/r", self.SHA, "Python")
        for rel, text in SRC.items():
            (self.tree / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.tree / rel).write_text(text, encoding="utf-8")
        self.split = Path(self.tmp.name) / "split.json"
        self.split.write_text(
            json.dumps({"language": "Python", "repos": [{"full_name": "o/r", "split": "dev"}, {"full_name": "h/h", "split": "heldout"}]}),
            encoding="utf-8",
        )
        self.fetch = Path(self.tmp.name) / "fetch.json"

    def write_fetch(self, recorded_hash: str) -> None:
        self.fetch.write_text(
            json.dumps({"records": [{"full_name": "o/r", "sha": self.SHA, "tree_hash": recorded_hash}]}), encoding="utf-8"
        )  # no record for the heldout repository: it must never be looked up

    def test_run_writes_blind_packets_and_a_separate_draw_without_touching_heldout(self) -> None:
        self.write_fetch(tree_hash(self.tree, kept_files(self.tree, "Python")))
        out = Path(self.tmp.name) / "out"
        with mock.patch("corpus_pipeline.default_cache", return_value=self.cache):
            summary = run(self.split, self.fetch, out, 3)
        self.assertEqual(sorted(summary["per_repo"]), ["o/r"])
        draw = json.loads((out / "draw.json").read_text(encoding="utf-8"))
        self.assertEqual(draw["split"], "dev")
        packets = sorted(out.glob("packet-*.json"))
        self.assertEqual(len(packets), summary["stopped_after"])
        for packet_file in packets:
            text = packet_file.read_text(encoding="utf-8")
            for forbidden in ("stratum", '"pi"', "o/r|"):
                self.assertNotIn(forbidden, text)

    def test_run_refuses_a_tree_whose_hash_differs_from_the_record(self) -> None:
        self.write_fetch("0" * 64)
        with mock.patch("corpus_pipeline.default_cache", return_value=self.cache), self.assertRaises(ValueError):
            run(self.split, self.fetch, Path(self.tmp.name) / "out", 3)

    def test_count_only_returns_counts_without_symbol_ids_and_guards_heldout(self) -> None:
        self.write_fetch(tree_hash(self.tree, kept_files(self.tree, "Python")))
        with mock.patch("corpus_pipeline.default_cache", return_value=self.cache):
            counts = frame_counts(self.split, self.fetch, "dev")
            with self.assertRaises(PermissionError):
                frame_counts(self.split, self.fetch, "heldout")  # refused before any lookup: the heldout repo has no record
        self.assertEqual(sorted(counts["per_repo"]), ["o/r"])
        self.assertGreater(counts["frame_symbols"], 0)
        self.assertEqual(counts["repos_in_frame"], 1)
        text = json.dumps(counts)
        self.assertNotIn("|", text)  # frame ids are `<repo>|<sym_id>`: none may leave a count-only run
        self.assertNotIn("pkg/core.py:", text)

    def test_count_only_agrees_with_run_on_the_same_dev_inputs(self) -> None:
        self.write_fetch(tree_hash(self.tree, kept_files(self.tree, "Python")))
        with mock.patch("corpus_pipeline.default_cache", return_value=self.cache):
            counts = frame_counts(self.split, self.fetch, "dev")
            summary = run(self.split, self.fetch, Path(self.tmp.name) / "out", 3)
        for key in ("frame_symbols", "excluded", "dropped_by_stratum", "per_repo"):
            self.assertEqual(counts[key], summary[key], key)
        self.assertEqual(counts["frame_symbols_by_stratum"], summary["strata"])

    def test_empty_or_unknown_split_or_amendment_is_refused_before_reading(self) -> None:
        for bad in ("", None):
            with self.assertRaises(PermissionError):
                frame_counts(self.split, self.fetch, "heldout", None, bad)
        with self.assertRaises(ValueError):
            frame_counts(self.split, self.fetch, "Heldout", None, "A6")

    def test_a_failing_heldout_count_leaks_no_symbol_path_or_message(self) -> None:
        held = cache_tree(self.cache, "h/h", self.SHA, "Python")
        for rel, text in SRC.items():
            (held / rel).parent.mkdir(parents=True, exist_ok=True)
            (held / rel).write_text(text, encoding="utf-8")
        recorded = tree_hash(held, kept_files(held, "Python"))
        self.fetch.write_text(json.dumps({"records": [{"full_name": "h/h", "sha": self.SHA, "tree_hash": recorded}]}), encoding="utf-8")
        boom = ValueError("duplicate sym_id 'secret/path.py:1:2:hidden'")
        with (
            mock.patch("corpus_pipeline.default_cache", return_value=self.cache),
            mock.patch("corpus_pipeline.classify_all", side_effect=boom),
        ):
            with self.assertRaises(RuntimeError) as ctx:
                frame_counts(self.split, self.fetch, "heldout", None, "A6")
        self.assertEqual(str(ctx.exception), "heldout frame count failed for h/h: ValueError")
        self.assertIsNone(ctx.exception.__cause__)
        self.assertTrue(ctx.exception.__suppress_context__)
        # the same failure on the dev split stays verbose for debugging
        self.write_fetch(tree_hash(self.tree, kept_files(self.tree, "Python")))
        with (
            mock.patch("corpus_pipeline.default_cache", return_value=self.cache),
            mock.patch("corpus_pipeline.classify_all", side_effect=boom),
        ):
            with self.assertRaisesRegex(ValueError, "secret/path.py"):
                frame_counts(self.split, self.fetch, "dev")

    def test_heldout_count_only_runs_when_an_amendment_is_named(self) -> None:
        held = cache_tree(self.cache, "h/h", self.SHA, "Python")
        for rel, text in SRC.items():
            (held / rel).parent.mkdir(parents=True, exist_ok=True)
            (held / rel).write_text(text, encoding="utf-8")
        recorded = tree_hash(held, kept_files(held, "Python"))
        self.fetch.write_text(json.dumps({"records": [{"full_name": "h/h", "sha": self.SHA, "tree_hash": recorded}]}), encoding="utf-8")
        with mock.patch("corpus_pipeline.default_cache", return_value=self.cache):
            counts = frame_counts(self.split, self.fetch, "heldout", None, "A6")
        self.assertEqual((counts["split"], counts["authorised_by"], sorted(counts["per_repo"])), ("heldout", "A6", ["h/h"]))
        self.assertNotIn("|", json.dumps(counts))


PLAN_JSON = {
    "format": "heldout-draw-plan/1",
    "languages": {
        "Python": {
            "main_symbols": 4,
            "high_fanout_symbols": 2,
            "high_fanout_site_ceiling": 100,
            "supplement_per_stratum": 1,
            "double_label_share": 0.5,
        }
    },
}


class HeldoutDraw(unittest.TestCase):
    SHA = "b" * 40

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.cache = root / "cache"
        held = cache_tree(self.cache, "h/h", self.SHA, "Python")
        for rel, text in SRC.items():
            (held / rel).parent.mkdir(parents=True, exist_ok=True)
            (held / rel).write_text(text, encoding="utf-8")
        self.split = root / "split.json"
        self.split.write_text(json.dumps({"language": "Python", "repos": [{"full_name": "h/h", "split": "heldout"}]}), encoding="utf-8")
        self.fetch = root / "fetch.json"
        recorded = tree_hash(held, kept_files(held, "Python"))
        self.fetch.write_text(json.dumps({"records": [{"full_name": "h/h", "sha": self.SHA, "tree_hash": recorded}]}), encoding="utf-8")
        self.plan = root / "plan.json"
        self.plan.write_text(json.dumps(PLAN_JSON), encoding="utf-8")
        self.out = root / "out"

    def test_load_plan_validates_the_budgets(self) -> None:
        self.assertEqual(load_plan(self.plan, "Python")["main_symbols"], 4)
        with self.assertRaises(ValueError):
            load_plan(self.plan, "TypeScript")
        for bad in (
            {"main_symbols": 0},
            {"main_symbols": 2.5},
            {"high_fanout_symbols": True},
            {"double_label_share": 0},
            {"double_label_share": 1.5},
        ):
            spec = json.loads(json.dumps(PLAN_JSON))
            spec["languages"]["Python"].update(bad)
            self.plan.write_text(json.dumps(spec), encoding="utf-8")
            with self.assertRaises(ValueError, msg=str(bad)):
                load_plan(self.plan, "Python")
        self.plan.write_text(json.dumps({"format": "other", "languages": {}}), encoding="utf-8")
        with self.assertRaises(ValueError):
            load_plan(self.plan, "Python")

    def test_the_committed_plan_pins_the_a6_budgets(self) -> None:
        committed = Path(__file__).resolve().parents[2] / "corpus" / "heldout-draw-plan.json"
        for language in ("Python", "TypeScript"):
            self.assertEqual(
                load_plan(committed, language),
                {
                    "main_symbols": 300,
                    "high_fanout_symbols": 30,
                    "high_fanout_site_ceiling": 5000,
                    "supplement_per_stratum": 10,
                    "double_label_share": 0.2,
                },
            )

    def test_refused_without_an_amendment_before_any_tree_is_read(self) -> None:
        with mock.patch("corpus_pipeline.default_cache", side_effect=AssertionError("tree access")), self.assertRaises(PermissionError):
            draw_heldout(self.split, self.fetch, self.out, self.plan, "")

    def test_writes_blind_packets_and_a_separate_coordinator_draw(self) -> None:
        with mock.patch("corpus_pipeline.default_cache", return_value=self.cache):
            summary = draw_heldout(self.split, self.fetch, self.out, self.plan, "A6")
        draw_file = json.loads((self.out / "coordinator" / "draw.json").read_text(encoding="utf-8"))
        self.assertFalse((self.out / "draw.json").exists())  # the coordinator file never sits beside the packets
        self.assertEqual(list((self.out / "packets").glob("draw*")), [])
        self.assertEqual(draw_file["split"], "heldout")
        self.assertEqual(draw_file["plan"]["main_symbols"], 4)
        self.assertEqual(len(summary["packets_by_role"]["main"]), min(4, summary["frame_symbols"]))
        self.assertLessEqual(len(summary["double_label_packets"]), len(summary["packets_by_role"]["main"]))
        packets = list((self.out / "packets").glob("packet-*.json"))
        self.assertGreater(len(packets), 0)
        for packet_file in packets:
            text = packet_file.read_text(encoding="utf-8")
            for forbidden in ("stratum", '"pi"', "h/h|"):
                self.assertNotIn(forbidden, text)
            self.assertEqual(set(json.loads(text)), {"format", "packet_id", "repo", "sha", "tree_hash", "def", "sites"})
        self.assertEqual({p.stem.removeprefix("packet-") for p in packets}, set(summary["strata_of_packets"]))

    def test_a_non_empty_output_directory_is_refused_so_stale_packets_never_mix(self) -> None:
        self.out.mkdir()
        (self.out / "old.txt").write_text("x", encoding="utf-8")
        with mock.patch("corpus_pipeline.default_cache", return_value=self.cache), self.assertRaises(RuntimeError) as ctx:
            draw_heldout(self.split, self.fetch, self.out, self.plan, "A6")
        self.assertEqual(str(ctx.exception), "heldout draw failed: FileExistsError")

    def test_packets_are_written_once_per_symbol_across_roles(self) -> None:
        spec = json.loads(json.dumps(PLAN_JSON))
        spec["languages"]["Python"].update({"main_symbols": 1000, "supplement_per_stratum": 1000})
        self.plan.write_text(json.dumps(spec), encoding="utf-8")
        with mock.patch("corpus_pipeline.default_cache", return_value=self.cache):
            summary = draw_heldout(self.split, self.fetch, self.out, self.plan, "A6")
        roles = summary["packets_by_role"]
        self.assertTrue(set(roles["supplement"]) <= set(roles["main"]))  # the whole frame is in main here
        files = [p.name for p in (self.out / "packets").glob("packet-*.json")]
        self.assertEqual(len(files), len(set(files)))
        self.assertEqual(len(files), len(set(roles["main"]) | set(roles["high_fanout"])))

    def test_skipped_high_fanout_symbols_are_listed_for_the_coordinator_only(self) -> None:
        with mock.patch("corpus_pipeline.default_cache", return_value=self.cache):
            summary = draw_heldout(self.split, self.fetch, self.out, self.plan, "A6")
        self.assertIsInstance(summary["high_fanout_skipped"], list)

    def test_a_failure_leaks_no_symbol_or_message(self) -> None:
        boom = ValueError("duplicate sym_id 'secret/path.py:1:2:hidden'")
        with (
            mock.patch("corpus_pipeline.default_cache", return_value=self.cache),
            mock.patch("corpus_pipeline.classify_all", side_effect=boom),
            self.assertRaises(RuntimeError) as ctx,
        ):
            draw_heldout(self.split, self.fetch, self.out, self.plan, "A6")
        self.assertEqual(str(ctx.exception), "heldout draw failed for h/h: ValueError")
        self.assertTrue(ctx.exception.__suppress_context__)


if __name__ == "__main__":
    unittest.main()
