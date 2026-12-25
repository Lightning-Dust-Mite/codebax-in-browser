"""Offline tests for replay.py on throwaway git repositories under a fresh temp directory: no network, no API, no write to this project."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
import unittest.mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import replay as rp  # noqa: E402
from test_propagation import DAG_TEXT, ENV, Repo  # noqa: E402

T0 = 1_700_000_000


class Dated(Repo):
    """A scratch repository whose commits carry explicit committer times (the replay reconstructs the source tip as of each sync)."""

    def dcommit(self, branch, parents, when):
        self.n += 1
        env = {**ENV, "GIT_COMMITTER_DATE": f"{when} +0000", "GIT_AUTHOR_DATE": f"{when} +0000"}
        args = ["git", "-C", self.path, "commit-tree", self._empty_tree(), "-m", f"c{self.n}"]
        for par in parents:
            args += ["-p", par]
        sha = subprocess.run(args, env=env, capture_output=True, text=True, check=True).stdout.strip()
        self.git("update-ref", f"refs/remotes/origin/{branch}", sha)
        return sha


def refs(repo: Repo) -> str:
    return repo.git("for-each-ref", "--format=%(refname) %(objectname)")


def history(test, omit: tuple[str, ...] = ()) -> Dated:
    """mvp-1.1: a-b-c (times T0, T0+10, T0+20). mvp-2.0 synced b at T0+15 and c at T0+25; each was the source tip at that moment."""
    r = Dated(test)
    a = r.dcommit("mvp-1.1", [], T0)
    b = r.dcommit("mvp-1.1", [a], T0 + 10)
    c = r.dcommit("mvp-1.1", [b], T0 + 20)
    base = r.dcommit("mvp-2.0", [], T0 + 1)
    m1 = r.dcommit("mvp-2.0", [base, b], T0 + 15)
    r.dcommit("mvp-2.0", [m1, c], T0 + 25)
    for branch in ("mvp-2.1", "mvp-3.0"):
        if branch not in omit:  # a branch that was never created (no ref is ever deleted in these fixtures)
            r.dcommit(branch, [c], T0 + 40)
    return r


def fresh() -> str:
    return os.path.join(tempfile.mkdtemp(prefix="replay-test-"), "scratch")  # the directory itself does not exist yet


class Replay(unittest.TestCase):
    def test_syncs_of_the_then_tip_are_planned_with_the_same_key_and_leave_the_target_clean(self):
        r = history(self)
        out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual((out["syncs"], out["at_tip"], out["same_key"], out["clean_after"]), (2, 2, 2, 2))
        self.assertEqual((out["stale"], out["indeterminate"], out["planner_errors"]), (0, 0, []))

    def test_a_sync_of_an_older_commit_than_the_tip_then_is_a_counted_divergence(self):
        r = Dated(self)
        a = r.dcommit("mvp-1.1", [], T0)
        b = r.dcommit("mvp-1.1", [a], T0 + 10)
        r.dcommit("mvp-1.1", [b], T0 + 20)  # c exists before the sync of b below
        base = r.dcommit("mvp-2.0", [], T0 + 1)
        r.dcommit("mvp-2.0", [base, b], T0 + 25)  # a human synced b although c was already the tip
        r.dcommit("mvp-2.1", [r.tip("mvp-1.1")], T0 + 40)
        r.dcommit("mvp-3.0", [r.tip("mvp-1.1")], T0 + 40)
        out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual((out["syncs"], out["stale"], out["at_tip"], out["planner_errors"]), (1, 1, 0, []))
        self.assertEqual(out["stale_examples"][0]["synced"], b[:12])
        self.assertNotEqual(out["stale_examples"][0]["tip_then"], b[:12])

    def test_a_sync_with_no_source_commit_before_it_is_indeterminate_not_judged(self):
        r = Dated(self)
        a = r.dcommit("mvp-1.1", [], T0 + 100)
        base = r.dcommit("mvp-2.0", [], T0)
        r.dcommit("mvp-2.0", [base, a], T0 + 5)  # dated before every source commit (clock skew)
        r.dcommit("mvp-2.1", [a], T0 + 200)
        r.dcommit("mvp-3.0", [a], T0 + 200)
        out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual((out["syncs"], out["indeterminate"], out["at_tip"], out["stale"]), (1, 1, 0, 0))

    def test_the_source_repository_is_not_written(self):
        r = history(self)
        before = refs(r)
        rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual(refs(r), before)

    def test_an_inherited_git_dir_cannot_redirect_the_writes_to_the_source(self):
        r = history(self)
        before = refs(r)
        old = os.environ.get("GIT_DIR")
        os.environ["GIT_DIR"] = os.path.join(r.path, ".git")
        try:
            rp.replay(r.path, fresh(), DAG_TEXT)
        finally:
            if old is None:
                del os.environ["GIT_DIR"]
            else:
                os.environ["GIT_DIR"] = old
        self.assertEqual(refs(r), before)

    def test_the_git_environment_is_scrubbed(self):
        old = {k: os.environ.get(k) for k in ("GIT_DIR", "GIT_WORK_TREE", "GIT_OBJECT_DIRECTORY")}
        os.environ.update({"GIT_DIR": "/x", "GIT_WORK_TREE": "/y", "GIT_OBJECT_DIRECTORY": "/z"})
        try:
            env = rp._env()
        finally:
            for k, v in old.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
        self.assertFalse(
            [k for k in env if k.startswith("GIT_") and k not in ("GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_TERMINAL_PROMPT")]
        )

    def test_a_path_that_looks_like_an_option_is_refused_and_nothing_is_created(self):
        r = history(self)
        cwd = os.getcwd()
        d = tempfile.mkdtemp(prefix="replay-cwd-")
        os.chdir(d)
        try:
            for bad in ("--origin=zz", "-x"):
                with self.assertRaises(ValueError):
                    rp.replay(r.path, bad, DAG_TEXT)
                with self.assertRaises(ValueError):
                    rp.replay(bad, fresh(), DAG_TEXT)
            self.assertEqual(os.listdir(d), [])
        finally:
            os.chdir(cwd)

    def test_a_merge_of_something_that_is_not_the_source_is_skipped_not_judged(self):
        r = history(self)
        feature = r.dcommit("feature", [], T0 + 5)
        r.dcommit("mvp-2.1", [r.tip("mvp-2.1"), feature], T0 + 50)
        out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual((out["syncs"], out["skipped"]), (2, 1))

    def test_a_merge_that_belongs_to_the_sources_own_history_is_not_a_sync_into_the_target(self):
        r = Dated(self)
        a = r.dcommit("mvp-1.1", [], T0)
        old = r.dcommit("mvp-1.0", [], T0 + 1)  # an earlier version, synced INTO the source itself
        m = r.dcommit("mvp-1.1", [a, old], T0 + 5)
        c = r.dcommit("mvp-1.1", [m], T0 + 20)
        r.dcommit("mvp-2.0", [m], T0 + 6)  # the target branched from the source: m is in its first-parent history
        r.dcommit("mvp-2.1", [c], T0 + 40)
        r.dcommit("mvp-3.0", [c], T0 + 40)
        out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual((out["syncs"], out["stale"], out["at_tip"]), (0, 0, 0))
        self.assertEqual(out["skipped"], 3)  # the shared merge is in each of the three targets' first-parent history

    def pr_style(self, sync_at: int, extra_source_at: int | None = None):
        """mvp-2.1 is synced the way GitHub does it: a PR head that merges the source tip into the branch, then a merge of that head."""
        r = Dated(self)
        a = r.dcommit("mvp-1.1", [], T0)
        b = r.dcommit("mvp-1.1", [a], T0 + 10)
        if extra_source_at is not None:
            r.dcommit("mvp-1.1", [b], extra_source_at)
        base = r.dcommit("mvp-2.1", [], T0 + 1)
        head = r.dcommit("pr", [base, b], T0 + 12)  # the PR head: a merge of the source commit b into the branch
        r.dcommit("mvp-2.1", [base, head], sync_at)  # the merge commit GitHub makes: second parent is the PR head, not a source commit
        tip = r.tip("mvp-1.1")
        r.dcommit("mvp-2.0", [tip], T0 + 100)
        r.dcommit("mvp-3.0", [tip], T0 + 100)
        return r

    def test_a_pull_request_style_sync_is_recognised_through_the_pr_head(self):
        out = rp.replay(self.pr_style(T0 + 15).path, fresh(), DAG_TEXT)
        self.assertEqual((out["syncs"], out["at_tip"], out["stale"], out["clean_after"]), (1, 1, 0, 1))

    def test_a_pull_request_style_sync_of_an_older_commit_is_counted_stale(self):
        out = rp.replay(self.pr_style(T0 + 30, extra_source_at=T0 + 20).path, fresh(), DAG_TEXT)
        self.assertEqual((out["syncs"], out["stale"], out["at_tip"]), (1, 1, 0))

    def test_a_pull_request_that_merges_no_source_commit_is_not_a_sync(self):
        r = Dated(self)
        a = r.dcommit("mvp-1.1", [], T0)
        base = r.dcommit("mvp-2.1", [], T0 + 1)
        f1 = r.dcommit("feature", [], T0 + 2)
        head = r.dcommit("pr", [base, f1], T0 + 3)  # a two-parent head, but neither parent is a source commit
        r.dcommit("mvp-2.1", [base, head], T0 + 5)
        r.dcommit("mvp-2.0", [a], T0 + 6)
        r.dcommit("mvp-3.0", [a], T0 + 6)
        out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual((out["syncs"], out["skipped"]), (0, 1))

    def test_a_merge_of_a_commit_the_target_already_holds_is_skipped(self):
        r = history(self)
        a = r.git("rev-parse", "refs/remotes/origin/mvp-1.1~2")
        r.dcommit("mvp-3.0", [r.tip("mvp-3.0"), a], T0 + 50)  # `a` is already an ancestor of the target's first parent
        out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual((out["syncs"], out["skipped"]), (2, 1))

    def test_an_existing_scratch_directory_or_a_missing_parent_is_refused(self):
        r = history(self)
        with self.assertRaises(ValueError):
            rp.replay(r.path, tempfile.mkdtemp(prefix="replay-test-"), DAG_TEXT)
        with self.assertRaises(ValueError):
            rp.replay(r.path, os.path.join(tempfile.mkdtemp(prefix="replay-test-"), "no", "scratch"), DAG_TEXT)

    def test_a_missing_ref_is_refused(self):
        r = history(self, omit=("mvp-3.0",))  # mvp-3.0 was never created
        with self.assertRaises(ValueError):
            rp.replay(r.path, fresh(), DAG_TEXT)

    def test_the_planners_own_git_reads_get_the_scrubbed_environment(self):
        r = history(self)
        seen = []

        def recording(cmd, **kwargs):
            seen.append((cmd, kwargs.get("env")))
            return subprocess.run(cmd, **kwargs)

        old = os.environ.get("GIT_DIR")
        os.environ["GIT_DIR"] = os.path.join(r.path, ".git")
        try:
            scratch = fresh()
            rp.replay(r.path, scratch, DAG_TEXT, runner=recording)
        finally:
            if old is None:
                del os.environ["GIT_DIR"]
            else:
                os.environ["GIT_DIR"] = old
        planner_calls = [(c, e) for c, e in seen if c[:3] == ["git", "-C", os.path.abspath(scratch)]]
        self.assertGreater(len(planner_calls), 0)
        for cmd, env in planner_calls:
            self.assertIsNotNone(env, cmd)
            self.assertEqual(
                [k for k in env if k.startswith("GIT_") and k not in ("GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_TERMINAL_PROMPT")],
                [],
                cmd,
            )
            self.assertEqual(env["GIT_CONFIG_GLOBAL"], os.devnull)

    def test_an_ancestry_command_that_fails_is_an_error_not_a_skip(self):
        r = history(self)
        self.assertTrue(
            rp._ancestor(r.path, r.git("rev-parse", "refs/remotes/origin/mvp-1.1~1"), r.git("rev-parse", "refs/remotes/origin/mvp-1.1"))
        )
        self.assertFalse(
            rp._ancestor(r.path, r.git("rev-parse", "refs/remotes/origin/mvp-1.1"), r.git("rev-parse", "refs/remotes/origin/mvp-1.1~1"))
        )
        with self.assertRaises(RuntimeError):
            rp._ancestor(r.path, "0" * 40, "1" * 40)  # unknown objects: git exits 128, which is not "no"


class Shapes(unittest.TestCase):
    """Outer-then-inner parent identities: every merge on a target's first-parent line is counted in exactly one shape."""

    def base(self):
        r = Dated(self)
        a = r.dcommit("mvp-1.1", [], T0)
        b = r.dcommit("mvp-1.1", [a], T0 + 10)
        return r, a, b

    def finish(self, r, source_tip):
        for br in ("mvp-2.0", "mvp-2.1", "mvp-3.0"):
            if br not in r.git("for-each-ref", "--format=%(refname)", "refs/remotes/origin/"):
                r.dcommit(br, [source_tip], T0 + 100)

    def test_direct_and_pr_head_are_counted_apart_with_exact_identities(self):
        r, a, b = self.base()
        t0 = r.dcommit("mvp-2.0", [], T0 + 1)
        m_direct = r.dcommit("mvp-2.0", [t0, a], T0 + 5)  # direct: outer parent 2 is a source commit
        head = r.dcommit("pr", [m_direct, b], T0 + 12)  # PR head: first parent downstream, second parent a source commit
        m_pr = r.dcommit("mvp-2.0", [m_direct, head], T0 + 15)
        self.finish(r, b)
        out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual((out["shapes"]["direct"], out["shapes"]["pr_head"], out["syncs"]), (1, 1, 2))
        self.assertEqual(out["by_shape"]["direct"]["at_tip"] + out["by_shape"]["direct"]["stale"], 1)
        self.assertEqual(out["by_shape"]["pr_head"]["at_tip"], 1)
        ex = out["shape_examples"]["pr_head"][0]
        self.assertEqual((ex["merge"], ex["outer"], ex["inner"], ex["synced"]), (m_pr, [m_direct, head], [m_direct, b], b))
        self.assertEqual(out["shape_examples"]["direct"][0]["outer"], [t0, a])

    def test_an_inner_merge_of_two_source_commits_is_ambiguous_and_not_judged(self):
        r, a, b = self.base()
        t0 = r.dcommit("mvp-2.0", [], T0 + 1)
        head = r.dcommit("pr", [a, b], T0 + 12)  # both inner parents are source commits: which one was synced?
        r.dcommit("mvp-2.0", [t0, head], T0 + 15)
        self.finish(r, b)
        out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual((out["shapes"]["ambiguous"], out["syncs"], out["at_tip"]), (1, 0, 0))
        self.assertEqual(out["shape_examples"]["ambiguous"][0]["inner"], [a, b])

    def test_an_octopus_merge_is_unknown_and_not_judged(self):
        r, a, b = self.base()
        t0 = r.dcommit("mvp-2.0", [], T0 + 1)
        r.dcommit("mvp-2.0", [t0, a, b], T0 + 15)
        self.finish(r, b)
        out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual((out["shapes"]["unknown"], out["syncs"]), (1, 0))

    def test_a_pr_head_built_on_an_older_target_commit_is_anchored(self):
        r, a, b = self.base()
        t0 = r.dcommit("mvp-2.0", [], T0 + 1)
        t1 = r.dcommit("mvp-2.0", [t0, a], T0 + 3)  # the target moves on after the PR branch was cut
        head = r.dcommit("pr", [t0, b], T0 + 12)  # first parent t0 is an ANCESTOR of the outer first parent t1: anchored
        r.dcommit("mvp-2.0", [t1, head], T0 + 15)
        self.finish(r, b)
        out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual((out["shapes"]["pr_head"], out["shapes"]["unanchored_pr_head"]), (1, 0))
        self.assertEqual(out["by_shape"]["pr_head"]["at_tip"], 1)

    def test_a_pr_head_built_on_an_unrelated_branch_is_unanchored_and_not_judged(self):
        r, a, b = self.base()
        t0 = r.dcommit("mvp-2.0", [], T0 + 1)
        stray = r.dcommit("stray", [], T0 + 2)  # a root that is not in the target's history
        head = r.dcommit("pr", [stray, b], T0 + 12)  # second parent is a source commit, first parent is not on the target lineage
        r.dcommit("mvp-2.0", [t0, head], T0 + 15)
        self.finish(r, b)
        out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual((out["shapes"]["unanchored_pr_head"], out["shapes"]["pr_head"], out["syncs"], out["at_tip"]), (1, 0, 0, 0))
        self.assertEqual(out["shape_examples"]["unanchored_pr_head"][0]["inner"], [stray, b])

    def test_an_unanchored_pr_head_alone_makes_an_otherwise_clean_replay_incomplete(self):
        r, a, b = self.base()
        t0 = r.dcommit("mvp-2.0", [], T0 + 1)
        good = r.dcommit("mvp-2.0", [t0, a], T0 + 5)  # one judged sync of `a`, so only the unanchored shape can change the exit code
        stray = r.dcommit("stray", [], T0 + 2)
        head = r.dcommit("pr", [stray, b], T0 + 16)
        r.dcommit("mvp-2.0", [good, head], T0 + 17)
        self.finish(r, b)
        self.assertEqual(CommandLine().run_cli(r, fresh()).returncode, 3)

    def test_by_shape_denominators_reconcile_even_when_the_planner_errors(self):
        r = history(self)
        with unittest.mock.patch.object(rp.p, "shadow_plan", return_value={"items": []}):
            out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual(len(out["planner_errors"]), out["syncs"])
        for shape in ("direct", "pr_head"):
            d = out["by_shape"][shape]
            self.assertEqual(d["at_tip"] + d["stale"] + d["indeterminate"] + d["planner_error"], out["shapes"][shape])
        self.assertEqual(sum(out["by_shape"][k]["planner_error"] for k in ("direct", "pr_head")), out["syncs"])

    def test_a_pull_request_that_does_not_merge_the_source_is_not_a_source_merge(self):
        r, a, b = self.base()
        t0 = r.dcommit("mvp-2.0", [], T0 + 1)
        f = r.dcommit("feature", [], T0 + 2)
        head = r.dcommit("pr", [t0, f], T0 + 3)
        r.dcommit("mvp-2.0", [t0, head], T0 + 5)
        self.finish(r, b)
        out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual((out["shapes"]["not_source"], out["syncs"], out["skipped"]), (1, 0, 1))

    def test_ambiguous_or_unknown_shapes_make_the_command_exit_three(self):
        r, a, b = self.base()
        t0 = r.dcommit("mvp-2.0", [], T0 + 1)
        good = r.dcommit("mvp-2.0", [t0, b], T0 + 15)  # one judged at-tip sync so that only the odd shape can change the exit code
        r.dcommit("mvp-2.0", [good, a, b], T0 + 16)  # an octopus
        self.finish(r, b)
        res = CommandLine().run_cli(r, fresh())
        self.assertEqual(res.returncode, 3, res.stdout)

    def test_every_merge_is_counted_in_exactly_one_shape(self):
        r = history(self)
        out = rp.replay(r.path, fresh(), DAG_TEXT)
        self.assertEqual(sum(out["shapes"].values()), out["syncs"] + out["skipped"] + out["shapes"]["ambiguous"] + out["shapes"]["unknown"])


