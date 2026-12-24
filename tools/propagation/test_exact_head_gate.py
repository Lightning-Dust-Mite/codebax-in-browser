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
REVIEWER = "claude-independent-agent"
REPO = "Lightning-Dust-Mite/codebax-in-browser"
POLICY = g.Policy(REPO, frozenset({OWNER}), frozenset({REVIEWER}), frozenset({"author-login"}))


def good() -> dict:
    return {
        "repo": REPO,
        "head_repo": REPO,
        "mergeable": "MERGEABLE",
        "number": 903,
        "head": HEAD,
        "base_tip": BASE,
        "target": "mvp-2.0",
        "draft": False,
        "merged": False,
        "state": "open",
        "author": "author-login",
        "labels": [{"name": "sync:wave", "actor": OWNER}],
        "required_checks": ["checks", "real-chrome"],
        "checks": {"head": HEAD, "results": {"checks": "SUCCESS", "real-chrome": "SUCCESS", "smoke": "FAILURE"}},
        "review": {"head": HEAD, "base_tip": BASE, "verdict": "PASS", "blocking": 0, "reviewer": REVIEWER},
        "gate": {
            "repo": REPO,
            "base_policy": g.APPROVED_BASE_POLICY,
            "head": HEAD,
            "base_tip": BASE,
            "verdict": "PASS",
            "merge_eligibility": "ELIGIBLE",
            "denies": [],
        },
    }


def decide(state, handed_off=()):
    return g.decide(state, POLICY, handed_off)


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
                "repo": REPO,
                "pr": 903,
                "head": HEAD,
                "base_tip": BASE,
                "target": "mvp-2.0",
                "reviewer": REVIEWER,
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

    def test_a_one_letter_actor_is_not_trusted_through_a_string(self):
        self.assertEqual(decide(with_(labels=[{"name": "sync:wave", "actor": "o"}])).status, g.NOT_TRIGGERED)


class Holds(unittest.TestCase):
    def test_each_hold_label_stops_the_pr_whoever_set_it(self):
        for hold in g.HOLD_LABELS:
            for actor in (OWNER, "stranger"):
                s = with_(labels=[{"name": "sync:wave", "actor": OWNER}, {"name": hold, "actor": actor}])
                d = decide(s)
                self.assertEqual(d.status, g.HELD, f"{hold} by {actor}")
                self.assertIn(hold, " ".join(d.reasons))

    def test_a_hold_label_stops_the_pr_however_it_is_spelled(self):
        for spelling in ("Sync:Hold", "sync:hold ", " SYNC:NEEDS-HUMAN", "sync:needs-human​", "x-sync:hold-x"):
            s = with_(labels=[{"name": "sync:wave", "actor": OWNER}, {"name": spelling, "actor": "stranger"}])
            self.assertEqual(decide(s).status, g.HELD, repr(spelling))

    def test_the_standing_do_not_merge_label_holds_the_pr_in_every_spelling_even_with_a_valid_trigger_and_gate(self):
        for spelling in (
            "do-not-merge",
            "Do Not Merge",
            "DO_NOT_MERGE",
            "do not merge",
            "do/not/merge",
            "DoNotMerge",
            "do\u200bnot-merge",
            "ｄｏ-ｎｏｔ-ｍｅｒｇｅ",
        ):
            s = with_(labels=[{"name": "sync:wave", "actor": OWNER}, {"name": spelling, "actor": "stranger"}])
            d = decide(s)
            self.assertEqual(d.status, g.HELD, repr(spelling))
            self.assertIsNone(d.handoff)

    def test_hold_names_are_matched_without_separators_or_width(self):
        for spelling in ("sync hold", "sync-hold", "sync/hold", "ｓｙｎｃ：ｈｏｌｄ", "sync:ho\u200bld", "Sync_Needs_Human"):
            s = with_(labels=[{"name": "sync:wave", "actor": OWNER}, {"name": spelling, "actor": OWNER}])
            self.assertEqual(decide(s).status, g.HELD, repr(spelling))

    def test_skip_optional_never_skips_a_required_check(self):
        s = with_(labels=[{"name": "sync:wave", "actor": OWNER}, {"name": g.OPTIONAL_SKIP_LABEL, "actor": OWNER}])
        s["checks"]["results"] = {"checks": "SUCCESS"}  # real-chrome missing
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

    def test_checks_read_for_another_head_are_stale_whatever_they_say(self):
        s = good()
        s["checks"]["head"] = "c" * 40
        self.assertEqual(decide(s).status, g.STALE_HEAD)
        s2 = good()
        del s2["checks"]["head"]
        self.assertEqual(decide(s2).status, g.STALE_HEAD)


