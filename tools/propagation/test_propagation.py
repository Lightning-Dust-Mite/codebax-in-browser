"""Offline tests of the version-propagation core: real throwaway git repositories under a fresh temp directory, no network, no API,
no write to any repository of this project. Run: python3 -m unittest -v tools/propagation/test_propagation.py (or from this directory)."""

import os
import re
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import propagation as p  # noqa: E402

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DAG_TEXT = open(os.path.join(REPO_ROOT, "docs", "engineering", "VERSION-DAG.md"), encoding="utf-8").read()
ENV = {
    **os.environ,
    "GIT_AUTHOR_NAME": "t",
    "GIT_AUTHOR_EMAIL": "t@example.invalid",
    "GIT_COMMITTER_NAME": "t",
    "GIT_COMMITTER_EMAIL": "t@example.invalid",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_CONFIG_SYSTEM": os.devnull,
}


def journal_files(d):
    """The journal's record files only (the writer lock file is not one)."""
    return sorted(n for n in os.listdir(d) if p.Journal.NAME.fullmatch(n))


class Repo:
    """A scratch repository whose `origin/<branch>` refs are plain refs/remotes/origin/* (no remote, no network)."""

    def __init__(self, test):
        self.tmp = tempfile.mkdtemp(prefix="prop-test-")  # fresh unique directory, kept (no cleanup by design)
        self.path = os.path.join(self.tmp, "repo")
        self.git("init", "-q", self.path, cwd=self.tmp)
        self.n = 0

    def git(self, *args, cwd=None):
        r = subprocess.run(
            ["git", *args] if cwd else ["git", "-C", self.path, *args],
            cwd=cwd,
            env=ENV,
            capture_output=True,
            text=True,
            stdin=subprocess.DEVNULL,
        )
        assert r.returncode == 0, (args, r.stderr)
        return r.stdout.strip()

    def commit(self, branch, parents=()):
        self.n += 1
        tree = self._empty_tree()
        args = ["commit-tree", tree, "-m", f"c{self.n}"]
        for par in parents:
            args += ["-p", par]
        sha = self.git(*args)
        self.git("update-ref", f"refs/remotes/origin/{branch}", sha)
        return sha

    def _empty_tree(self):
        r = subprocess.run(
            ["git", "-C", self.path, "hash-object", "-t", "tree", "-w", "--stdin"], input="", env=ENV, capture_output=True, text=True
        )
        return r.stdout.strip()

    def tip(self, branch):
        return self.git("rev-parse", f"refs/remotes/origin/{branch}")


def build(test, omit=()):
    """mvp-1.1 with two commits; mvp-2.0 sits on the first, mvp-2.1 and mvp-3.0 contain the whole source (nothing to do).
    A branch named in `omit` is never created (no ref is ever deleted: fixtures keep every output)."""
    r = Repo(test)
    a = r.commit("mvp-1.1") if "mvp-1.1" not in omit else None
    b = r.commit("mvp-1.1", [a]) if a else r.commit("mvp-2.0")  # without a source branch the others still need a commit to sit on
    if "mvp-2.0" not in omit:
        r.commit("mvp-2.0", [a] if a else [b])
    if "mvp-2.1" not in omit:
        r.commit("mvp-2.1", [b])
    if "mvp-3.0" not in omit:
        r.commit("mvp-3.0", [b])
    return r


class ParseDag(unittest.TestCase):
    def test_the_real_document_yields_the_downstream_set(self):
        dag = p.parse_dag(DAG_TEXT)
        self.assertEqual(p.downstream_targets(dag, "mvp-1.1"), ["mvp-2.0", "mvp-2.1", "mvp-3.0"])
        self.assertNotIn("mvp-1.2", p.downstream_targets(dag, "mvp-1.1"), "a candidate with no branch is never a target")

    def test_garbage_fails_closed(self):
        for bad in [
            None,
            5,
            "",
            "no yaml here",
            "```yaml\nschema: 1\n```",
            "```yaml\nnodes:\n  mvp-9.9:\n    kind: release_version\n    source_branch: mvp-0.0\n```",
        ]:
            with self.assertRaises(p.DagError, msg=repr(bad)):
                p.parse_dag(bad)

    def test_excluded_names_are_never_targets(self):
        dag = {"mvp-2.0": {"source_branch": "main", "branch_exists": True}, "main": {"source_branch": "mvp-1.1", "branch_exists": True}}
        self.assertEqual(p.downstream_targets(dag, "mvp-1.1"), [])
        self.assertEqual(p.downstream_targets(dag, "main"), ["mvp-2.0"])


