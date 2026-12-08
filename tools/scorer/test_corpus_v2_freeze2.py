import copy
import json
import unittest
from pathlib import Path
from typing import Any

from corpus_split import normalize
from corpus_v2 import split_expansion
from corpus_v2_freeze2 import MissingRecord, build_outputs, key, labelling_gate, walk_queue

ROOT = Path(__file__).resolve().parents[2]
PFX = "extends-not-relative:"


def sha(c: str) -> str:
    return c * 40


def ind(repo: str, s: str, reasons: list[str]) -> dict[str, Any]:
    return {"repo": repo, "sha": s, "buildPartial": bool(reasons), "allReasons": reasons}


def frm(repo: str, s: str, extends: list[str]) -> dict[str, Any]:
    return {
        "repo": repo,
        "sha": s,
        "n_tsconfig_total": 1,
        "n_fetched": 1,
        "tree_truncated": False,
        "parse_fail": [],
        "workspace_packages": [],
        "configs": [{"path": "tsconfig.json", "extends": extends}],
    }


def queue_entry(rank: int, name: str, s: str) -> dict[str, Any]:
    return {"rank": rank, "id": rank, "full_name": name, "pinned_sha": s, "pinned_on": "d", "code_lines": 1, "root_commit": f"r{rank}"}


def make_input() -> dict[str, Any]:
    """3 retained (1 turns partial), 1 of the nine (returns complete), 1 v1 frame member, queue of 5, target 2."""
    records: list[tuple[str, str, list[str]]] = [
        ("a/keep-dev", sha("1"), []),
        ("b/keep-held", sha("2"), []),
        ("c/turns-partial", sha("3"), [PFX + "@x/base"]),
        ("n/nine-ok", sha("4"), []),
        ("f/frame-ok", sha("5"), [PFX + "@f/base"]),
        ("q/one", sha("6"), [PFX + "@q/base"]),
        ("q/two", sha("7"), []),
        ("q/three", sha("8"), [PFX + "@refused", "extends-refused"]),
        ("q/four", sha("9"), []),
        ("q/five", sha("a"), []),
    ]
    extends = {"c/turns-partial": ["@x/base"], "f/frame-ok": ["@f/base"], "q/one": ["@q/base"], "q/three": ["@refused"]}
    split_rows = [
        {"rank": 1, "full_name": "a/keep-dev", "pinned_sha": sha("1"), "split": "dev"},
        {"rank": 2, "full_name": "b/keep-held", "pinned_sha": sha("2"), "split": "heldout"},
        {"rank": 3, "full_name": "c/turns-partial", "pinned_sha": sha("3"), "split": "heldout"},
        {"rank": 4, "full_name": "n/nine-ok", "pinned_sha": sha("4"), "split": "heldout"},
    ]
    return {
        "revision": "r" * 40,
        "run_revision": "r" * 40,
        "target_new": 2,
        "nine": ["n/nine-ok"],
        "split_v1": {"repos": split_rows},
        "split_v2": {"repos": split_rows[:3]},
        "frame_v2": {"members": [{"repo": "f/frame-ok", "sha": sha("5")}]},
        "queue": {
            "queue": [
                queue_entry(10, "q/one", sha("6")),
                queue_entry(11, "q/two", sha("7")),
                queue_entry(12, "q/three", sha("8")),
                queue_entry(13, "q/four", sha("9")),
                queue_entry(14, "q/five", sha("a")),
            ]
        },
        "freeze1_exclusions": {"entries": [{"repo": "n/nine-ok", "sha": sha("4"), "code": "workspace-link-unproven", "rerun_when": "x"}]},
        "indexer": {key(r, s): ind(r, s, rs) for r, s, rs in records},
        "frames": {key(r, s): frm(r, s, extends.get(r, [])) for r, s, _ in records},
        "evidence": {"indexer_records": "ev.json"},
    }


