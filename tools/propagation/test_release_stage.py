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


POLICY = {"required_items": list(ITEMS), "official_rows": []}
EXPECTED = {"version": "2.0", "branch": "mvp-2.0", "policy": POLICY}


def verify(request, expected=EXPECTED):
    return rs.verify_stage(request, expected)


def verify_official(request, items, rows):
    """Verify against a version policy that requires exactly `items` and applies the official `rows`."""
    return rs.verify_stage(request, {**EXPECTED, "policy": {"required_items": list(items), "official_rows": list(rows)}})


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
        "official_rows": [],
        "revalidation": {i: {"candidate": CAND, "status": "PASS"} for i in ITEMS},
    }
    r.update(kw)
    return r


class Conditions(unittest.TestCase):
    def test_every_condition_proven_for_the_exact_candidate_is_done(self):
        r = verify(good())
        self.assertEqual((r.status, r.blockers), (rs.DONE, ()))
        self.assertEqual(sorted(r.evidence), sorted(ITEMS))

    def test_ready_for_release_is_never_decided_here(self):
        self.assertIs(rs.READY_FOR_RELEASE, False)

    def test_a_stale_candidate_is_blocked_not_waiting(self):
        r = verify(good(branch_tip=OTHER))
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
            r = verify(good(upstream=up))
            self.assertEqual(r.status, rs.WAITING, repr(up))

    def test_a_candidate_that_does_not_contain_the_final_commit_is_blocked(self):
        for contains in (
            {"upstream": UP, "candidate": CAND, "ancestor": False},
            {"upstream": OTHER, "candidate": CAND, "ancestor": True},
            {"upstream": UP, "candidate": OTHER, "ancestor": True},
            {"upstream": UP, "candidate": CAND, "ancestor": "yes"},
            None,
        ):
            self.assertEqual(verify(good(contains=contains)).status, rs.BLOCKED, repr(contains))

    def test_a_missing_or_mismatched_ledger_record_is_waiting(self):
        for ledger in (None, {"upstream": OTHER, "candidate": CAND}, {"upstream": UP, "candidate": OTHER}):
            self.assertEqual(verify(good(ledger_sync=ledger)).status, rs.WAITING, repr(ledger))

    def test_a_hold_stops_everything(self):
        r = verify(good(holds=["sync:hold"]))
        self.assertEqual(r.status, rs.HOLD)

    def test_malformed_input_is_blocked_never_done(self):
        for bad in (None, [], "x", {}, good(candidate="short"), good(holds="x"), good(required_items=[]), good(revalidation=None)):
            self.assertEqual(verify(bad).status, rs.BLOCKED, repr(bad)[:50])


class Revalidation(unittest.TestCase):
    def test_a_failed_item_is_blocked_and_never_downgraded(self):
        reval = {"tests": {"candidate": CAND, "status": "FAIL"}, "builds": {"candidate": CAND, "status": "PASS"}}
        self.assertEqual(verify(good(revalidation=reval)).status, rs.BLOCKED)

    def test_a_provisional_or_unbound_item_is_waiting(self):
        for rec in (
            {"candidate": CAND, "status": "PENDING"},
            {"candidate": OTHER, "status": "PASS"},
            {"status": "PASS"},
            None,
            {"candidate": CAND, "status": None},
        ):
            reval = {"tests": rec, "builds": {"candidate": CAND, "status": "PASS"}}
            self.assertEqual(verify(good(revalidation=reval)).status, rs.WAITING, repr(rec))

    def test_a_missing_required_item_is_waiting(self):
        reval = {"tests": {"candidate": CAND, "status": "PASS"}}
        self.assertEqual(verify(good(revalidation=reval)).status, rs.WAITING)

    def test_official_cib42_rows_need_a_validated_official_acceptance_not_ci(self):
        for row in sorted(rs.OFFICIAL_ROWS):
            ci = {row: {"candidate": CAND, "status": "PASS", "source": "ci", "acceptance": True}}
            self.assertEqual(
                verify_official(good(required_items=[row], official_rows=[row], revalidation=ci), [row], [row]).status, rs.WAITING, row
            )
            no_flag = {row: {"candidate": CAND, "status": "PASS", "source": "official-acceptance"}}
            self.assertEqual(
                verify_official(good(required_items=[row], official_rows=[row], revalidation=no_flag), [row], [row]).status, rs.WAITING, row
            )
            ok = {row: {"candidate": CAND, "status": "PASS", "source": "official-acceptance", "acceptance": True}}
            self.assertEqual(
                verify_official(good(required_items=[row], official_rows=[row], revalidation=ok), [row], [row]).status, rs.DONE, row
            )


