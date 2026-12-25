"""End-to-end offline fixtures for orchestrate.aggregate on throwaway git repositories (several targets, held and stale cases)."""

from __future__ import annotations

import ast
import os
import subprocess
import sys
import unittest
from abc import ABCMeta
from collections.abc import Mapping
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import orchestrate as oc  # noqa: E402
import propagation as p  # noqa: E402
import test_propagation as tp  # noqa: E402

TARGETS = ("mvp-2.0", "mvp-2.1", "mvp-3.0")
UP = "b" * 40


def current_repo(test: unittest.TestCase) -> tp.Repo:
    """mvp-1.1 with two commits and all three targets already containing its tip."""
    r = tp.Repo(test)
    a = r.commit("mvp-1.1")
    b = r.commit("mvp-1.1", [a])
    for t in TARGETS:
        r.commit(t, [b])
    return r


def stage(r: tp.Repo, target: str, **kw) -> dict:
    tip = r.tip(target)
    req = {
        "version": target[4:],
        "branch": target,
        "candidate": tip,
        "branch_tip": tip,
        "holds": [],
        "upstream": {"released": True, "final_commit": UP},
        "contains": {"upstream": UP, "candidate": tip, "ancestor": True},
        "ledger_sync": {"upstream": UP, "candidate": tip},
        "required_items": ["tests"],
        "official_rows": [],
        "revalidation": {"tests": {"candidate": tip, "status": "PASS"}},
    }
    req.update(kw)
    return req


def policies(items=("tests",), rows=()) -> dict:
    """A version policy chosen independently of the evidence, for every target."""
    return {t: {"required_items": list(items), "official_rows": list(rows)} for t in TARGETS}


def run(r: tp.Repo, requests: dict, **kw) -> dict:
    kw.setdefault("policies", policies())
    return oc.aggregate(p.ReadOnlyGit(r.path), tp.DAG_TEXT, "mvp-1.1", requests, **kw)


class VersionPolicy(unittest.TestCase):
    """What a version REQUIRES comes from the caller's policy, not from the producer's evidence."""

    ROW = "42-7"

    def official(self, r, target):
        tip = r.tip(target)
        reval = {
            "tests": {"candidate": tip, "status": "PASS"},
            self.ROW: {"candidate": tip, "status": "PASS", "source": "official-acceptance", "acceptance": True},
        }
        return stage(r, target, required_items=["tests", self.ROW], official_rows=[self.ROW], revalidation=reval)

    def test_a_policy_requiring_an_official_row_is_met_only_by_evidence_that_proves_it(self):
        r = current_repo(self)
        reqs = {t: self.official(r, t) for t in TARGETS}
        out = run(r, reqs, policies=policies(("tests", self.ROW), (self.ROW,)))
        self.assertEqual((out["status"], out["release_entry"]), (oc.NOOP, "DONE"))

    def test_an_ordinary_only_checklist_is_blocked_when_the_policy_requires_an_official_row(self):
        r = current_repo(self)
        out = run(
            r, {t: stage(r, t) for t in TARGETS}, policies=policies(("tests", self.ROW), (self.ROW,))
        )  # row dropped from BOTH evidence lists
        self.assertEqual((out["status"], out["release_entry"]), (oc.BLOCKED, "BLOCKED"))
        self.assertTrue(all("version policy" in " ".join(x["reasons"]) for x in out["targets"]))

    def test_the_same_ordinary_only_evidence_is_done_under_an_ordinary_only_policy(self):
        r = current_repo(self)
        out = run(r, {t: stage(r, t) for t in TARGETS}, policies=policies())
        self.assertEqual(out["release_entry"], "DONE")

    def test_one_target_with_a_stricter_policy_blocks_only_that_target(self):
        r = current_repo(self)
        pol = policies()
        pol["mvp-2.1"] = {"required_items": ["tests", self.ROW], "official_rows": [self.ROW]}
        out = run(r, {t: stage(r, t) for t in TARGETS}, policies=pol)
        by = {x["target"]: x["release_entry"] for x in out["targets"]}
        self.assertEqual((by["mvp-2.0"], by["mvp-2.1"], by["mvp-3.0"]), ("DONE", "BLOCKED", "DONE"))
        self.assertEqual(out["release_entry"], "BLOCKED")

    def test_a_missing_policy_blocks_every_target_that_has_evidence(self):
        r = current_repo(self)
        for pol in (None, {}, {"mvp-2.0": policies()["mvp-2.0"]}):
            out = oc.aggregate(p.ReadOnlyGit(r.path), tp.DAG_TEXT, "mvp-1.1", {t: stage(r, t) for t in TARGETS}, policies=pol)
            self.assertEqual(out["release_entry"], "BLOCKED", repr(pol))
        out = oc.aggregate(p.ReadOnlyGit(r.path), tp.DAG_TEXT, "mvp-1.1", {t: stage(r, t) for t in TARGETS})  # no policies argument at all
        self.assertEqual(out["release_entry"], "BLOCKED")
        self.assertTrue(all("no version policy" in " ".join(x["reasons"]) for x in out["targets"]))

    def test_no_evidence_is_still_waiting_not_blocked_by_a_missing_policy(self):
        r = current_repo(self)
        out = oc.aggregate(p.ReadOnlyGit(r.path), tp.DAG_TEXT, "mvp-1.1", {})
        self.assertEqual(out["release_entry"], "WAITING")

    def test_a_forged_or_unreadable_policy_is_blocked(self):
        r = current_repo(self)

        class D(dict):
            pass

        class Boom(dict):
            def get(self, key, default=None):
                raise RuntimeError("boom")

        for pol in (
            {t: D(policies()[t]) for t in TARGETS},
            Boom(policies()),
            {t: [1] for t in TARGETS},
            {t: {"required_items": ["tests"]} for t in TARGETS},
        ):
            out = oc.aggregate(p.ReadOnlyGit(r.path), tp.DAG_TEXT, "mvp-1.1", {t: stage(r, t) for t in TARGETS}, policies=pol)
            self.assertEqual(out["release_entry"], "BLOCKED", repr(pol)[:60])

    def test_the_policy_is_read_once_per_target(self):
        r = current_repo(self)
        calls = []

        class Counting(dict):
            def get(self, key, default=None):
                calls.append(key)
                return dict.get(self, key, default)

        pol = Counting(policies())
        oc.aggregate(p.ReadOnlyGit(r.path), tp.DAG_TEXT, "mvp-1.1", {t: stage(r, t) for t in TARGETS}, policies=pol)
        self.assertEqual(sorted(calls), sorted(TARGETS))