class WalkTest(unittest.TestCase):
    def test_stops_at_target_and_never_classifies_later_members(self) -> None:
        seen: list[str] = []

        def c(q: Any) -> dict[str, Any]:
            seen.append(q["full_name"])
            return {"bucket": "complete", "code": "indexer-complete"}

        q = [{"rank": i, "full_name": f"o/r{i}", "pinned_sha": sha("a")} for i in range(5)]
        w = walk_queue(q, 2, c)
        self.assertEqual(seen, ["o/r0", "o/r1"])
        self.assertEqual([o["outcome"] for o in w["outcomes"]], ["admitted_complete"] * 2 + ["not_reached"] * 3)
        self.assertEqual((w["shortfall"], w["queue_exhausted"], w["stop_rank"]), (0, False, 1))

    def test_exhausted_queue_reports_shortfall_and_does_not_pad(self) -> None:
        q = [{"rank": 1, "full_name": "o/a", "pinned_sha": sha("a")}]
        w = walk_queue(q, 2, lambda _q: {"bucket": "partial_frame_member", "code": "package-extends-only"})
        self.assertEqual((w["admitted"], w["shortfall"], w["queue_exhausted"]), ([], 2, True))


class GateTest(unittest.TestCase):
    def test_sufficient_but_review_not_run_blocks_labelling(self) -> None:
        g = labelling_gate("partial", "SUFFICIENT", 8, 6, [], min_heldout=8)
        self.assertEqual((g["frame_conditions_met"], g["labelling_allowed"]), (True, False))
        self.assertTrue(any("statistical review" in s for s in g["shortfall"]))

    def test_review_recorded_and_conditions_met_allows(self) -> None:
        self.assertTrue(labelling_gate("partial", "SUFFICIENT", 8, 6, [], min_heldout=8, review_recorded=True)["labelling_allowed"])

    def test_exact_shortfall_is_named(self) -> None:
        g = labelling_gate("partial", "INSUFFICIENT_FRAME", 6, 2, ["x/y"], min_heldout=8, review_recorded=True)
        self.assertFalse(g["labelling_allowed"])
        self.assertEqual(len(g["shortfall"]), 3)
        self.assertIn("short by 2", " ".join(g["shortfall"]))


class BuildTest(unittest.TestCase):
    def setUp(self) -> None:
        self.out = build_outputs(make_input())

    def test_complete_bucket_is_frozen_v1_plus_returned_nine_plus_admitted(self) -> None:
        rows = {r["full_name"]: r for r in self.out["complete-split.freeze2.json"]["repos"]}
        self.assertEqual(set(rows), {"a/keep-dev", "b/keep-held", "n/nine-ok", "q/two", "q/four"})
        self.assertEqual((rows["a/keep-dev"]["split"], rows["b/keep-held"]["split"]), ("dev", "heldout"))
        self.assertEqual((rows["n/nine-ok"]["split"], rows["n/nine-ok"]["role"]), ("dev", "dev_exposed"))
        want = split_expansion(["q/two", "q/four"])
        self.assertEqual({n: rows[n]["split"] for n in ("q/two", "q/four")}, {n: want[normalize(n)] for n in ("q/two", "q/four")})

    def test_queue_member_after_the_stop_point_is_logged_not_reached(self) -> None:
        w = self.out["queue-walk.freeze2.json"]
        self.assertEqual(
            [o["outcome"] for o in w["outcomes"]],
            ["partial_frame_candidate", "admitted_complete", "excluded", "admitted_complete", "not_reached"],
        )
        codes = {e["repo"]: e["code"] for e in self.out["exclusion-log.freeze2.json"]["entries"]}
        self.assertEqual(codes["q/five"], "not-reached-by-stop-rule")
        self.assertEqual(codes["q/three"], "other-partial-reason")

    def test_reclassified_retained_repository_leaves_complete_and_joins_the_frame_as_dev_exposed(self) -> None:
        frame = {m["repo"]: m for m in self.out["partial-frame.freeze2.json"]["members"]}
        self.assertEqual(set(frame), {"c/turns-partial", "f/frame-ok", "q/one"})
        split = self.out["partial-split.freeze2.json"]["assignments"]
        self.assertEqual(split["c/turns-partial"], "dev")
        self.assertEqual(frame["c/turns-partial"]["origin"], "retained-reclassified")
        self.assertTrue(all(m["indexer_confirmed"] for m in frame.values()))

    def test_labelling_is_false_with_exact_shortfall(self) -> None:
        gate = self.out["labelling-gate.freeze2.json"]
        self.assertFalse(gate["partial"]["labelling_allowed"])
        self.assertIn("INSUFFICIENT_FRAME", " ".join(gate["partial"]["shortfall"]))
        self.assertFalse(self.out["partial-split.freeze2.json"]["labelling_allowed"])

    def test_freeze1_exclusion_entries_are_carried_with_their_rerun_result(self) -> None:
        carried = self.out["exclusion-log.freeze2.json"]["carried_freeze1_entries"]
        self.assertEqual((carried[0]["status"], carried[0]["rerun_result"]["bucket"]), ("resolved", "complete"))

    def test_build_is_deterministic_and_does_not_mutate_inputs(self) -> None:
        inp = make_input()
        before = copy.deepcopy(inp)
        self.assertEqual(build_outputs(inp), build_outputs(make_input()))
        self.assertEqual(inp, before)

    def test_missing_record_is_an_error_not_a_guess(self) -> None:
        inp = make_input()
        del inp["indexer"][key("a/keep-dev", sha("1"))]
        with self.assertRaises(MissingRecord):
            build_outputs(inp)

    def test_repository_admitted_to_complete_is_removed_from_the_frame(self) -> None:
        inp = make_input()
        inp["frame_v2"]["members"].append({"repo": "q/two", "sha": sha("7")})  # v1 frame sha classified partial, queue sha complete
        inp["indexer"][key("q/two", sha("7"))] = ind("q/two", sha("7"), [])
        out = build_outputs(inp)
        self.assertNotIn("q/two", {m["repo"] for m in out["partial-frame.freeze2.json"]["members"]})