class TargetIdentity(unittest.TestCase):
    def test_the_request_must_name_the_expected_version_and_branch(self):
        for kw in ({"version": "2.1"}, {"branch": "mvp-2.1"}, {"version": None}, {"branch": 5}, {"version": "2.0 "}, {"branch": "MVP-2.0"}):
            r = verify(good(**kw))
            self.assertEqual(r.status, rs.BLOCKED, str(kw))
            self.assertIn("expected target", " ".join(r.blockers))

    def test_absent_identity_is_blocked(self):
        for missing in ("version", "branch"):
            req = good()
            del req[missing]
            self.assertEqual(verify(req).status, rs.BLOCKED, missing)

    def test_the_same_evidence_cannot_be_replayed_for_another_target(self):
        self.assertEqual(verify(good()).status, rs.DONE)
        self.assertEqual(verify(good(), {"version": "2.1", "branch": "mvp-2.1"}).status, rs.BLOCKED)

    def test_the_expected_binding_must_be_authentic_in_shape(self):
        for bad in (
            None,
            [],
            "x",
            {},
            {"version": "2.0"},
            {"branch": "mvp-2.0"},
            {"version": "2", "branch": "mvp-2"},
            {"version": 2.0, "branch": "mvp-2.0"},
        ):
            r = verify(good(), bad)
            self.assertEqual(r.status, rs.BLOCKED, repr(bad))
            self.assertTrue(any("expected" in b for b in r.blockers), repr(bad))
        # an inconsistent pair is refused even when the request mirrors it exactly
        r = verify(good(version="2.0", branch="mvp-2.1"), {"version": "2.0", "branch": "mvp-2.1"})
        self.assertEqual(r.status, rs.BLOCKED)
        self.assertIn("branch mvp-<version>", " ".join(r.blockers))

    def test_a_forged_identity_never_matches(self):
        class Always(str):
            def __eq__(self, other: object) -> bool:
                return True

            def __ne__(self, other: object) -> bool:
                return False

            __hash__ = str.__hash__

        self.assertEqual(verify(good(version=Always("9.9"), branch=Always("x"))).status, rs.BLOCKED)
        self.assertEqual(verify(good(), {"version": Always("9.9"), "branch": Always("x")}).status, rs.BLOCKED)


class OfficialRowsRequired(unittest.TestCase):
    def test_applicable_official_rows_must_be_in_the_checklist(self):
        r = verify(good(official_rows=["42-7"]))  # the checklist lists only tests and builds
        self.assertEqual(r.status, rs.BLOCKED)
        self.assertIn("42-7", " ".join(r.blockers))

    def test_official_rows_must_be_given_and_closed(self):
        req = good()
        del req["official_rows"]
        self.assertEqual(verify(req).status, rs.BLOCKED)
        for bad in (None, "42-5", ["42-1"], ["42-5 "], [5], ["42-5", None]):
            r = verify(good(official_rows=bad))
            self.assertEqual(r.status, rs.BLOCKED, repr(bad))
            self.assertIn("official_rows", " ".join(r.blockers), repr(bad))

    def test_a_spelling_variant_of_an_official_row_is_never_an_ordinary_item(self):
        for name in ("42-5 ", " 42-7", "42-9\t"):
            reval = {name: {"candidate": CAND, "status": "PASS", "source": "ci"}}
            r = verify(good(required_items=[name], revalidation=reval))
            self.assertEqual(r.status, rs.BLOCKED, repr(name))

    def test_a_listed_applicable_row_still_needs_validated_acceptance(self):
        reval = {"42-5": {"candidate": CAND, "status": "PASS", "source": "ci", "acceptance": True}}
        r = verify_official(good(official_rows=["42-5"], required_items=["42-5"], revalidation=reval), ["42-5"], ["42-5"])
        self.assertEqual(r.status, rs.WAITING)