class PlanKeys(unittest.TestCase):
    def test_key_shape_and_refusals(self):
        sha = "a" * 40
        tip = "c" * 40
        self.assertEqual(p.plan_key("mvp-1.1", sha, "mvp-2.0", tip), f"mvp-1.1@{sha}->mvp-2.0@{tip}")
        self.assertNotEqual(p.plan_key("mvp-1.1", sha, "mvp-2.0", tip), p.plan_key("mvp-1.1", sha, "mvp-2.0", "d" * 40))
        for bad_tip in ["", "abc", "C" * 40, None]:
            with self.assertRaises(ValueError, msg=str(bad_tip)):
                p.plan_key("mvp-1.1", sha, "mvp-2.0", bad_tip)
        for bad_target in ["main", "master", "release/1.0", "refs/tags/v1", "mvp-2", "v1.0"]:
            with self.assertRaises(ValueError, msg=bad_target):
                p.plan_key("mvp-1.1", sha, bad_target, "c" * 40)
        for bad_sha in ["", "abc", "A" * 40, None, "g" * 40]:
            with self.assertRaises(ValueError, msg=str(bad_sha)):
                p.plan_key("mvp-1.1", bad_sha, "mvp-2.0", "c" * 40)


class Detect(unittest.TestCase):
    def test_only_the_branch_that_lacks_the_source_tip_is_behind(self):
        r = build(self)
        git = p.ReadOnlyGit(r.path)
        items = p.detect(git, p.parse_dag(DAG_TEXT), "mvp-1.1")
        self.assertEqual([i.target for i in items], ["mvp-2.0"])
        self.assertEqual(items[0].behind, 1)
        self.assertEqual(items[0].key, f"mvp-1.1@{r.tip('mvp-1.1')}->mvp-2.0@{r.tip('mvp-2.0')}")

    def test_a_second_source_commit_is_a_new_wave_not_a_duplicate(self):
        r = build(self)
        git = p.ReadOnlyGit(r.path)
        first = p.detect(git, p.parse_dag(DAG_TEXT), "mvp-1.1")
        r.commit("mvp-1.1", [r.tip("mvp-1.1")])
        second = p.detect(git, p.parse_dag(DAG_TEXT), "mvp-1.1")
        self.assertEqual({i.target for i in second}, {"mvp-2.0", "mvp-2.1", "mvp-3.0"})
        self.assertTrue({i.key for i in first}.isdisjoint({i.key for i in second}))

    def test_same_refs_give_the_same_keys_and_no_new_work(self):
        r = build(self)
        git = p.ReadOnlyGit(r.path)
        dag = p.parse_dag(DAG_TEXT)
        self.assertEqual([i.key for i in p.detect(git, dag, "mvp-1.1")], [i.key for i in p.detect(git, dag, "mvp-1.1")])

    def test_a_missing_target_ref_is_skipped_and_noted_not_guessed(self):
        r = build(self, omit=("mvp-3.0",))
        plan = p.shadow_plan(p.ReadOnlyGit(r.path), DAG_TEXT, "mvp-1.1")
        self.assertEqual([i["target"] for i in plan["items"]], ["mvp-2.0"])
        self.assertIn("origin/mvp-3.0 is absent: not planned", plan["notes"])

    def test_a_missing_source_ref_raises(self):
        r = build(self, omit=("mvp-1.1",))
        with self.assertRaises(p.DagError):
            p.detect(p.ReadOnlyGit(r.path), p.parse_dag(DAG_TEXT), "mvp-1.1")

    def test_main_and_unknown_sources_are_refused(self):
        r = build(self)
        for src in ["main", "master", "mvp-9.9", ""]:
            with self.assertRaises(p.DagError, msg=src):
                p.shadow_plan(p.ReadOnlyGit(r.path), DAG_TEXT, src)


class Staleness(unittest.TestCase):
    def test_a_moved_source_or_target_supersedes_the_item(self):
        r = build(self)
        git = p.ReadOnlyGit(r.path)
        item = p.detect(git, p.parse_dag(DAG_TEXT), "mvp-1.1")[0]
        self.assertFalse(p.is_superseded(git, item))
        r.commit("mvp-2.0", [r.tip("mvp-2.0")])
        self.assertTrue(p.is_superseded(git, item), "the target moved: a hand-off at the old tip is void")
        item2 = p.detect(git, p.parse_dag(DAG_TEXT), "mvp-1.1")[0]
        r.commit("mvp-1.1", [r.tip("mvp-1.1")])
        self.assertTrue(p.is_superseded(git, item2), "the source moved: a new wave exists")