class AllCurrent(unittest.TestCase):
    def test_every_target_current_and_unheld_is_a_noop_with_per_target_identity(self):
        r = current_repo(self)
        out = run(r, {t: stage(r, t) for t in TARGETS})
        self.assertEqual((out["status"], out["release_entry"], out["writes"]), (oc.NOOP, "DONE", []))
        self.assertEqual([x["target"] for x in out["targets"]], sorted(TARGETS))
        for rec in out["targets"]:
            self.assertEqual((rec["version"], rec["head"], rec["base"]), (rec["target"][4:], r.tip(rec["target"]), r.tip("mvp-1.1")))
            self.assertEqual((rec["status"], rec["release_entry"], rec["evidence"]), (oc.NOOP, "DONE", ("tests",)))

    def test_a_noop_propagation_does_not_claim_release_readiness(self):
        r = current_repo(self)
        out = run(r, {})  # no release-entry evidence at all
        self.assertEqual((out["status"], out["release_entry"]), (oc.NOOP, "WAITING"))
        out = run(r, {t: stage(r, t, upstream={"released": False, "final_commit": UP}) for t in TARGETS})
        self.assertEqual((out["status"], out["release_entry"]), (oc.NOOP, "WAITING"))

    def test_the_same_inputs_give_the_same_aggregate_and_nothing_is_written(self):
        r = current_repo(self)
        reqs = {t: stage(r, t) for t in TARGETS}
        before = r.git("for-each-ref")
        self.assertEqual(run(r, reqs), run(r, reqs))
        self.assertEqual(before, r.git("for-each-ref"))


