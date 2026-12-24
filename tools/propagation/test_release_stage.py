"""Offline tests for release_stage.py: the propagation conditions of the release-entry checklist, fail closed, no release action."""

from __future__ import annotations

import ast
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import release_stage as rs  # noqa: E402

CAND = "a" * 40
UP = "b" * 40
OTHER = "c" * 40
ITEMS = ["tests", "builds"]


def good(**kw) -> dict:
    r = {
        "version": "2.0",
        "branch": "mvp-2.0",
        "candidate": CAND,
        "branch_tip": CAND,
        "holds": [],
        "upstream": {"released": True, "final_commit": UP},
        "contains": {"upstream": UP, "candidate": CAND, "ancestor": True},
        "ledger_sync": {"upstream": UP, "candidate": CAND},
        "required_items": list(ITEMS),
        "revalidation": {i: {"candidate": CAND, "status": "PASS"} for i in ITEMS},
    }
    r.update(kw)
    return r


class Conditions(unittest.TestCase):
    def test_every_condition_proven_for_the_exact_candidate_is_done(self):
        r = rs.verify_stage(good())
        self.assertEqual((r.status, r.blockers), (rs.DONE, ()))
        self.assertEqual(sorted(r.evidence), sorted(ITEMS))

    def test_ready_for_release_is_never_decided_here(self):
        self.assertIs(rs.READY_FOR_RELEASE, False)

    def test_a_stale_candidate_is_blocked_not_waiting(self):
        r = rs.verify_stage(good(branch_tip=OTHER))
        self.assertEqual(r.status, rs.BLOCKED)
        self.assertIn("current branch tip", " ".join(r.blockers))

    def test_an_unreleased_upstream_or_checkpoint_only_is_waiting(self):
        for up in (
            {"released": False, "final_commit": UP},
            {"released": "true", "final_commit": UP},
            {},
            None,
            {"released": True, "final_commit": None},
        ):
            r = rs.verify_stage(good(upstream=up))
            self.assertEqual(r.status, rs.WAITING, repr(up))

    def test_a_candidate_that_does_not_contain_the_final_commit_is_blocked(self):
        for contains in (
            {"upstream": UP, "candidate": CAND, "ancestor": False},
            {"upstream": OTHER, "candidate": CAND, "ancestor": True},
            {"upstream": UP, "candidate": OTHER, "ancestor": True},
            {"upstream": UP, "candidate": CAND, "ancestor": "yes"},
            None,
        ):
            self.assertEqual(rs.verify_stage(good(contains=contains)).status, rs.BLOCKED, repr(contains))

    def test_a_missing_or_mismatched_ledger_record_is_waiting(self):
        for ledger in (None, {"upstream": OTHER, "candidate": CAND}, {"upstream": UP, "candidate": OTHER}):
            self.assertEqual(rs.verify_stage(good(ledger_sync=ledger)).status, rs.WAITING, repr(ledger))

    def test_a_hold_stops_everything(self):
        r = rs.verify_stage(good(holds=["sync:hold"]))
        self.assertEqual(r.status, rs.HOLD)

    def test_malformed_input_is_blocked_never_done(self):
        for bad in (None, [], "x", {}, good(candidate="short"), good(holds="x"), good(required_items=[]), good(revalidation=None)):
            self.assertEqual(rs.verify_stage(bad).status, rs.BLOCKED, repr(bad)[:50])


class Revalidation(unittest.TestCase):
    def test_a_failed_item_is_blocked_and_never_downgraded(self):
        reval = {"tests": {"candidate": CAND, "status": "FAIL"}, "builds": {"candidate": CAND, "status": "PASS"}}
        self.assertEqual(rs.verify_stage(good(revalidation=reval)).status, rs.BLOCKED)

    def test_a_provisional_or_unbound_item_is_waiting(self):
        for rec in (
            {"candidate": CAND, "status": "PENDING"},
            {"candidate": OTHER, "status": "PASS"},
            {"status": "PASS"},
            None,
            {"candidate": CAND, "status": None},
        ):
            reval = {"tests": rec, "builds": {"candidate": CAND, "status": "PASS"}}
            self.assertEqual(rs.verify_stage(good(revalidation=reval)).status, rs.WAITING, repr(rec))

    def test_a_missing_required_item_is_waiting(self):
        reval = {"tests": {"candidate": CAND, "status": "PASS"}}
        self.assertEqual(rs.verify_stage(good(revalidation=reval)).status, rs.WAITING)

    def test_official_cib42_rows_need_a_validated_official_acceptance_not_ci(self):
        for row in sorted(rs.OFFICIAL_ROWS):
            ci = {row: {"candidate": CAND, "status": "PASS", "source": "ci", "acceptance": True}}
            self.assertEqual(rs.verify_stage(good(required_items=[row], revalidation=ci)).status, rs.WAITING, row)
            no_flag = {row: {"candidate": CAND, "status": "PASS", "source": "official-acceptance"}}
            self.assertEqual(rs.verify_stage(good(required_items=[row], revalidation=no_flag)).status, rs.WAITING, row)
            ok = {row: {"candidate": CAND, "status": "PASS", "source": "official-acceptance", "acceptance": True}}
            self.assertEqual(rs.verify_stage(good(required_items=[row], revalidation=ok)).status, rs.DONE, row)


class Boundary(unittest.TestCase):
    def test_statuses_are_distinct_and_there_is_no_release_action(self):
        self.assertEqual(len(set(rs.STATUSES)), 5)
        names = {n.lower() for n in dir(rs)}
        for banned in ("tag", "release", "promote", "merge", "publish", "push"):
            self.assertFalse([n for n in names if n == banned or n.startswith(banned + "_")], banned)

    def test_the_module_imports_only_the_standard_helpers(self):
        with open(rs.__file__, encoding="utf-8") as fh:
            tree = ast.parse(fh.read())
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported |= {a.name for a in node.names}
            elif isinstance(node, ast.ImportFrom):
                imported.add(node.module or "")
        self.assertEqual(imported, {"__future__", "re", "collections.abc", "typing"})

    def test_the_request_is_not_modified(self):
        import copy

        req = good()
        before = copy.deepcopy(req)
        rs.verify_stage(req)
        self.assertEqual(req, before)


if __name__ == "__main__":
    unittest.main()