class Holds(unittest.TestCase):
    def test_table(self):
        cases = [
            ((), (), []),
            (("sync:hold",), (), ["sync:hold"]),
            (("sync:needs-human",), (), ["sync:needs-human"]),
            (("sync:auto", "sync:wave", "bug"), (), []),
            ((), ("do-not-merge draft on the same paths",), ["implicit:do-not-merge draft on the same paths"]),
            (("sync:hold",), ("pins missing",), ["sync:hold", "implicit:pins missing"]),
        ]
        for labels, implicit, expected in cases:
            self.assertEqual(p.holds_for(labels, implicit), expected, (labels, implicit))

    def test_a_held_item_is_reported_held_and_not_planned(self):
        r = build(self)
        plan = p.shadow_plan(p.ReadOnlyGit(r.path), DAG_TEXT, "mvp-1.1", labels={"mvp-2.0": ["sync:hold"]})
        self.assertEqual(plan["items"][0]["status"], "HELD")
        self.assertEqual(plan["items"][0]["holds"], ["sync:hold"])
        plan2 = p.shadow_plan(p.ReadOnlyGit(r.path), DAG_TEXT, "mvp-1.1", implicit_holds=["resource guard refusal"])
        self.assertEqual(plan2["items"][0]["status"], "HELD")


class ReadOnly(unittest.TestCase):
    def test_only_three_git_commands_exist_and_a_write_is_refused_before_a_process_starts(self):
        calls = []

        def spy(cmd, **kw):
            calls.append(cmd)
            return subprocess.CompletedProcess(cmd, 0, "", "")

        git = p.ReadOnlyGit("/nonexistent", runner=spy)
        for cmd in [
            ("push", "origin", "main"),
            ("merge", "x"),
            ("commit", "-m", "x"),
            ("update-ref", "x", "y"),
            ("tag", "v1"),
            ("checkout", "x"),
            ("branch", "x"),
            (),
        ]:
            with self.assertRaises(PermissionError, msg=str(cmd)):
                git._git(*cmd)
        self.assertEqual(calls, [])
        git._git("rev-parse", "HEAD")
        self.assertEqual(len(calls), 1)
        self.assertEqual(set(p.ReadOnlyGit.ALLOWED), {"rev-parse", "merge-base", "rev-list"})

    def test_refs_that_are_tags_or_odd_are_not_resolved(self):
        r = build(self)
        git = p.ReadOnlyGit(r.path)
        for bad in ["refs/tags/v1", "origin/x;rm", "origin/ x", "", "a b"]:
            self.assertIsNone(git.tip(bad), bad)

    def test_the_module_source_has_no_write_primitive(self):
        with open(p.__file__, encoding="utf-8") as f:
            src = f.read()
        code = re.sub(r'"""[\s\S]*?"""', "", src)  # docstrings may name what is forbidden
        code = re.sub(r"^FORBIDDEN_ACTIONS = .*$", "", code, flags=re.M)  # the list of things it must never do names them
        for bad in [
            '"push"',
            '"merge",',
            '"commit"',
            '"tag"',
            "gh pr",
            "requests",
            "urllib",
            "anthropic",
            "os.remove",
            "shutil.rmtree",
            "os.unlink",
        ]:
            self.assertNotIn(bad, code, bad)
        self.assertIn("merge", p.FORBIDDEN_ACTIONS)