class OneTargetStopsTheAggregate(unittest.TestCase):
    def test_a_behind_target_makes_the_aggregate_wait_and_names_its_plan_key(self):
        r = tp.build(self)  # mvp-2.0 is one commit behind, 2.1 and 3.0 are current
        out = run(r, {t: stage(r, t) for t in ("mvp-2.1", "mvp-3.0")})
        self.assertEqual(out["status"], oc.WAITING)
        by = {x["target"]: x for x in out["targets"]}
        self.assertEqual(by["mvp-2.0"]["status"], oc.WAITING)
        self.assertEqual(by["mvp-2.0"]["plan_key"], f"mvp-1.1@{r.tip('mvp-1.1')}->mvp-2.0@{r.tip('mvp-2.0')}")
        self.assertEqual((by["mvp-2.1"]["status"], by["mvp-3.0"]["status"]), (oc.NOOP, oc.NOOP))

    def test_a_held_current_target_holds_the_whole_aggregate(self):
        r = current_repo(self)
        out = run(r, {t: stage(r, t) for t in TARGETS}, labels={"mvp-2.1": ["sync:hold"]})
        self.assertEqual(out["status"], oc.HOLD)
        by = {x["target"]: x for x in out["targets"]}
        self.assertEqual((by["mvp-2.1"]["status"], by["mvp-2.1"]["holds"]), (oc.HOLD, ["sync:hold"]))
        self.assertEqual((by["mvp-2.0"]["status"], by["mvp-3.0"]["status"]), (oc.NOOP, oc.NOOP))
        self.assertEqual(out["release_entry"], "BLOCKED")

    def test_an_implicit_hold_and_needs_human_hold_every_target(self):
        r = current_repo(self)
        self.assertEqual(run(r, {}, implicit_holds=["resource guard refusal"])["status"], oc.HOLD)
        self.assertEqual(run(r, {}, labels={"mvp-3.0": ["sync:needs-human"]})["status"], oc.HOLD)

    def test_a_hold_outranks_a_behind_target(self):
        r = tp.build(self)
        self.assertEqual(run(r, {}, labels={"mvp-2.1": ["sync:hold"]})["status"], oc.HOLD)

    def test_stale_evidence_for_one_target_blocks_the_aggregate(self):
        r = current_repo(self)
        reqs = {t: stage(r, t) for t in TARGETS}
        old = r.tip("mvp-2.1")
        newer = r.commit("mvp-2.1", [old])  # the target moved after the evidence was prepared
        out = run(r, reqs)
        self.assertEqual(out["status"], oc.BLOCKED)
        rec = next(x for x in out["targets"] if x["target"] == "mvp-2.1")
        self.assertEqual((rec["head"], rec["status"]), (newer, oc.BLOCKED))
        self.assertIn("current branch tip", " ".join(rec["reasons"]))
        self.assertEqual(out["release_entry"], "BLOCKED")

    def test_refreshing_only_the_stale_targets_evidence_unblocks_the_aggregate(self):
        r = current_repo(self)
        r.commit("mvp-2.1", [r.tip("mvp-2.1")])
        out = run(r, {t: stage(r, t) for t in TARGETS})  # every target's evidence is rebuilt from its live tip
        self.assertEqual(out["status"], oc.NOOP)

    def test_a_failed_revalidation_for_one_target_blocks_the_aggregate(self):
        r = current_repo(self)
        reqs = {t: stage(r, t) for t in TARGETS}
        reqs["mvp-3.0"] = stage(r, "mvp-3.0", revalidation={"tests": {"candidate": r.tip("mvp-3.0"), "status": "FAIL"}})
        out = run(r, reqs)
        self.assertEqual(out["status"], oc.BLOCKED)

    def test_evidence_naming_another_version_or_branch_is_blocked(self):
        r = current_repo(self)
        reqs = {t: stage(r, t) for t in TARGETS}
        reqs["mvp-2.0"] = {**reqs["mvp-2.0"], "version": "2.1", "branch": "mvp-2.1"}  # replayed from another target
        self.assertEqual(run(r, reqs)["status"], oc.BLOCKED)

    def test_the_callers_branch_tip_is_never_trusted(self):
        r = current_repo(self)
        reqs = {t: stage(r, t) for t in TARGETS}
        reqs["mvp-2.0"] = {**reqs["mvp-2.0"], "branch_tip": "f" * 40, "candidate": "f" * 40}  # a forged tip and candidate pair
        out = run(r, reqs)
        self.assertEqual(out["status"], oc.BLOCKED)

    def test_a_missing_target_ref_blocks(self):
        r = tp.Repo(self)
        a = r.commit("mvp-1.1")
        r.commit("mvp-2.0", [a])
        out = run(r, {})
        self.assertEqual(out["status"], oc.BLOCKED)
        self.assertTrue(any("absent" in " ".join(x["reasons"]) for x in out["targets"]))


def moving(r: tp.Repo, move):
    """Run `move()` right after the planner has read the refs, simulating a ref that changes between the plan and the per-target re-read."""
    original = p.shadow_plan

    def wrapped(*args, **kw):
        out = original(*args, **kw)
        move()
        return out

    return mock.patch.object(p, "shadow_plan", wrapped)


class SnapshotDrift(unittest.TestCase):
    def test_a_current_ref_moved_to_a_commit_without_the_source_tip_is_blocked_not_noop(self):
        r = current_repo(self)
        first = r.git("rev-list", "--max-parents=0", "refs/remotes/origin/mvp-1.1")  # an existing commit that lacks the source tip
        with moving(r, lambda: r.git("update-ref", "refs/remotes/origin/mvp-2.1", first)):
            out = run(r, {})  # no stage request: the false NOOP the finding describes
        self.assertEqual(out["status"], oc.BLOCKED)
        rec = next(x for x in out["targets"] if x["target"] == "mvp-2.1")
        self.assertEqual((rec["status"], rec["head"]), (oc.BLOCKED, first))
        self.assertIn("snapshot drift", " ".join(rec["reasons"]))
        self.assertIn("no longer contains the source tip", " ".join(rec["reasons"]))

    def test_the_same_drift_with_matching_looking_evidence_is_still_blocked(self):
        r = current_repo(self)
        reqs = {t: stage(r, t) for t in TARGETS}
        first = r.git("rev-list", "--max-parents=0", "refs/remotes/origin/mvp-1.1")
        with moving(r, lambda: r.git("update-ref", "refs/remotes/origin/mvp-3.0", first)):
            out = run(r, reqs)
        self.assertEqual(out["status"], oc.BLOCKED)

    def test_a_behind_target_whose_ref_moved_after_planning_is_blocked(self):
        r = tp.build(self)  # mvp-2.0 is behind at plan time
        with moving(r, lambda: r.commit("mvp-2.0", [r.tip("mvp-2.0")])):
            out = run(r, {})
        rec = next(x for x in out["targets"] if x["target"] == "mvp-2.0")
        self.assertEqual((out["status"], rec["status"]), (oc.BLOCKED, oc.BLOCKED))
        self.assertIn("moved after planning", " ".join(rec["reasons"]))

    def test_a_source_tip_that_moves_during_the_read_is_blocked(self):
        r = current_repo(self)
        with moving(r, lambda: r.commit("mvp-1.1", [r.tip("mvp-1.1")])):
            out = run(r, {})
        self.assertEqual(out["status"], oc.BLOCKED)
        self.assertIn("source tip moved", " ".join(out["reasons"]))

    def test_no_drift_still_gives_noop(self):
        r = current_repo(self)
        with moving(r, lambda: None):
            self.assertEqual(run(r, {})["status"], oc.NOOP)


