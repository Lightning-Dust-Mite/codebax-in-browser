"""Offline tests for record_stage.py: synthetic receipts only, no I/O, no git, no network."""

from __future__ import annotations

import copy
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import propagation as p  # noqa: E402
import record_stage as r  # noqa: E402

SRC = "a" * 40
HEAD = "b" * 40
BASE = "c" * 40
MERGE = "d" * 40
REPO = "Lightning-Dust-Mite/codebax-in-browser"


def binding(**over: object) -> dict:
    base = {
        "repo": REPO,
        "pr": 945,
        "key": p.plan_key("mvp-1.1", SRC, "mvp-2.0", BASE),
        "target": "mvp-2.0",
        "source_branch": "mvp-1.1",
        "source_sha": SRC,
        "head": HEAD,
        "base_tip": BASE,
    }
    base.update(over)
    return base


def receipt(**over: object) -> dict:
    base = {
        "repo": REPO,
        "pr": 945,
        "target": "mvp-2.0",
        "source_branch": "mvp-1.1",
        "source_sha": SRC,
        "head": HEAD,
        "merge_commit": MERGE,
        "parents": [BASE, HEAD],
        "method": "merge",
        "state": "MERGED",
    }
    base.update(over)
    return base


class MatchingReceipt(unittest.TestCase):
    def test_a_matching_observed_receipt_proposes_exactly_one_record_and_runs_nothing(self) -> None:
        out = r.propose_record(receipt(), binding())
        self.assertEqual(out["status"], "PROPOSED")
        self.assertEqual(
            out["record"],
            {
                "key": p.plan_key("mvp-1.1", SRC, "mvp-2.0", BASE),
                "kind": "sync-merge-observed",
                "method": "merge",
                "pr": 945,
                "repo": REPO,
                "source_branch": "mvp-1.1",
                "source_sha": SRC,
                "target": "mvp-2.0",
                "head": HEAD,
                "base_tip": BASE,
                "merge_commit": MERGE,
                "state": "RECORDED",
            },
        )
        self.assertFalse(out["executed"])
        self.assertEqual(out["writes"], [])

    def test_serialization_is_deterministic_ascii_json_with_a_trailing_newline(self) -> None:
        text = r.serialize(r.propose_record(receipt(), binding())["record"])
        self.assertEqual(text, r.serialize(r.propose_record(receipt(), binding())["record"]))
        self.assertTrue(text.endswith("\n"))
        self.assertLess(text.index('"base_tip"'), text.index('"head"'))  # sorted keys
        for bad in (None, {}, {"key": "x"}, "text"):
            with self.assertRaises(ValueError):
                r.serialize(bad)

    def test_each_version_gets_its_own_record(self) -> None:
        keys = set()
        for v in ("mvp-2.0", "mvp-2.1", "mvp-3.0"):
            b = binding(target=v, key=p.plan_key("mvp-1.1", SRC, v, BASE))
            out = r.propose_record(receipt(target=v), b)
            self.assertEqual(out["status"], "PROPOSED", v)
            keys.add(out["record"]["key"])
        self.assertEqual(len(keys), 3)

    def test_inputs_are_not_mutated(self) -> None:
        rc, b = receipt(), binding()
        before = copy.deepcopy((rc, b))
        r.propose_record(rc, b)
        self.assertEqual((rc, b), before)


GOOD = object()  # the default binding; None is a malformed binding to be refused


class RefusedControls(unittest.TestCase):
    def refused(self, rc: object, b: object = GOOD, why: str = "") -> None:
        out = r.propose_record(rc, binding() if b is GOOD else b)
        self.assertEqual(out["status"], "REFUSED", why)
        self.assertIsNone(out["record"])
        self.assertEqual(out["writes"], [])
        self.assertFalse(out["executed"])
        self.assertNotEqual(out["reason"], "")

    def test_stale_base_is_refused(self) -> None:
        self.refused(receipt(parents=["e" * 40, HEAD]), why="first parent is another target tip")
        out = r.propose_record(receipt(parents=["e" * 40, HEAD]), binding())
        self.assertIn("stale base", out["reason"])

    def test_no_merge_is_refused(self) -> None:
        for bad in (
            receipt(state="OPEN"),
            receipt(state="CLOSED"),
            receipt(state="merged"),
            receipt(method="squash"),
            receipt(method="rebase"),
            receipt(merge_commit=None),
            receipt(merge_commit=""),
            receipt(parents=[]),
            receipt(parents=[BASE]),
            receipt(parents=[BASE, HEAD, SRC]),
        ):
            self.refused(bad, why=repr(bad)[:90])

    def test_a_different_head_pr_version_source_or_repo_is_refused(self) -> None:
        for name, value in (
            ("head", "e" * 40),
            ("pr", 946),
            ("target", "mvp-2.1"),
            ("source_branch", "mvp-2.0"),
            ("source_sha", "e" * 40),
            ("repo", "Other/repo"),
        ):
            self.refused(receipt(**{name: value}), why=name)

    def test_parents_must_be_base_then_head_and_the_merge_must_be_new(self) -> None:
        self.refused(receipt(parents=[HEAD, BASE]), why="swapped")
        self.refused(receipt(parents=[BASE, "e" * 40]), why="another head")
        self.refused(receipt(merge_commit=HEAD), why="merge commit equals head")
        self.refused(receipt(merge_commit=BASE), why="merge commit equals base")

    def test_a_binding_that_does_not_match_its_own_key_is_refused(self) -> None:
        self.refused(receipt(), binding(key=p.plan_key("mvp-1.1", SRC, "mvp-2.0", "e" * 40)), "key of another base")
        self.refused(receipt(), binding(key="x"), "junk key")
        self.refused(receipt(), binding(target="main"), "main")
        self.refused(receipt(), binding(pr=0), "pr zero")
        self.refused(receipt(), binding(pr=True), "pr bool")
        self.refused(receipt(pr=True), binding(pr=1), "a bool receipt pr equals the int pr 1 but is not the same type")

    def test_trailing_byte_shas_and_non_hex_are_refused(self) -> None:
        for name in ("head", "merge_commit", "source_sha"):
            self.refused(receipt(**{name: (SRC if name == "source_sha" else HEAD) + "\n"}), why=name)
        self.refused(receipt(merge_commit="D" * 40), why="uppercase")
        self.refused(receipt(parents=[BASE + "\n", HEAD]), why="parent newline")
        self.refused(receipt(), binding(base_tip=BASE + "\n", key=p.plan_key("mvp-1.1", SRC, "mvp-2.0", BASE + "\n")), "binding newline")

    def test_malformed_forged_and_hostile_inputs_are_refused_never_raised(self) -> None:
        class S(str):
            pass

        class D(dict):  # type: ignore[type-arg]
            pass

        class Boom(dict):  # type: ignore[type-arg]
            def __getitem__(self, k: object) -> object:
                raise RuntimeError("boom")

        for bad in (
            None,
            [],
            "receipt",
            D(receipt()),
            Boom(receipt()),
            {**receipt(), "extra": 1},
            {k: v for k, v in receipt().items() if k != "parents"},
            receipt(method=S("merge")),
            receipt(state=S("MERGED")),
            receipt(merge_commit=S(MERGE)),
            receipt(parents=(BASE, HEAD)),
            receipt(pr=True),
        ):
            self.refused(bad, why=repr(bad)[:80])
        for bad_b in (None, D(binding()), Boom(binding()), {**binding(), "extra": 1}, {k: v for k, v in binding().items() if k != "head"}):
            self.refused(receipt(), bad_b, repr(bad_b)[:80])


if __name__ == "__main__":
    unittest.main()