class StateMachine(unittest.TestCase):
    def test_a_key_starts_at_detected_and_unknowns_refuse(self):
        p.check_transition(None, "DETECTED")
        for new in ["PLANNED", "MERGED", "NOPE"]:
            with self.assertRaises(p.TransitionError, msg=new):
                p.check_transition(None, new)
        with self.assertRaises(p.TransitionError):
            p.check_transition("NOPE", "PLANNED")

    def test_the_agent_never_reaches_merged_without_a_hand_off(self):
        for before in ["DETECTED", "PLANNED", "GENERATED", "CI_PENDING", "REVIEW_REQUESTED", "REVIEW_PASS", "GATE_ELIGIBLE"]:
            with self.assertRaises(p.TransitionError, msg=before):
                p.check_transition(before, "MERGED")
        p.check_transition("HANDED_OFF", "MERGED")

    def test_terminal_states_have_no_exits_and_nothing_skips_a_stage(self):
        for terminal in ["RECORDED", "SUPERSEDED"]:
            self.assertEqual(p.TRANSITIONS[terminal], ())
        for a, b in [
            ("PLANNED", "CI_PENDING"),
            ("GENERATED", "REVIEW_PASS"),
            ("CI_PENDING", "GATE_ELIGIBLE"),
            ("REVIEW_REQUESTED", "HANDED_OFF"),
            ("GATE_ELIGIBLE", "VERIFIED"),
        ]:
            with self.assertRaises(p.TransitionError, msg=f"{a}->{b}"):
                p.check_transition(a, b)

    def test_every_state_is_in_the_table_and_every_target_is_a_state(self):
        self.assertEqual(set(p.TRANSITIONS), set(p.STATES))
        for outs in p.TRANSITIONS.values():
            self.assertTrue(set(outs) <= set(p.STATES))

    def test_held_and_blocked_resume_only_to_a_working_stage_never_to_done(self):
        for parked in ["HELD", "BLOCKED"]:
            self.assertNotIn("MERGED", p.TRANSITIONS[parked])
            self.assertNotIn("RECORDED", p.TRANSITIONS[parked])


