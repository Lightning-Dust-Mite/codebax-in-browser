"""Offline end-to-end tests for snapshot.py: recorded JSON, a synthetic reader, the exact-head decision. No network, no transport."""

from __future__ import annotations

import copy
import inspect
import os
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import exact_head_gate as g  # noqa: E402
import snapshot as sn  # noqa: E402

REPO = "Lightning-Dust-Mite/codebax-in-browser"
HEAD = "a" * 40
BASE = "b" * 40
OTHER = "c" * 40
OWNER = "owner-login"
AUTHOR = "author-login"
REVIEWER = "claude-independent-agent"
COMMENTER = "repo-identity"
POLICY = g.Policy(REPO, frozenset({OWNER}), frozenset({REVIEWER}), frozenset({AUTHOR}))
TRUSTED = frozenset({COMMENTER})
FEATURE = "mvp1.1/CIB-158/feat/x"
DISPATCHER = "dispatcher-login"
CI = ".github/workflows/ci.yml"
E2E = ".github/workflows/chrome-e2e.yml"


def pull(**kw) -> dict:
    p = {
        "number": 907,
        "state": "open",
        "draft": False,
        "merged": False,
        "mergeable": True,
        "mergeable_state": "clean",
        "user": {"login": AUTHOR},
        "labels": [{"name": "sync:wave"}],
        "head": {"sha": HEAD, "ref": FEATURE, "repo": {"full_name": REPO}},
        "base": {"ref": "mvp-1.1", "repo": {"full_name": REPO}},
    }
    p.update(kw)
    return p


def run_url(run_id: int) -> str:
    return f"https://github.com/{REPO}/actions/runs/{run_id}/job/1"


def check_run(name, conclusion="success", status="completed", head=HEAD, app="github-actions", run_id=None, **kw) -> dict:
    rid = run_id if run_id is not None else {"checks": 11, "real-chrome": 22}.get(name, 99)
    cr = {"name": name, "status": status, "conclusion": conclusion, "head_sha": head, "app": {"slug": app}, "details_url": run_url(rid)}
    cr.update(kw)
    return cr


def runs(*crs, total=None) -> dict:
    items = list(crs) if crs else [check_run("checks"), check_run("real-chrome")]
    return {"total_count": len(items) if total is None else total, "check_runs": items}


def workflows(overrides: dict | None = None) -> dict:
    def wf(path):
        return {
            "path": path,
            "head_sha": HEAD,
            "repository": {"full_name": REPO},
            "status": "completed",
            "conclusion": "success",
            "event": "pull_request",
            "pull_requests": [{"number": 907, "base": {"ref": "mvp-1.1"}}],
            "created_at": "2026-12-24T19:30:00Z",
            "triggering_actor": {"login": DISPATCHER},
            "actor": {"login": DISPATCHER},
            "head_branch": FEATURE,
        }

    w = {11: wf(CI), 22: wf(E2E)}
    w.update(overrides or {})
    return w


def page(items) -> dict:
    return {"items": items, "complete": True}


STAMP = "2026-12-24T19:00:00Z"


def comment(cid=1, head=HEAD, verdict="PASS", blocking=0, login=COMMENTER, reviewer=REVIEWER, base=BASE, body=None, **kw) -> dict:
    tail = f" base={base}" if base else ""
    text = (
        body
        if body is not None
        else f"OWNER-MERGE-REVIEW head={head} verdict={verdict} blocking={blocking} reviewer={reviewer}{tail}\nprose"
    )
    c = {"id": cid, "user": {"login": login}, "body": text, "created_at": STAMP, "updated_at": STAMP}
    c.update(kw)
    return c


def event(eid, kind, name, login=OWNER) -> dict:
    return {"id": eid, "event": kind, "label": {"name": name}, "actor": {"login": login}}


def gate_record(**kw) -> dict:
    r = {
        "verdict": "PASS",
        "repo": REPO,
        "head": HEAD,
        "base": "mvp-1.1",
        "base_sha": BASE,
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
        "workflows": workflows(),
        "issue_comments": page([comment()]),
        "events": page([event(1, "labeled", "sync:wave")]),
        "gate_record": gate_record(),
        "run_bases": {n: {"head_sha": HEAD, "base_sha": BASE, "base_ref": "mvp-1.1"} for n in (11, 22)},
    }
    base.update(kw)
    # every file that decides a verdict is identical at the base tip and the head unless a test says otherwise
    paths = {p for ps in sn.REQUIRED_PATHS.values() for p in ps}
    shas = {(ref, p): f"sha-{p}" for ref in (BASE, HEAD) for p in paths}
    shas.update(kw.get("file_shas") or {})
    base["file_shas"] = shas
    return sn.FakeReader(**base)


def evaluate(r: sn.FakeReader, handed_off=(), trusted=TRUSTED, dispatch_actors=frozenset()):
    return sn.evaluate(r, REPO, 907, POLICY, trusted, handed_off, dispatch_actors=dispatch_actors)


