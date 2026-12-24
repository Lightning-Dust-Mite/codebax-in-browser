"""Offline end-to-end tests for snapshot.py: recorded JSON, a synthetic reader, the exact-head decision. No network, no transport."""

from __future__ import annotations

import copy
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import exact_head_gate as g  # noqa: E402
import snapshot as sn  # noqa: E402

REPO = "Lightning-Dust-Mite/codebax-in-browser"
HEAD = "a" * 40
BASE = "b" * 40
OWNER = "owner-login"
AUTHOR = "author-login"
REVIEWER = "claude-independent-agent"
COMMENTER = "repo-identity"
POLICY = g.Policy(REPO, frozenset({OWNER}), frozenset({REVIEWER}), frozenset({AUTHOR}))
TRUSTED = frozenset({COMMENTER})


def pull(**kw) -> dict:
    p = {
        "number": 907,
        "state": "open",
        "draft": False,
        "merged": False,
        "mergeable": True,
        "user": {"login": AUTHOR},
        "labels": [{"name": "sync:wave"}],
        "head": {"sha": HEAD, "repo": {"full_name": REPO}},
        "base": {"ref": "mvp-1.1", "repo": {"full_name": REPO}},
    }
    p.update(kw)
    return p


def runs(**conclusions) -> dict:
    conc = {"checks": "success", "real-chrome": "success"}
    conc.update(conclusions)
    return {
        "check_runs": [
            {"name": n, "status": "completed", "conclusion": c, "head_sha": HEAD, "app": {"slug": "github-actions"}}
            for n, c in conc.items()
        ]
    }


def review_comment(head=HEAD, verdict="PASS", blocking=0, login=COMMENTER, reviewer=REVIEWER) -> dict:
    return {
        "user": {"login": login},
        "body": (
            f"OWNER-MERGE-REVIEW head={head} verdict={verdict} blocking={blocking} reviewer={reviewer}\n"
            f"OWNER-MERGE-PROVENANCE head={head}\nprose"
        ),
    }


def gate_record(**kw) -> dict:
    r = {
        "verdict": "PASS",
        "repo": REPO,
        "head": HEAD,
        "base": "mvp-1.1",
        "base_policy": g.APPROVED_BASE_POLICY,
        "decision": {"dimensions": {"GITHUB_MERGE_ELIGIBILITY": "ELIGIBLE", "ENGINEERING_GATE": "PASS"}, "denies": []},
    }
    r.update(kw)
    return r


def reader(**kw) -> sn.FakeReader:
    base = {
        "pulls": [pull()],
        "tips": {"mvp-1.1": BASE},
        "behind": 0,
        "runs": runs(),
        "issue_comments": [review_comment()],
        "events": [{"event": "labeled", "label": {"name": "sync:wave"}, "actor": {"login": OWNER}}],
        "gate_record": gate_record(),
    }
    base.update(kw)
    return sn.FakeReader(**base)


def evaluate(r: sn.FakeReader, handed_off=()):
    return sn.evaluate(r, REPO, 907, POLICY, TRUSTED, handed_off)


class EndToEnd(unittest.TestCase):
    def test_consistent_snapshots_give_one_exact_handoff_record(self):
        d = evaluate(reader())
        self.assertEqual(d.status, g.ELIGIBLE, d.reasons)
        self.assertEqual(d.handoff["head"], HEAD)
        self.assertEqual(d.handoff["base_tip"], BASE)
        self.assertEqual(d.handoff["target"], "mvp-1.1")

    def test_the_pr_is_read_before_and_after_the_other_reads(self):
        r = reader()
        evaluate(r)
        self.assertEqual(r.calls[0], "pull")
        self.assertEqual(r.calls[-1], "pull")
        self.assertEqual(r.calls.count("pull"), 2)

    def test_a_handoff_already_emitted_is_a_noop(self):
        key = g.handoff_key(907, HEAD, BASE)
        self.assertEqual(evaluate(reader(), [key]).status, g.NOOP)

    def test_nothing_is_ever_written(self):
        self.assertEqual({c for c in (reader().calls)}, set())
        r = reader()
        evaluate(r)
        self.assertTrue(set(r.calls) <= {"pull", "branch_tip", "behind_by", "check_runs", "comments", "label_events", "gate"})


class Consistency(unittest.TestCase):
    def test_a_head_that_moves_between_the_two_reads_is_refused(self):
        moved = pull(head={"sha": "c" * 40, "repo": {"full_name": REPO}})
        d = evaluate(reader(pulls=[pull(), moved]))
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("changed while", " ".join(d.reasons))

    def test_a_label_added_during_the_read_is_refused(self):
        d = evaluate(reader(pulls=[pull(), pull(labels=[{"name": "sync:wave"}, {"name": "do-not-merge"}])]))
        self.assertEqual(d.status, g.BLOCKED)

    def test_a_head_behind_the_base_tip_makes_the_review_stale_base(self):
        self.assertEqual(evaluate(reader(behind=3)).status, g.STALE_BASE)

    def test_a_gate_record_for_another_head_or_branch_is_refused(self):
        for patch in ({"head": "c" * 40}, {"base": "main"}, {"repo": "Someone/else"}):
            d = evaluate(reader(gate_record=gate_record(**patch)))
            self.assertEqual(d.status, g.BLOCKED, str(patch))

    def test_a_check_run_for_another_head_is_refused(self):
        bad = runs()
        bad["check_runs"][0]["head_sha"] = "c" * 40
        self.assertEqual(evaluate(reader(runs=bad)).status, g.BLOCKED)


