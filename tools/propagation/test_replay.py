"""Offline tests for replay.py on throwaway git repositories under a fresh temp directory: no network, no API, no write to this project."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import replay as rp  # noqa: E402
from test_propagation import DAG_TEXT, ENV, Repo  # noqa: E402


def refs(repo: Repo) -> str:
    return repo.git("for-each-ref", "--format=%(refname) %(objectname)")


def history(test) -> Repo:
    """mvp-1.1: a-b-c. mvp-2.0 synced b then c by merge commits; mvp-2.1 and mvp-3.0 hold the source tip (nothing to replay there)."""
    r = Repo(test)
    a = r.commit("mvp-1.1")
    b = r.commit("mvp-1.1", [a])
    c = r.commit("mvp-1.1", [b])
    base = r.commit("mvp-2.0", [])  # an independent root: both syncs are real two-parent merges
    r.commit("mvp-2.0", [base, b])
    r.commit("mvp-2.0", [r.tip("mvp-2.0"), c])
    r.commit("mvp-2.1", [c])
    r.commit("mvp-3.0", [c])
    return r


def fresh(r: Repo) -> str:
    return os.path.join(tempfile.mkdtemp(prefix="replay-test-"), "scratch")  # the directory itself does not exist yet


class Replay(unittest.TestCase):
    def test_every_recorded_sync_is_planned_with_the_same_key_and_leaves_the_target_clean(self):
        r = history(self)
        out = rp.replay(r.path, fresh(r), DAG_TEXT)
        self.assertEqual((out["syncs"], out["same_key"], out["clean_after"], out["diverged"]), (2, 2, 2, []))

    def test_the_source_repository_is_not_written(self):
        r = history(self)
        before = refs(r)
        rp.replay(r.path, fresh(r), DAG_TEXT)
        self.assertEqual(refs(r), before)

    def test_a_merge_of_something_that_is_not_the_source_is_skipped_not_judged(self):
        r = history(self)
        feature = r.commit("feature", [])  # a commit that is not on mvp-1.1
        r.commit("mvp-2.1", [r.tip("mvp-2.1"), feature])
        out = rp.replay(r.path, fresh(r), DAG_TEXT)
        self.assertEqual((out["syncs"], out["skipped"]), (2, 1))

    def test_a_merge_of_a_commit_the_target_already_holds_is_skipped(self):
        r = history(self)
        a = r.git("rev-parse", "refs/remotes/origin/mvp-1.1~2")
        r.commit("mvp-3.0", [r.tip("mvp-3.0"), a])  # `a` is already an ancestor of the target's first parent
        out = rp.replay(r.path, fresh(r), DAG_TEXT)
        self.assertEqual((out["syncs"], out["skipped"]), (2, 1))

    def test_an_existing_scratch_directory_is_refused(self):
        r = history(self)
        d = tempfile.mkdtemp(prefix="replay-test-")
        with self.assertRaises(ValueError):
            rp.replay(r.path, d, DAG_TEXT)

    def test_a_missing_ref_is_refused(self):
        r = history(self)
        r.git("update-ref", "-d", "refs/remotes/origin/mvp-3.0")
        with self.assertRaises(ValueError):
            rp.replay(r.path, fresh(r), DAG_TEXT)

    def test_the_command_line_prints_json_and_exits_zero_when_nothing_diverges(self):
        r = history(self)
        dag = os.path.join(tempfile.mkdtemp(prefix="replay-dag-"), "VERSION-DAG.md")
        with open(dag, "w", encoding="utf-8") as f:
            f.write(DAG_TEXT)
        scratch = fresh(r)
        res = subprocess.run(
            [sys.executable, os.path.join(os.path.dirname(__file__), "replay.py"), "--repo", r.path, "--scratch", scratch, "--dag", dag],
            capture_output=True,
            text=True,
            env=ENV,
            stdin=subprocess.DEVNULL,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(res.stdout)["syncs"], 2)


if __name__ == "__main__":
    unittest.main()