class EndToEnd(unittest.TestCase):
    def test_consistent_snapshots_with_a_proven_base_give_one_exact_handoff_record(self):
        d = evaluate(reader())
        self.assertEqual(d.status, g.ELIGIBLE, d.reasons)
        self.assertEqual((d.handoff["head"], d.handoff["base_tip"], d.handoff["target"]), (HEAD, BASE, "mvp-1.1"))

    def test_the_pr_and_the_base_tip_are_read_before_and_after_everything_else(self):
        r = reader()
        evaluate(r)
        self.assertEqual((r.calls[0], r.calls[-1]), ("pull", "branch_tip"))
        self.assertEqual((r.calls.count("pull"), r.calls.count("branch_tip")), (2, 2))
        # the second pass over every sibling happens BEFORE the final PR read and the final base-tip read
        last_pull = len(r.calls) - 1 - r.calls[::-1].index("pull")
        self.assertTrue(all(r.calls[i] not in ("check_runs", "comments", "label_events", "gate") for i in range(last_pull, len(r.calls))))
        for sibling in ("check_runs", "comments", "label_events", "gate"):
            self.assertEqual(r.calls.count(sibling), 2, f"{sibling} is read twice")

    def test_a_handoff_already_emitted_is_a_noop(self):
        self.assertEqual(evaluate(reader(), [g.handoff_key(907, HEAD, BASE)]).status, g.NOOP)

    def test_only_reads_are_made(self):
        r = reader()
        evaluate(r)
        self.assertTrue(
            set(r.calls)
            <= {"pull", "branch_tip", "behind_by", "check_runs", "workflow_run", "file_sha", "run_base", "comments", "label_events", "gate"}
        )


class BaseAttestation(unittest.TestCase):
    """ONE mode: the exact reviewed base SHA must be proven. No weaker option exists: ancestry alone is never ELIGIBLE."""

    def test_there_is_no_weaker_mode_to_select(self):
        for fn in (sn.evaluate, sn.build_state):
            self.assertNotIn("base_attestation", inspect.signature(fn).parameters)
        for name in ("EXPLICIT", "CONTAINMENT", "BASE_MODES"):
            self.assertFalse(hasattr(sn, name), name)
        with self.assertRaises(TypeError):
            sn.evaluate(reader(), REPO, 907, POLICY, TRUSTED, base_attestation="containment")  # type: ignore[call-arg]

    def test_a_review_line_without_a_base_sha_is_never_eligible_even_when_the_head_contains_the_tip(self):
        d = evaluate(reader(issue_comments=page([comment(base=None)])))
        self.assertEqual(d.status, g.STALE_BASE)

    def test_a_gate_record_without_a_base_sha_is_never_eligible_even_when_the_head_contains_the_tip(self):
        rec = gate_record()
        del rec["base_sha"]
        self.assertEqual(evaluate(reader(gate_record=rec)).status, g.STALE_BASE)

    def test_both_missing_is_the_schema_of_today_and_is_not_eligible(self):
        rec = gate_record()
        del rec["base_sha"]
        d = evaluate(reader(issue_comments=page([comment(base=None)]), gate_record=rec))
        self.assertNotEqual(d.status, g.ELIGIBLE)

    def test_a_base_sha_that_is_not_the_pinned_tip_is_not_attested(self):
        self.assertEqual(evaluate(reader(issue_comments=page([comment(base=OTHER)]))).status, g.STALE_BASE)
        self.assertEqual(evaluate(reader(gate_record=gate_record(base_sha=OTHER))).status, g.STALE_BASE)

    def test_a_head_behind_the_pinned_tip_is_never_eligible_whatever_the_records_say(self):
        d = evaluate(reader(behind=2))
        self.assertEqual(d.status, g.STALE_BASE)

    def test_behind_by_is_computed_against_the_pinned_sha_not_the_branch_name(self):
        seen = []

        class Spy(sn.FakeReader):
            def behind_by(self, repo, base_sha, head_sha):
                seen.append((base_sha, head_sha))
                return 0

        r = Spy(**{k: v for k, v in vars(reader()).items() if k != "calls"})
        evaluate(r)
        self.assertEqual(seen, [(BASE, HEAD)])

    def test_the_base_tip_moving_during_the_snapshot_is_refused(self):
        d = evaluate(reader(tips={"mvp-1.1": [BASE, OTHER]}))
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("base branch tip moved", " ".join(d.reasons))


class Consistency(unittest.TestCase):
    def test_a_head_that_moves_between_the_two_reads_is_refused(self):
        moved = pull(head={"sha": OTHER, "repo": {"full_name": REPO}})
        d = evaluate(reader(pulls=[pull(), moved]))
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("changed while", " ".join(d.reasons))

    def test_a_label_added_during_the_read_is_refused(self):
        self.assertEqual(evaluate(reader(pulls=[pull(), pull(labels=[{"name": "sync:wave"}, {"name": "do-not-merge"}])])).status, g.BLOCKED)

    def test_a_relabel_by_another_actor_during_the_read_is_refused(self):
        first = page([event(1, "labeled", "sync:wave", OWNER)])
        later = page([event(1, "labeled", "sync:wave", OWNER), event(2, "labeled", "sync:wave", "stranger")])
        d = evaluate(reader(events=[first, later]))
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("changed while", " ".join(d.reasons))

    def test_a_gate_record_for_another_head_or_branch_is_refused(self):
        for patch in ({"head": OTHER}, {"base": "main"}, {"repo": "Someone/else"}):
            self.assertEqual(evaluate(reader(gate_record=gate_record(**patch))).status, g.BLOCKED, str(patch))