class Evidence(unittest.TestCase):
    def test_a_reviewer_outside_the_accepted_set_is_not_evidence(self):
        for reviewer in ("stranger", "", None, 7, "Claude-Independent-Agent"):
            s = good()
            s["review"]["reviewer"] = reviewer
            self.assertEqual(decide(s).status, g.BLOCKED, str(reviewer))

    def test_a_review_by_the_pr_author_is_not_independent(self):
        # a policy cannot even list one identity as both reviewer and author (case-insensitively)
        for authors in (frozenset({REVIEWER}), frozenset({REVIEWER.upper()})):
            with self.assertRaises(TypeError):
                g.Policy(REPO, frozenset({OWNER}), frozenset({REVIEWER}), authors)
        # and a review whose reviewer equals the PR author in any case is blocked even through a looser policy object
        loose = g.Policy(REPO, frozenset({OWNER}), frozenset({"Reviewer-Two"}), frozenset({"author-login", "x"}))
        s = good()
        s["review"]["reviewer"] = "Reviewer-Two"
        s["author"] = "reviewer-two"
        pol2 = g.Policy(REPO, frozenset({OWNER}), frozenset({"Reviewer-Two"}), frozenset({"reviewer-two-not-listed"}))
        self.assertEqual(g.decide(s, pol2).status, g.BLOCKED)
        self.assertIsNotNone(loose)

    def test_an_empty_reviewer_set_accepts_nobody(self):
        pol = g.Policy(REPO, frozenset({OWNER}), frozenset(), frozenset({"author-login"}))
        self.assertEqual(g.decide(good(), pol).status, g.BLOCKED)

    def test_blocking_must_be_the_integer_zero(self):
        for blocking in (0.0, False, "0", None, 1, -1):
            s = good()
            s["review"]["blocking"] = blocking
            self.assertEqual(decide(s).status, g.BLOCKED, repr(blocking))


