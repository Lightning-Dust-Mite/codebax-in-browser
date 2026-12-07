import json
import unittest
from pathlib import Path
from typing import Any

from corpus_partial_frame import (
    CANDIDATE_UNVERIFIED,
    ELIGIBLE,
    EXCLUDED,
    build_frame,
    decide,
    is_relative,
    package_name,
    partial_reasons,
)

ROOT = Path(__file__).resolve().parents[2]


def rec(repo: str, extends: list[list[str]], *, total: int | None = None, workspace: list[str] | None = None, **kw: Any) -> dict[str, Any]:
    configs = [{"path": f"p{i}/tsconfig.json", "extends": e} for i, e in enumerate(extends)]
    n = len(configs)
    base: dict[str, Any] = {
        "repo": repo,
        "sha": "a" * 40,
        "n_tsconfig_total": n if total is None else total,
        "n_fetched": n,
        "tree_truncated": False,
        "parse_fail": [],
        "workspace_packages": workspace,
        "configs": configs,
    }
    base.update(kw)
    return base


class Specifiers(unittest.TestCase):
    def test_relative_forms(self) -> None:
        for s in (".", "..", "./a", "../a/b.json"):
            self.assertTrue(is_relative(s), s)
        for s in ("@scope/pkg", "pkg/tsconfig.json", ".hidden/x", "..x"):
            self.assertFalse(is_relative(s), s)

    def test_package_name(self) -> None:
        self.assertEqual(package_name("@sindresorhus/tsconfig"), "@sindresorhus/tsconfig")
        self.assertEqual(package_name("@tsconfig/node20/tsconfig.json"), "@tsconfig/node20")
        self.assertEqual(package_name("astro/tsconfigs/strict"), "astro")


class Decide(unittest.TestCase):
    def test_external_only_with_complete_scan_and_workspace_check_is_eligible(self) -> None:
        d = decide(rec("o/a", [[], ["@x/base"]], workspace=[]))
        self.assertEqual(d["status"], ELIGIBLE)
        self.assertEqual(d["partial_reasons"], ["extends-not-relative:@x/base"])

    def test_unchecked_workspace_or_incomplete_scan_is_candidate_only(self) -> None:
        self.assertEqual(decide(rec("o/a", [["@x/base"]]))["status"], CANDIDATE_UNVERIFIED)
        self.assertEqual(decide(rec("o/a", [["@x/base"]], total=9, workspace=[]))["status"], CANDIDATE_UNVERIFIED)

    def test_workspace_resolved_specs_leave_the_bucket(self) -> None:
        d = decide(rec("o/a", [["@ws/cfg/base"]], workspace=["@ws/cfg"]))
        self.assertEqual((d["status"], d["excluded_because"]), (EXCLUDED, ["workspace-resolved-only"]))

    def test_mixed_workspace_and_external_keeps_only_the_external_reason(self) -> None:
        r = rec("o/a", [["@ws/cfg/base"], ["ext/base"]], workspace=["@ws/cfg"])
        self.assertEqual(partial_reasons(r), ["extends-not-relative:ext/base"])
        self.assertEqual(decide(r)["status"], ELIGIBLE)

    def test_relative_only_and_dot_extends_are_not_partial(self) -> None:
        d = decide(rec("o/a", [["./a.json"], ["."], ["../b"]], workspace=[]))
        self.assertEqual(d["excluded_because"], ["no-package-extends-observed"])

    def test_array_extends_counts_every_package_entry(self) -> None:
        d = decide(rec("o/a", [["./a", "p1/base", "p2/base"]], workspace=[]))
        self.assertEqual(d["partial_reasons"], ["extends-not-relative:p1/base", "extends-not-relative:p2/base"])

    def test_unusable_scans_are_excluded_not_guessed(self) -> None:
        self.assertEqual(decide(rec("o/a", [], total=0))["excluded_because"], ["no-tsconfig-observed"])
        self.assertEqual(decide(rec("o/a", [["p/b"]], parse_fail=["x.json"]))["excluded_because"], ["config-parse-failure"])

    def test_complete_corpus_overlap_is_excluded_case_insensitively(self) -> None:
        d = decide(rec("O/A", [["p/b"]], workspace=[]), complete_corpus=frozenset({"o/a"}))
        self.assertEqual(d["excluded_because"], ["in-complete-corpus"])


class BuildFrame(unittest.TestCase):
    def test_members_sorted_and_design_exposed_tagged(self) -> None:
        f = build_frame(
            [rec("z/z", [["p/b"]], workspace=[]), rec("A/a", [["p/b"]], workspace=[]), rec("m/m", [[]])],
            design_exposed=["a/A"],
        )
        self.assertEqual([m["repo"] for m in f["members"]], ["A/a", "z/z"])
        self.assertEqual([m["design_exposed"] for m in f["members"]], [True, False])
        self.assertEqual(f["counts"], {"records": 3, ELIGIBLE: 2, CANDIDATE_UNVERIFIED: 0, EXCLUDED: 1})

    def test_duplicate_repositories_are_rejected(self) -> None:
        with self.assertRaises(ValueError):
            build_frame([rec("o/a", [["p/b"]]), rec("O/A", [["p/b"]])])

    def test_committed_frame_matches_the_committed_input(self) -> None:
        data = json.loads((ROOT / "corpus/partial/frame-input-v1.json").read_text(encoding="utf-8"))
        split = json.loads((ROOT / "corpus/split-TypeScript.json").read_text(encoding="utf-8"))
        from corpus_partial_frame import DESIGN_EXPOSED

        built = build_frame(data["records"], complete_corpus=[r["full_name"] for r in split["repos"]], design_exposed=DESIGN_EXPOSED)
        committed = json.loads((ROOT / "corpus/partial/frame-v1.json").read_text(encoding="utf-8"))
        self.assertEqual(built, committed)


if __name__ == "__main__":
    unittest.main()