class CheckRuns(unittest.TestCase):
    def test_a_check_from_another_app_is_not_evidence(self):
        d = evaluate(reader(runs=runs(check_run("checks"), check_run("real-chrome", app="some-other-app"))))
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("real-chrome is missing", " ".join(d.reasons))

    def test_a_missing_real_chrome_run_blocks_as_in_the_906_case(self):
        self.assertEqual(evaluate(reader(runs=runs(check_run("checks")))).status, g.BLOCKED)

    def test_a_pending_failed_or_unknown_check_is_not_success(self):
        for cr in (
            check_run("real-chrome", "failure"),
            check_run("real-chrome", "neutral"),
            check_run("real-chrome", None, status="in_progress"),
            check_run("real-chrome", "success", status="success"),  # a non-completed status text must never read as SUCCESS
            check_run("real-chrome", "made-up"),
            check_run("real-chrome", None),
        ):
            self.assertEqual(evaluate(reader(runs=runs(check_run("checks"), cr))).status, g.BLOCKED, str(cr))

    def test_a_run_without_the_exact_head_sha_is_refused_never_assumed(self):
        for head in (None, OTHER, ""):
            self.assertEqual(
                evaluate(reader(runs=runs(check_run("checks"), check_run("real-chrome", head=head)))).status, g.BLOCKED, str(head)
            )

    def test_a_truncated_check_run_list_is_refused(self):
        self.assertEqual(evaluate(reader(runs=runs(check_run("checks"), check_run("real-chrome"), total=3))).status, g.BLOCKED)
        self.assertEqual(evaluate(reader(runs={"check_runs": [check_run("checks"), check_run("real-chrome")]})).status, g.BLOCKED)
        self.assertEqual(evaluate(reader(runs=runs(check_run("checks"), check_run("real-chrome"), total=True))).status, g.BLOCKED)

    def test_one_name_with_two_different_outcomes_is_never_success_in_either_order(self):
        bad = check_run("checks", "failure")
        self.assertEqual(evaluate(reader(runs=runs(check_run("checks"), check_run("real-chrome"), bad))).status, g.BLOCKED)
        self.assertEqual(evaluate(reader(runs=runs(bad, check_run("checks"), check_run("real-chrome")))).status, g.BLOCKED)

    def test_a_required_check_needs_workflow_provenance(self):
        wrong_path = workflows({22: {**workflows()[22], "path": ".github/workflows/added-by-the-pr.yml"}})
        wrong_head = workflows({22: {**workflows()[22], "head_sha": OTHER}})
        wrong_repo = workflows({22: {**workflows()[22], "repository": {"full_name": "someone/fork"}}})
        not_done = workflows({22: {**workflows()[22], "status": "in_progress"}})
        failed = workflows({22: {**workflows()[22], "conclusion": "failure"}})
        for name, wf in (
            ("path", wrong_path),
            ("head", wrong_head),
            ("repo", wrong_repo),
            ("running", not_done),
            ("failed", failed),
            ("none", {}),
        ):
            d = evaluate(reader(workflows=wf))
            self.assertEqual(d.status, g.BLOCKED, name)
            self.assertIn("UNATTESTED", " ".join(d.reasons), name)

    def test_a_details_url_for_another_repository_or_no_url_is_unattested(self):
        for url in ("https://github.com/someone/fork/actions/runs/22/job/1", "https://example.com/actions/runs/22", None, 5):
            cr = check_run("real-chrome", details_url=url)
            self.assertEqual(evaluate(reader(runs=runs(check_run("checks"), cr))).status, g.BLOCKED, str(url))


