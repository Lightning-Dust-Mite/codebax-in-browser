"""Offline, table-driven tests for exact_head_gate.py (DESIGN-NOTE section 12 items 3, 4, 5): no I/O, no network."""

from __future__ import annotations

import copy
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import exact_head_gate as g  # noqa: E402

HEAD = "a" * 40
BASE = "b" * 40
OWNER = "owner"


def good() -> dict:
    return {
        "number": 903,
        "head": HEAD,
        "base_tip": BASE,
        "target": "mvp-2.0",
        "draft": False,
        "merged": False,
        "labels": [{"name": "sync:wave", "actor": OWNER}],
        "required_checks": ["checks", "real-chrome"],
        "checks": {"checks": "SUCCESS", "real-chrome": "SUCCESS", "smoke": "FAILURE"},
        "review": {"head": HEAD, "base_tip": BASE, "verdict": "PASS", "blocking": 0, "reviewer": "claude-independent-agent"},
        "gate": {"head": HEAD, "base_tip": BASE, "verdict": "PASS", "denies": []},
    }


def decide(state, handed_off=()):
    return g.decide(state, {OWNER}, handed_off)


def with_(**kw):
    s = good()
    s.update(kw)
    return s


class Eligible(unittest.TestCase):
    def test_every_condition_true_emits_one_exact_handoff_record(self):
        d = decide(good())
        self.assertEqual(d.status, g.ELIGIBLE)
        self.assertEqual(
            d.handoff,
            {
                "key": f"pr903@{HEAD}->{BASE}",
                "pr": 903,
                "head": HEAD,
                "base_tip": BASE,
                "target": "mvp-2.0",
                "reviewer": "claude-independent-agent",
            },
        )

    def test_the_decision_does_not_mutate_its_input(self):
        s = good()
        before = copy.deepcopy(s)
        decide(s)
        self.assertEqual(s, before)

    def test_a_handoff_is_emitted_once_per_pr_head_and_tip(self):
        key = g.handoff_key(903, HEAD, BASE)
        self.assertEqual(decide(good(), [key]).status, g.NOOP)
        self.assertEqual(decide(good(), [g.handoff_key(903, HEAD, "c" * 40)]).status, g.ELIGIBLE)


class Triggers(unittest.TestCase):
    def test_no_label_is_not_triggered(self):
        self.assertEqual(decide(with_(labels=[])).status, g.NOT_TRIGGERED)

    def test_a_trigger_from_an_actor_outside_the_allowlist_is_ignored_and_says_so(self):
        d = decide(with_(labels=[{"name": "sync:wave", "actor": "stranger"}]))
        self.assertEqual(d.status, g.NOT_TRIGGERED)
        self.assertIn("not allow-listed", " ".join(d.reasons))

    def test_either_trigger_label_from_the_owner_counts(self):
        for name in g.TRIGGER_LABELS:
            self.assertEqual(decide(with_(labels=[{"name": name, "actor": OWNER}])).status, g.ELIGIBLE, name)

    def test_unrelated_labels_never_trigger(self):
        self.assertEqual(decide(with_(labels=[{"name": "bug", "actor": OWNER}])).status, g.NOT_TRIGGERED)


class Holds(unittest.TestCase):
    def test_each_hold_label_stops_the_pr_whoever_set_it(self):
        for hold in g.HOLD_LABELS:
            for actor in (OWNER, "stranger"):
                s = with_(labels=[{"name": "sync:wave", "actor": OWNER}, {"name": hold, "actor": actor}])
                d = decide(s)
                self.assertEqual(d.status, g.HELD, f"{hold} by {actor}")
                self.assertIn(hold, " ".join(d.reasons))

    def test_skip_optional_never_skips_a_required_check(self):
        s = with_(labels=[{"name": "sync:wave", "actor": OWNER}, {"name": g.OPTIONAL_SKIP_LABEL, "actor": OWNER}])
        s["checks"] = {"checks": "SUCCESS"}  # real-chrome missing
        self.assertEqual(decide(s).status, g.BLOCKED)


