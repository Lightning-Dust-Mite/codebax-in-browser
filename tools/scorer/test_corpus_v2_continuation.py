import copy
import json
import unittest
from pathlib import Path
from typing import Any

from corpus_partial_split import assign
from corpus_v2_continuation import (
    COMPLETE_AFTER_STOP,
    batch_entries_from_freeze2,
    build_outputs,
    classify_batch,
)
from corpus_v2_freeze2 import key

ROOT = Path(__file__).resolve().parents[2]
PFX = "extends-not-relative:"


def sha(c: str) -> str:
    return c * 40


def ind(repo: str, s: str, reasons: list[str]) -> dict[str, Any]:
    return {"repo": repo, "sha": s, "buildPartial": bool(reasons), "allReasons": reasons}


def frm(repo: str, s: str, extends: list[str], workspace: list[str] | None = None) -> dict[str, Any]:
    return {
        "repo": repo,
        "sha": s,
        "n_tsconfig_total": 1,
        "n_fetched": 1,
        "tree_truncated": False,
        "parse_fail": [],
        "workspace_packages": workspace or [],
        "configs": [{"path": "tsconfig.json", "extends": extends}],
    }


def member(repo: str, exposed: bool = False) -> dict[str, Any]:
    return {
        "repo": repo,
        "sha": sha("0"),
        "status": "eligible",
        "design_exposed": exposed,
        "origin": "v1-frame",
        "exposure": "design" if exposed else None,
        "indexer_confirmed": True,
        "indexer_reasons": [],
    }


def make_input(n_existing: int = 2) -> dict[str, Any]:
    """Freeze 2 frame of `n_existing` non-exposed members plus 2 exposed; a batch of 5 covering every outcome."""
    members = [member(f"e/m{i}") for i in range(n_existing)] + [member("e/exposed", True), member("e/exposed2", True)]
    rows: list[tuple[str, str, list[str], dict[str, Any]]] = [
        ("q/entrant", sha("1"), [PFX + "@q/base"], {"extends": ["@q/base"]}),
        ("q/complete", sha("2"), [], {}),
        ("q/refused", sha("3"), [PFX + "@r/base", "extends-refused"], {"extends": ["@r/base"]}),
        ("q/ws", sha("4"), [PFX + "@w/cfg"], {"extends": ["@w/cfg"], "workspace": ["@w/cfg"]}),
        ("e/m0", sha("5"), [PFX + "@x/base"], {"extends": ["@x/base"]}),  # already a member (other pin)
    ]
    entries = [{"rank": 240 + i, "full_name": r, "pinned_sha": s} for i, (r, s, _, _) in enumerate(rows)]
    return {
        "revision": "a" * 40,
        "freeze2_indexer_revision": "b" * 40,
        "run_revision": "a" * 40,
        "batches": [{"batch": 1, "entries": entries}],
        "freeze2_frame": {"members": members, "excluded": [], "confirm_with_indexer": "x"},
        "indexer": {key(r, s): ind(r, s, rs) for r, s, rs, _ in rows},
        "frames": {key(r, s): frm(r, s, o.get("extends", []), o.get("workspace")) for r, s, _, o in rows},
        "evidence": {"indexer_records": "ev.json"},
    }