class JournalTests(unittest.TestCase):
    def setUp(self):
        self.dir = os.path.join(tempfile.mkdtemp(prefix="prop-journal-"), "j")  # fresh, kept
        self.j = p.Journal(self.dir)
        self.key = "mvp-1.1@" + "b" * 40 + "->mvp-2.0"

    def walk(self, states):
        for s in states:
            self.j.append(self.key, s, {"note": s})

    def test_append_replay_and_files_are_new_each_time(self):
        self.walk(["DETECTED", "PLANNED", "GENERATED"])
        self.assertEqual(self.j.state_of(self.key), "GENERATED")
        self.assertEqual(len(journal_files(self.dir)), 3)

    def test_an_invalid_transition_writes_nothing(self):
        self.walk(["DETECTED"])
        with self.assertRaises(p.TransitionError):
            self.j.append(self.key, "MERGED")
        self.assertEqual(len(journal_files(self.dir)), 1)

    def test_resume_after_a_crash_in_every_state_gives_the_same_final_state_and_no_duplicate_action(self):
        path = [
            "DETECTED",
            "PLANNED",
            "GENERATED",
            "CI_PENDING",
            "REVIEW_REQUESTED",
            "REVIEW_PASS",
            "GATE_ELIGIBLE",
            "HANDED_OFF",
            "MERGED",
            "VERIFIED",
            "RECORDED",
        ]
        for cut in range(1, len(path)):
            d = os.path.join(tempfile.mkdtemp(prefix="prop-resume-"), "j")
            first = p.Journal(d)
            for s in path[:cut]:
                first.append(self.key, s)
            second = p.Journal(d)  # a new process: only the files exist
            self.assertEqual(second.state_of(self.key), path[cut - 1])
            with self.assertRaises(p.TransitionError, msg=f"repeating {path[cut - 1]}"):
                second.append(self.key, path[cut - 1])  # the step that already happened is refused
            for s in path[cut:]:
                second.append(self.key, s)
            self.assertEqual(second.state_of(self.key), "RECORDED")
            self.assertEqual(len(journal_files(d)), len(path))

    def test_an_existing_file_is_never_overwritten(self):
        # Two writers racing for the same sequence number: the loser must fail, never replace the winner's file.
        self.walk(["DETECTED"])
        existing = os.path.join(self.dir, journal_files(self.dir)[0])
        before = open(existing, encoding="utf-8").read()
        stale = p.Journal(self.dir)
        stale._names = lambda: []  # a stale directory listing, as a concurrent writer would see
        stale.replay = lambda: {self.key: {"state": "DETECTED", "resume_to": None}}
        with self.assertRaises(ValueError):
            stale.append(self.key, "PLANNED")
        self.assertEqual(open(existing, encoding="utf-8").read(), before)
        self.assertEqual(len(journal_files(self.dir)), 1)

    def test_a_torn_or_foreign_record_stops_the_replay(self):
        self.walk(["DETECTED"])
        open(os.path.join(self.dir, "00000002-aaaaaaaaaaaa.json"), "w", encoding="utf-8").write('{"key": "k", "state": "NOPE"}')
        with self.assertRaises(ValueError):
            self.j.replay()
        open(os.path.join(self.dir, "00000003-bbbbbbbbbbbb.json"), "w", encoding="utf-8").write("{ not json")
        with self.assertRaises(ValueError):
            self.j.replay()

    def test_two_keys_are_independent(self):
        other = "mvp-1.1@" + "b" * 40 + "->mvp-2.1"
        self.j.append(self.key, "DETECTED")
        self.j.append(other, "DETECTED")
        self.j.append(other, "PLANNED")
        self.assertEqual((self.j.state_of(self.key), self.j.state_of(other)), ("DETECTED", "PLANNED"))

    def test_journal_aware_plan_reports_already_planned_and_never_a_second_item(self):
        r = build(self)
        git = p.ReadOnlyGit(r.path)
        plan = p.shadow_plan(git, DAG_TEXT, "mvp-1.1", journal=self.j)
        key = plan["items"][0]["key"]
        self.assertEqual(plan["items"][0]["status"], "PLAN")
        self.j.append(key, "DETECTED")
        self.j.append(key, "PLANNED")
        again = p.shadow_plan(git, DAG_TEXT, "mvp-1.1", journal=self.j)
        self.assertEqual([(i["key"], i["status"], i["journal_state"]) for i in again["items"]], [(key, "ALREADY_PLANNED", "PLANNED")])
        self.assertEqual(again["writes"], [])

    def test_a_moved_target_is_a_fresh_plan_not_already_planned(self):
        r = build(self)
        git = p.ReadOnlyGit(r.path)
        old = p.shadow_plan(git, DAG_TEXT, "mvp-1.1", journal=self.j)["items"][0]
        self.j.append(old["key"], "DETECTED")
        self.j.append(old["key"], "PLANNED")
        self.assertTrue(p.is_superseded(git, p.detect(git, p.parse_dag(DAG_TEXT), "mvp-1.1")[0]) is False)
        moved = r.commit("mvp-2.0", [r.tip("mvp-2.0")])  # T1 -> T2, still without the source tip
        fresh = p.shadow_plan(git, DAG_TEXT, "mvp-1.1", journal=self.j)["items"]
        self.assertEqual(len(fresh), 1)
        item = fresh[0]
        self.assertEqual(item["status"], "PLAN", "the moved target needs a new plan; the old key is not reused")
        self.assertNotEqual(item["key"], old["key"])
        self.assertEqual(item["target_tip"], moved)
        self.assertIsNone(item["journal_state"])
        self.assertEqual(item["voided_keys"], [{"key": old["key"], "state": "PLANNED"}])
        self.assertEqual(self.j.state_of(old["key"]), "PLANNED", "history is kept, never edited")

    def test_a_record_that_cannot_be_serialized_leaves_no_file_and_does_not_wedge_later_appends(self):
        with self.assertRaises(TypeError):
            self.j.append(self.key, "DETECTED", {"x": object()})
        self.assertEqual(journal_files(self.dir), [])
        self.assertEqual([n for n in os.listdir(self.dir) if n.startswith(".tmp-")], [])
        self.j.append(self.key, "DETECTED")
        self.j.append(self.key, "PLANNED")
        self.assertEqual(self.j.state_of(self.key), "PLANNED")

    def test_a_leftover_temp_file_does_not_block_or_change_replay(self):
        open(os.path.join(self.dir, f".tmp-00000001-{os.getpid()}"), "x").close()
        self.j.append(self.key, "DETECTED")
        self.assertEqual(self.j.state_of(self.key), "DETECTED")

    def test_the_same_target_tip_is_still_already_planned(self):
        r = build(self)
        git = p.ReadOnlyGit(r.path)
        key = p.shadow_plan(git, DAG_TEXT, "mvp-1.1", journal=self.j)["items"][0]["key"]
        self.j.append(key, "DETECTED")
        item = p.shadow_plan(git, DAG_TEXT, "mvp-1.1", journal=self.j)["items"][0]
        self.assertEqual((item["status"], item["voided_keys"]), ("ALREADY_PLANNED", []))

    def test_simultaneous_writers_never_share_a_sequence_number(self):
        import threading

        keys = [f"mvp-1.1@{str(i) * 40}->mvp-2.0@{'e' * 40}" for i in range(8)]
        errors = []

        def write(k):
            try:
                self.j.append(k, "DETECTED")
            except Exception as e:  # noqa: BLE001 - collected and asserted empty below
                errors.append(repr(e))

        threads = [threading.Thread(target=write, args=(k,)) for k in keys]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])
        names = journal_files(self.dir)
        self.assertEqual([int(n[:8]) for n in names], list(range(1, 9)), "contiguous, no duplicate sequence")
        self.assertEqual(sorted(self.j.replay()), sorted(keys))

    def test_a_writer_that_cannot_get_the_lock_refuses_instead_of_waiting_forever(self):
        import fcntl

        self.j.LOCK_WAIT_S = 0.2
        fd = os.open(os.path.join(self.dir, p.Journal.LOCK_NAME), os.O_CREAT | os.O_RDWR)
        fcntl.flock(fd, fcntl.LOCK_EX)
        try:
            with self.assertRaises(p.JournalBusy):
                self.j.append(self.key, "DETECTED")
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)
        self.assertEqual(self.j.replay(), {}, "nothing was written by the refused writer")
        self.j.append(self.key, "DETECTED")