class SiblingsAndProvenance(unittest.TestCase):
    def test_a_newer_fail_comment_appearing_during_the_read_is_refused(self):
        first = page([comment(cid=1)])
        later = page([comment(cid=1), comment(cid=2, verdict="FAIL", blocking=1)])
        d = evaluate(reader(issue_comments=[first, later]))
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("changed while", " ".join(d.reasons))

    def test_a_check_run_changing_during_the_read_is_refused(self):
        failing = runs(check_run("checks"), check_run("real-chrome", "failure"))
        self.assertEqual(evaluate(reader(runs=[runs(), failing])).status, g.BLOCKED)

    def test_a_gate_record_changing_during_the_read_is_refused(self):
        deny = gate_record()
        deny["decision"]["denies"] = ["X"]
        self.assertEqual(evaluate(reader(gate_record=[gate_record(), deny])).status, g.BLOCKED)

    def test_an_edited_or_untimestamped_review_comment_is_never_pass(self):
        for kw in ({"updated_at": "2026-12-24T20:00:00Z"}, {"created_at": None}, {"updated_at": None}):
            d = evaluate(reader(issue_comments=page([comment(**kw)])))
            self.assertNotEqual(d.status, g.ELIGIBLE, str(kw))
        # an edit could have removed the marker of an older FAIL: an edited trusted comment is a non-PASS record even without a marker
        other = comment(cid=2, body="thanks", updated_at="2026-12-24T20:00:00Z")
        self.assertNotEqual(evaluate(reader(issue_comments=page([comment(cid=1), other]))).status, g.ELIGIBLE)
        # a newer unedited review comment supersedes it
        newer = comment(cid=3)
        self.assertEqual(evaluate(reader(issue_comments=page([comment(cid=1), other, newer]))).status, g.ELIGIBLE)

    def test_the_workflow_file_must_be_identical_at_the_base_tip_and_the_head(self):
        for shas in ({(BASE, E2E): "x", (HEAD, E2E): "y"}, {(BASE, CI): "x", (HEAD, CI): "y"}):
            d = evaluate(reader(file_shas=shas))
            self.assertEqual(d.status, g.BLOCKED, str(shas))
            self.assertIn("UNATTESTED", " ".join(d.reasons))
        self.assertEqual(evaluate(reader(file_shas={(BASE, E2E): "same", (HEAD, E2E): "same"})).status, g.ELIGIBLE)
        for bad in ("", None):
            self.assertEqual(evaluate(reader(file_shas={(BASE, E2E): bad, (HEAD, E2E): bad})).status, g.BLOCKED, repr(bad))

    def test_only_pull_request_and_dispatch_runs_are_provenance(self):
        for event in ("push", "pull_request_target", "schedule", "workflow_run", None, ""):
            wf = workflows({22: {**workflows()[22], "event": event}})
            self.assertEqual(evaluate(reader(workflows=wf)).status, g.BLOCKED, repr(event))
        for event in ("pull_request", "workflow_dispatch"):
            wf = workflows({11: {**workflows()[11], "event": event}, 22: {**workflows()[22], "event": event}})
            self.assertEqual(evaluate(reader(workflows=wf), dispatch_actors=frozenset({DISPATCHER})).status, g.ELIGIBLE, event)

    def test_the_run_path_with_the_ref_suffix_the_api_returns_is_matched_on_the_file_part(self):
        wf = workflows({22: {**workflows()[22], "path": E2E + "@refs/pull/7/merge"}})
        self.assertEqual(evaluate(reader(workflows=wf)).status, g.ELIGIBLE)
        wf2 = workflows({22: {**workflows()[22], "path": ".github/workflows/other.yml@refs/pull/7/merge"}})
        self.assertEqual(evaluate(reader(workflows=wf2)).status, g.BLOCKED)

    def test_a_pull_request_run_must_belong_to_this_pr(self):
        for prs in ([], [{"number": 1}], [{"number": 907}, {"number": 908}], [{"number": True}], None, "x", [None], [{}]):
            wf = workflows({22: {**workflows()[22], "pull_requests": prs}})
            d = evaluate(reader(workflows=wf))
            self.assertEqual(d.status, g.BLOCKED, repr(prs))
            self.assertIn("UNATTESTED", " ".join(d.reasons))

    def test_a_pull_request_run_older_than_the_last_base_change_is_not_provenance(self):
        change = {"id": 5, "event": "base_ref_changed", "created_at": "2026-12-24T19:30:00Z"}
        for created in ("2026-12-24T19:00:00Z", "2026-12-24T19:30:00Z", None, 5):  # older, equal, missing, not text
            wf = workflows({22: {**workflows()[22], "created_at": created}})
            ev = page([event(1, "labeled", "sync:wave"), change])
            self.assertEqual(evaluate(reader(workflows=wf, events=ev)).status, g.BLOCKED, repr(created))
        wf = workflows(
            {n: {**workflows()[n], "created_at": "2026-12-24T19:31:00Z"} for n in (11, 22)}
        )  # both required runs start after the change
        self.assertEqual(evaluate(reader(workflows=wf, events=page([event(1, "labeled", "sync:wave"), change]))).status, g.ELIGIBLE)

    def test_the_latest_base_change_decides_and_a_timestampless_one_is_refused(self):
        early = {"id": 5, "event": "base_ref_changed", "created_at": "2026-12-24T18:00:00Z"}
        late = {"id": 6, "event": "base_ref_changed", "created_at": "2026-12-24T19:45:00Z"}
        ev = page([event(1, "labeled", "sync:wave"), late, early])
        self.assertEqual(evaluate(reader(events=ev)).status, g.BLOCKED)  # the default run (19:30) predates the latest change (19:45)
        for kind in sorted(sn.BASE_CHANGE_EVENTS):
            for bad in (None, "", "2026-12-24T20:30:00+05:00", "zzz", 5):  # only GitHub's own UTC form is comparable
                ev = page([event(1, "labeled", "sync:wave"), {"id": 7, "event": kind, "created_at": bad}])
                d = evaluate(reader(events=ev))
                self.assertEqual(d.status, g.BLOCKED, f"{kind} {bad!r}")
                self.assertIn("no UTC timestamp", " ".join(d.reasons))

    def test_an_automatic_base_change_counts_like_a_retarget(self):
        change = {"id": 5, "event": "automatic_base_change_succeeded", "created_at": "2026-12-24T19:45:00Z"}
        ev = page([event(1, "labeled", "sync:wave"), change])
        self.assertEqual(evaluate(reader(events=ev)).status, g.BLOCKED)  # the runs (19:30) predate it

    def test_a_run_timestamp_that_is_not_utc_text_is_refused(self):
        for created in ("2026-12-24T20:30:00+05:00", "zzz", "2026-12-24 19:31:00"):
            wf = workflows({n: {**workflows()[n], "created_at": created} for n in (11, 22)})
            self.assertEqual(evaluate(reader(workflows=wf)).status, g.BLOCKED, created)

    def test_a_dispatch_run_older_than_a_base_change_is_not_provenance(self):
        change = {"id": 5, "event": "base_ref_changed", "created_at": "2026-12-24T19:45:00Z"}
        wf = workflows({n: {**workflows()[n], "event": "workflow_dispatch"} for n in (11, 22)})
        r = reader(workflows=wf, events=page([event(1, "labeled", "sync:wave"), change]))
        self.assertEqual(evaluate(r, dispatch_actors=frozenset({DISPATCHER})).status, g.BLOCKED)
        newer = workflows({n: {**workflows()[n], "event": "workflow_dispatch", "created_at": "2026-12-24T19:50:00Z"} for n in (11, 22)})
        r = reader(workflows=newer, events=page([event(1, "labeled", "sync:wave"), change]))
        self.assertEqual(evaluate(r, dispatch_actors=frozenset({DISPATCHER})).status, g.ELIGIBLE)

    def test_the_run_must_be_bound_to_the_exact_head_and_the_pinned_base_tip(self):
        good = {"head_sha": HEAD, "base_sha": BASE, "base_ref": "mvp-1.1"}
        for kw in ({"base_sha": OTHER}, {"head_sha": OTHER}, {"base_sha": None}, {"head_sha": ""}):
            for event_name in ("pull_request", "workflow_dispatch"):
                wf = workflows({n: {**workflows()[n], "event": event_name} for n in (11, 22)})
                bases = {n: {**good, **kw} for n in (11, 22)}
                d = evaluate(reader(workflows=wf, run_bases=bases), dispatch_actors=frozenset({DISPATCHER}))
                self.assertEqual(d.status, g.BLOCKED, f"{event_name} {kw}")
                self.assertIn("UNATTESTED", " ".join(d.reasons))
        # a dispatch run is also bound to the target branch it was asked to compare against
        wf = workflows({n: {**workflows()[n], "event": "workflow_dispatch"} for n in (11, 22)})
        for ref in ("mvp-2.0", None):
            bases = {n: {**good, "base_ref": ref} for n in (11, 22)}
            self.assertEqual(evaluate(reader(workflows=wf, run_bases=bases), dispatch_actors=frozenset({DISPATCHER})).status, g.BLOCKED)
        for bad in ({}, None, "x", []):
            self.assertEqual(evaluate(reader(run_bases={11: bad, 22: bad})).status, g.BLOCKED, repr(bad))

    def test_a_reader_that_cannot_supply_the_run_bound_base_never_attests(self):
        r = sn.RealReader()
        with self.assertRaises(sn.SnapshotError):
            r.run_base(REPO, 11)
        self.assertEqual(evaluate(reader(run_bases={})).status, g.BLOCKED)  # an unconfigured run raises inside the reader: refused

    def test_a_pull_request_run_must_name_this_prs_base_branch(self):
        for base in ({"ref": "mvp-2.0"}, {}, None, "x"):
            wf = workflows({n: {**workflows()[n], "pull_requests": [{"number": 907, "base": base}]} for n in (11, 22)})
            self.assertEqual(evaluate(reader(workflows=wf)).status, g.BLOCKED, repr(base))

    def test_both_dispatch_identities_must_be_named_and_not_the_author(self):
        wf = {n: {**workflows()[n], "event": "workflow_dispatch"} for n in (11, 22)}
        actors = frozenset({DISPATCHER})
        for field_name, who in (("actor", AUTHOR), ("triggering_actor", AUTHOR), ("actor", "stranger"), ("actor", None)):
            runs_ = workflows({n: {**wf[n], field_name: {"login": who}} for n in (11, 22)})
            self.assertEqual(evaluate(reader(workflows=runs_), dispatch_actors=actors).status, g.BLOCKED, f"{field_name}={who}")

    def test_dispatch_actors_must_not_be_a_policy_reviewer(self):
        d = evaluate(reader(), dispatch_actors=frozenset({REVIEWER.upper()}))
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("reviewers", " ".join(d.reasons))

    def test_a_dispatch_run_needs_a_named_actor_who_is_not_the_author_on_the_prs_own_branch(self):
        def dispatch(**kw):
            run = {**workflows()[22], "event": "workflow_dispatch", **kw}
            return workflows({22: run})

        actors = frozenset({DISPATCHER})
        self.assertEqual(evaluate(reader(workflows=dispatch()), dispatch_actors=actors).status, g.ELIGIBLE)
        self.assertEqual(evaluate(reader(workflows=dispatch())).status, g.BLOCKED)  # no actor named: no dispatch run counts
        cases = (
            {"triggering_actor": {"login": "someone-else"}},
            {"triggering_actor": None},
            {"triggering_actor": {"login": None}},
            {"head_branch": "another-branch"},
            {"head_branch": None},
        )
        for kw in cases:
            self.assertEqual(evaluate(reader(workflows=dispatch(**kw)), dispatch_actors=actors).status, g.BLOCKED, str(kw))
        # the PR author never counts as the dispatching actor, whatever the caller allows
        authored = dispatch(triggering_actor={"login": AUTHOR.upper()}, actor={"login": AUTHOR.upper()})
        self.assertEqual(evaluate(reader(workflows=authored), dispatch_actors=frozenset({AUTHOR.upper()})).status, g.BLOCKED)

    def test_dispatch_actors_must_be_a_frozenset_disjoint_from_the_reviewers(self):
        for bad in (["x"], {"x"}, "x", frozenset({""}), frozenset({COMMENTER}), frozenset({COMMENTER.upper()})):
            d = evaluate(reader(), dispatch_actors=bad)
            self.assertEqual(d.status, g.BLOCKED, repr(bad))

    def test_the_verifier_paths_cover_every_tool_tree_the_workflows_run(self):
        root = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
        for check, wf_path in (("checks", CI), ("real-chrome", E2E)):
            full = os.path.join(root, wf_path)
            if not os.path.exists(full):
                self.skipTest(f"{wf_path} is not in this checkout")
            with open(full, encoding="utf-8") as fh:
                used = set(re.findall(r"tools/[a-z0-9-]+", fh.read()))
            missing = sorted(u for u in used if u not in sn.REQUIRED_PATHS[check] and u != "tools/propagation")
            self.assertEqual(missing, [], f"{check}: tool trees the workflow runs but REQUIRED_PATHS omits")

    def test_every_workspace_package_the_workflows_run_is_a_listed_verifier_path(self):
        # pnpm runs `--filter './apps/*' --filter './tools/*'` (minus the website): the trees are not named in the workflow text, so they
        # are enumerated from the workspace itself. A package added later must be listed here (or exempted below) or this test fails.
        root = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
        exempt = {"apps/website"}  # the workflow filters it out of test, typecheck and build
        found = 0
        for base in ("apps", "tools"):
            top = os.path.join(root, base)
            if not os.path.isdir(top):
                continue
            for name in sorted(os.listdir(top)):
                if not os.path.exists(os.path.join(top, name, "package.json")):
                    continue
                found += 1
                rel = f"{base}/{name}"
                if rel in exempt:
                    continue
                listed = rel in sn.REQUIRED_PATHS["checks"] or f"{rel}/package.json" in sn.REQUIRED_PATHS["checks"]
                self.assertTrue(listed, f"{rel} is a workspace package the checks job runs but REQUIRED_PATHS omits it")
        if not found:
            self.skipTest("no workspace packages in this checkout")

    def test_every_module_the_extension_gate_scripts_import_is_a_listed_verifier_path(self):
        # The import closure of apps/extension/scripts and wxt.config.ts is the code that decides the build and gate verdicts.
        root = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
        ext = os.path.join(root, "apps", "extension")
        scripts = os.path.join(ext, "scripts")
        if not os.path.isdir(scripts):
            self.skipTest("apps/extension/scripts is not in this checkout")
        pattern = re.compile(r"""(?:from|import)\s*\(?\s*["'](\.{1,2}/[^"']+)["']""")

        def resolve(src, target):
            base = os.path.normpath(os.path.join(os.path.dirname(src), target))
            for cand in (base, base + ".ts", base + ".mjs", os.path.join(base, "index.ts")):
                if os.path.isfile(cand):
                    return cand
            return None

        todo = [os.path.join(scripts, f) for f in sorted(os.listdir(scripts)) if f.endswith((".ts", ".mjs"))]
        todo.append(os.path.join(ext, "wxt.config.ts"))
        seen: set[str] = set()
        while todo:
            f = todo.pop()
            if f in seen or not f.endswith((".ts", ".mjs")) or not os.path.isfile(f):
                continue
            seen.add(f)
            with open(f, encoding="utf-8") as fh:
                for target in pattern.findall(fh.read()):
                    hit = resolve(f, target)
                    if hit:
                        todo.append(hit)
        self.assertGreater(len(seen), 5)
        for f in sorted(seen):
            rel = os.path.relpath(f, root).replace(os.sep, "/")
            for check in ("checks", "real-chrome"):
                covered = any(rel == lp or rel.startswith(lp + "/") for lp in sn.REQUIRED_PATHS[check])
                self.assertTrue(covered, f"{rel} decides a gate verdict but REQUIRED_PATHS[{check!r}] does not cover it")

    def test_the_gate_modules_and_vitest_configs_are_listed(self):
        for check in ("checks", "real-chrome"):
            for path in (
                "apps/extension/src/gates",
                "apps/extension/src/indexer/ts/libCodec.ts",
                "apps/extension/src/indexer/py/pyWorkerFiles.ts",
            ):
                self.assertIn(path, sn.REQUIRED_PATHS[check], f"{check}:{path}")
        for name in ("vitest.config", "vite.config"):
            for ext in ("ts", "mts", "cts", "js", "mjs", "cjs"):
                self.assertIn(f"apps/extension/{name}.{ext}", sn.REQUIRED_PATHS["checks"])
        self.assertIn("apps/extension/vitest.workspace.ts", sn.REQUIRED_PATHS["checks"])

    def test_real_chrome_lists_the_extension_build_chain_it_runs(self):
        for path in (
            "apps/extension/package.json",
            "apps/extension/wxt.config.ts",
            "apps/extension/tsconfig.json",
            "apps/extension/scripts",
        ):
            self.assertIn(path, sn.REQUIRED_PATHS["real-chrome"], path)
        self.assertIn("apps/extension/py-engine.lock.json", sn.REQUIRED_PATHS["real-chrome"])

    def test_the_verifier_configuration_paths_are_listed_for_the_checks_job(self):
        for path in (
            "biome.json",
            "pyproject.toml",
            "apps/extension/package.json",
            ".npmrc",
            ".pnpmfile.cjs",
            "tools/scorer",
            "tools/campaign",
            "tools/panel-driver",
            "tools/bench",
            "tools/pyright-browser",
            "apps/extension/tsconfig.json",
            "apps/extension/py-engine.lock.json",
            "ruff.toml",
            "pyrightconfig.json",
            "biome.jsonc",
            ".pnpmfile.mjs",
        ):
            self.assertIn(path, sn.REQUIRED_PATHS["checks"], path)

    def test_a_path_absent_at_both_refs_is_identical_but_present_at_one_is_not(self):
        both = {(BASE, ".npmrc"): sn.ABSENT, (HEAD, ".npmrc"): sn.ABSENT}
        self.assertEqual(evaluate(reader(file_shas=both)).status, g.ELIGIBLE)
        added = {(BASE, ".npmrc"): sn.ABSENT, (HEAD, ".npmrc"): "sha-added"}
        self.assertEqual(evaluate(reader(file_shas=added)).status, g.BLOCKED)

    def test_every_file_that_decides_a_verdict_must_match_at_the_tip_and_the_head(self):
        for name, paths in sn.REQUIRED_PATHS.items():
            for path in paths:
                d = evaluate(reader(file_shas={(BASE, path): "x", (HEAD, path): "y"}))
                self.assertEqual(d.status, g.BLOCKED, f"{name}:{path}")
                self.assertIn("UNATTESTED", " ".join(d.reasons))

    def test_an_unconfigured_path_is_never_silently_treated_as_identical(self):
        r = sn.FakeReader()
        with self.assertRaises(KeyError):
            r.file_sha(REPO, HEAD, "package.json")

    def test_a_label_event_for_a_label_the_pr_does_not_list_is_refused(self):
        ev = page([event(1, "labeled", "sync:wave"), event(2, "labeled", "sync:auto")])
        d = evaluate(reader(events=ev))
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("label events", " ".join(d.reasons))

    def test_an_applied_label_with_no_known_actor_that_the_pr_lacks_is_still_inconsistent(self):
        for actor in (None, {}, {"login": None}, {"login": ""}):
            ghost = {"id": 2, "event": "labeled", "label": {"name": "sync:auto"}, "actor": actor}
            d = evaluate(reader(events=page([event(1, "labeled", "sync:wave"), ghost])))
            self.assertEqual(d.status, g.BLOCKED, repr(actor))
            self.assertIn("label events", " ".join(d.reasons))
        # applied then removed is consistent (not applied), and an unattributed label the PR does list is simply not trusted
        gone = [event(1, "labeled", "sync:wave"), event(2, "labeled", "sync:auto"), event(3, "unlabeled", "sync:auto")]
        self.assertEqual(evaluate(reader(events=page(gone))).status, g.ELIGIBLE)
        unattributed = {"id": 2, "event": "labeled", "label": {"name": "sync:wave"}, "actor": None}
        self.assertEqual(evaluate(reader(events=page([unattributed]))).status, g.NOT_TRIGGERED)

    def test_the_required_workflow_map_cannot_be_mutated(self):
        with self.assertRaises(TypeError):
            sn.REQUIRED_WORKFLOWS["real-chrome"] = "x"  # type: ignore[index]


