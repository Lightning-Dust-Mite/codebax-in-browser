"""Offline tests for sync_generate.py: no I/O, no git, no network."""

from __future__ import annotations

import copy
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import propagation as p  # noqa: E402
import sync_generate as g  # noqa: E402

SRC = "a" * 40
TIP = "b" * 40


def item(**over: object) -> dict:
    base = {
        "key": p.plan_key("mvp-1.1", SRC, "mvp-2.0", TIP),
        "target": "mvp-2.0",
        "source_branch": "mvp-1.1",
        "source_sha": SRC,
        "target_tip": TIP,
        "behind": 3,
        "status": "PLAN",
        "holds": [],
        "journal_state": None,
        "voided_keys": [],
    }
    base.update(over)
    return base


class GenerateTests(unittest.TestCase):
    def test_plan_item_is_described_with_pinned_commits_and_runs_nothing(self) -> None:
        r = g.generate(item(), "CIB-158")
        self.assertEqual(r["status"], "GENERATED")
        self.assertEqual(r["branch"], "sync/mvp-2.0/CIB-158/from_aaaaaaaa")
        self.assertEqual(r["worktree"], "cbx-sync-2.0-aaaaaaaa")
        self.assertEqual(r["pr_title"], "[CIB-158] \U0001f500 sync(mvp-2.0): Merge mvp-1.1 aaaaaaaa")
        self.assertEqual(r["pr_base"], "mvp-2.0")
        self.assertEqual(r["guards"], [{"ref": "origin/mvp-1.1", "expect": SRC}, {"ref": "origin/mvp-2.0", "expect": TIP}])
        self.assertEqual(r["commands"][0][-1], TIP)
        self.assertEqual(r["commands"][1][-1], SRC)
        self.assertFalse(r["executed"])
        self.assertEqual(r["writes"], [])
        for argv in r["commands"]:
            self.assertEqual(argv[0], "git")
            self.assertNotIn(argv[1], ("push", "tag", "reset", "clean"))
            self.assertFalse(any(a.startswith("origin/") for a in argv))  # pinned to commits, never a moving ref

    def test_each_downstream_gets_its_own_branch_and_worktree(self) -> None:
        names = set()
        for t in ("mvp-2.0", "mvp-2.1", "mvp-3.0"):
            r = g.generate(item(key=p.plan_key("mvp-1.1", SRC, t, TIP), target=t), "CIB-158")
            names.add((r["branch"], r["worktree"]))
        self.assertEqual(len(names), 3)

    def test_only_a_plan_item_without_holds_is_generated(self) -> None:
        for bad in (
            item(status="HELD", holds=["sync:hold"]),
            item(status="ALREADY_PLANNED"),
            item(holds=["sync:hold"]),
            item(status="plan"),
        ):
            r = g.generate(bad, "CIB-158")
            self.assertEqual(r["status"], "REFUSED", bad)
            self.assertEqual(r["commands"], [])

    def test_forged_or_malformed_input_is_refused_never_raised(self) -> None:
        class S(str):
            pass

        class D(dict):  # type: ignore[type-arg]
            pass

        same = p.plan_key("mvp-2.0", SRC, "mvp-2.0", TIP)

        cases = [
            item(key=p.plan_key("mvp-1.1", SRC, "mvp-2.0", "c" * 40)),  # key of another target tip
            item(source_sha="A" * 40),
            item(target="main"),
            item(target="mvp-2.0\n"),
            item(source_branch="mvp-2.0"),  # source equals target
            item(source_branch=S("mvp-1.1")),
            item(source_sha=S(SRC)),
            item(holds=()),
            item(key=same, source_branch="mvp-2.0"),  # consistent key, source equals target
            D(item()),
            {**item(), "extra": 1},
            {k: v for k, v in item().items() if k != "behind"},
            "not a dict",
            None,
        ]
        for bad in cases:
            self.assertEqual(g.generate(bad, "CIB-158")["status"], "REFUSED", repr(bad)[:80])
        for t in ("158", "CIB-", "cib-158", "CIB-158\n", "CIB-1; rm", None, 158):
            self.assertEqual(g.generate(item(), t)["status"], "REFUSED", repr(t))

    def test_input_is_not_mutated(self) -> None:
        it = item()
        before = copy.deepcopy(it)
        g.generate(it, "CIB-158")
        self.assertEqual(it, before)

    def test_wave_returns_one_result_per_item_and_refuses_a_bad_plan(self) -> None:
        plan = {"items": [item(), item(status="HELD", holds=["sync:hold"])]}
        self.assertEqual([r["status"] for r in g.generate_wave(plan, "CIB-158")], ["GENERATED", "REFUSED"])
        for bad in ({}, {"items": "x"}, None):
            self.assertEqual(g.generate_wave(bad, "CIB-158")[0]["status"], "REFUSED")  # type: ignore[arg-type]


if __name__ == "__main__":
    unittest.main()
