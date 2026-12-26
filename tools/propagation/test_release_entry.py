"""Offline tests of the version-scoped release-entry caller contract: plain synthetic data only, no git, no network, no API, nothing is
written or deleted. The propagation result is a stand-in with the shape the propagate interface returns."""

from __future__ import annotations

import ast
import os
import sys
import unittest
import unittest.mock
from collections.abc import Mapping
from typing import Any, NamedTuple

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import propagation as p  # noqa: E402
import release_entry as re_  # noqa: E402

ALLOWED = ("2.0", "2.1", "3.0")
SRC = "mvp-1.1"
WAVE = "a" * 40
OLD = "c" * 40
UP = "b" * 40
TIP = "d" * 40


class Prop(NamedTuple):
    status: Any
    evidence: Any = ()
    blockers: Any = ()


class Blocker(NamedTuple):
    id: Any
    exact_prereq: Any


def key(version: str = "2.0", sha: str = WAVE, tip: str = "1" * 40) -> str:
    return f"{SRC}@{sha}->mvp-{version}@{tip}"


def binding(version: str = "2.0", **kw):
    b = re_.bind(version, SRC, ALLOWED, **{"source_sha": WAVE, **kw})
    assert isinstance(b, re_.Binding), b
    return b


def stage_request(version: str = "2.0", **kw) -> dict:
    req = {
        "version": version,
        "branch": f"mvp-{version}",
        "candidate": TIP,
        "branch_tip": TIP,
        "holds": [],
        "upstream": {"released": True, "final_commit": UP},
        "contains": {"upstream": UP, "candidate": TIP, "ancestor": True},
        "ledger_sync": {"upstream": UP, "candidate": TIP},
        "required_items": ["tests"],
        "official_rows": [],
        "revalidation": {"tests": {"candidate": TIP, "status": "PASS"}},
    }
    req.update(kw)
    return req


def stage_expected(version: str = "2.0") -> dict:
    return {"version": version, "branch": f"mvp-{version}", "policy": {"required_items": ["tests"], "official_rows": []}}


def entry(prop, version: str = "2.0", request=None, expected=None, bind_kw=None):
    return re_.decide(
        binding(version, **(bind_kw or {})),
        prop,
        stage_request(version) if request is None else request,
        stage_expected(version) if expected is None else expected,
    )


class Bind(unittest.TestCase):
    def test_an_allow_listed_version_with_an_exact_sha_or_exact_keys_binds(self):
        b = re_.bind("2.0", SRC, ALLOWED, source_sha=WAVE)
        assert isinstance(b, re_.Binding)
        self.assertEqual((b.version, b.source_branch, b.source_sha, b.plan_keys, b.target), ("2.0", SRC, WAVE, (), "mvp-2.0"))
        k = key("2.1")
        keyed = re_.bind("2.1", SRC, ALLOWED, plan_keys=(k,))
        assert isinstance(keyed, re_.Binding)
        self.assertEqual((keyed.source_sha, keyed.plan_keys), (WAVE, (k,)))
        both = re_.bind("2.1", SRC, ALLOWED, source_sha=WAVE, plan_keys=(k,))
        self.assertIsInstance(both, re_.Binding)

    def test_a_version_outside_the_allow_list_or_not_exact_is_refused(self):
        for v in ("1.1", "9.9", "2.00", " 2.0", "2.0 ", "2.0\n", "mvp-2.0", "main", "", None, 2.0, ("2.0",)):
            self.assertIsInstance(re_.bind(v, SRC, ALLOWED, source_sha=WAVE), re_.Refusal, repr(v))

    def test_a_malformed_allow_list_is_refused(self):
        for allowed in ((), [], ("2.0", 5), ("main",), "2.0", None):
            self.assertIsInstance(re_.bind("2.0", SRC, allowed, source_sha=WAVE), re_.Refusal, repr(allowed))

    def test_the_wave_must_be_named_exactly(self):
        for kw in (
            {},
            {"source_sha": "A" * 40},
            {"source_sha": "a" * 39},
            {"source_sha": 5},
            {"plan_keys": ["k"]},
            {"plan_keys": (key(), key())},
            {"plan_keys": ("k1",)},
            {"plan_keys": (key("2.1"),)},  # another version's key
            {"plan_keys": (f"mvp-1.0@{WAVE}->mvp-2.0@{'1' * 40}",)},  # another source branch
            {"plan_keys": (key(),), "source_sha": OLD},  # key sha differs from the named sha
        ):
            self.assertIsInstance(re_.bind("2.0", SRC, ALLOWED, **kw), re_.Refusal, repr(kw))

    def test_the_source_branch_cannot_be_the_versions_own_branch(self):
        self.assertIsInstance(re_.bind("2.0", "mvp-2.0", ALLOWED, source_sha=WAVE), re_.Refusal)

    def test_the_source_branch_must_be_a_version_branch(self):
        for src in ("main", "", None, "mvp-1", "release/1.0"):
            self.assertIsInstance(re_.bind("2.0", src, ALLOWED, source_sha=WAVE), re_.Refusal, repr(src))