if __name__ == "__main__":
    unittest.main()


class ShadowCli(unittest.TestCase):
    def test_prints_a_plan_writes_one_new_file_and_never_overwrites(self):
        import contextlib
        import io

        import shadow

        r = build(self)
        dag = os.path.join(r.tmp, "dag.md")
        with open(dag, "w", encoding="utf-8") as f:
            f.write(DAG_TEXT)
        out_dir = os.path.join(r.tmp, "out")
        refs_before = r.git("for-each-ref", "--format=%(refname) %(objectname)")
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = shadow.main(["--repo", r.path, "--dag", dag, "--out", out_dir, "--hold", "mvp-2.0=sync:hold"])
        self.assertEqual(rc, 0)
        plan = __import__("json").loads(buf.getvalue())
        self.assertEqual([(i["target"], i["status"]) for i in plan["items"]], [("mvp-2.0", "HELD")])
        self.assertEqual(plan["writes"], [])
        self.assertEqual(len(os.listdir(out_dir)), 1)
        self.assertEqual(r.git("for-each-ref", "--format=%(refname) %(objectname)"), refs_before, "no ref was touched")

    def test_refuses_an_unknown_source_and_an_unreadable_dag(self):
        import contextlib
        import io

        import shadow

        r = build(self)
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            self.assertEqual(shadow.main(["--repo", r.path, "--source", "main", "--dag", os.path.join(r.tmp, "nope.md")]), 2)
            dag = os.path.join(r.tmp, "dag.md")
            with open(dag, "w", encoding="utf-8") as f:
                f.write(DAG_TEXT)
            self.assertEqual(shadow.main(["--repo", r.path, "--source", "main", "--dag", dag]), 2)
        self.assertIn("refused", err.getvalue())


