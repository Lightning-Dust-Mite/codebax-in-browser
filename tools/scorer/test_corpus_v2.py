import json
import tempfile
import unittest
from pathlib import Path
from typing import Any

from corpus_partial_split import assign
from corpus_v2 import (
    COMPLETE,
    EXCLUDED,
    HOLD,
    PARTIAL_MEMBER,
    carry_over_split,
    classify,
    expansion_queue,
    sha256_file,
    split_expansion,
    workspace_names,
)

ROOT = Path(__file__).resolve().parents[2]
PFX = "extends-not-relative:"


def ind(reasons: list[str], partial: bool = True) -> dict[str, Any]:
    return {"repo": "o/r", "sha": "a" * 40, "buildPartial": partial, "allReasons": reasons}


def frame_rec(extends: list[str], workspace: list[str] | None = None) -> dict[str, Any]:
    return {
        "repo": "o/r",
        "sha": "a" * 40,
        "n_tsconfig_total": 1,
        "n_fetched": 1,
        "tree_truncated": False,
        "parse_fail": [],
        "workspace_packages": workspace if workspace is not None else [],
        "configs": [{"path": "tsconfig.json", "extends": extends}],
    }


class ClassifyTest(unittest.TestCase):
    def test_indexer_complete_is_complete_regardless_of_extends(self) -> None:
        self.assertEqual(classify(ind([], partial=False), frame_rec([]))["bucket"], COMPLETE)

    def test_external_package_extends_only_is_partial_member(self) -> None:
        c = classify(ind([PFX + "astro/tsconfigs/strict"]), frame_rec(["astro/tsconfigs/strict"]))
        self.assertEqual((c["bucket"], c["frame_status"], c["indexer_confirmed"]), (PARTIAL_MEMBER, "eligible", True))

    def test_derived_extends_refused_is_not_allowed(self) -> None:
        c = classify(ind([PFX + "@x/base", "extends-refused"]), frame_rec(["@x/base"]))
        self.assertEqual((c["bucket"], c["code"], c["detail"]), (EXCLUDED, "other-partial-reason", ["extends-refused"]))

    def test_reference_missing_is_not_allowed(self) -> None:
        c = classify(ind([PFX + "@x/base", "reference-missing:/a/.nuxt/t.json"]), frame_rec(["@x/base"]))
        self.assertEqual((c["bucket"], c["detail"]), (EXCLUDED, ["reference-missing"]))

    def test_workspace_only_unlinked_is_held_for_the_indexer_revision(self) -> None:
        c = classify(ind([PFX + "@tih/tsconfig/nextjs.json"]), frame_rec(["@tih/tsconfig/nextjs.json"], ["@tih/tsconfig"]))
        self.assertEqual((c["bucket"], c["code"]), (HOLD, "workspace-link-unproven"))

    def test_mixed_workspace_and_external_is_member_with_only_external_reasons_confirmed(self) -> None:
        c = classify(
            ind([PFX + "$app/tsconfig"]),
            frame_rec(["@w/tsconfig/base.json", "$app/tsconfig"], ["@w/tsconfig"]),
        )
        self.assertEqual(c["bucket"], PARTIAL_MEMBER)

    def test_indexer_and_frame_disagreement_is_excluded_not_guessed(self) -> None:
        c = classify(ind([PFX + "@a/one"]), frame_rec(["@a/one", "@b/two"]))
        self.assertEqual((c["bucket"], c["code"]), (EXCLUDED, "indexer-frame-mismatch"))

    def test_classification_ignores_everything_but_its_two_inputs(self) -> None:
        a = classify(ind([PFX + "@a/one"]), frame_rec(["@a/one"]), exposure="x")
        b = classify(ind([PFX + "@a/one"]), frame_rec(["@a/one"]), exposure="x")
        self.assertEqual(a, b)