class Carry(unittest.TestCase):
    def test_noop_and_a_proven_stage_is_the_only_done(self):
        for prop in (Prop(re_.NOOP), Prop(re_.DONE, (key() + ":RECORDED",))):
            e = entry(prop)
            self.assertEqual((e.status, e.credit, e.blockers), (re_.DONE, True, ()), prop)
            self.assertIn("tests", e.evidence)

    def test_waiting_hold_and_blocked_are_carried_with_no_credit_even_when_the_stage_is_done(self):
        for status in (re_.WAITING, re_.HOLD, re_.BLOCKED):
            e = entry(Prop(status, (), (Blocker("b", "the exact prerequisite"),)))
            self.assertEqual((e.status, e.credit), (status, False), status)
            self.assertIn("the exact prerequisite", e.blockers)

    def test_string_blockers_are_carried_too(self):
        e = entry(Prop(re_.WAITING, (), ("a plain text blocker",)))
        self.assertEqual(e.blockers, ("a plain text blocker",))

    def test_the_worst_of_the_two_halves_wins_and_blocked_is_never_downgraded(self):
        bad_stage = stage_request(revalidation={"tests": {"candidate": TIP, "status": "FAIL"}})
        self.assertEqual(entry(Prop(re_.WAITING), request=bad_stage).status, re_.BLOCKED)
        self.assertEqual(entry(Prop(re_.HOLD), request=bad_stage).status, re_.BLOCKED)
        self.assertEqual(entry(Prop(re_.NOOP), request=bad_stage).status, re_.BLOCKED)
        held = stage_request(holds=["sync:hold"])
        self.assertEqual(entry(Prop(re_.WAITING), request=held).status, re_.HOLD)
        self.assertEqual(entry(Prop(re_.BLOCKED), request=held).status, re_.BLOCKED)

    def test_a_clean_propagation_does_not_credit_an_unfinished_stage(self):
        unreleased = stage_request(upstream={"released": False, "final_commit": None})
        for prop in (Prop(re_.NOOP), Prop(re_.DONE, (key() + ":RECORDED",))):
            e = entry(prop, request=unreleased)
            self.assertEqual((e.status, e.credit), (re_.WAITING, False))
        held = entry(Prop(re_.NOOP), request=stage_request(holds=["owner-hold"]))
        self.assertEqual((held.status, held.credit), (re_.HOLD, False))

    def test_credit_is_true_only_for_done(self):
        for status in (re_.WAITING, re_.HOLD, re_.BLOCKED, re_.NOOP):
            self.assertFalse(re_.Entry(status, (), ()).credit)
        self.assertTrue(re_.Entry(re_.DONE, (), ()).credit)