class Staleness(unittest.TestCase):
    def test_a_review_for_another_head_is_stale_head(self):
        s = good()
        s["review"]["head"] = "c" * 40
        self.assertEqual(decide(s).status, g.STALE_HEAD)

    def test_a_review_recorded_against_another_base_tip_is_stale_base(self):
        s = good()
        s["review"]["base_tip"] = "c" * 40
        self.assertEqual(decide(s).status, g.STALE_BASE)

    def test_a_new_head_or_a_moved_base_after_review_voids_the_handoff(self):
        self.assertEqual(decide(with_(head="d" * 40)).status, g.STALE_HEAD)
        self.assertEqual(decide(with_(base_tip="d" * 40)).status, g.STALE_BASE)

    def test_a_gate_record_for_another_head_or_base_is_stale(self):
        s = good()
        s["gate"]["head"] = "c" * 40
        self.assertEqual(decide(s).status, g.STALE_HEAD)
        s2 = good()
        s2["gate"]["base_tip"] = "c" * 40
        self.assertEqual(decide(s2).status, g.STALE_BASE)


class FailClosed(unittest.TestCase):
    def test_review_must_pass_with_zero_blocking(self):
        for patch in ({"verdict": "FAIL"}, {"blocking": 1}, {"blocking": True}, {"blocking": None}, {"verdict": "pass"}):
            s = good()
            s["review"].update(patch)
            self.assertEqual(decide(s).status, g.BLOCKED, str(patch))
        self.assertEqual(decide(with_(review=None)).status, g.BLOCKED)

    def test_required_checks_must_all_be_success_on_the_current_head(self):
        for checks in (
            {"checks": "SUCCESS"},
            {"checks": "SUCCESS", "real-chrome": "PENDING"},
            {"checks": "SUCCESS", "real-chrome": "FAILURE"},
            {},
        ):
            self.assertEqual(decide(with_(checks=checks)).status, g.BLOCKED, str(checks))
        self.assertEqual(decide(with_(required_checks=[])).status, g.BLOCKED, "an empty required set is refused, not vacuously satisfied")

    def test_gate_must_be_pass_with_no_denies(self):
        for patch in ({"verdict": "REFUSE"}, {"denies": ["X"]}, {"denies": None}):
            s = good()
            s["gate"].update(patch)
            self.assertEqual(decide(s).status, g.BLOCKED, str(patch))
        self.assertEqual(decide(with_(gate=None)).status, g.BLOCKED)

    def test_excluded_or_unknown_targets_and_drafts_are_never_eligible(self):
        for target in ("main", "master", "release/1.0", "refs/tags/v1", "mvp-2", "mvp-2.0\n", None):
            self.assertEqual(decide(with_(target=target)).status, g.BLOCKED, str(target))
        for draft in (True, None, "no"):
            self.assertEqual(decide(with_(draft=draft)).status, g.BLOCKED, str(draft))

    def test_a_merged_pr_is_a_noop(self):
        self.assertEqual(decide(with_(merged=True)).status, g.NOOP)

    def test_bad_shas_and_numbers_are_blocked(self):
        for patch in ({"head": "abc"}, {"head": "A" * 40}, {"base_tip": ""}, {"number": 0}, {"number": True}, {"number": "903"}):
            self.assertEqual(decide(with_(**patch)).status, g.BLOCKED, str(patch))

    def test_malformed_states_never_raise(self):
        for state in (
            None,
            [],
            "x",
            {},
            with_(labels="x"),
            with_(labels=[1]),
            with_(labels=[{"name": 1, "actor": "a"}]),
            with_(checks=[]),
            with_(required_checks="checks"),
        ):
            d = decide(state)
            self.assertIn(d.status, g.STATUSES)
            self.assertNotEqual(d.status, g.ELIGIBLE)
        d = g.decide(good(), None)  # type: ignore[arg-type]
        self.assertEqual(d.status, g.BLOCKED)

    def test_a_check_named_like_a_required_one_but_different_does_not_satisfy_it(self):
        s = good()
        s["checks"] = {"checks": "SUCCESS", "real-chrome ": "SUCCESS", "Real-Chrome": "SUCCESS"}
        self.assertEqual(decide(s).status, g.BLOCKED)

    def test_a_missing_real_chrome_check_blocks_even_when_everything_else_passes(self):
        # the #906 situation: checks SUCCESS, no real-chrome on the exact head, while the standing CIB rule requires both
        s = good()
        s["checks"] = {"checks": "SUCCESS"}
        d = decide(s)
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("real-chrome is missing", " ".join(d.reasons))


if __name__ == "__main__":
    unittest.main()