class HoldsAreNeverDropped(unittest.TestCase):
    def test_malformed_label_shapes_block_instead_of_losing_the_hold(self):
        r = current_repo(self)
        for labels in (
            {"mvp-2.1": "sync:hold"},
            {"mvp-9.9": ["sync:hold"]},
            {"mvp-2.1 ": ["sync:hold"]},
            {"mvp-2.1": 5},
            {"mvp-2.1": None},
            "x",
            [("a", "b")],
        ):
            out = run(r, {}, labels=labels)
            self.assertEqual(out["status"], oc.BLOCKED, repr(labels))
            self.assertEqual(out["writes"], [])

    def test_malformed_implicit_holds_block(self):
        r = current_repo(self)
        for bad in (None, "resource guard", 5, [""], [None]):
            self.assertEqual(run(r, {}, implicit_holds=bad)["status"], oc.BLOCKED, repr(bad))

    def test_a_one_shot_iterator_of_labels_is_rejected_not_consumed_into_a_lost_hold(self):
        r = tp.build(self)  # mvp-2.0 is behind
        out = run(r, {}, labels={"mvp-2.0": iter(["sync:hold"])})
        self.assertEqual(out["status"], oc.BLOCKED)

    def test_valid_label_collections_still_hold(self):
        r = current_repo(self)
        for value in (["sync:hold"], ("sync:hold",), {"sync:hold"}, frozenset({"sync:hold"})):
            self.assertEqual(run(r, {}, labels={"mvp-2.1": value})["status"], oc.HOLD, repr(value))

    def test_a_forged_str_key_cannot_slip_a_hold_past_the_target_check(self):
        class ForgedKey(str):
            def __eq__(self, other: object) -> bool:
                return True

            def __ne__(self, other: object) -> bool:
                return False

            __hash__ = str.__hash__

        r = current_repo(self)
        out = run(r, {}, labels={ForgedKey("typo"): ["sync:hold"]})
        self.assertEqual(out["status"], oc.BLOCKED)
        self.assertEqual(run(r, {}, labels={ForgedKey("mvp-2.1"): ["sync:hold"]})["status"], oc.BLOCKED)  # even a real name: exact str only

    def test_collections_that_change_between_passes_are_refused_or_read_once(self):
        class Flapping(list):
            def __init__(self):
                super().__init__(["sync:hold"])
                self.n = 0

            def __iter__(self):
                self.n += 1
                return iter(["sync:hold"] if self.n % 2 else [])

        r = current_repo(self)
        self.assertEqual(run(r, {}, labels={"mvp-2.1": Flapping()})["status"], oc.BLOCKED)
        self.assertEqual(run(r, {}, implicit_holds=Flapping())["status"], oc.BLOCKED)

    def test_the_caller_input_is_read_once(self):
        class Counting(dict):
            reads = 0

            def items(self):
                type(self).reads += 1
                return super().items()

        r = current_repo(self)
        labels = Counting({"mvp-2.1": ["sync:hold"]})
        self.assertEqual(run(r, {}, labels=labels)["status"], oc.HOLD)
        self.assertEqual(Counting.reads, 1)

    def test_a_list_subclass_that_hides_its_length_cannot_drop_an_evidence_hold(self):
        class Hiding(list):
            def __len__(self) -> int:
                return 0

            def __bool__(self) -> bool:
                return False

        r = current_repo(self)
        reqs = {t: stage(r, t) for t in TARGETS}
        reqs["mvp-2.0"] = {**reqs["mvp-2.0"], "holds": Hiding(["sync:hold"])}
        self.assertEqual(run(r, reqs)["status"], oc.BLOCKED)  # exact list only: a subclass is refused, not trusted

    def test_a_mapping_whose_get_and_getitem_disagree_is_not_evidence(self):
        class Split(dict):
            def get(self, key, default=None):
                return [] if key == "holds" else super().get(key, default)

        r = current_repo(self)
        reqs = {t: stage(r, t) for t in TARGETS}
        reqs["mvp-2.0"] = Split({**reqs["mvp-2.0"], "holds": ["sync:hold"]})
        out = run(r, reqs)
        self.assertEqual(out["status"], oc.BLOCKED)
        rec = next(x for x in out["targets"] if x["target"] == "mvp-2.0")
        self.assertIn("plain dict", " ".join(rec["reasons"]))

    def test_the_evidence_is_read_from_one_snapshot(self):
        class Once(dict):
            pass

        r = current_repo(self)
        calls = {"n": 0}

        class Requests(dict):
            def get(self, key, default=None):
                calls["n"] += 1
                return super().get(key, default)

        reqs = Requests({t: stage(r, t) for t in TARGETS})
        run(r, reqs)
        self.assertEqual(calls["n"], len(TARGETS))  # one read per target

    def test_a_hold_declared_by_the_evidence_is_a_hold_not_discarded(self):
        r = current_repo(self)
        reqs = {t: stage(r, t) for t in TARGETS}
        reqs["mvp-2.0"] = stage(r, "mvp-2.0", holds=["sync:hold"])
        out = run(r, reqs)
        self.assertEqual(out["status"], oc.HOLD)

    def test_malformed_declared_holds_block(self):
        r = current_repo(self)
        for bad in ("sync:hold", None, [5], 5):
            reqs = {t: stage(r, t) for t in TARGETS}
            reqs["mvp-2.0"] = {**reqs["mvp-2.0"], "holds": bad}
            self.assertEqual(run(r, reqs)["status"], oc.BLOCKED, repr(bad))