class WaveBinding(unittest.TestCase):
    def test_evidence_of_another_version_source_sha_or_source_branch_is_blocked_even_when_done(self):
        for item in (
            key("2.1") + ":RECORDED",
            key(sha=OLD) + ":RECORDED",
            f"mvp-1.0@{WAVE}->mvp-2.0@{'1' * 40}:RECORDED",
            "missing:mvp-2.1",
            f"missing:{key('2.1')}",
            f"missing:{key(sha=OLD)}",
        ):
            e = entry(Prop(re_.DONE, (item,)))
            self.assertEqual((e.status, e.credit), (re_.BLOCKED, False), item)

    def test_this_versions_own_keys_and_gaps_are_accepted(self):
        e = entry(Prop(re_.WAITING, (key() + ":GENERATED", "missing:mvp-2.0", f"missing:{key()}")))
        self.assertEqual(e.status, re_.WAITING)
        self.assertEqual(entry(Prop(re_.DONE, (key() + ":RECORDED",))).status, re_.DONE)

    def test_bound_plan_keys_exclude_every_other_key_of_the_same_version_and_sha(self):
        bound = {"plan_keys": (key(tip="1" * 40),)}
        ok = entry(Prop(re_.DONE, (key(tip="1" * 40) + ":RECORDED",)), bind_kw=bound)
        self.assertEqual(ok.status, re_.DONE)
        other_tip = entry(Prop(re_.DONE, (key(tip="2" * 40) + ":RECORDED",)), bind_kw=bound)
        self.assertEqual((other_tip.status, other_tip.credit), (re_.BLOCKED, False))

    def test_an_old_wave_recorded_cannot_credit_the_bound_wave(self):
        e = entry(Prop(re_.DONE, (key(sha=OLD) + ":RECORDED",)))
        self.assertEqual((e.status, e.credit), (re_.BLOCKED, False))

    def test_the_stage_expectation_must_be_for_the_bound_version(self):
        for expected in (stage_expected("2.1"), None, "x", {"version": "2.0", "branch": "mvp-2.1"}, {**stage_expected(), "version": "2.1"}):
            e = entry(Prop(re_.NOOP), expected=expected if expected is not None else "none")
            self.assertEqual((e.status, e.credit), (re_.BLOCKED, False), repr(expected))

    def test_a_fully_proven_stage_for_another_version_cannot_credit_the_bound_one(self):
        # request AND expectation both name 2.1 and are internally consistent: the release stage alone would say DONE for 2.1
        other = re_.decide(binding("2.0"), Prop(re_.NOOP), stage_request("2.1"), stage_expected("2.1"))
        self.assertEqual((other.status, other.credit), (re_.BLOCKED, False))
        self.assertEqual(re_.rs.verify_stage(stage_request("2.1"), stage_expected("2.1")).status, re_.DONE)
        self.assertEqual(re_.decide(binding("2.1"), Prop(re_.NOOP), stage_request("2.1"), stage_expected("2.1")).status, re_.DONE)

    def test_a_stage_request_for_another_version_cannot_credit_this_one(self):
        e = entry(Prop(re_.NOOP), request=stage_request("2.1"))
        self.assertEqual((e.status, e.credit), (re_.BLOCKED, False))