class Reviews(unittest.TestCase):
    def test_a_trusted_commenters_string_gives_no_substring_trust(self):
        for bad in ("repo-identity", "r", set(), frozenset(), frozenset({""}), frozenset({1}), None, ["repo-identity"]):
            self.assertEqual(sn.evaluate(reader(), REPO, 907, POLICY, bad).status, g.BLOCKED, repr(bad))  # type: ignore[arg-type]
        for build_arg in ("repo-identity", None):
            with self.assertRaises(sn.SnapshotError):
                sn.build_state(reader(), REPO, 907, build_arg)  # type: ignore[arg-type]

    def test_a_review_from_an_untrusted_commenter_is_ignored(self):
        d = evaluate(reader(issue_comments=page([comment(login="stranger")])))
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("no recorded review", " ".join(d.reasons))

    def test_the_author_or_an_author_listed_commenter_is_never_a_trusted_reviewer(self):
        self.assertEqual(evaluate(reader(), trusted=frozenset({AUTHOR})).status, g.BLOCKED)
        self.assertEqual(evaluate(reader(), trusted=frozenset({AUTHOR.upper()})).status, g.BLOCKED)
        self.assertEqual(evaluate(reader(pulls=[pull(user={"login": COMMENTER})])).status, g.BLOCKED)

    def test_list_order_never_decides_the_latest_review_comments_are_ordered_by_id(self):
        newer_fail_listed_first = page([comment(cid=9, verdict="FAIL", blocking=2), comment(cid=3)])
        self.assertEqual(evaluate(reader(issue_comments=newer_fail_listed_first)).status, g.BLOCKED)
        newer_pass_listed_first = page([comment(cid=9), comment(cid=3, verdict="FAIL", blocking=2)])
        self.assertEqual(evaluate(reader(issue_comments=newer_pass_listed_first)).status, g.ELIGIBLE)

    def test_incomplete_or_ill_identified_comment_pages_are_refused(self):
        for pg in (
            {"items": [comment()], "complete": False},
            {"items": [comment()]},
            [comment()],
            None,
            page([{"user": {"login": COMMENTER}, "body": "x"}]),  # no id
            page([comment(cid=1), comment(cid=1)]),  # duplicate ids
            page([comment(cid=True)]),
        ):
            self.assertEqual(evaluate(reader(issue_comments=pg)).status, g.BLOCKED, repr(pg)[:50])

    def test_an_unparseable_review_line_supersedes_an_older_pass(self):
        for body in ("OWNER-MERGE-REVIEW head=" + HEAD + " verdict=pass_with_notes blocking=0 reviewer=x", "OWNER-MERGE-REVIEW garbage"):
            pg = page([comment(cid=1), comment(cid=2, body=body)])
            self.assertNotEqual(evaluate(reader(issue_comments=pg)).status, g.ELIGIBLE, body[:40])

    def test_a_malformed_line_beside_a_valid_pass_in_one_comment_is_never_eligible_in_either_order(self):
        good = f"OWNER-MERGE-REVIEW head={HEAD} verdict=PASS blocking=0 reviewer={REVIEWER} base={BASE}"
        bad = f"OWNER-MERGE-REVIEW head={HEAD} verdict=fail blocking=1 reviewer={REVIEWER}"
        for lines in ((bad, good), (good, bad)):
            d = evaluate(reader(issue_comments=page([comment(body="\n".join(lines))])))
            self.assertNotEqual(d.status, g.ELIGIBLE, str(lines))
        # the same pair split over two comments: the later one decides
        self.assertNotEqual(evaluate(reader(issue_comments=page([comment(cid=1), comment(cid=2, body=bad)]))).status, g.ELIGIBLE)

    def test_one_comment_with_different_verdicts_for_the_head_is_a_conflict_in_either_order(self):
        both = [
            f"OWNER-MERGE-REVIEW head={HEAD} verdict=FAIL blocking=1 reviewer={REVIEWER} base={BASE}",
            f"OWNER-MERGE-REVIEW head={HEAD} verdict=PASS blocking=0 reviewer={REVIEWER} base={BASE}",
        ]
        for lines in (both, both[::-1]):
            self.assertEqual(evaluate(reader(issue_comments=page([comment(body="\n".join(lines))]))).status, g.BLOCKED)

    def test_a_quoted_line_does_not_count_and_a_review_for_another_head_gives_no_review(self):
        self.assertNotEqual(evaluate(reader(issue_comments=page([comment(body="> " + comment()["body"])]))).status, g.ELIGIBLE)
        self.assertEqual(evaluate(reader(issue_comments=page([comment(head=OTHER)]))).status, g.BLOCKED)

    def test_findings_or_an_unknown_reviewer_block_and_a_huge_count_is_unparseable(self):
        self.assertEqual(evaluate(reader(issue_comments=page([comment(blocking=1)]))).status, g.BLOCKED)
        self.assertEqual(evaluate(reader(issue_comments=page([comment(reviewer="stranger")]))).status, g.BLOCKED)
        self.assertNotEqual(evaluate(reader(issue_comments=page([comment(blocking="9" * 5000)]))).status, g.ELIGIBLE)

    def test_the_gate_dimensions_and_denies_are_taken_as_printed(self):
        deny = gate_record()
        deny["decision"]["denies"] = ["X"]
        inelig = gate_record()
        inelig["decision"]["dimensions"]["GITHUB_MERGE_ELIGIBILITY"] = "INELIGIBLE"
        for rec in (deny, inelig, gate_record(verdict="REFUSE"), gate_record(base_policy="protected"), {}):
            self.assertEqual(evaluate(reader(gate_record=rec)).status, g.BLOCKED)