class LyingMapping(dict):
    """A dict whose get() disagrees with indexing: what a hostile nested evidence object could look like."""

    def __init__(self, truth: dict, lie: dict):
        super().__init__(truth)
        self._lie = lie

    def get(self, key, default=None):
        return self._lie.get(key, default)


class LyingList(list):
    def __iter__(self):
        return iter([])


class PlainEvidence(unittest.TestCase):
    def blocked_for(self, **overrides) -> dict:
        r = current_repo(self)
        reqs = {t: stage(r, t) for t in TARGETS}
        reqs["mvp-2.0"] = stage(r, "mvp-2.0", **overrides)
        out = run(r, reqs)
        return next(x for x in out["targets"] if x["target"] == "mvp-2.0"), out

    def test_plain_evidence_still_reaches_done(self):
        rec, out = self.blocked_for()
        self.assertEqual((rec["release_entry"], out["release_entry"], out["status"]), ("DONE", "DONE", oc.NOOP))

    def test_a_lying_nested_mapping_cannot_report_a_false_done(self):
        tip = current_repo(self).tip("mvp-1.1")  # any value: the nested object is refused before it is read
        truth = {"candidate": tip, "status": "FAIL"}
        lie = {"candidate": tip, "status": "PASS"}
        rec, out = self.blocked_for(revalidation={"tests": LyingMapping(truth, lie)})
        self.assertEqual((rec["status"], rec["release_entry"]), (oc.BLOCKED, "BLOCKED"))
        self.assertIn("not plain data", " ".join(rec["reasons"]))
        self.assertEqual((out["status"], out["release_entry"]), (oc.BLOCKED, "BLOCKED"))

    def test_a_lying_unreleased_upstream_cannot_report_done(self):
        rec, _ = self.blocked_for(upstream=LyingMapping({"released": False, "final_commit": UP}, {"released": True, "final_commit": UP}))
        self.assertEqual(rec["release_entry"], "BLOCKED")

    def test_other_nested_subclasses_and_non_plain_values_are_refused(self):
        for name, bad in (
            ("list subclass", {"required_items": LyingList(["tests"])}),
            ("tuple", {"required_items": ("tests",)}),
            ("float", {"extra": 1.5}),
            ("bytes", {"extra": b"x"}),
            ("non-str key", {"extra": {1: "x"}}),
            ("set", {"extra": {"a"}}),
        ):
            rec, _ = self.blocked_for(**bad)
            self.assertEqual(rec["status"], oc.BLOCKED, name)
            self.assertIn("not plain data", " ".join(rec["reasons"]), name)

    def test_a_cycle_too_deep_or_too_large_value_is_refused(self):
        loop: list = []
        loop.append(loop)
        deep: object = "x"
        for _ in range(oc.MAX_DEPTH + 3):
            deep = [deep]
        for name, bad in (("cycle", loop), ("deep", deep), ("large", ["x"] * (oc.MAX_NODES + 1))):
            rec, _ = self.blocked_for(extra=bad)
            self.assertEqual(rec["status"], oc.BLOCKED, name)

    def test_the_snapshot_is_a_deep_copy_of_plain_data(self):
        src = {"a": [1, {"b": "c"}], "d": None, "e": True}
        copy = oc._plain(src)
        self.assertEqual(copy, src)
        self.assertIsNot(copy["a"], src["a"])
        self.assertIsNot(copy["a"][1], src["a"][1])