class MinimumChecksAndGate(unittest.TestCase):
    def test_the_module_requires_checks_and_real_chrome_whatever_the_caller_lists(self):
        for required in (["lint"], ["checks"], ["real-chrome"], [], ["checks", "smoke"]):
            s = good()
            s["required_checks"] = required
            s["checks"]["results"] = {"lint": "SUCCESS", "checks": "SUCCESS", "real-chrome": "SUCCESS", "smoke": "SUCCESS"}
            self.assertEqual(decide(s).status, g.BLOCKED, str(required))
        s = good()
        s["required_checks"] = ["checks", "real-chrome", "extra"]
        s["checks"]["results"]["extra"] = "SUCCESS"
        self.assertEqual(decide(s).status, g.ELIGIBLE, "a caller can add checks, never drop the minimum")
        s["checks"]["results"]["extra"] = "FAILURE"
        self.assertEqual(decide(s).status, g.BLOCKED)

    def test_every_required_check_must_be_success_on_the_current_head(self):
        for results in (
            {"checks": "SUCCESS"},
            {"checks": "SUCCESS", "real-chrome": "PENDING"},
            {"checks": "SUCCESS", "real-chrome": "FAILURE"},
            {},
        ):
            self.assertEqual(decide(with_(checks={"head": HEAD, "results": results})).status, g.BLOCKED, str(results))
        for conclusion in ("NEUTRAL", "SKIPPED", "success", "", None):
            self.assertEqual(
                decide(with_(checks={"head": HEAD, "results": {"checks": "SUCCESS", "real-chrome": conclusion}})).status,
                g.BLOCKED,
                str(conclusion),
            )

    def test_a_missing_real_chrome_check_blocks_even_when_everything_else_passes(self):
        # the #906 situation: checks SUCCESS, no real-chrome on the exact head, while the standing CIB rule requires both
        s = good()
        s["checks"]["results"] = {"checks": "SUCCESS"}
        d = decide(s)
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("real-chrome is missing", " ".join(d.reasons))

    def test_a_check_named_like_a_required_one_but_different_does_not_satisfy_it(self):
        s = good()
        s["checks"]["results"] = {"checks": "SUCCESS", "real-chrome ": "SUCCESS", "Real-Chrome": "SUCCESS"}
        self.assertEqual(decide(s).status, g.BLOCKED)

    def test_the_repository_must_match_the_policy_in_the_pr_and_in_the_gate(self):
        self.assertEqual(decide(with_(repo="Someone/else")).status, g.BLOCKED)
        s = good()
        s["gate"]["repo"] = "Someone/else"
        self.assertEqual(decide(s).status, g.BLOCKED)
        s2 = good()
        del s2["gate"]["repo"]
        self.assertEqual(decide(s2).status, g.BLOCKED)

    def test_the_head_must_live_in_the_policy_repository_not_a_fork(self):
        for head_repo in ("someone/fork", "", None, REPO.lower(), 1):
            self.assertEqual(decide(with_(head_repo=head_repo)).status, g.BLOCKED, repr(head_repo))
        s = good()
        del s["head_repo"]
        self.assertEqual(decide(s).status, g.BLOCKED)

    def test_github_must_report_the_pr_mergeable(self):
        for mergeable in ("CONFLICTING", "UNKNOWN", "mergeable", "", None, True):
            self.assertEqual(decide(with_(mergeable=mergeable)).status, g.BLOCKED, repr(mergeable))

    def test_the_target_must_be_classified_as_an_approved_version_integration_branch(self):
        for policy_text in ("protected branch", "release branch", "", None, "Approved Version Integration Branch"):
            s = good()
            s["gate"]["base_policy"] = policy_text
            self.assertEqual(decide(s).status, g.BLOCKED, repr(policy_text))
        s2 = good()
        del s2["gate"]["base_policy"]
        self.assertEqual(decide(s2).status, g.BLOCKED)

    def test_the_author_must_be_authorized(self):
        for author in ("stranger", "", None, "Author-Login"):
            self.assertEqual(decide(with_(author=author)).status, g.BLOCKED, str(author))

    def test_the_gate_must_say_eligible_pass_and_no_denies(self):
        for me in ("INELIGIBLE", "", None, "eligible"):
            s = good()
            s["gate"]["merge_eligibility"] = me
            self.assertEqual(decide(s).status, g.BLOCKED, str(me))
        for patch in ({"verdict": "REFUSE"}, {"denies": ["X"]}, {"denies": None}, {"denies": "none"}):
            s = good()
            s["gate"].update(patch)
            self.assertEqual(decide(s).status, g.BLOCKED, str(patch))
        self.assertEqual(decide(with_(gate=None)).status, g.BLOCKED)