class Forged(str):
    """A str whose comparisons lie."""

    def __eq__(self, other: object) -> bool:
        return True

    def __ne__(self, other: object) -> bool:
        return False

    __hash__ = str.__hash__


class PartlyForged(str):
    """Equal only to PASS (never unequal to it); anything else compares normally."""

    def __eq__(self, other: object) -> bool:
        return other == "PASS" or str.__eq__(self, other)

    def __ne__(self, other: object) -> bool:
        return not self.__eq__(other)

    __hash__ = str.__hash__


class ForgedText(unittest.TestCase):
    def test_a_forged_status_never_counts_as_pass(self):
        for status in (PartlyForged("PENDING"), Forged("PENDING")):
            reval = {"tests": {"candidate": CAND, "status": status}, "builds": {"candidate": CAND, "status": "PASS"}}
            self.assertNotEqual(verify(good(revalidation=reval)).status, rs.DONE)

    def test_forged_identities_never_reach_done(self):
        f = Forged("z" * 40)
        for kw in (
            {"contains": {"upstream": f, "candidate": CAND, "ancestor": True}},
            {"contains": {"upstream": UP, "candidate": f, "ancestor": True}},
            {"ledger_sync": {"upstream": f, "candidate": CAND}},
            {"ledger_sync": {"upstream": UP, "candidate": f}},
            {"revalidation": {i: {"candidate": f, "status": "PASS"} for i in ITEMS}},
        ):
            self.assertNotEqual(verify(good(**kw)).status, rs.DONE, str(list(kw)))

    def test_a_forged_official_source_never_counts(self):
        rec = {"candidate": CAND, "status": "PASS", "source": Forged("ci"), "acceptance": True}
        r = verify_official(good(official_rows=["42-5"], required_items=["42-5"], revalidation={"42-5": rec}), ["42-5"], ["42-5"])
        self.assertEqual(r.status, rs.WAITING)