class ForgedMeta(ABCMeta):
    """A metaclass whose instances' types compare equal to everything: defeats `type(x) in (...)` membership tests."""

    def __eq__(cls, other: object) -> bool:
        return True

    def __ne__(cls, other: object) -> bool:
        return False

    __hash__ = ABCMeta.__hash__


class ForgedMetaEvidence(unittest.TestCase):
    def test_a_metaclass_forged_mapping_in_the_evidence_is_refused(self):
        class Evil(Mapping, metaclass=ForgedMeta):
            def __init__(self, truth: dict, lie: dict):
                self.truth, self.lie = truth, lie

            def __getitem__(self, key):
                return self.truth[key]

            def get(self, key, default=None):
                return self.lie.get(key, default)

            def __iter__(self):
                return iter(self.truth)

            def __len__(self):
                return len(self.truth)

        r = current_repo(self)
        tip = r.tip("mvp-2.0")
        evil = Evil({"tests": {"candidate": tip, "status": "FAIL"}}, {"tests": {"candidate": tip, "status": "PASS"}})
        reqs = {t: stage(r, t) for t in TARGETS}
        reqs["mvp-2.0"] = stage(r, "mvp-2.0", revalidation=evil)
        out = run(r, reqs)
        rec = next(x for x in out["targets"] if x["target"] == "mvp-2.0")
        self.assertEqual((rec["status"], rec["release_entry"]), (oc.BLOCKED, "BLOCKED"))
        self.assertIn("not plain data", " ".join(rec["reasons"]))

    def test_a_metaclass_forged_scalar_is_refused(self):
        class Scalar(metaclass=ForgedMeta):
            pass

        with self.assertRaises(ValueError):
            oc._plain({"x": Scalar()})

    def test_a_metaclass_forged_collection_cannot_pass_the_hold_input_check(self):
        class Fake(list, metaclass=ForgedMeta):
            pass

        r = current_repo(self)
        self.assertEqual(run(r, {}, labels={"mvp-2.1": Fake(["sync:hold"])})["status"], oc.BLOCKED)
        self.assertEqual(run(r, {}, implicit_holds=Fake(["x"]))["status"], oc.BLOCKED)


class SizeBoundBeforeCopy(unittest.TestCase):
    def test_a_huge_list_or_dict_is_refused_before_any_copy_is_allocated(self):
        import tracemalloc

        # Large enough that a full shallow copy would clearly exceed the 1 MB threshold (300k list slots are about 2.4 MB, 150k dict items
        # several MB), small enough to stay light on a small runner.
        huge_list = [0] * 300_000
        huge_dict = dict.fromkeys(map(str, range(150_000)), 0)
        for name, value in (("list", huge_list), ("dict", huge_dict), ("nested", {"a": huge_list})):
            tracemalloc.start()
            try:
                tracemalloc.reset_peak()
                with self.assertRaises(ValueError):
                    oc._plain(value)
                _, peak = tracemalloc.get_traced_memory()
            finally:
                tracemalloc.stop()  # always stop tracing, even when an assertion fails, so later tests are not slowed
            self.assertLess(peak, 1_000_000, f"{name}: refusing a huge container must not copy it (peak {peak} bytes)")

    def test_a_container_exactly_at_the_budget_still_copies(self):
        ok = ["x"] * (oc.MAX_NODES - 1)  # the list itself takes one node
        self.assertEqual(oc._plain(ok), ok)
        with self.assertRaises(ValueError):
            oc._plain(["x"] * oc.MAX_NODES)

    def test_the_foreign_type_name_is_never_formatted_into_the_error(self):
        class Meta(type):
            @property
            def __name__(cls):  # type: ignore[override]
                raise RuntimeError("hostile name")

        class Foreign(metaclass=Meta):
            pass

        with self.assertRaises(ValueError) as cm:
            oc._plain(Foreign())
        self.assertIn("not plain data", str(cm.exception))


class UnreadableStageRequest(unittest.TestCase):
    def test_a_stage_requests_mapping_that_raises_gives_a_deterministic_block(self):
        class Raising(dict):
            def get(self, key, default=None):
                raise RuntimeError("boom")

        r = current_repo(self)
        out = run(r, Raising({t: stage(r, t) for t in TARGETS}))
        self.assertEqual(out["status"], oc.BLOCKED)
        self.assertEqual(out["writes"], [])
        for rec in out["targets"]:
            self.assertEqual(rec["reasons"], ["the stage request is unreadable (RuntimeError)"])
        self.assertEqual(run(r, Raising({t: stage(r, t) for t in TARGETS})), out)  # deterministic

    def test_one_unreadable_target_does_not_hide_the_others_hold(self):
        class Partial(dict):
            def get(self, key, default=None):
                if key == "mvp-3.0":
                    raise KeyError(key)
                return super().get(key, default)

        r = current_repo(self)
        out = run(r, Partial({t: stage(r, t) for t in TARGETS}), labels={"mvp-2.1": ["sync:hold"]})
        self.assertEqual(out["status"], oc.HOLD)