class CommandLine(unittest.TestCase):
    def run_cli(self, r, scratch):
        dag = os.path.join(tempfile.mkdtemp(prefix="replay-dag-"), "VERSION-DAG.md")
        with open(dag, "w", encoding="utf-8") as f:
            f.write(DAG_TEXT)
        return subprocess.run(
            [sys.executable, os.path.join(os.path.dirname(__file__), "replay.py"), "--repo", r.path, "--scratch", scratch, "--dag", dag],
            capture_output=True,
            text=True,
            env=ENV,
            stdin=subprocess.DEVNULL,
        )

    def test_exit_zero_only_when_nothing_diverged(self):
        res = self.run_cli(history(self), fresh())
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(res.stdout)["at_tip"], 2)

    def test_a_stale_sync_exits_one(self):
        r = Dated(self)
        a = r.dcommit("mvp-1.1", [], T0)
        b = r.dcommit("mvp-1.1", [a], T0 + 10)
        r.dcommit("mvp-1.1", [b], T0 + 20)
        base = r.dcommit("mvp-2.0", [], T0 + 1)
        r.dcommit("mvp-2.0", [base, b], T0 + 25)
        r.dcommit("mvp-2.1", [r.tip("mvp-1.1")], T0 + 40)
        r.dcommit("mvp-3.0", [r.tip("mvp-1.1")], T0 + 40)
        self.assertEqual(self.run_cli(r, fresh()).returncode, 1)

    def test_nothing_judged_is_not_a_pass(self):
        r = Dated(self)  # no sync at all
        a = r.dcommit("mvp-1.1", [], T0)
        for b in ("mvp-2.0", "mvp-2.1", "mvp-3.0"):
            r.dcommit(b, [a], T0 + 1)
        self.assertEqual(self.run_cli(r, fresh()).returncode, 3)

    def test_an_indeterminate_sync_is_not_a_pass(self):
        r = Dated(self)
        a = r.dcommit("mvp-1.1", [], T0 + 100)
        base = r.dcommit("mvp-2.0", [], T0)
        r.dcommit("mvp-2.0", [base, a], T0 + 5)  # dated before every source commit
        r.dcommit("mvp-2.1", [a], T0 + 200)
        r.dcommit("mvp-3.0", [a], T0 + 200)
        self.assertEqual(self.run_cli(r, fresh()).returncode, 3)

    def test_a_missing_dag_file_exits_two_not_one(self):
        r = history(self)
        res = subprocess.run(
            [
                sys.executable,
                os.path.join(os.path.dirname(__file__), "replay.py"),
                "--repo",
                r.path,
                "--scratch",
                fresh(),
                "--dag",
                "/nonexistent/dag.md",
            ],
            capture_output=True,
            text=True,
            env=ENV,
            stdin=subprocess.DEVNULL,
        )
        self.assertEqual(res.returncode, 2, res.stderr)
        self.assertIn("error", json.loads(res.stdout))

    def test_a_failed_replay_exits_two_not_one(self):
        r = history(self)
        d = tempfile.mkdtemp(prefix="replay-test-")  # exists: refused
        self.assertEqual(self.run_cli(r, d).returncode, 2)


if __name__ == "__main__":
    unittest.main()