class ReviewFindings(unittest.TestCase):
    """Regressions for the independent review of the first head."""

    def setUp(self):
        self.dir = os.path.join(tempfile.mkdtemp(prefix="prop-review-"), "j")
        self.j = p.Journal(self.dir)

    def test_a_parked_key_resumes_only_to_where_it_was_parked(self):
        self.j.append("k", "DETECTED")
        self.j.append("k", "HELD")
        for forward in ["HANDED_OFF", "GATE_ELIGIBLE", "REVIEW_PASS", "PLANNED", "GENERATED", "MERGED"]:
            with self.assertRaises(p.TransitionError, msg=forward):
                self.j.append("k", forward)
        self.j.append("k", "DETECTED")
        self.assertEqual(self.j.state_of("k"), "DETECTED")
        for state in ["PLANNED", "GENERATED", "CI_PENDING", "REVIEW_REQUESTED", "REVIEW_PASS"]:
            self.j.append("k", state)
        self.j.append("k", "BLOCKED")
        with self.assertRaises(p.TransitionError):
            self.j.append("k", "HANDED_OFF")
        self.j.append("k", "REVIEW_PASS")
        self.assertEqual(self.j.state_of("k"), "REVIEW_PASS")

    def test_the_reported_path_detected_held_handed_off_merged_is_closed(self):
        self.j.append("k", "DETECTED")
        self.j.append("k", "HELD")
        with self.assertRaises(p.TransitionError):
            self.j.append("k", "HANDED_OFF")
        self.assertEqual(self.j.state_of("k"), "HELD")

    def test_a_forged_foreign_file_is_refused_not_trusted(self):
        import json

        for name, rec in [
            ("00000001-000000000000.json", {"seq": 1, "key": "z", "state": "MERGED", "from": None}),  # wrong digest, illegal start
            (
                "00000001-" + p.Journal._digest("z") + ".json",
                {"seq": 1, "key": "z", "state": "MERGED", "from": None},
            ),  # right digest, illegal start
            ("00000001-" + p.Journal._digest("z") + ".json", {"seq": 7, "key": "z", "state": "DETECTED", "from": None}),  # seq mismatch
            (
                "00000002-" + p.Journal._digest("z") + ".json",
                {"seq": 2, "key": "z", "state": "DETECTED", "from": None},
            ),  # gap in the sequence
            ("00000001-" + p.Journal._digest("z") + ".json", {"seq": 1, "key": ["z"], "state": "DETECTED", "from": None}),  # unhashable key
            (
                "00000001-" + p.Journal._digest("z") + ".json",
                {"seq": 1, "key": "z", "state": "DETECTED", "from": "PLANNED"},
            ),  # wrong previous state
        ]:
            d = os.path.join(tempfile.mkdtemp(prefix="prop-forged-"), "j")
            os.makedirs(d)
            with open(os.path.join(d, name), "w", encoding="utf-8") as f:
                json.dump(rec, f)
            with self.assertRaises(ValueError, msg=f"{name} {rec}"):
                p.Journal(d).replay()
            with self.assertRaises(ValueError):
                p.Journal(d).append("z", "DETECTED")

    def test_a_torn_file_is_one_kind_of_error_and_it_blocks_appends(self):
        self.j.append("k", "DETECTED")
        with open(os.path.join(self.dir, "00000002-" + p.Journal._digest("k") + ".json"), "w", encoding="utf-8") as f:
            f.write('{"seq": 2, "key": "k", "sta')
        with self.assertRaises(ValueError):
            self.j.replay()
        with self.assertRaises(ValueError):
            self.j.append("k", "PLANNED")

    def test_two_writers_racing_for_one_sequence_number_are_caught_by_replay(self):
        import json

        self.j.append("a", "DETECTED")
        twin = os.path.join(self.dir, "00000001-" + p.Journal._digest("b") + ".json")
        with open(twin, "w", encoding="utf-8") as f:
            json.dump({"seq": 1, "key": "b", "state": "DETECTED", "from": None}, f)
        with self.assertRaises(ValueError):
            self.j.replay()

    def test_the_dag_parser_does_not_attach_fields_to_the_wrong_node(self):
        good = (
            "```yaml\nnodes:\n"
            "  mvp-1.1:\n    kind: release_version\n    source_branch: main\n    branch_exists: true\n"
            "  mvp-2.0:\n    kind: release_version\n    source_branch: mvp-1.1\n    branch_exists: true\n```"
        )
        self.assertEqual(p.parse_dag(good)["mvp-2.0"]["source_branch"], "mvp-1.1")
        hostile = good.replace("  mvp-2.0:", "  mvp-2.0; rm -rf /:")
        with self.assertRaises(p.DagError):
            p.parse_dag(hostile)
        with self.assertRaises(p.DagError):
            p.parse_dag(good.replace("  mvp-2.0:", "  mvp-1.1:"))  # duplicate node
        with self.assertRaises(p.DagError):
            p.parse_dag(
                good.replace("    branch_exists: true\n  mvp-2.0", "    branch_exists: true\n    branch_exists: false\n  mvp-2.0")
            )  # duplicate field
        with self.assertRaises(p.DagError):
            p.parse_dag(good.replace("  mvp-2.0:", "   mvp-2.0:"))  # an odd indent

    def test_a_trailing_newline_is_not_a_version_branch(self):
        with self.assertRaises(ValueError):
            p.plan_key("mvp-1.1", "a" * 40, "mvp-2.0\n", "c" * 40)

    def test_a_git_error_is_not_read_as_not_an_ancestor(self):
        def runner(cmd, **kw):
            return subprocess.CompletedProcess(cmd, 128, "", "fatal")

        git = p.ReadOnlyGit("/nonexistent", runner=runner)
        with self.assertRaises(RuntimeError):
            git.is_ancestor("a" * 40, "b" * 40)
        git2 = p.ReadOnlyGit("/nonexistent", runner=lambda cmd, **kw: subprocess.CompletedProcess(cmd, 1, "", ""))
        self.assertFalse(git2.is_ancestor("a" * 40, "b" * 40))