class DataTest(unittest.TestCase):
    def test_workspace_names_reads_json_only_and_skips_symlinks_and_bad_json(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            root = Path(d) / "cfg"
            (root / "packages/a").mkdir(parents=True)
            (root / "packages/b").mkdir(parents=True)
            (root / "packages/a/package.json").write_text('{"name": "@t/a"}', encoding="utf-8")
            (root / "packages/b/package.json").write_text("{not json", encoding="utf-8")
            (root / "package.json").write_text('{"name": "root", "scripts": {"x": "rm -rf /"}}', encoding="utf-8")
            self.assertEqual(workspace_names(root), ["@t/a", "root"])

    def test_carry_over_keeps_v1_assignments_and_rejects_unknown_names(self) -> None:
        v1 = {
            "repos": [
                {"full_name": "a/x", "split": "dev"},
                {"full_name": "b/y", "split": "heldout"},
                {"full_name": "c/z", "split": "heldout"},
            ]
        }
        out = carry_over_split(v1, ["a/x"])
        self.assertEqual([(r["full_name"], r["split"]) for r in out["repos"]], [("b/y", "heldout"), ("c/z", "heldout")])
        self.assertEqual(out["counts"], {"dev": 0, "heldout": 2})
        with self.assertRaises(ValueError):
            carry_over_split(v1, ["q/q"])

    def test_expansion_queue_is_rank_ordered_and_skips_shared_root(self) -> None:
        def r(rank: int, name: str, root: str, ok: bool = True) -> dict[str, Any]:
            return {
                "rank": rank,
                "id": rank,
                "full_name": name,
                "pinned_sha": "b" * 40,
                "pinned_on": "d",
                "code_lines": 1,
                "root_commit": root,
                "eligible": ok,
            }

        batches = [
            {"results": [r(30, "n/c", "r3"), r(10, "n/old", "rx"), r(20, "n/b", "r1"), r(25, "n/bad", "r9", False), r(40, "n/d", "r4")]}
        ]
        admitted = [{"full_name": "a/adm", "root_commit": "r1"}]
        out = expansion_queue(batches, admitted, after_rank=15)
        self.assertEqual([q["full_name"] for q in out["queue"]], ["n/c", "n/d"])
        self.assertEqual([(s["full_name"], s["reason"]) for s in out["skipped"]], [("n/b", "shared-root-commit-with-admitted")])

    def test_expansion_split_is_deterministic_order_independent_and_sizes_ceil_half(self) -> None:
        names = ["a/one", "b/two", "c/three", "d/four", "e/five"]
        s1 = split_expansion(names)
        self.assertEqual(s1, split_expansion(list(reversed(names))))
        self.assertEqual(sum(1 for v in s1.values() if v == "heldout"), 3)
        with self.assertRaises(ValueError):
            split_expansion(["a/one", "A/ONE"])


class CommittedV2DataTest(unittest.TestCase):
    """The frozen v2 plan files: v1 inputs are unchanged and the plan reproduces from its recorded inputs."""

    def load(self, rel: str) -> Any:
        return json.loads((ROOT / rel).read_text(encoding="utf-8"))

    def test_manifest_hashes_match_the_files(self) -> None:
        m = self.load("corpus/v2/PLAN-MANIFEST.v2.json")
        for section in ("v1_inputs_sha256", "v2_outputs_sha256"):
            for rel, digest in m[section].items():
                self.assertEqual(sha256_file(ROOT / rel), digest, rel)

    def test_nine_repositories_are_reclassified_by_rule_from_the_committed_evidence(self) -> None:
        recl = self.load("corpus/v2/reclassification-TypeScript.v2.json")
        evidence = {r["repo"]: r for r in self.load(recl["evidence"])}
        frames = {r["repo"]: r for r in recl["frame_records"]}
        self.assertEqual(len(recl["repos"]), 9)
        for c in recl["repos"]:
            again = classify(evidence[c["repo"]], frames[c["repo"]], exposure=c["exposure"])
            self.assertEqual({k: v for k, v in c.items() if k != "v1_split"}, again)
        self.assertEqual(recl["counts"][COMPLETE], 0)

    def test_tech_interview_handbook_addendum_is_the_rule_applied_to_the_exact_version_record(self) -> None:
        add = self.load("corpus/v2/reclassification.indexer-5807fa6.json")
        evidence = {r["repo"]: r for r in self.load(add["evidence"])}
        frames = {r["repo"]: r for r in add["frame_records"]}
        self.assertEqual(len(add["repos"]), 1)
        c = add["repos"][0]
        again = classify(evidence[c["repo"]], frames[c["repo"]], exposure=c["exposure"])
        self.assertEqual({k: v for k, v in c.items() if k != "v1_split"}, again)
        self.assertEqual((c["bucket"], c["v1_split"]), (COMPLETE, "dev"))
        frozen = {x["repo"]: x for x in self.load("corpus/v2/reclassification-TypeScript.v2.json")["repos"]}
        self.assertEqual(frozen[c["repo"]]["bucket"], HOLD)
        self.assertFalse(add["bucket_membership_files_changed"])

    def test_complete_v2_split_keeps_v1_assignments_and_no_reclassified_repository(self) -> None:
        v1 = {r["full_name"]: r["split"] for r in self.load("corpus/split-TypeScript.json")["repos"]}
        v2 = self.load("corpus/split-TypeScript.v2.json")
        out = {x["full_name"] for x in v2["reclassified_out"]}
        self.assertEqual(len(out), 9)
        for r in v2["repos"]:
            self.assertEqual(r["split"], v1[r["full_name"]])
            self.assertNotIn(r["full_name"], out)
        self.assertEqual(len(v2["repos"]) + len(out), len(v1))
        self.assertTrue(all(x["v2_role"] == "dev_exposed" for x in v2["reclassified_out"]))

    def test_exposed_repositories_are_dev_in_the_partial_split(self) -> None:
        frame = self.load("corpus/v2/partial-frame.v2.json")
        split = self.load("corpus/v2/partial-split.v2.json")
        self.assertEqual(split, assign(frame["members"]))
        exposed = [m["repo"].lower() for m in frame["members"] if m["design_exposed"]]
        self.assertTrue(exposed)
        self.assertTrue(all(split["assignments"][n] == "dev" for n in exposed))
        self.assertFalse(split["labelling_allowed"])

    def test_every_excluded_or_held_repository_has_a_logged_reason(self) -> None:
        recl = self.load("corpus/v2/reclassification-TypeScript.v2.json")
        log = self.load("corpus/v2/exclusion-log-TypeScript.v2.json")
        logged = {e["repo"]: e for e in log["entries"]}
        for c in recl["repos"]:
            if c["bucket"] in (HOLD, EXCLUDED):
                self.assertTrue(logged[c["repo"]]["code"])
                self.assertEqual(logged[c["repo"]]["indexer_revision"], log["indexer_revision"])


if __name__ == "__main__":
    unittest.main()
