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


class SerializeValidation(unittest.TestCase):
    """serialize() accepts only a record that propose_record builds, with exact keys and values (Codex review 8069582577)."""

    def good(self) -> dict:
        return copy.deepcopy(r.propose_record(receipt(), binding())["record"])

    def test_a_proposed_record_serializes_and_a_copy_with_one_bad_value_does_not(self) -> None:
        self.assertEqual(r.validate_record(self.good()), "")
        for name, bad in (
            ("kind", "other"),
            ("method", "squash"),
            ("state", "MERGED"),
            ("state", "OPEN"),
            ("repo", "no-slash"),
            ("pr", 0),
            ("pr", True),
            ("pr", "945"),
            ("head", HEAD + "\n"),
            ("base_tip", "C" * 40),
            ("merge_commit", "short"),
            ("merge_commit", HEAD),
            ("merge_commit", BASE),
            ("merge_commit", SRC),
            ("source_branch", ""),
            ("head", BASE),
            ("source_sha", "z" * 40),
            ("target", "mvp-2.1"),
            ("key", "x"),
            ("source_branch", "mvp-2.0"),
        ):
            rec = self.good()
            rec[name] = bad
            self.assertNotEqual(r.validate_record(rec), "", f"{name}={bad!r}")
            with self.assertRaises(ValueError, msg=f"{name}={bad!r}"):
                r.serialize(rec)

    def test_an_empty_source_branch_with_a_matching_key_is_rejected_on_its_own(self) -> None:
        rec = self.good()
        rec["source_branch"] = ""
        rec["key"] = p.plan_key("", SRC, "mvp-2.0", BASE)
        self.assertEqual(r.validate_record(rec), "source_branch must be non-empty")

    def test_missing_extra_and_non_plain_keys_or_values_are_rejected(self) -> None:
        class S(str):
            pass

        rec = self.good()
        del rec["head"]
        self.assertNotEqual(r.validate_record(rec), "")
        rec = self.good()
        rec["extra"] = 1
        self.assertNotEqual(r.validate_record(rec), "")
        rec = self.good()
        rec[S("note")] = rec.pop("kind")
        self.assertNotEqual(r.validate_record(rec), "")
        for name in ("kind", "method", "state", "repo", "target", "source_branch", "key", "head"):
            rec = self.good()
            rec[name] = S(rec[name])
            self.assertNotEqual(r.validate_record(rec), "", name)
        for bad in (None, [], "record", 1):
            self.assertNotEqual(r.validate_record(bad), "")

    def test_a_hostile_value_is_rejected_without_raising(self) -> None:
        class Boom(str):
            def __ne__(self, other: object) -> bool:
                raise RuntimeError("boom")

            __hash__ = str.__hash__

        rec = self.good()
        rec["head"] = Boom(HEAD)
        self.assertNotEqual(r.validate_record(rec), "")


class RefusedWithoutInvokingHostileObjects(unittest.TestCase):
    """Type checks come before any comparison, so a rejected object's own methods are never called by validation."""

    def test_a_str_subclass_state_or_method_is_refused_without_calling_its_comparison(self) -> None:
        calls: list[str] = []

        class Spy(str):
            def __ne__(self, other: object) -> bool:
                calls.append("ne")
                return super().__ne__(other)

            def __eq__(self, other: object) -> bool:
                calls.append("eq")
                return super().__eq__(other)

            __hash__ = str.__hash__

        for name in ("state", "method"):
            out = r.propose_record(receipt(**{name: Spy("MERGED" if name == "state" else "merge")}), binding())
            self.assertEqual(out["status"], "REFUSED", name)
        self.assertEqual(calls, [])

    def test_a_non_plain_key_is_refused_before_key_sets_are_compared(self) -> None:
        calls: list[str] = []

        class Key(str):
            def __hash__(self) -> int:
                calls.append("hash")
                return str.__hash__(self)

        rc = receipt()
        rc[Key("note")] = 1
        calls.clear()
        self.assertEqual(r.propose_record(rc, binding())["status"], "REFUSED")
        self.assertEqual(calls, [])
        b = binding()
        b[Key("note")] = 1
        calls.clear()
        self.assertEqual(r.propose_record(receipt(), b)["status"], "REFUSED")
        self.assertEqual(calls, [])

    def test_degenerate_receipts_are_refused(self) -> None:
        for bad in (
            receipt(parents=[BASE, BASE]),
            receipt(merge_commit=SRC),
        ):
            self.assertEqual(r.propose_record(bad, binding())["status"], "REFUSED", repr(bad)[:80])
        self.assertEqual(r.propose_record(receipt(pr=True), binding(pr=True))["status"], "REFUSED")
        # head equal to the target tip with identical parents: only the parents-must-differ rule refuses it
        self.assertEqual(r.propose_record(receipt(head=BASE, parents=[BASE, BASE]), binding(head=BASE))["status"], "REFUSED")

    def test_a_key_that_equals_a_required_key_but_is_not_a_plain_str_is_refused_before_comparison(self) -> None:
        calls: list[str] = []

        class Key(str):
            def __eq__(self, other: object) -> bool:
                calls.append("eq")
                return super().__eq__(other)

            __hash__ = str.__hash__

        rc = {(Key(k) if k == "state" else k): v for k, v in receipt().items()}
        self.assertEqual(r.propose_record(rc, binding())["status"], "REFUSED")
        b = {(Key(k) if k == "head" else k): v for k, v in binding().items()}
        self.assertEqual(r.propose_record(receipt(), b)["status"], "REFUSED")
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