class Evidence(unittest.TestCase):
    def test_a_check_from_another_app_is_not_evidence(self):
        r = runs()
        for cr in r["check_runs"]:
            if cr["name"] == "real-chrome":
                cr["app"] = {"slug": "some-other-app"}
        d = evaluate(reader(runs=r))
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("real-chrome is missing", " ".join(d.reasons))

    def test_a_missing_real_chrome_run_blocks_as_in_the_906_case(self):
        r = {"check_runs": [c for c in runs()["check_runs"] if c["name"] == "checks"]}
        self.assertEqual(evaluate(reader(runs=r)).status, g.BLOCKED)

    def test_a_pending_or_failed_check_blocks(self):
        for conc in ({"real-chrome": "failure"}, {"checks": "cancelled"}, {"real-chrome": "neutral"}):
            self.assertEqual(evaluate(reader(runs=runs(**conc))).status, g.BLOCKED, str(conc))
        pending = runs()
        pending["check_runs"][1].update({"status": "in_progress", "conclusion": None})
        self.assertEqual(evaluate(reader(runs=pending)).status, g.BLOCKED)

    def test_one_name_with_two_different_outcomes_is_never_success(self):
        r = runs()
        r["check_runs"].append(
            {"name": "checks", "status": "completed", "conclusion": "failure", "head_sha": HEAD, "app": {"slug": "github-actions"}}
        )
        self.assertEqual(evaluate(reader(runs=r)).status, g.BLOCKED, "failure listed last")
        r2 = runs()
        r2["check_runs"].insert(
            0, {"name": "checks", "status": "completed", "conclusion": "failure", "head_sha": HEAD, "app": {"slug": "github-actions"}}
        )
        self.assertEqual(evaluate(reader(runs=r2)).status, g.BLOCKED, "failure listed first, success last")

    def test_a_review_from_an_untrusted_commenter_is_ignored(self):
        d = evaluate(reader(issue_comments=[review_comment(login="stranger")]))
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("no recorded review", " ".join(d.reasons))

    def test_a_review_for_another_head_is_stale_head(self):
        self.assertEqual(evaluate(reader(issue_comments=[review_comment(head="c" * 40)])).status, g.BLOCKED)

    def test_the_latest_review_line_for_the_head_decides(self):
        later_fail = [review_comment(), review_comment(verdict="FAIL", blocking=2)]
        self.assertEqual(evaluate(reader(issue_comments=later_fail)).status, g.BLOCKED)
        later_pass = [review_comment(verdict="FAIL", blocking=2), review_comment()]
        self.assertEqual(evaluate(reader(issue_comments=later_pass)).status, g.ELIGIBLE)

    def test_a_review_with_findings_or_an_unknown_reviewer_blocks(self):
        self.assertEqual(evaluate(reader(issue_comments=[review_comment(blocking=1)])).status, g.BLOCKED)
        self.assertEqual(evaluate(reader(issue_comments=[review_comment(reviewer="stranger")])).status, g.BLOCKED)

    def test_the_gate_dimensions_and_denies_are_taken_as_printed(self):
        deny = gate_record()
        deny["decision"]["denies"] = ["X"]
        self.assertEqual(evaluate(reader(gate_record=deny)).status, g.BLOCKED)
        inelig = gate_record()
        inelig["decision"]["dimensions"]["GITHUB_MERGE_ELIGIBILITY"] = "INELIGIBLE"
        self.assertEqual(evaluate(reader(gate_record=inelig)).status, g.BLOCKED)
        self.assertEqual(evaluate(reader(gate_record=gate_record(verdict="REFUSE"))).status, g.BLOCKED)
        self.assertEqual(evaluate(reader(gate_record=gate_record(base_policy="protected"))).status, g.BLOCKED)
        self.assertEqual(evaluate(reader(gate_record={})).status, g.BLOCKED)