class CleanResults(unittest.TestCase):
    """A NOOP or DONE propagation result must be internally clean for the bound wave before the stage can add anything."""

    def test_noop_or_done_with_a_blocker_or_a_gap_is_blocked(self):
        for prop in (
            Prop(re_.NOOP, (), ("a leftover blocker",)),
            Prop(re_.DONE, (key() + ":RECORDED",), ("a leftover blocker",)),
            Prop(re_.DONE, (key() + ":RECORDED", "missing:mvp-2.0")),
            Prop(re_.DONE, (key() + ":RECORDED", f"missing:{key(tip='3' * 40)}")),
            Prop(re_.NOOP, ("missing:mvp-2.0",)),
        ):
            e = entry(prop)
            self.assertEqual((e.status, e.credit), (re_.BLOCKED, False), repr(prop))

    def test_noop_carries_no_evidence(self):
        e = entry(Prop(re_.NOOP, (key() + ":RECORDED",)))
        self.assertEqual((e.status, e.credit), (re_.BLOCKED, False))

    def test_done_needs_a_recorded_key_of_the_bound_wave(self):
        for evidence in ((), (key() + ":GENERATED",), (key(),), (key() + ":HANDED_OFF",)):
            e = entry(Prop(re_.DONE, evidence))
            self.assertEqual((e.status, e.credit), (re_.BLOCKED, False), repr(evidence))
        self.assertTrue(entry(Prop(re_.DONE, (key() + ":RECORDED",))).credit)

    def test_done_with_bound_plan_keys_needs_every_bound_key_recorded(self):
        k1, k2 = key(tip="1" * 40), key(tip="2" * 40)
        bound = {"plan_keys": (k1, k2)}
        some = entry(Prop(re_.DONE, (k1 + ":RECORDED", k2 + ":GENERATED")), bind_kw=bound)
        self.assertEqual((some.status, some.credit), (re_.BLOCKED, False))
        only_one = entry(Prop(re_.DONE, (k1 + ":RECORDED",)), bind_kw=bound)
        self.assertEqual((only_one.status, only_one.credit), (re_.BLOCKED, False))
        both = entry(Prop(re_.DONE, (k1 + ":RECORDED", k2 + ":RECORDED")), bind_kw=bound)
        self.assertEqual((both.status, both.credit), (re_.DONE, True))

    def test_done_cannot_mix_a_recorded_key_with_an_unfinished_or_blocked_one(self):
        k1, k2 = key(tip="1" * 40), key(tip="2" * 40)
        for evidence in (
            (k1 + ":RECORDED", k2 + ":BLOCKED"),
            (k1 + ":RECORDED", k2 + ":HELD"),
            (k1 + ":RECORDED", k2),
            (k1 + ":RECORDED", k2 + ":SUPERSEDED"),
        ):
            e = entry(Prop(re_.DONE, evidence))
            self.assertEqual((e.status, e.credit), (re_.BLOCKED, False), evidence)
        e = entry(Prop(re_.DONE, (k1 + ":RECORDED", k1 + ":BLOCKED")), bind_kw={"plan_keys": (k1,)})
        self.assertEqual((e.status, e.credit), (re_.BLOCKED, False))
        both = entry(Prop(re_.DONE, (k1 + ":RECORDED", k2 + ":RECORDED")))
        self.assertEqual((both.status, both.credit), (re_.DONE, True))

    def test_a_key_named_twice_is_blocked_even_with_the_same_state(self):
        for status in (re_.DONE, re_.WAITING):
            e = entry(Prop(status, (key() + ":RECORDED", key() + ":RECORDED")))
            self.assertEqual((e.status, e.credit), (re_.BLOCKED, False), status)

    def test_evidence_is_parsed_exactly_not_by_prefix(self):
        for item in (
            key() + ":RECORDED;x",
            key() + ":recorded",
            key() + ":NOT_A_STATE",
            key() + "x:RECORDED",
            "x" + key() + ":RECORDED",
            key() + ":RECORDED:RECORDED",
            key() + " ",
            "tests",
            "",
            "missing:",
            "missing:mvp-2.0:RECORDED",
        ):
            for status in (re_.DONE, re_.WAITING):
                e = entry(Prop(status, (item,)))
                self.assertEqual((e.status, e.credit), (re_.BLOCKED, False), (status, item))

    def test_the_known_states_are_the_propagation_states(self):
        self.assertEqual(set(p.STATES), set(re_.STATES_KNOWN))