class VersionPolicy(unittest.TestCase):
    """The checklist a version REQUIRES is chosen by the caller, never by the producer of the evidence."""

    ROW = "42-7"

    def official_good(self, **kw):
        items = [*ITEMS, self.ROW]
        reval = {i: {"candidate": CAND, "status": "PASS"} for i in ITEMS}
        reval[self.ROW] = {"candidate": CAND, "status": "PASS", "source": "official-acceptance", "acceptance": True}
        return good(required_items=items, official_rows=[self.ROW], revalidation=reval, **kw)

    def policy(self, items=None, rows=None):
        return {
            **EXPECTED,
            "policy": {"required_items": list(items or [*ITEMS, self.ROW]), "official_rows": list([self.ROW] if rows is None else rows)},
        }

    def test_a_policy_that_requires_an_official_row_is_met_only_when_the_evidence_declares_and_proves_it(self):
        self.assertEqual(verify(self.official_good(), self.policy()).status, rs.DONE)

    def test_omitting_the_official_row_from_both_evidence_lists_is_blocked(self):
        reval = {i: {"candidate": CAND, "status": "PASS"} for i in ITEMS}
        ordinary_only = good(
            required_items=list(ITEMS), official_rows=[], revalidation=reval
        )  # a complete, passing, ordinary-only checklist
        r = verify(ordinary_only, self.policy())
        self.assertEqual(r.status, rs.BLOCKED)
        self.assertIn("version policy", " ".join(r.blockers))
        self.assertEqual(verify(ordinary_only).status, rs.DONE)  # the same evidence IS done under an ordinary-only policy

    def test_trimming_only_official_rows_while_keeping_the_item_is_blocked(self):
        r = verify(good(required_items=[*ITEMS, self.ROW], official_rows=[]), self.policy())
        self.assertEqual(r.status, rs.BLOCKED)
        self.assertIn("official_rows omits", " ".join(r.blockers))

    def test_dropping_an_ordinary_policy_item_is_blocked(self):
        r = verify(good(required_items=[ITEMS[0]], revalidation={ITEMS[0]: {"candidate": CAND, "status": "PASS"}}), EXPECTED)
        self.assertEqual(r.status, rs.BLOCKED)
        self.assertIn("omits items", " ".join(r.blockers))

    def test_extra_producer_items_only_add_checks(self):
        reval = {i: {"candidate": CAND, "status": "PASS"} for i in [*ITEMS, "extra"]}
        self.assertEqual(verify(good(required_items=[*ITEMS, "extra"], revalidation=reval)).status, rs.DONE)
        reval["extra"] = {"candidate": CAND, "status": "PENDING"}
        self.assertEqual(verify(good(required_items=[*ITEMS, "extra"], revalidation=reval)).status, rs.WAITING)

    def test_a_missing_or_malformed_policy_is_blocked_never_done(self):
        bad = [
            None,
            "policy",
            [],
            {},
            {"required_items": list(ITEMS)},
            {"required_items": list(ITEMS), "official_rows": [], "extra": 1},
            {"required_items": [], "official_rows": []},
            {"required_items": list(ITEMS), "official_rows": ["42-9"]},  # an official row that is not a required item
            {"required_items": [*ITEMS, "42-5"], "official_rows": ["42-5", "42-5"]},
            {"required_items": [*ITEMS, *ITEMS], "official_rows": []},
            {"required_items": list(ITEMS), "official_rows": ["42-1"]},
            {"required_items": [Forged("tests"), "builds"], "official_rows": []},
            {"required_items": tuple(ITEMS), "official_rows": []},
        ]
        for pol in bad:
            r = verify(good(), {"version": "2.0", "branch": "mvp-2.0", "policy": pol})
            self.assertEqual(r.status, rs.BLOCKED, repr(pol))
            self.assertIn("version policy", " ".join(r.blockers), repr(pol))
        r = verify(good(), {"version": "2.0", "branch": "mvp-2.0"})
        self.assertEqual(r.status, rs.BLOCKED)

    def test_a_policy_dict_subclass_or_lying_list_is_blocked(self):
        class D(dict):
            pass

        class L(list):
            def __iter__(self):
                return iter([])

        for pol in (D(required_items=list(ITEMS), official_rows=[]), {"required_items": L(ITEMS), "official_rows": []}):
            self.assertEqual(verify(good(), {**EXPECTED, "policy": pol}).status, rs.BLOCKED)

    def test_a_held_request_stays_held_even_without_a_valid_policy(self):
        for expected in ({"version": "2.0", "branch": "mvp-2.0"}, {**EXPECTED, "policy": None}, EXPECTED):
            r = verify(good(holds=["owner-hold"]), expected)
            self.assertEqual(r.status, rs.HOLD, repr(expected))

    def test_the_policy_is_not_modified(self):
        pol = {"required_items": list(ITEMS), "official_rows": []}
        before = {"required_items": list(pol["required_items"]), "official_rows": []}
        verify(good(), {**EXPECTED, "policy": pol})
        self.assertEqual(pol, before)


class Boundary(unittest.TestCase):
    def test_statuses_are_distinct_and_there_is_no_release_action(self):
        self.assertEqual(len(set(rs.STATUSES)), 5)
        names = {n.lower() for n in dir(rs)}
        for banned in ("tag", "release", "promote", "merge", "publish", "push"):
            self.assertFalse([n for n in names if n == banned or n.startswith(banned + "_")], banned)

    def test_the_docstring_states_the_scope_it_does_not_cover(self):
        self.assertIn("ONLY the propagation part", rs.__doc__)
        self.assertIn("NOT_VERIFIED here", rs.__doc__)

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
        verify(req)
        self.assertEqual(req, before)


if __name__ == "__main__":
    unittest.main()