class LabelsAndHolds(unittest.TestCase):
    def test_a_trigger_set_by_an_unknown_or_untrusted_actor_does_not_count(self):
        for events in ([], [{"event": "labeled", "label": {"name": "sync:wave"}, "actor": {"login": "stranger"}}]):
            self.assertEqual(evaluate(reader(events=events)).status, g.NOT_TRIGGERED, str(events))

    def test_a_label_removed_after_being_added_is_not_trusted(self):
        events = [
            {"event": "labeled", "label": {"name": "sync:wave"}, "actor": {"login": OWNER}},
            {"event": "unlabeled", "label": {"name": "sync:wave"}, "actor": {"login": OWNER}},
        ]
        self.assertEqual(evaluate(reader(events=events)).status, g.NOT_TRIGGERED)

    def test_the_latest_labeled_event_gives_the_actor(self):
        events = [
            {"event": "labeled", "label": {"name": "sync:wave"}, "actor": {"login": "stranger"}},
            {"event": "labeled", "label": {"name": "sync:wave"}, "actor": {"login": OWNER}},
        ]
        self.assertEqual(evaluate(reader(events=events)).status, g.ELIGIBLE)

    def test_every_hold_label_stops_the_pr_even_with_everything_else_valid(self):
        for hold in ("sync:hold", "sync:needs-human", "do-not-merge", "Do Not Merge"):
            r = reader(pulls=[pull(labels=[{"name": "sync:wave"}, {"name": hold}])])
            self.assertEqual(evaluate(r).status, g.HELD, hold)


class PrFacts(unittest.TestCase):
    def test_fork_unmergeable_draft_closed_and_merged_prs_are_not_eligible(self):
        cases = {
            "fork": pull(head={"sha": HEAD, "repo": {"full_name": "someone/fork"}}),
            "deleted fork": pull(head={"sha": HEAD, "repo": None}),
            "conflicting": pull(mergeable=False),
            "unknown mergeable": pull(mergeable=None),
            "draft": pull(draft=True),
            "closed": pull(state="closed"),
        }
        for name, p in cases.items():
            d = evaluate(reader(pulls=[p]))
            self.assertNotEqual(d.status, g.ELIGIBLE, name)
        self.assertEqual(evaluate(reader(pulls=[pull(merged=True, state="closed")])).status, g.NOOP)

    def test_a_pr_of_another_number_or_with_a_bad_head_is_refused(self):
        self.assertEqual(evaluate(reader(pulls=[pull(number=908)])).status, g.BLOCKED)
        self.assertEqual(evaluate(reader(pulls=[pull(head={"sha": "abc", "repo": {"full_name": REPO}})])).status, g.BLOCKED)

    def test_an_unauthorized_author_or_a_non_integration_target_is_refused(self):
        self.assertEqual(evaluate(reader(pulls=[pull(user={"login": "stranger"})])).status, g.BLOCKED)
        for ref in ("main", "release/1.0"):
            r = reader(pulls=[pull(base={"ref": ref, "repo": {"full_name": REPO}})], tips={ref: BASE}, gate_record=gate_record(base=ref))
            self.assertEqual(evaluate(r).status, g.BLOCKED, ref)


class FailClosed(unittest.TestCase):
    def test_malformed_snapshots_never_raise_and_never_become_eligible(self):
        bad_pulls = [None, [], "x", {}, {"head": 1, "base": 2}, pull(labels="x"), pull(labels=None)]
        for p in bad_pulls:
            d = evaluate(reader(pulls=[p]))
            self.assertNotEqual(d.status, g.ELIGIBLE, repr(p)[:40])
        for kw in (
            {"runs": {}},
            {"runs": {"check_runs": "x"}},
            {"tips": {"mvp-1.1": "short"}},
            {"behind": -1},
            {"behind": True},
            {"issue_comments": [None, 1]},
        ):
            d = evaluate(reader(**kw))
            self.assertNotEqual(d.status, g.ELIGIBLE, str(kw)[:40])

    def test_a_reader_that_raises_is_a_blocked_decision(self):
        class Boom(sn.FakeReader):
            def comments(self, repo, number):
                raise OSError("network down")

        r = Boom(pulls=[pull()], tips={"mvp-1.1": BASE}, runs=runs(), gate_record=gate_record())
        d = evaluate(r)
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("reader failed", " ".join(d.reasons))

    def test_the_real_reader_always_refuses_and_the_module_has_no_transport(self):
        d = sn.evaluate(sn.RealReader(), REPO, 907, POLICY, TRUSTED)
        self.assertEqual(d.status, g.BLOCKED)
        src = open(sn.__file__, encoding="utf-8").read()
        code = "\n".join(line for line in src.splitlines() if not line.lstrip().startswith("#"))
        for bad in (
            "import socket",
            "import urllib",
            "import http",
            "import requests",
            "import subprocess",
            "import ssl",
            "os.environ",
            "getenv",
            "open(",
        ):
            self.assertNotIn(bad, code, bad)

    def test_the_inputs_are_not_mutated(self):
        r = reader()
        before = copy.deepcopy((r.pulls, r.runs, r.issue_comments, r.events, r.gate_record))
        evaluate(r)
        self.assertEqual(before, (r.pulls, r.runs, r.issue_comments, r.events, r.gate_record))


if __name__ == "__main__":
    unittest.main()