class ReviewRound2(unittest.TestCase):
    def setUp(self):
        self.dir = os.path.join(tempfile.mkdtemp(prefix="prop-review2-"), "j")
        self.j = p.Journal(self.dir)

    def write(self, name, rec):
        import json

        with open(os.path.join(self.dir, name), "w", encoding="utf-8") as f:
            json.dump(rec, f)

    def test_a_forged_parked_record_cannot_name_a_resume_state_other_than_where_it_was_parked(self):
        k = "mvp-1.1@" + "c" * 40 + "->mvp-2.0"
        self.j.append(k, "DETECTED")
        self.write(
            f"00000002-{p.Journal._digest(k)}.json",
            {"seq": 2, "key": k, "state": "HELD", "from": "DETECTED", "resume_to": "HANDED_OFF", "evidence": {}, "next_wake": None},
        )
        with self.assertRaises(ValueError):
            self.j.state_of(k)
        with self.assertRaises(ValueError):
            self.j.append(k, "HANDED_OFF")

    def test_only_a_parked_record_may_carry_a_resume_state_and_types_are_checked(self):
        k = "mvp-1.1@" + "d" * 40 + "->mvp-2.1"
        cases = [
            ("DETECTED", None, {"resume_to": "PLANNED"}),
            ("DETECTED", None, {"evidence": []}),
            ("DETECTED", None, {"next_wake": "later"}),
        ]
        for state, frm, extra in cases:
            d = os.path.join(tempfile.mkdtemp(prefix="prop-forged2-"), "j")
            os.makedirs(d)
            rec = {"seq": 1, "key": k, "state": state, "from": frm, "resume_to": None, "evidence": {}, "next_wake": None, **extra}
            with open(os.path.join(d, f"00000001-{p.Journal._digest(k)}.json"), "w", encoding="utf-8") as f:
                __import__("json").dump(rec, f)
            with self.assertRaises(ValueError, msg=str(extra)):
                p.Journal(d).replay()

    def test_every_working_state_can_be_parked_resumed_or_superseded(self):
        for state in p.PARKABLE:
            for parked in ("HELD", "BLOCKED"):
                self.assertIn(state, p.TRANSITIONS[parked])
                self.assertIn(parked, p.TRANSITIONS[state], f"{state} can be parked")
            self.assertIn("SUPERSEDED", p.TRANSITIONS["HELD"])
            self.assertIn("SUPERSEDED", p.TRANSITIONS["BLOCKED"])
        k = "mvp-1.1@" + "e" * 40 + "->mvp-3.0"
        for s in ["DETECTED", "PLANNED", "GENERATED", "CI_PENDING", "CI_RED", "HELD"]:
            self.j.append(k, s)
        self.j.append(k, "CI_RED")  # back to exactly where it was parked
        self.j.append(k, "REPAIRING")
        self.j.append(k, "BLOCKED")
        self.j.append(k, "SUPERSEDED")
        self.assertEqual(self.j.state_of(k), "SUPERSEDED")

    def test_the_dag_reader_fails_closed_on_indentation_junk_and_second_fences(self):
        real = DAG_TEXT
        self.assertEqual(sorted(p.parse_dag(real)), ["mvp-1.0", "mvp-1.1", "mvp-1.2", "mvp-2.0", "mvp-2.1", "mvp-3.0"])
        cases = {
            "a tab indented header": real.replace("  mvp-2.1:\n", "\tmvp-2.1:\n", 1),
            "a one-space header": real.replace("  mvp-2.0:\n", " mvp-2.0:\n", 1),
            "a six-space field": real.replace(
                "    source_branch: mvp-1.1          # created", "      source_branch: mvp-1.1          # created", 1
            ),
            "junk after a value": real.replace("    branch_exists: true", "    branch_exists: true junk", 1),
            "an unindented junk line": real.replace("  mvp-2.1:\n", "garbage line\n  mvp-2.1:\n", 1),
            "a second yaml fence": "```yaml\nnodes:\n  mvp-9.9:\n    kind: release_version\n```\n\n" + real,
        }
        for name, text in cases.items():
            if text == real:
                self.fail(f"the fixture edit for {name!r} changed nothing")
            with self.assertRaises(p.DagError, msg=name):
                p.parse_dag(text)