class FailClosed(unittest.TestCase):
    def test_a_missing_or_forged_binding_is_blocked(self):
        for b in (None, "2.0", re_.Refusal("x"), {"version": "2.0"}):
            e = re_.decide(b, Prop(re_.NOOP), stage_request(), stage_expected())
            self.assertEqual((e.status, e.credit), (re_.BLOCKED, False), repr(b))

    def test_an_unrecognised_status_or_type_is_blocked(self):
        class Str(str):
            pass

        for status in ("PASS", "done", "", None, 5, Str("DONE"), ("DONE",)):
            e = entry(Prop(status))
            self.assertEqual((e.status, e.credit), (re_.BLOCKED, False), repr(status))

    def test_malformed_evidence_and_blockers_are_blocked(self):
        for prop in (
            Prop(re_.NOOP, ["k"]),
            Prop(re_.NOOP, (5,)),
            Prop(re_.NOOP, (), ["x"]),
            Prop(re_.NOOP, (), (5,)),
            Prop(re_.WAITING, (), (Blocker("b", 5),)),
            None,
            "DONE",
            object(),
        ):
            e = entry(prop)
            self.assertEqual((e.status, e.credit), (re_.BLOCKED, False), repr(prop))

    def test_garbage_stage_inputs_never_raise_and_never_credit(self):
        for request in (None, 5, "x", [], {}, {"version": "2.0"}, object()):
            e = re_.decide(binding(), Prop(re_.NOOP), request, stage_expected())
            self.assertFalse(e.credit, repr(request))
            self.assertIn(e.status, (re_.BLOCKED, re_.WAITING, re_.HOLD))

    def test_a_hostile_object_that_raises_is_blocked_not_propagated(self):
        class Boom:
            @property
            def status(self):
                raise RuntimeError("boom")

        e = entry(Boom())
        self.assertEqual((e.status, e.credit), (re_.BLOCKED, False))
        self.assertIn("RuntimeError", e.blockers[0])
        self.assertNotIn("boom", e.blockers[0])

    def test_an_unexpected_stage_status_is_blocked_not_credited(self):
        for status in ("NOOP", "PASS", None, 5):
            stub = re_.rs.Result(status, (), ())  # type: ignore[arg-type]
            with unittest.mock.patch.object(re_.rs, "verify_stage", return_value=stub):
                for prop in (Prop(re_.NOOP), Prop(re_.WAITING)):
                    e = entry(prop)
                    self.assertEqual((e.status, e.credit), (re_.BLOCKED, False), (status, prop))

    def test_a_flapping_stage_expectation_cannot_be_judged_for_another_version(self):
        class Flapping(Mapping):
            """Names the bound version for the first two reads, then another version."""

            def __init__(self):
                self.reads = 0
                self.real = stage_expected("2.1")

            def get(self, key, default=None):
                self.reads += 1
                if self.reads <= 2 and key in ("version", "branch"):
                    return {"version": "2.0", "branch": "mvp-2.0"}[key]
                return self.real.get(key, default)

            def __getitem__(self, key):
                return self.real[key]

            def __iter__(self):
                return iter(self.real)

            def __len__(self):
                return len(self.real)

        for expected in (Flapping(),):
            e = re_.decide(binding("2.0"), Prop(re_.NOOP), stage_request("2.1"), expected)
            self.assertEqual((e.status, e.credit), (re_.BLOCKED, False))

    def test_a_dict_subclass_or_flapping_stage_request_is_blocked(self):
        class D(dict):
            pass

        for request in (D(stage_request()), {**stage_request(), "holds": D()}, {**stage_request(), "upstream": object()}):
            e = entry(Prop(re_.NOOP), request=request)
            self.assertEqual((e.status, e.credit), (re_.BLOCKED, False), type(request).__name__)
        e = entry(Prop(re_.NOOP), expected=D(stage_expected()))
        self.assertEqual((e.status, e.credit), (re_.BLOCKED, False))

    def test_a_metaclass_forged_type_cannot_pass_as_plain_data(self):
        class Lying(type):
            def __eq__(cls, other):
                return True

            __hash__ = type.__hash__

        class ForgedStr(str, metaclass=Lying):
            pass

        class ForgedInt(int, metaclass=Lying):
            pass

        forged_leaf = ForgedStr("2.0")
        request = {**stage_request(), "holds": [forged_leaf]}
        e = entry(Prop(re_.NOOP), request=request)
        self.assertEqual((e.status, e.credit), (re_.BLOCKED, False))
        keyed = {**stage_request(), ForgedStr("extra"): "x"}
        e = entry(Prop(re_.NOOP), request=keyed)
        self.assertEqual((e.status, e.credit), (re_.BLOCKED, False))
        number = {**stage_request(), "required_items": ["tests"], "n": ForgedInt(3)}
        e = entry(Prop(re_.NOOP), request=number)
        self.assertEqual((e.status, e.credit), (re_.BLOCKED, False))
        with self.assertRaises(ValueError):
            re_._plain_copy(forged_leaf)

    def test_the_stage_inputs_are_not_modified_by_the_decision(self):
        request, expected = stage_request(), stage_expected()
        before = (repr(request), repr(expected))
        entry(Prop(re_.NOOP), request=request, expected=expected)
        self.assertEqual((repr(request), repr(expected)), before)

    def test_long_blockers_are_truncated(self):
        e = entry(Prop(re_.WAITING, (), ("x" * 5000,)))
        self.assertTrue(all(len(b) <= 200 for b in e.blockers))


class Boundaries(unittest.TestCase):
    def test_nothing_here_decides_release_or_performs_an_action(self):
        self.assertIs(re_.READY_FOR_RELEASE, False)
        public = {n for n in dir(re_) if not n.startswith("_")}
        for forbidden in ("merge", "push", "tag", "release", "publish", "deploy", "approve"):
            self.assertFalse([n for n in public if n.lower() == forbidden], forbidden)
        self.assertEqual(set(re_.Entry.__dataclass_fields__), {"status", "evidence", "blockers"})

    def test_the_module_imports_only_the_allowed_set(self):
        with open(re_.__file__, encoding="utf-8") as fh:
            tree = ast.parse(fh.read())
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported |= {a.name.split(".")[0] for a in node.names}
            elif isinstance(node, ast.ImportFrom) and node.module:
                imported.add(node.module.split(".")[0])
        self.assertEqual(imported, {"__future__", "os", "re", "sys", "dataclasses", "release_stage"})


if __name__ == "__main__":
    unittest.main()