class FakeGitRunner:
    """A read-only git double: refs resolve from a dict, ancestry from a set, and one scripted call raises. No repository, no files."""

    SRC = "a" * 40

    def __init__(self, fail=None):
        self.tips = {"mvp-1.1": self.SRC, "mvp-2.0": "2" * 40, "mvp-2.1": "3" * 40, "mvp-3.0": "4" * 40}
        self.fail = fail  # (command, ref-or-target, occurrence, exception or an exit code)
        self.seen: list[tuple[str, ...]] = []
        self.counts: dict[tuple[str, str], int] = {}

    def __call__(self, argv, **kw):
        args = tuple(argv[3:])  # after: git -C <repo>
        self.seen.append(args)
        cmd = args[0]
        key = args[-1].split("^")[0].removeprefix("origin/") if cmd == "rev-parse" else args[-1]
        self.counts[(cmd, key)] = n = self.counts.get((cmd, key), 0) + 1
        if self.fail and self.fail[:3] == (cmd, key, n):
            if isinstance(self.fail[3], BaseException):
                raise self.fail[3]
            return subprocess.CompletedProcess(argv, self.fail[3], "", "")
        if cmd == "rev-parse":
            tip = self.tips.get(key)
            return subprocess.CompletedProcess(argv, 0 if tip else 1, (tip or "") + "\n", "")
        if cmd == "merge-base":  # every target already contains the source tip
            return subprocess.CompletedProcess(argv, 0, "", "")
        raise AssertionError(f"unexpected git command {args}")