class ClassifyTest(unittest.TestCase):
    def setUp(self) -> None:
        self.out = build_outputs(make_input())

    def test_outcome_mapping(self) -> None:
        walk = self.out["queue-walk.continuation.json"]["outcomes"]
        self.assertEqual(
            [(o["full_name"], o["outcome"], o["code"]) for o in walk],
            [
                ("q/entrant", "partial_frame_candidate", "package-extends-only"),
                ("q/complete", "complete_not_admitted", COMPLETE_AFTER_STOP),
                ("q/refused", "excluded", "other-partial-reason"),
                ("q/ws", "held", "workspace-link-unproven"),
                ("e/m0", "already_frame_member", "package-extends-only"),
            ],
        )

    def test_complete_repository_never_enters_the_frame_or_a_complete_split(self) -> None:
        names = {m["repo"] for m in self.out["partial-frame.continuation.json"]["members"]}
        self.assertNotIn("q/complete", names)
        self.assertEqual(names, {"e/m0", "e/m1", "e/exposed", "e/exposed2", "q/entrant"})
        self.assertNotIn("complete-split.continuation.json", self.out)

    def test_entrant_is_non_exposed_and_carried_members_are_verbatim(self) -> None:
        inp = make_input()
        frame = {m["repo"]: m for m in self.out["partial-frame.continuation.json"]["members"]}
        self.assertFalse(frame["q/entrant"]["design_exposed"])
        self.assertEqual((frame["q/entrant"]["origin"], frame["q/entrant"]["exposure"]), ("continuation", None))
        self.assertEqual(frame["e/exposed"], inp["freeze2_frame"]["members"][2])

    def test_every_batch_repository_has_exactly_one_logged_outcome_with_reason(self) -> None:
        log = self.out["exclusion-log.continuation.json"]["entries"]
        self.assertEqual(sorted(e["repo"] for e in log), sorted(["q/entrant", "q/complete", "q/refused", "q/ws", "e/m0"]))
        by = {e["repo"]: e for e in log}
        self.assertEqual(by["q/complete"]["code"], COMPLETE_AFTER_STOP)
        self.assertEqual(by["q/complete"]["bucket_excluded_from"], ["complete"])
        self.assertEqual(by["q/refused"]["bucket_excluded_from"], ["complete", "partial-frame"])

    def test_sufficiency_counts_repositories_only(self) -> None:
        # 2 existing non-exposed + 1 entrant = 3 non-exposed < 8: insufficient; labelling stays false whatever the batch holds.
        split = self.out["partial-split.continuation.json"]
        self.assertEqual((split["status"], split["labelling_allowed"]), ("INSUFFICIENT_FRAME", False))
        self.assertEqual(split["counts"], {"heldout": 3, "dev": 2})

    def test_eight_non_exposed_members_make_the_frame_sufficient_with_unchanged_rule(self) -> None:
        out = build_outputs(make_input(n_existing=7))
        split = out["partial-split.continuation.json"]
        self.assertEqual((split["status"], split["counts"]), ("SUFFICIENT", {"heldout": 8, "dev": 2}))
        self.assertEqual(split["rule"], "gateb-partial-split/v1")
        self.assertFalse(out["labelling-gate.continuation.json"]["partial"]["labelling_allowed"])  # statistical review NOT_RUN

    def test_build_is_deterministic_and_does_not_mutate_inputs(self) -> None:
        inp = make_input()
        before = copy.deepcopy(inp)
        self.assertEqual(build_outputs(inp), build_outputs(make_input()))
        self.assertEqual(inp, before)

    def test_a_repository_is_placed_once_across_batches(self) -> None:
        inp = make_input()
        inp["batches"].append({"batch": 2, "entries": [{"rank": 301, "full_name": "q/entrant", "pinned_sha": sha("1")}]})
        walk = build_outputs(inp)["queue-walk.continuation.json"]["outcomes"]
        self.assertEqual(walk[-1]["outcome"], "already_frame_member")

    def test_classify_batch_rank_order_regardless_of_input_order(self) -> None:
        inp = make_input()
        entries = list(reversed(inp["batches"][0]["entries"]))
        out = classify_batch(entries, inp["indexer"], inp["frames"], {"e/m0"}, 1)
        self.assertEqual([o["rank"] for o in out], sorted(o["rank"] for o in out))


class CommittedFreeze2Unchanged(unittest.TestCase):
    def load(self, rel: str) -> Any:
        return json.loads((ROOT / rel).read_text(encoding="utf-8"))

    def test_freeze2_members_reproduce_the_freeze2_split_digest(self) -> None:
        frame = self.load("corpus/v2/freeze2/partial-frame.freeze2.json")
        split = self.load("corpus/v2/freeze2/partial-split.freeze2.json")
        self.assertEqual(assign(frame["members"])["split_digest"], split["split_digest"])

    def test_batch_one_is_the_19_unreached_queue_members_in_rank_order(self) -> None:
        entries = batch_entries_from_freeze2(self.load("corpus/v2/freeze2/queue-walk.freeze2.json"))
        self.assertEqual((len(entries), entries[0]["rank"], entries[-1]["rank"]), (19, 240, 299))
        self.assertEqual([e["rank"] for e in entries], sorted(e["rank"] for e in entries))
        queue = {q["full_name"]: q["pinned_sha"] for q in self.load("corpus/v2/expansion-queue-TypeScript.v2.json")["queue"]}
        self.assertTrue(all(queue[e["full_name"]] == e["pinned_sha"] for e in entries))

    def test_freeze2_manifest_hashes_still_match(self) -> None:
        from corpus_v2_freeze2 import sha256_path

        m = self.load("corpus/v2/freeze2/MANIFEST.freeze2.json")
        for rel, digest in m["outputs_sha256"].items():
            self.assertEqual(sha256_path(ROOT / rel), digest, rel)


if __name__ == "__main__":
    unittest.main()