class Labels(unittest.TestCase):
    def test_a_trigger_set_by_an_unknown_or_untrusted_actor_does_not_count(self):
        for events in (page([]), page([event(1, "labeled", "sync:wave", "stranger")])):
            self.assertEqual(evaluate(reader(events=events)).status, g.NOT_TRIGGERED)

    def test_a_label_removed_after_being_added_is_not_trusted(self):
        self.assertEqual(
            evaluate(reader(events=page([event(1, "labeled", "sync:wave"), event(2, "unlabeled", "sync:wave")]))).status, g.NOT_TRIGGERED
        )

    def test_events_are_ordered_by_id_not_by_list_position(self):
        owner_older_listed_last = page([event(5, "labeled", "sync:wave", "evil"), event(2, "labeled", "sync:wave", OWNER)])
        self.assertEqual(evaluate(reader(events=owner_older_listed_last)).status, g.NOT_TRIGGERED, "the newest labeler is the evil one")
        owner_newest_listed_first = page([event(9, "labeled", "sync:wave", OWNER), event(2, "labeled", "sync:wave", "evil")])
        self.assertEqual(evaluate(reader(events=owner_newest_listed_first)).status, g.ELIGIBLE)

    def test_incomplete_or_ill_identified_event_pages_are_refused(self):
        for pg in (
            {"items": [], "complete": False},
            [],
            page([{"event": "labeled"}]),
            page([event(1, "labeled", "x"), event(1, "labeled", "y")]),
        ):
            self.assertEqual(evaluate(reader(events=pg)).status, g.BLOCKED, repr(pg)[:40])

    def test_every_hold_label_stops_the_pr_even_with_everything_else_valid(self):
        for hold in ("sync:hold", "sync:needs-human", "do-not-merge", "Do Not Merge"):
            self.assertEqual(evaluate(reader(pulls=[pull(labels=[{"name": "sync:wave"}, {"name": hold}])])).status, g.HELD, hold)

    def test_malformed_or_missing_label_data_is_refused_but_a_visible_hold_still_holds(self):
        for labels in (None, "x", {"name": "a"}, [{"name": "sync:auto"}, 5], [{"name": "sync:auto"}, {"id": 5}], [{"name": ""}]):
            d = evaluate(reader(pulls=[pull(labels=labels)]))
            self.assertEqual(d.status, g.BLOCKED, repr(labels))
        missing = pull()
        del missing["labels"]
        self.assertEqual(evaluate(reader(pulls=[missing])).status, g.BLOCKED)
        for labels in ([{"name": "sync:auto"}, "sync:hold"], [{"name": "do-not-merge"}, {"id": 5}], [{"name": "Sync Needs Human"}, None]):
            d = evaluate(reader(pulls=[pull(labels=labels)]))
            self.assertEqual(d.status, g.HELD, repr(labels))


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
            self.assertNotEqual(evaluate(reader(pulls=[p])).status, g.ELIGIBLE, name)
        self.assertEqual(evaluate(reader(pulls=[pull(merged=True, state="closed")])).status, g.NOOP)

    def test_mergeable_state_must_be_clean(self):
        for state in ("blocked", "behind", "dirty", "draft", "unstable", "unknown", None):
            self.assertNotEqual(evaluate(reader(pulls=[pull(mergeable_state=state)])).status, g.ELIGIBLE, str(state))
        self.assertEqual(evaluate(reader(pulls=[pull(mergeable_state="has_hooks")])).status, g.ELIGIBLE)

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
        for p in (None, [], "x", {}, {"head": 1, "base": 2}):
            self.assertNotEqual(evaluate(reader(pulls=[p])).status, g.ELIGIBLE, repr(p)[:40])
        for kw in (
            {"runs": {}},
            {"runs": {"check_runs": "x"}},
            {"tips": {"mvp-1.1": "short"}},
            {"behind": -1},
            {"behind": True},
            {"issue_comments": page([None, 1])},
        ):
            self.assertNotEqual(evaluate(reader(**kw)).status, g.ELIGIBLE, str(kw)[:40])

    def test_a_reader_that_raises_is_a_blocked_decision(self):
        class Boom(sn.FakeReader):
            def comments(self, repo, number):
                raise OSError("network down")

        r = Boom(pulls=[pull()], tips={"mvp-1.1": BASE}, runs=runs(), gate_record=gate_record())
        d = evaluate(r)
        self.assertEqual(d.status, g.BLOCKED)
        self.assertIn("reader failed", " ".join(d.reasons))

    def test_the_real_reader_always_refuses_and_the_module_has_no_transport(self):
        self.assertEqual(sn.evaluate(sn.RealReader(), REPO, 907, POLICY, TRUSTED).status, g.BLOCKED)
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