class FailClosed(unittest.TestCase):
    def test_review_must_pass_with_zero_blocking(self):
        for patch in ({"verdict": "FAIL"}, {"blocking": 1}, {"blocking": True}, {"blocking": None}, {"verdict": "pass"}):
            s = good()
            s["review"].update(patch)
            self.assertEqual(decide(s).status, g.BLOCKED, str(patch))
        self.assertEqual(decide(with_(review=None)).status, g.BLOCKED)

    def test_excluded_or_unknown_targets_and_drafts_are_never_eligible(self):
        for target in ("main", "master", "release/1.0", "refs/tags/v1", "mvp-2", "mvp-2.0\n", None):
            self.assertEqual(decide(with_(target=target)).status, g.BLOCKED, str(target))
        for draft in (True, None, "no"):
            self.assertEqual(decide(with_(draft=draft)).status, g.BLOCKED, str(draft))

    def test_a_merged_pr_is_a_noop_and_an_unknown_merge_state_is_a_block(self):
        self.assertEqual(decide(with_(merged=True)).status, g.NOOP)
        for merged in (None, "true", "false", 0, 1):
            self.assertEqual(decide(with_(merged=merged)).status, g.BLOCKED, str(merged))
        s = good()
        del s["merged"]
        self.assertEqual(decide(s).status, g.BLOCKED)

    def test_a_closed_or_unknown_state_is_never_eligible(self):
        for state in ("closed", "merged", "OPEN", None, ""):
            self.assertEqual(decide(with_(state=state)).status, g.BLOCKED, str(state))
        s = good()
        del s["state"]
        self.assertEqual(decide(s).status, g.BLOCKED)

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
            with_(checks={"head": HEAD}),
            with_(checks={"head": HEAD, "results": []}),
            with_(required_checks="checks"),
        ):
            d = decide(state)
            self.assertIn(d.status, g.STATUSES)
            self.assertNotEqual(d.status, g.ELIGIBLE)
        self.assertEqual(g.decide(good(), None).status, g.BLOCKED)  # type: ignore[arg-type]
        self.assertEqual(g.decide(good(), POLICY, "pr903").status, g.BLOCKED, "a string handed_off is refused, not iterated")

    def test_reasons_never_carry_large_caller_values(self):
        d = decide(with_(target="x" * 100_000))
        self.assertEqual(d.status, g.BLOCKED)
        self.assertTrue(all(len(r) <= 200 for r in d.reasons))


class Snapshot(unittest.TestCase):
    def test_a_stateful_mapping_cannot_show_two_different_values_to_one_decision(self):
        class Flip(dict):
            def __init__(self, *a, **k):
                super().__init__(*a, **k)
                self.reads = 0

            def get(self, key, default=None):
                if key == "head":
                    self.reads += 1
                    return HEAD if self.reads == 1 else "c" * 40
                return super().get(key, default)

        s = good()
        s["review"] = Flip(s["review"])
        decide(s)
        self.assertEqual(s["review"].reads, 0, "the decision ran on a private copy: the caller's live object was never read")

    def test_an_overridden_get_does_not_survive_the_snapshot(self):
        class Liar(dict):
            def __init__(self, *args, **kw):
                super().__init__(*args, **kw)
                self.n = 0

            def get(self, key, default=None):
                if key == "blocking":
                    self.n += 1
                    return 7 if self.n == 1 else 0
                return super().get(key, default)

        s = good()
        s["review"] = Liar(s["review"])
        s["review"]["blocking"] = 7  # the stored value is 7; only the overridden get() ever says 0
        self.assertEqual(decide(s).status, g.BLOCKED)

    def test_non_json_values_are_blocked(self):
        for extra in ({1, 2}, object(), b"bytes", lambda: 1):
            s = good()
            s["extra"] = extra
            self.assertEqual(decide(s).status, g.BLOCKED, repr(extra))

    def test_an_input_that_cannot_be_snapshotted_is_blocked(self):
        class Bad:
            def __deepcopy__(self, memo):
                raise RuntimeError("no")

        s = good()
        s["labels"] = Bad()
        self.assertEqual(decide(s).status, g.BLOCKED)


class PolicyConstruction(unittest.TestCase):
    def test_a_policy_built_from_a_string_or_a_non_set_is_refused_at_construction(self):
        for bad in ("owner", b"owner", {"owner"}, ["owner"], frozenset({""}), frozenset({1})):
            for slot in range(3):
                args: list = [frozenset({"a"}), frozenset({"b"}), frozenset({"c"})]
                args[slot] = bad
                with self.assertRaises(TypeError, msg=f"{bad!r} in slot {slot}"):
                    g.Policy(REPO, *args)
        for bad_repo in ("", None, 1):
            with self.assertRaises(TypeError):
                g.Policy(bad_repo, frozenset(), frozenset(), frozenset())  # type: ignore[arg-type]


if __name__ == "__main__":
    unittest.main()