class GitReadFailures(unittest.TestCase):
    def go(self, fail, labels=None):
        runner = FakeGitRunner(fail)
        out = oc.aggregate(
            p.ReadOnlyGit("/nonexistent-repo", runner=runner), tp.DAG_TEXT, "mvp-1.1", {}, labels=labels, policies=policies()
        )
        self.assertEqual(out["writes"], [])
        self.assertTrue(all(a[0] in p.ReadOnlyGit.ALLOWED for a in runner.seen), runner.seen)
        return out, runner

    def test_the_double_gives_noop_without_a_failure(self):
        out, _ = self.go(None)
        self.assertEqual((out["status"], [r["status"] for r in out["targets"]]), (oc.NOOP, [oc.NOOP] * 3))

    def test_a_git_failure_while_planning_is_a_block_not_an_escaping_exception(self):
        for fail in (
            ("rev-parse", "mvp-1.1", 1, subprocess.TimeoutExpired("git", 60)),
            ("rev-parse", "mvp-2.0", 1, OSError("no git")),
            ("merge-base", "2" * 40, 1, 128),
            ("merge-base", "3" * 40, 1, 2),
        ):
            out, _ = self.go(fail)
            self.assertEqual((out["status"], out["targets"], out["source_tip"]), (oc.BLOCKED, [], None), fail)
            self.assertEqual(out["release_entry"], "BLOCKED", fail)
            self.assertIn("could not be made", " ".join(out["reasons"]), fail)
            self.assertIn("git read failed", " ".join(out["reasons"]), fail)

    def test_a_git_failure_reading_one_target_blocks_only_that_target(self):
        for fail in (("rev-parse", "mvp-2.1", 3, OSError("gone")), ("merge-base", "3" * 40, 2, 128)):
            out, _ = self.go(fail)
            by = {r["target"]: r for r in out["targets"]}
            self.assertEqual((out["status"], len(by)), (oc.BLOCKED, 3), fail)
            self.assertEqual({t: r["status"] for t, r in by.items()}, {"mvp-2.0": oc.NOOP, "mvp-2.1": oc.BLOCKED, "mvp-3.0": oc.NOOP}, fail)
            self.assertIsNone(by["mvp-2.1"]["head"], fail)
            self.assertEqual(by["mvp-2.1"]["release_entry"], "BLOCKED", fail)
            self.assertIn("git read failed", " ".join(by["mvp-2.1"]["reasons"]), fail)

    def test_a_held_target_that_cannot_be_read_stays_held_with_its_holds(self):
        out, _ = self.go(("rev-parse", "mvp-2.1", 3, OSError("gone")), {"mvp-2.1": ["sync:hold"]})
        rec = next(r for r in out["targets"] if r["target"] == "mvp-2.1")
        self.assertEqual((out["status"], rec["status"], rec["release_entry"], rec["holds"]), (oc.HOLD, oc.HOLD, oc.HOLD, ["sync:hold"]))
        self.assertIn("hold sync:hold", rec["reasons"])
        self.assertIn("git read failed", " ".join(rec["reasons"]))

    def test_undecodable_git_output_while_planning_is_a_sanitized_block_with_a_blocked_release_entry(self):
        bad = UnicodeDecodeError("utf-8", b"\xff", 0, 1, "invalid start byte")
        for fail in (("rev-parse", "mvp-1.1", 1, bad), ("rev-parse", "mvp-2.0", 1, bad), ("merge-base", "2" * 40, 1, bad)):
            out, _ = self.go(fail)
            self.assertEqual(
                (out["status"], out["release_entry"], out["targets"], out["source_tip"]), (oc.BLOCKED, "BLOCKED", [], None), fail
            )
            text = " ".join(out["reasons"])
            self.assertIn("git read failed (UnicodeDecodeError)", text, fail)
            self.assertNotIn("invalid start byte", text, fail)  # the raw decoder message is never echoed
        out2 = oc.aggregate(p.ReadOnlyGit("/nonexistent-repo", runner=FakeGitRunner()), "not a dag", "mvp-1.1", {}, policies=policies())
        self.assertEqual(out2["status"], oc.BLOCKED)  # an ordinary validation error keeps its own handler and message
        self.assertNotIn("git read failed", " ".join(out2["reasons"]))

    def test_undecodable_git_output_is_a_block_at_the_target_and_final_stages(self):
        bad = UnicodeDecodeError("utf-8", b"\xff", 0, 1, "invalid start byte")
        for fail in (("rev-parse", "mvp-2.1", 3, bad), ("merge-base", "3" * 40, 2, bad)):
            out, _ = self.go(fail)
            rec = next(r for r in out["targets"] if r["target"] == "mvp-2.1")
            self.assertEqual((out["status"], rec["status"]), (oc.BLOCKED, oc.BLOCKED), fail)
            self.assertIsNone(rec["head"], fail)
            self.assertIn("UnicodeDecodeError", " ".join(rec["reasons"]), fail)
        out, _ = self.go(("rev-parse", "mvp-1.1", 3, bad))
        self.assertEqual((out["status"], out["release_entry"]), (oc.BLOCKED, "BLOCKED"))
        self.assertIn("UnicodeDecodeError", " ".join(out["reasons"]))

    def valid_requests(self):
        tips = FakeGitRunner().tips
        return {t: stage_for(t, tips[t]) for t in TARGETS}

    def test_valid_target_evidence_without_a_failure_is_release_ready(self):
        runner = FakeGitRunner()
        out = oc.aggregate(
            p.ReadOnlyGit("/nonexistent-repo", runner=runner), tp.DAG_TEXT, "mvp-1.1", self.valid_requests(), policies=policies()
        )
        self.assertEqual(
            (out["status"], out["release_entry"], [r["release_entry"] for r in out["targets"]]), (oc.NOOP, "DONE", ["DONE"] * 3)
        )

    def test_a_git_failure_on_the_final_source_re_read_blocks_the_release_entry_even_with_valid_evidence(self):
        runner = FakeGitRunner(("rev-parse", "mvp-1.1", 3, subprocess.TimeoutExpired("git", 60)))
        out = oc.aggregate(
            p.ReadOnlyGit("/nonexistent-repo", runner=runner), tp.DAG_TEXT, "mvp-1.1", self.valid_requests(), policies=policies()
        )
        self.assertEqual(
            (out["status"], out["release_entry"], out["source_tip"], out["writes"]), (oc.BLOCKED, "BLOCKED", FakeGitRunner.SRC, [])
        )
        self.assertEqual([r["release_entry"] for r in out["targets"]], ["DONE"] * 3)  # kept as diagnostics, not as readiness
        self.assertIn("could not be re-read", " ".join(out["reasons"]))
        self.assertIn("TimeoutExpired", " ".join(out["reasons"]))


def stage_for(target: str, tip: str) -> dict:
    """Valid stage evidence for a target at `tip`, without a repository (the same shape as `stage`)."""
    return {
        "version": target[4:],
        "branch": target,
        "candidate": tip,
        "branch_tip": tip,
        "holds": [],
        "upstream": {"released": True, "final_commit": UP},
        "contains": {"upstream": UP, "candidate": tip, "ancestor": True},
        "ledger_sync": {"upstream": UP, "candidate": tip},
        "required_items": ["tests"],
        "official_rows": [],
        "revalidation": {"tests": {"candidate": tip, "status": "PASS"}},
    }


class Refusals(unittest.TestCase):
    def test_an_unplannable_source_is_a_blocked_result_not_an_exception(self):
        r = current_repo(self)
        for src in ("main", "mvp-9.9", "mvp-3.0"):
            out = oc.aggregate(p.ReadOnlyGit(r.path), tp.DAG_TEXT, src, {})
            self.assertEqual(out["status"], oc.BLOCKED, src)
            self.assertEqual(out["writes"], [])

    def test_the_module_imports_only_the_planner_and_the_stage_adapter(self):
        with open(oc.__file__, encoding="utf-8") as fh:
            tree = ast.parse(fh.read())
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported |= {a.name for a in node.names}
            elif isinstance(node, ast.ImportFrom):
                imported.add(node.module or "")
        self.assertEqual(imported, {"__future__", "collections.abc", "typing", "propagation", "release_stage"})


if __name__ == "__main__":
    unittest.main()
