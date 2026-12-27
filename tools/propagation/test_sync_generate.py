"""Offline tests for sync_generate.py: no I/O, no git, no network."""

from __future__ import annotations

import copy
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import propagation as p  # noqa: E402
import sync_generate as g  # noqa: E402

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
with open(os.path.join(REPO_ROOT, "docs", "engineering", "VERSION-DAG.md"), encoding="utf-8") as fh:
    DAG = p.parse_dag(fh.read())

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
        r = g.generate(item(), "CIB-158", DAG)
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
            r = g.generate(item(key=p.plan_key("mvp-1.1", SRC, t, TIP), target=t), "CIB-158", DAG)
            names.add((r["branch"], r["worktree"]))
        self.assertEqual(len(names), 3)

    def test_only_a_plan_item_without_holds_is_generated(self) -> None:
        for bad in (
            item(status="HELD", holds=["sync:hold"]),
            item(status="ALREADY_PLANNED"),
            item(holds=["sync:hold"]),
            item(status="plan"),
        ):
            r = g.generate(bad, "CIB-158", DAG)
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
            self.assertEqual(g.generate(bad, "CIB-158", DAG)["status"], "REFUSED", repr(bad)[:80])
        for t in ("158", "CIB-", "cib-158", "CIB-158\n", "CIB-1; rm", "CIB-" + "9" * 5000, "CIB-1234567890", None, 158):
            self.assertEqual(g.generate(item(), t, DAG)["status"], "REFUSED", repr(t))

    def test_trailing_byte_shas_are_refused_even_when_the_key_is_self_consistent(self) -> None:
        key_src = p.plan_key("mvp-1.1", SRC + "\n", "mvp-2.0", TIP)  # plan_key itself accepts one trailing newline
        key_tip = p.plan_key("mvp-1.1", SRC, "mvp-2.0", TIP + "\n")
        for bad in (item(key=key_src, source_sha=SRC + "\n"), item(key=key_tip, target_tip=TIP + "\n")):
            r = g.generate(bad, "CIB-158", DAG)
            self.assertEqual(r["status"], "REFUSED", bad["key"])
            self.assertEqual(r["commands"], [])

    def test_a_self_consistent_item_outside_the_pinned_dag_route_is_refused(self) -> None:
        routes = [
            ("mvp-1.1", "mvp-1.2"),  # a version branch that does not exist yet
            ("mvp-1.1", "mvp-1.0"),  # upstream, not downstream
            ("mvp-2.0", "mvp-2.1"),  # siblings: 2.1 does not come from 2.0
            ("mvp-2.1", "mvp-3.0"),
            ("mvp-1.1", "mvp-9.9"),  # unknown to the DAG
        ]
        for source, target in routes:
            r = g.generate(item(key=p.plan_key(source, SRC, target, TIP), source_branch=source, target=target), "CIB-158", DAG)
            self.assertEqual(r["status"], "REFUSED", f"{source}->{target}")
            self.assertEqual(r["commands"], [])
        self.assertEqual(g.generate(item(), "CIB-158", DAG)["status"], "GENERATED")  # the real routes stay allowed

    def test_a_missing_or_malformed_dag_refuses_everything(self) -> None:
        class D(dict):  # type: ignore[type-arg]
            pass

        for bad in (None, {}, [], "dag", {"mvp-2.0": "not a mapping"}, {"mvp-2.0": None}, D(DAG)):
            r = g.generate(item(), "CIB-158", bad)
            self.assertEqual(r["status"], "REFUSED", repr(bad))
            self.assertEqual(r["commands"], [])

    def test_a_plan_item_must_be_a_real_pending_plan(self) -> None:
        for bad in (item(behind=0), item(behind=True), item(behind="3"), item(journal_state="PLANNED"), item(voided_keys=())):
            self.assertEqual(g.generate(bad, "CIB-158", DAG)["status"], "REFUSED", repr(bad)[:90])

    def test_a_hostile_plan_object_is_refused_not_raised(self) -> None:
        class Boom(dict):  # type: ignore[type-arg]
            def get(self, *_a: object) -> object:
                raise RuntimeError("boom")

        for bad in (Boom(items=[item()]), {"items": (item(),)}, [item()]):
            self.assertEqual(g.generate_wave(bad, "CIB-158", DAG)[0]["status"], "REFUSED")

    def test_input_is_not_mutated(self) -> None:
        it = item()
        before = copy.deepcopy(it)
        g.generate(it, "CIB-158", DAG)
        self.assertEqual(it, before)

    def test_wave_returns_one_result_per_item_and_refuses_a_bad_plan(self) -> None:
        plan = {"items": [item(), item(status="HELD", holds=["sync:hold"])]}
        self.assertEqual([r["status"] for r in g.generate_wave(plan, "CIB-158", DAG)], ["GENERATED", "REFUSED"])
        for bad in ({}, {"items": "x"}, None):
            self.assertEqual(g.generate_wave(bad, "CIB-158", DAG)[0]["status"], "REFUSED")


if __name__ == "__main__":
    unittest.main()