class CommittedFreeze2Test(unittest.TestCase):
    """Committed Freeze 2 files: hashes match, outputs reproduce from the committed records, frozen files untouched."""

    def load(self, rel: str) -> Any:
        return json.loads((ROOT / rel).read_text(encoding="utf-8"))

    def test_manifest_hashes_match(self) -> None:
        from corpus_v2_freeze2 import sha256_path

        m = self.load("corpus/v2/freeze2/MANIFEST.freeze2.json")
        for section in ("frozen_inputs_sha256", "recorded_inputs_sha256", "outputs_sha256"):
            for rel, digest in m[section].items():
                self.assertEqual(sha256_path(ROOT / rel), digest, rel)

    def test_outputs_reproduce_from_recorded_inputs(self) -> None:
        from corpus_v2_freeze2_run import EVIDENCE_DIR, NINE, TARGET_NEW

        m = self.load("corpus/v2/freeze2/MANIFEST.freeze2.json")
        idx, frames = self.load(f"{EVIDENCE_DIR}/indexer-records.json"), self.load(f"{EVIDENCE_DIR}/frame-records.json")
        inp = {
            "revision": m["indexer_revision"],
            "run_revision": m["classification_run_revision"],
            "target_new": TARGET_NEW,
            "nine": list(NINE),
            "split_v1": self.load("corpus/split-TypeScript.json"),
            "split_v2": self.load("corpus/split-TypeScript.v2.json"),
            "frame_v2": self.load("corpus/v2/partial-frame.v2.json"),
            "queue": self.load("corpus/v2/expansion-queue-TypeScript.v2.json"),
            "freeze1_exclusions": self.load("corpus/v2/exclusion-log-TypeScript.v2.json"),
            "indexer": {key(r["repo"], r["sha"]): r for r in idx["records"]},
            "frames": {key(r["repo"], r["sha"]): r for r in frames["records"]},
            "evidence": {"indexer_records": f"{EVIDENCE_DIR}/indexer-records.json"},
        }
        for name, obj in build_outputs(inp).items():
            self.assertEqual(self.load(f"corpus/v2/freeze2/{name}"), obj, name)

    def test_no_label_or_accuracy_input_is_named_in_the_manifest(self) -> None:
        m = self.load("corpus/v2/freeze2/MANIFEST.freeze2.json")
        names = " ".join([*m["frozen_inputs_sha256"], *m["recorded_inputs_sha256"], *m["outputs_sha256"]])
        for forbidden in ("labels", "heldout/", "draw-"):
            self.assertNotIn(forbidden, names)

    def test_freeze2_partial_split_is_the_unchanged_rule_over_its_frame(self) -> None:
        from corpus_partial_split import assign

        frame, split = self.load("corpus/v2/freeze2/partial-frame.freeze2.json"), self.load("corpus/v2/freeze2/partial-split.freeze2.json")
        expected = assign(frame["members"])
        for k in ("assignments", "counts", "status", "split_digest", "rule", "salt"):
            self.assertEqual(split[k], expected[k], k)


if __name__ == "__main__":
    unittest.main()
