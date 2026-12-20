"""Tests of the disk reclaim (CIB-153): a real throwaway git repository (bare origin, main checkout, sibling worktrees) in a tmp dir,
injected process table, free-space counter and clock. Nothing here touches ~/lightning-dust-mite, ~/.cache or the real disk gate."""

import json
import os
import plistlib
import shutil
import signal
import subprocess
import tempfile
import time
import unittest
from collections.abc import Callable
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from typing import Any, cast
from unittest import mock
from xml.etree import ElementTree as ET

import host_guard
import reclaim

GIT_ENV = {
    "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid",
    "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull,
}  # fmt: skip
GIB = reclaim.GIB


def git(cwd: Path, *args: str) -> str:
    r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, env={**os.environ, **GIT_ENV}, check=True)
    return r.stdout.strip()


class Fixture(unittest.TestCase):
    def setUp(self) -> None:
        self._env = {k: os.environ.get(k) for k in GIT_ENV}
        os.environ.update(GIT_ENV)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve() / "ldm"
        self.root.mkdir()
        self.home = Path(self.tmp.name).resolve() / "home"
        self.audit = self.home / "audit.jsonl"
        origin = Path(self.tmp.name).resolve() / "origin.git"
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(origin)], check=True)
        self.repo = self.root / "codebax-in-browser-repo"
        subprocess.run(["git", "clone", "-q", str(origin), str(self.repo)], check=True, capture_output=True)
        git(self.repo, "checkout", "-q", "-b", "main")
        (self.repo / "README").write_text("x\n")
        git(self.repo, "add", "README")
        git(self.repo, "commit", "-q", "-m", "init")
        git(self.repo, "push", "-q", "origin", "main")
        self.lane_home = Path(self.tmp.name).resolve() / "lane"  # never the real ~/.cache/codebax-lane
        self._lane_env = os.environ.get("CODEBAX_LANE_HOME")
        os.environ["CODEBAX_LANE_HOME"] = str(self.lane_home)
        self.free = 0
        self.live: set[str] = set()
        self.t = 1000.0

    def tearDown(self) -> None:
        if self._lane_env is None:
            os.environ.pop("CODEBAX_LANE_HOME", None)
        else:
            os.environ["CODEBAX_LANE_HOME"] = self._lane_env
        for k, v in self._env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def wt(self, name: str, *, age: float = 0.0, parent: Path | None = None) -> Path:
        path = (parent or self.root) / name
        git(self.repo, "worktree", "add", "-q", "-b", f"b-{name}", str(path), "main")
        os.utime(path, (1_000_000 + age, 1_000_000 + age))
        return path

    def commit_unpushed(self, path: Path) -> None:
        (path / "new.txt").write_text("n")
        git(path, "add", "new.txt")
        git(path, "commit", "-q", "-m", "local only")

    def classes(self, **kw: object) -> dict[str, str]:
        rep = reclaim.classify(self.repo, self.root, busy=lambda: set(self.live), **kw)  # type: ignore[arg-type]
        return {Path(w.path).name: w.cls for w in rep.classified}

    def clock(self) -> float:
        return self.t

    def run_apply(self, **kw: object) -> dict[str, object]:
        args: dict[str, object] = {
            "execute": True, "audit_log": self.audit, "busy": lambda: set(self.live), "free": lambda: self.free, "clock": self.clock,
            "target_bytes": 110 * GIB,
        }  # fmt: skip
        return reclaim.apply(self.repo, self.root, **{**args, **kw})  # type: ignore[arg-type]

    def audit_records(self) -> list[dict[str, object]]:
        return [json.loads(ln) for ln in self.audit.read_text().splitlines()] if self.audit.exists() else []


class Classification(Fixture):
    def test_each_class(self) -> None:
        self.wt("cbx-clean")
        self.wt("cbx-active")
        self.wt("cbx-dirty")
        self.wt("cbx-unpushed")
        self.wt("cbx-tick")
        self.wt("cbx-founder-test-1")
        self.wt("codebax-in-browser-repo-old")
        locked = self.wt("cbx-locked")
        git(self.repo, "worktree", "lock", str(locked))
        (self.root / "cbx-dirty" / "scratch.txt").write_text("u")
        self.commit_unpushed(self.root / "cbx-unpushed")
        self.live = {str(self.root / "cbx-active" / "apps" / "x")}
        self.assertEqual(
            self.classes(),
            {
                "cbx-clean": "RECLAIMABLE", "cbx-active": "KEEP_ACTIVE", "cbx-dirty": "KEEP_DIRTY", "cbx-unpushed": "KEEP_UNPUSHED",
                "cbx-tick": "KEEP_ACTIVE", "cbx-founder-test-1": "KEEP_ACTIVE", "codebax-in-browser-repo-old": "RECLAIMABLE",
                "cbx-locked": "KEEP_ACTIVE",
            },
        )  # fmt: skip

    def test_staged_change_and_stash_are_dirty(self) -> None:
        a = self.wt("cbx-a")
        self.wt("cbx-b")
        (a / "README").write_text("changed\n")
        git(a, "add", "README")
        self.assertEqual(self.classes(), {"cbx-a": "KEEP_DIRTY", "cbx-b": "RECLAIMABLE"})
        git(a, "stash", "-q")  # the stash list is shared by every worktree of the repository: everything is kept
        self.assertEqual(self.classes(), {"cbx-a": "KEEP_DIRTY", "cbx-b": "KEEP_DIRTY"})

    def test_ignored_secret_like_files_are_kept_but_node_modules_is_not(self) -> None:
        self.wt("cbx-plain")
        env = self.wt("cbx-env")
        key = self.wt("cbx-key")
        nm = self.wt("cbx-nm")
        for p in (env, key, nm):
            (p / ".gitignore").write_text(".env*\n*.pem\nnode_modules/\n")
            git(p, "add", ".gitignore")
            git(p, "commit", "-q", "-m", "ignore")
            git(p, "push", "-q", "origin", "HEAD:refs/heads/" + p.name)
        git(self.repo, "fetch", "-q", "origin")
        (env / ".env.local").write_text("S=1")
        (key / "deploy.pem").write_text("k")
        (nm / "node_modules" / "pkg").mkdir(parents=True)
        (nm / "node_modules" / "pkg" / "credentials.json").write_text("{}")
        self.assertEqual(
            self.classes(), {"cbx-plain": "RECLAIMABLE", "cbx-env": "KEEP_DIRTY", "cbx-key": "KEEP_DIRTY", "cbx-nm": "RECLAIMABLE"}
        )
        self.assertIn("ignored-sensitive", reclaim.is_clean(str(env), reclaim.run_git) or "")

    def test_ignored_secrets_pattern_is_kept(self) -> None:
        p = self.wt("cbx-sec")
        (p / ".gitignore").write_text("secrets*\n")
        git(p, "add", ".gitignore")
        git(p, "commit", "-q", "-m", "ignore")
        git(p, "push", "-q", "origin", "HEAD:refs/heads/cbx-sec")
        git(self.repo, "fetch", "-q", "origin")
        self.assertEqual(self.classes(), {"cbx-sec": "RECLAIMABLE"})
        (p / "secrets.json").write_text("{}")
        self.assertEqual(self.classes(), {"cbx-sec": "KEEP_DIRTY"})
        self.assertIn("ignored-sensitive", reclaim.is_clean(str(p), reclaim.run_git) or "")

    def test_missing_directory_and_out_of_scope_worktrees(self) -> None:
        gone = self.wt("cbx-gone")
        self.wt("scratch-other")  # not a campaign name
        elsewhere = Path(self.tmp.name).resolve() / "elsewhere"
        elsewhere.mkdir()
        self.wt("cbx-outside", parent=elsewhere)  # right name, not a child of the campaign root
        subprocess.run(["rm", "-rf", str(gone)], check=True)
        self.assertEqual(self.classes(), {"cbx-gone": "MISSING"})

    def test_unreadable_process_table_fails_closed(self) -> None:
        self.wt("cbx-a")

        def boom() -> set[str]:
            raise OSError("lsof failed")

        rep = reclaim.classify(self.repo, self.root, busy=boom)
        self.assertEqual([w.cls for w in rep.classified], ["KEEP_ACTIVE"])

    def test_head_must_be_an_ancestor_of_a_remote_ref_not_merely_a_branch_name(self) -> None:
        p = self.wt("cbx-a")
        self.commit_unpushed(p)
        git(p, "push", "-q", "origin", "HEAD:refs/heads/pushed")
        git(self.repo, "fetch", "-q", "origin")
        self.assertEqual(self.classes(), {"cbx-a": "RECLAIMABLE"})
        self.commit_unpushed_again(p)
        self.assertEqual(self.classes(), {"cbx-a": "KEEP_UNPUSHED"})

    def commit_unpushed_again(self, p: Path) -> None:
        (p / "again.txt").write_text("n")
        git(p, "add", "again.txt")
        git(p, "commit", "-q", "-m", "more")


class Apply(Fixture):
    def make(self, n: int) -> list[Path]:
        return [self.wt(f"cbx-w{i}", age=i) for i in range(n)]

    def test_dry_run_removes_nothing_and_logs_would_remove(self) -> None:
        ps = self.make(2)
        out = self.run_apply(execute=False)
        self.assertTrue(all(p.is_dir() for p in ps))
        self.assertEqual((out["removed"], out["executed"]), (2, False))
        self.assertEqual({r["event"] for r in self.audit_records()}, {"would_remove"})

    def test_execute_removes_oldest_first_and_audits_every_removal(self) -> None:
        ps = list(reversed(self.make(3)))  # created newest first by name order below, mtimes decide
        for i, p in enumerate(reversed(ps)):
            os.utime(p, (1_000_000 + 10 - i, 1_000_000 + 10 - i))  # cbx-w0 is the newest
        before = self.free
        out = self.run_apply()
        self.assertFalse(any(p.exists() for p in ps))
        recs = self.audit_records()
        self.assertEqual([Path(str(r["path"])).name for r in recs], ["cbx-w2", "cbx-w1", "cbx-w0"])
        self.assertEqual({r["event"] for r in recs}, {"removed"})
        for r in recs:
            self.assertEqual({"ts", "path", "branch", "head", "size_estimate", "measured_delta", "executed"} - set(r), set())
        self.assertEqual(out["removed"], 3)
        self.assertEqual(before, 0)

    def test_dirty_unpushed_active_worktrees_are_never_removed(self) -> None:
        dirty = self.wt("cbx-dirty")
        (dirty / "u.txt").write_text("u")
        unpushed = self.wt("cbx-unpushed")
        self.commit_unpushed(unpushed)
        active = self.wt("cbx-active")
        self.live = {str(active)}
        clean = self.wt("cbx-clean")
        self.run_apply()
        self.assertEqual([p.is_dir() for p in (dirty, unpushed, active, clean)], [True, True, True, False])
        self.assertTrue((dirty / "u.txt").exists())

    def test_worktree_made_dirty_after_classification_is_rechecked_and_kept(self) -> None:
        a, b = self.make(2)
        calls = {"n": 0}

        def sneaky(args: list[str], cwd: Path) -> tuple[int, str]:
            if args[0] == "status" and cwd == a:
                calls["n"] += 1
                if calls["n"] == 2:  # the re-check, after classification
                    (a / "late.txt").write_text("late")
            return reclaim.run_git(args, cwd)

        out = self.run_apply(git=sneaky)
        self.assertTrue(a.is_dir() and (a / "late.txt").exists())
        self.assertFalse(b.exists())
        self.assertEqual(out["skipped"], 1)
        skip = [r for r in self.audit_records() if r["event"] == "skip"]
        self.assertEqual([Path(str(r["path"])).name for r in skip], ["cbx-w0"])

    def test_ignored_secret_created_after_classification_is_rechecked_and_kept(self) -> None:
        a, b = self.make(2)
        for p in (a, b):
            (p / ".gitignore").write_text(".env*\n")
            git(p, "add", ".gitignore")
            git(p, "commit", "-q", "-m", "ignore")
            git(p, "push", "-q", "origin", "HEAD:refs/heads/" + p.name)
        git(self.repo, "fetch", "-q", "origin")
        calls = {"n": 0}

        def sneaky(args: list[str], cwd: Path) -> tuple[int, str]:
            if args[0] == "status" and cwd == a:
                calls["n"] += 1
                if calls["n"] == 2:  # the re-check, after classification
                    (a / ".env").write_text("S=1")
            return reclaim.run_git(args, cwd)

        out = self.run_apply(git=sneaky)
        self.assertTrue(a.is_dir() and (a / ".env").exists())
        self.assertFalse(b.exists())
        self.assertEqual(out["skipped"], 1)
        skip = [r for r in self.audit_records() if r["event"] == "skip"]
        self.assertEqual([Path(str(r["path"])).name for r in skip], ["cbx-w0"])
        self.assertIn("ignored-sensitive", str(skip[0]))

    def _detached_clean(self, name: str) -> Path:
        p = self.wt(name)
        git(p, "checkout", "-q", "--detach")
        return p

    def test_commit_landing_after_classification_keeps_the_detached_worktree(self) -> None:
        a = self._detached_clean("cbx-a")
        classified = git(a, "rev-parse", "HEAD")
        state = {"n": 0}

        def commit_after_classify(args: list[str], cwd: Path) -> tuple[int, str]:
            if args[0] == "status" and cwd == a:
                state["n"] += 1
                if state["n"] == 2:  # the pre-removal re-check: a commit lands between classify and removal
                    self.commit_unpushed(a)
            return reclaim.run_git(args, cwd)

        out = self.run_apply(git=commit_after_classify)
        self.assertTrue(a.is_dir())
        live = git(a, "rev-parse", "HEAD")
        self.assertNotEqual(live, classified)
        self.assertEqual(out["removed"], 0)
        rec = self.audit_records()[0]
        self.assertEqual((rec["event"], rec["head"], rec["live_head"]), ("skipped_head_moved", classified, live))

    def test_head_moved_to_a_commit_that_is_on_a_remote_is_still_removable(self) -> None:
        a = self._detached_clean("cbx-a")
        self.commit_unpushed(a)
        git(a, "push", "-q", "origin", "HEAD:refs/heads/moved")
        git(self.repo, "fetch", "-q", "origin")
        git(a, "reset", "-q", "--hard", "HEAD~1")  # classify sees the old, remote-contained HEAD
        state = {"n": 0}

        def advance(args: list[str], cwd: Path) -> tuple[int, str]:
            if args[0] == "status" and cwd == a:
                state["n"] += 1
                if state["n"] == 2:
                    git(a, "merge", "-q", "--ff-only", "origin/moved")
            return reclaim.run_git(args, cwd)

        self.run_apply(git=advance)
        self.assertFalse(a.exists())

    def test_worktree_locked_after_classification_is_kept(self) -> None:
        a = self.wt("cbx-a")
        state = {"n": 0}

        def lock_late(args: list[str], cwd: Path) -> tuple[int, str]:
            if args[0] == "status" and cwd == a:
                state["n"] += 1
                if state["n"] == 2:
                    git(self.repo, "worktree", "lock", str(a))
            return reclaim.run_git(args, cwd)

        out = self.run_apply(git=lock_late)
        self.assertTrue(a.is_dir())
        self.assertEqual(out["skipped"], 1)
        rec = self.audit_records()[0]
        self.assertEqual((rec["event"], rec["reason"]), ("skip", "worktree is locked"))  # our guard, not git's own refusal

    def test_process_started_after_classification_is_rechecked_and_kept(self) -> None:
        a, b = self.make(2)
        seen = {"n": 0}

        def busy() -> set[str]:
            seen["n"] += 1
            return {str(a)} if seen["n"] >= 2 else set()

        out = self.run_apply(busy=busy)
        self.assertTrue(a.is_dir())
        self.assertFalse(b.exists())
        self.assertEqual(out["skipped"], 1)

    def test_pushed_branch_deleted_remotely_before_removal_is_kept(self) -> None:
        a = self.wt("cbx-a")
        self.commit_unpushed(a)
        git(a, "push", "-q", "origin", "HEAD:refs/heads/tmp")
        git(self.repo, "fetch", "-q", "origin")
        state = {"n": 0}

        def gone_after_classify(args: list[str], cwd: Path) -> tuple[int, str]:
            if args[0] == "for-each-ref" and cwd == a:
                state["n"] += 1
                if state["n"] == 2:
                    git(self.repo, "update-ref", "-d", "refs/remotes/origin/tmp")
            return reclaim.run_git(args, cwd)

        self.run_apply(git=gone_after_classify)
        self.assertTrue(a.is_dir())

    def test_measured_delta_stops_at_target_and_counts_only_what_statvfs_shows(self) -> None:
        ps = self.make(5)
        self.free = 108 * GIB
        real = reclaim.run_git

        def freeing(args: list[str], cwd: Path) -> tuple[int, str]:
            rc, out = real(args, cwd)
            if args[:2] == ["worktree", "remove"] and rc == 0:
                self.free += GIB  # each removal frees 1 GiB as measured, whatever the files add up to
            return rc, out

        out = self.run_apply(git=freeing)
        self.assertEqual(out["stopped"], "target reached")
        self.assertEqual([p.exists() for p in ps], [False, False, True, True, True])  # 108 -> 110 GiB after two removals
        self.assertEqual(out["freed_measured"], 2 * GIB)
        self.assertEqual([r["measured_delta"] for r in self.audit_records()], [GIB, GIB])

    def test_zero_measured_delta_is_recorded_as_zero_not_the_size_estimate(self) -> None:
        p = self.wt("cbx-a")
        (p / "ignored.bin").write_bytes(b"x" * 4096)
        git(p, "add", "-f", "ignored.bin")
        git(p, "commit", "-q", "-m", "big")
        git(p, "push", "-q", "origin", "HEAD:refs/heads/big")
        git(self.repo, "fetch", "-q", "origin")
        out = self.run_apply()
        rec = self.audit_records()[0]
        self.assertGreaterEqual(int(str(rec["size_estimate"])), 4096)
        self.assertEqual((rec["measured_delta"], out["freed_measured"]), (0, 0))

    def test_already_at_target_does_nothing(self) -> None:
        p = self.wt("cbx-a")
        self.free = 120 * GIB
        out = self.run_apply()
        self.assertTrue(p.is_dir())
        self.assertEqual(out["stopped"], "target already met")
        self.assertEqual(self.audit_records(), [])

    def test_time_budget_stops_the_run(self) -> None:
        ps = self.make(4)
        ticks = iter(range(10_000))

        def clock() -> float:
            return float(next(ticks))  # every reading advances time by 1 s

        out = self.run_apply(clock=clock, budget_s=6.0)
        self.assertEqual(out["stopped"], "time budget")
        self.assertTrue(any(p.exists() for p in ps))
        self.assertLess(int(str(out["removed"])), 4)

    def test_removal_cap(self) -> None:
        ps = self.make(3)
        out = self.run_apply(max_removals=1)
        self.assertEqual((out["stopped"], [p.exists() for p in ps]), ("removal cap", [False, True, True]))

    def test_never_forces_and_a_refused_removal_is_audited_and_kept(self) -> None:
        a = self.wt("cbx-a")
        argvs: list[list[str]] = []

        def refusing(args: list[str], cwd: Path) -> tuple[int, str]:
            if args[:2] == ["worktree", "remove"]:
                argvs.append(args)
                return 1, ""
            return reclaim.run_git(args, cwd)

        self.run_apply(git=refusing)
        self.assertEqual(argvs, [["worktree", "remove", str(a)]])
        self.assertTrue(a.is_dir())
        self.assertEqual([r["event"] for r in self.audit_records()], ["remove_refused"])

    def test_audit_log_is_append_only(self) -> None:
        self.audit.parent.mkdir(parents=True)
        self.audit.write_text('{"event": "earlier"}\n')
        self.make(1)
        self.run_apply()
        lines = self.audit.read_text().splitlines()
        self.assertEqual((json.loads(lines[0])["event"], json.loads(lines[1])["event"]), ("earlier", "removed"))

    def test_main_checkout_and_other_paths_are_untouched(self) -> None:
        self.make(2)
        other = Path(self.tmp.name) / "other"
        other.mkdir()
        (other / "f").write_text("keep")
        self.run_apply()
        self.assertTrue(self.repo.is_dir() and (other / "f").exists())


class RateLimit(Fixture):
    def test_at_most_one_execute_per_thirty_minutes(self) -> None:
        p = self.wt("cbx-a")
        q = self.wt("cbx-b")
        kw = {"busy": lambda: set(), "free": lambda: self.free, "target_bytes": 110 * GIB}
        first = reclaim.reclaim_once(self.repo, self.root, home=self.home, now=5000.0, **kw)
        self.assertTrue(first["ran"])
        self.assertFalse(p.exists() and q.exists())
        r = self.wt("cbx-c")
        second = reclaim.reclaim_once(self.repo, self.root, home=self.home, now=5000.0 + 29 * 60, **kw)
        self.assertEqual(second["ran"], False)
        self.assertTrue(r.is_dir())
        third = reclaim.reclaim_once(self.repo, self.root, home=self.home, now=5000.0 + 30 * 60, **kw)
        self.assertTrue(third["ran"])
        self.assertFalse(r.exists())

    def test_a_preventive_target_passes_through_and_shares_the_same_rate_limit(self) -> None:
        self.wt("cbx-a")
        self.free = 112 * GIB
        kw = {"busy": lambda: set(), "free": lambda: self.free}
        # 112 GiB is above the default 110 GiB target (nothing to do) but below the 115 GiB preventive trigger.
        self.assertEqual(reclaim.PREVENTIVE_TRIGGER_BYTES, reclaim.TIER_BOUNDARY_BYTES + 15 * GIB)
        none = reclaim.reclaim_once(self.repo, self.root, home=self.home, now=9000.0 + 3600, **kw)
        self.assertEqual(none["stopped"], "target already met")
        shared = reclaim.reclaim_once(
            self.repo, self.root, home=self.home, now=9000.0 + 3600 + 60, target_bytes=reclaim.PREVENTIVE_TRIGGER_BYTES, **kw
        )
        self.assertEqual(shared, {"ran": False, "reason": "rate limited (1800 s)"})
        again = reclaim.reclaim_once(
            self.repo, self.root, home=self.home, now=9000.0 + 3600 + 1800, target_bytes=reclaim.PREVENTIVE_TRIGGER_BYTES, **kw
        )
        self.assertTrue(again["ran"])
        self.assertEqual(again["target"], reclaim.PREVENTIVE_TRIGGER_BYTES)
        self.assertEqual(again["removed"], 1)

    def test_a_corrupt_state_file_allows_a_run(self) -> None:
        self.home.mkdir(parents=True)
        (self.home / "reclaim-state.json").write_text("{not json")
        self.assertTrue(reclaim.due(self.home / "reclaim-state.json", 1.0))


class LaneProtection(Fixture):
    def jobs(self, **jobs: dict[str, object]) -> None:
        self.lane_home.mkdir(parents=True, exist_ok=True)
        (self.lane_home / "jobs.json").write_text(json.dumps({"version": 1, "jobs": jobs}))

    def test_cwd_of_a_paused_job_protects_even_though_lsof_sees_nothing(self) -> None:
        self.wt("cbx-cwd")
        self.wt("cbx-other")
        self.jobs(
            j={"name": "j", "cwd": str(self.root / "cbx-cwd"), "argv": ["node", "x.mjs"], "paused": True, "done": False, "status": "ready"}
        )
        rep = reclaim.classify(self.repo, self.root, busy=lambda: set())
        got = {Path(w.path).name: (w.cls, w.reason) for w in rep.classified}
        self.assertEqual(got["cbx-cwd"], ("KEEP_ACTIVE", "lane-job"))
        self.assertEqual(got["cbx-other"][0], "RECLAIMABLE")

    def test_cwd_inside_the_worktree_protects_it(self) -> None:
        self.wt("cbx-sub")
        self.jobs(j={"cwd": str(self.root / "cbx-sub" / "apps" / "x"), "argv": [], "done": False, "status": "retry"})
        self.assertEqual(self.classes()["cbx-sub"], "KEEP_ACTIVE")

    def test_ext_dir_deep_path_resolves_to_the_worktree_root(self) -> None:
        self.wt("cbx-ext-a")
        self.wt("cbx-bystander")
        deep = self.root / "cbx-ext-a" / "apps" / "extension" / ".output" / "chrome-mv3"
        self.jobs(
            j={"cwd": str(self.root / "cbx-bystander-not-a-worktree"), "argv": ["env", f"EXT_DIR={deep}", "node", "cli.mjs"], "done": False}
        )
        self.assertEqual(self.classes(), {"cbx-ext-a": "KEEP_ACTIVE", "cbx-bystander": "RECLAIMABLE"})

    def test_plain_absolute_argv_element_protects(self) -> None:
        self.wt("cbx-arg")
        self.jobs(j={"cwd": "/nonexistent", "argv": ["node", "x", str(self.root / "cbx-arg" / "out")], "done": False})
        self.assertEqual(self.classes()["cbx-arg"], "KEEP_ACTIVE")

    def test_done_job_does_not_protect(self) -> None:
        self.wt("cbx-done")
        self.jobs(j={"cwd": str(self.root / "cbx-done"), "argv": [f"EXT_DIR={self.root / 'cbx-done'}"], "done": True, "status": "done"})
        self.assertEqual(self.classes()["cbx-done"], "RECLAIMABLE")

    def test_unreadable_jobs_file_keeps_every_worktree_and_is_audited(self) -> None:
        a, b = self.wt("cbx-a"), self.wt("cbx-b")
        self.lane_home.mkdir(parents=True)
        (self.lane_home / "jobs.json").write_text("{not json")
        rep = reclaim.classify(self.repo, self.root, busy=lambda: set())
        self.assertEqual({(w.cls, w.reason) for w in rep.classified}, {("KEEP_ACTIVE", "lane-state-unreadable")})
        self.free = 0
        out = self.run_apply()
        self.assertTrue(a.is_dir() and b.is_dir())
        self.assertEqual(out["removed"], 0)
        self.assertEqual([r["event"] for r in self.audit_records()], ["lane_state_unreadable"])

    def test_wrong_shape_jobs_file_is_unreadable_too(self) -> None:
        self.wt("cbx-a")
        self.lane_home.mkdir(parents=True)
        (self.lane_home / "jobs.json").write_text(json.dumps({"jobs": ["x"]}))
        self.assertEqual(self.classes(), {"cbx-a": "KEEP_ACTIVE"})

    def test_missing_jobs_file_means_no_lane_protection(self) -> None:
        self.wt("cbx-a")
        self.assertFalse((self.lane_home / "jobs.json").exists())
        self.assertEqual(self.classes(), {"cbx-a": "RECLAIMABLE"})

    def test_job_registered_between_classify_and_apply_is_skipped_and_kept(self) -> None:
        a, b = self.wt("cbx-a", age=0), self.wt("cbx-b", age=1)
        seen = {"n": 0}

        def busy() -> set[str]:
            seen["n"] += 1
            if seen["n"] == 2:  # the second call is the pre-removal re-check of the first candidate: register the job right before it
                self.jobs(j={"cwd": str(a), "argv": [], "paused": True, "done": False})
            return set()

        out = self.run_apply(busy=busy)
        self.assertTrue(a.is_dir())
        self.assertFalse(b.exists())
        self.assertEqual(out["skipped"], 1)
        rec = [r for r in self.audit_records() if r["event"] == "skip"][0]
        self.assertEqual((rec["path"], rec["reason"]), (str(a), "lane-job"))

    def test_lane_file_unreadable_at_recheck_skips_the_removal(self) -> None:
        a = self.wt("cbx-a")

        seen = {"n": 0}

        def busy() -> set[str]:
            seen["n"] += 1
            if seen["n"] == 2:  # the pre-removal re-check
                self.lane_home.mkdir(parents=True, exist_ok=True)
                (self.lane_home / "jobs.json").write_text("garbage")
            return set()

        self.run_apply(busy=busy)
        self.assertTrue(a.is_dir())
        self.assertEqual([r["reason"] for r in self.audit_records() if r["event"] == "skip"], ["lane-state-unreadable"])

    def test_keep_marker_file_protects(self) -> None:
        self.wt("cbx-marked")
        self.wt("cbx-plain")
        (self.root / "cbx-marked" / ".lane-keep").write_text("")
        rep = reclaim.classify(self.repo, self.root, busy=lambda: set())
        got = {Path(w.path).name: (w.cls, w.reason) for w in rep.classified}
        self.assertEqual(got["cbx-marked"], ("KEEP_ACTIVE", "keep-marker"))
        self.assertEqual(got["cbx-plain"][0], "RECLAIMABLE")

    def test_marker_created_between_classify_and_apply_keeps_the_worktree(self) -> None:
        a = self.wt("cbx-a")

        seen = {"n": 0}

        def busy() -> set[str]:
            seen["n"] += 1
            if seen["n"] == 2:  # the pre-removal re-check
                (a / ".lane-keep").write_text("")
            return set()

        self.run_apply(busy=busy)
        self.assertTrue(a.is_dir())
        self.assertEqual([r["reason"] for r in self.audit_records() if r["event"] == "skip"], ["keep-marker"])


NOW = 1_800_000_000.0


def ps_line(pid: int, ppid: int, age_h: float, command: str) -> str:
    started = time.strftime("%a %b %d %H:%M:%S %Y", time.localtime(NOW - age_h * 3600))
    return f"{pid:>6} {ppid:>5} {started} {command}"


CHROME = (
    "/x/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing "
    "--user-data-dir=/var/folders/a/cbx-chrome-profile-AbC1 about:blank"
)


class Orphans(unittest.TestCase):
    root = Path("/nonexistent-root/ldm")

    def classify(self, lines: list[str], cwd: dict[int, str] | None = None, min_age: float = 6.0) -> list[reclaim.Orphan]:
        cwds = cwd or {}
        return reclaim.classify_orphans(
            "\n".join(lines), self.root, now=NOW, min_age_hours=min_age, cwd_of=lambda pid: cwds.get(pid), self_pid=-5
        )

    def test_old_reparented_chrome_profile_and_scoped_node_test_are_listed(self) -> None:
        got = self.classify(
            [
                ps_line(10, 1, 48, CHROME),
                ps_line(11, 1, 16, "/usr/local/bin/node --test --test-timeout=1000 a.test.mjs"),
            ],
            {11: "/private/tmp/rev-abc"},
        )
        self.assertEqual([(o.pid, o.kind) for o in got], [(10, "chrome-profile"), (11, "node-test")])

    def test_young_or_not_reparented_or_out_of_scope_are_not_listed(self) -> None:
        got = self.classify(
            [
                ps_line(10, 1, 1, CHROME),  # too young
                ps_line(11, 4242, 48, CHROME),  # has a live parent
                ps_line(12, 1, 48, "node --test x.test.mjs"),  # cwd unknown
                ps_line(13, 1, 48, "node --test x.test.mjs"),  # cwd is some other project
                ps_line(14, 1, 48, "node server.js"),  # not a test run
            ],
            {13: "/srv/other-project"},
        )
        self.assertEqual(got, [])

    def test_protected_profiles_ports_and_chrome_app_are_never_matched(self) -> None:
        protected = [
            "/x/chrome --user-data-dir=/srv/b/founder-test/chrome-profile-1",
            "/x/chrome --user-data-dir=/tmp/cbx-chrome-profile-q --remote-debugging-port=9333",
            "/x/chrome --user-data-dir=/tmp/cbx-chrome-profile-q --remote-debugging-port=9350",
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/tmp/cbx-chrome-profile-q",
            "/x/ms-playwright/chromium/chrome --user-data-dir=/tmp/cbx-chrome-profile-q",
            "/x/chrome --user-data-dir=/srv/b/other-profile",
        ]
        self.assertEqual(self.classify([ps_line(20 + i, 1, 99, c) for i, c in enumerate(protected)]), [])

    def test_node_test_in_a_campaign_worktree_is_listed_but_main_checkout_and_protected_are_not(self) -> None:
        r = reclaim._norm(str(self.root))
        lines = [ps_line(30 + i, 1, 20, "node --test t.mjs") for i in range(3)]
        cwds = {30: f"{r}/cbx-CIB-1-x/tools", 31: f"{r}/codebax-in-browser-repo/tools", 32: f"{r}/cbx-tick"}
        self.assertEqual([o.pid for o in self.classify(lines, cwds)], [30])


class ReapOrphan(unittest.TestCase):
    def setUp(self) -> None:
        self.line = ps_line(10, 1, 48, CHROME)
        pr = reclaim.parse_proc(self.line)
        assert pr is not None
        self.orphan = reclaim.Orphan(10, "chrome-profile", pr.started, 48.0, pr.command)
        self.sent: list[tuple[int, int]] = []

    def reap(self, ps_seq: list[str]) -> str:
        it = iter(ps_seq)
        last = {"v": ""}

        def ps_one(_pid: int) -> str:
            last["v"] = next(it, last["v"])
            return last["v"]

        return reclaim.reap_orphan(
            self.orphan,
            ps_one_fn=ps_one,
            kill=lambda pid, sig: self.sent.append((pid, sig)),
            sleep=lambda _s: None,
            grace_s=0.5,
            step_s=0.25,
        )

    def test_identity_mismatch_refuses_to_signal(self) -> None:
        reused = ps_line(10, 1, 0.1, "/usr/bin/vim notes.txt")  # pid reused by another command
        self.assertEqual(self.reap([reused]), "refused_identity_mismatch")
        self.assertEqual(self.sent, [])
        reparented = ps_line(10, 777, 48, CHROME)
        self.assertEqual(self.reap([reparented]), "refused_identity_mismatch")
        self.assertEqual(self.sent, [])

    def test_gone_process_is_not_signalled(self) -> None:
        self.assertEqual(self.reap([""]), "already_gone")
        self.assertEqual(self.sent, [])

    def test_sigterm_then_exit(self) -> None:
        self.assertEqual(self.reap([self.line, self.line, ""]), "terminated")
        self.assertEqual(self.sent, [(10, signal.SIGTERM)])

    def test_sigkill_after_grace_only_while_identity_holds(self) -> None:
        self.assertEqual(self.reap([self.line] * 4 + [""]), "killed")
        self.assertEqual(self.sent, [(10, signal.SIGTERM), (10, signal.SIGKILL)])
        self.sent.clear()
        reused = ps_line(10, 1, 0.1, "/usr/bin/vim")
        self.assertEqual(self.reap([self.line, self.line, reused]), "refused_identity_mismatch_before_sigkill")
        self.assertEqual(self.sent, [(10, signal.SIGTERM)])

    def test_dry_run_signals_nothing_and_execute_audits(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            log = Path(d) / "a.jsonl"
            rows = lambda: self.line  # noqa: E731
            out = reclaim.orphans(Path("/nonexistent-root/ldm"), ps_rows_fn=rows, now=NOW, audit_log=log)
            self.assertEqual([o["pid"] for o in out["orphans"]], [10])
            self.assertFalse(log.exists())
            out = reclaim.orphans(
                Path("/nonexistent-root/ldm"), execute=True, ps_rows_fn=rows, now=NOW, audit_log=log,
                ps_one_fn=lambda _p: "", kill=lambda *_a: None, sleep=lambda _s: None,
            )  # fmt: skip
            self.assertEqual(out["results"], {"10": "already_gone"})
            self.assertEqual(json.loads(log.read_text().splitlines()[0])["pid"], 10)


class DiskGateText(unittest.TestCase):
    def test_only_disk_gate_reasons_count(self) -> None:
        only = "REFUSE heavy | pressure=1   reason: disk gate: heavy refused in tier low   note: swap"
        mixed = "REFUSE heavy | p   reason: memory pressure high   reason: disk gate: heavy refused in tier low"
        self.assertTrue(reclaim.disk_gate_is_only_blocker(only))
        self.assertFalse(reclaim.disk_gate_is_only_blocker(mixed))
        self.assertFalse(reclaim.disk_gate_is_only_blocker("REFUSE heavy | p   reason: memory pressure high"))
        self.assertFalse(reclaim.disk_gate_is_only_blocker("REFUSE heavy | p"))


class HostCaches(Fixture):
    """CIB-158: the allowlisted host-cache categories. Runner, tool lookup and free-space counter are injected; no real command runs."""

    def setUp(self) -> None:
        super().setUp()
        self.ran: list[list[str]] = []
        self.freed: dict[str, int] = {}

    def runner(self, argv: list[str], timeout_s: float) -> tuple[int, str]:
        self.ran.append(argv)
        self.free += self.freed.get(argv[0] + " " + argv[1], 0)
        return 0, ""

    def run_caches(self, **kw: object) -> dict[str, object]:
        args: dict[str, object] = {
            "audit_log": self.audit, "runner": self.runner, "which": lambda t: f"/bin/{t}", "free": lambda: self.free, "clock": self.clock,
        }  # fmt: skip
        return reclaim.clean_host_caches(**{**args, **kw})  # type: ignore[arg-type]

    def test_dry_run_is_the_default_and_runs_nothing(self) -> None:
        out = self.run_caches()
        self.assertEqual(self.ran, [])
        self.assertFalse(out["executed"])
        self.assertEqual({c["status"] for c in out["categories"].values()}, {"would_run"})  # type: ignore[attr-defined]
        self.assertEqual({r["event"] for r in self.audit_records()}, {"host_cache"})

    def test_the_category_list_is_exactly_the_allowlist(self) -> None:
        cmds = {" ".join(c.argv) for c in reclaim.HOST_CACHES}
        self.assertEqual(
            cmds,
            {
                "brew cleanup", "docker image prune -f", "docker builder prune -f", "go clean -cache", "uv cache clean",
                "pre-commit clean", "npm cache clean --force",
            },
        )  # fmt: skip
        for c in reclaim.HOST_CACHES:
            self.assertEqual(reclaim.check_allowed(c.argv), c.argv)
            self.assertGreater(c.timeout_s, 0)

    def test_forbidden_commands_are_refused_and_never_run(self) -> None:
        for bad in (
            ["docker", "volume", "prune", "-f"], ["docker", "system", "prune", "-a"], ["docker", "image", "prune", "-a", "-f"],
            ["docker", "image", "prune", "-f", "-a"], ["rm", "-rf", "/tmp/x"], ["brew", "cleanup", "-s"], ["npm", "cache", "clean"],
            [], ["docker", "builder", "prune", "--all", "-f"],
        ):  # fmt: skip
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                reclaim.check_allowed(bad)
        with self.assertRaises(ValueError):  # the default runner re-checks before it spawns anything
            reclaim.run_cache_command(["docker", "volume", "prune", "-f"], 1.0)

    def test_no_category_executes_rm_or_a_path(self) -> None:
        for c in reclaim.HOST_CACHES:
            self.assertNotIn("rm", c.argv)
            self.assertTrue(all(not a.startswith(("/", "~")) for a in c.argv))

    def test_absent_tool_is_skipped(self) -> None:
        out = self.run_caches(execute=True, which=lambda t: None if t in ("docker", "go") else f"/bin/{t}")
        cats = out["categories"]
        self.assertEqual(cats["docker-dangling-images"]["status"], "skipped_tool_absent")  # type: ignore[index]
        self.assertEqual(cats["go-build-cache"]["status"], "skipped_tool_absent")  # type: ignore[index]
        self.assertNotIn("docker", {a[0] for a in self.ran} | {"go"} - {a[0] for a in self.ran})
        self.assertEqual({a[0] for a in self.ran}, {"brew", "uv", "pre-commit", "npm"})

    def test_measured_physical_delta_per_category_uses_the_free_space_counter(self) -> None:
        self.free = 90 * GIB
        self.freed = {"brew cleanup": 4 * GIB, "docker image": 3 * GIB, "docker builder": 1 * GIB}
        out = self.run_caches(execute=True)
        cats = out["categories"]
        self.assertEqual(cats["homebrew"]["measured_delta"], 4 * GIB)  # type: ignore[index]
        self.assertEqual(cats["docker-dangling-images"]["measured_delta"], 3 * GIB)  # type: ignore[index]
        self.assertEqual(cats["go-build-cache"]["measured_delta"], 0)  # type: ignore[index]
        self.assertEqual(out["freed_measured"], 8 * GIB)
        logged = {r["category"]: r["measured_delta"] for r in self.audit_records()}
        self.assertEqual(logged["homebrew"], 4 * GIB)

    def test_a_timeout_or_failure_is_recorded_and_the_next_category_still_runs(self) -> None:
        def runner(argv: list[str], timeout_s: float) -> tuple[int, str]:
            self.ran.append(argv)
            if argv[0] == "brew":
                raise subprocess.TimeoutExpired(argv, timeout_s)
            if argv[0] == "docker":
                return 1, "daemon not running"
            if argv[0] == "go":
                raise OSError("boom")
            return 0, ""

        out = self.run_caches(execute=True, runner=runner)
        st = {k: v["status"] for k, v in out["categories"].items()}  # type: ignore[attr-defined]
        self.assertEqual(
            (st["homebrew"], st["docker-build-cache"], st["go-build-cache"], st["npm-cache"]), ("timeout", "failed", "error", "ok")
        )
        self.assertEqual(len(self.ran), 7)

    def test_time_budget_skips_remaining_categories(self) -> None:
        def runner(argv: list[str], timeout_s: float) -> tuple[int, str]:
            self.ran.append(argv)
            self.t += 100.0
            return 0, ""

        out = self.run_caches(execute=True, runner=runner, budget_s=150.0)
        self.assertEqual(len(self.ran), 2)
        self.assertEqual(out["categories"]["npm-cache"]["status"], "skipped_budget")  # type: ignore[index]

    def test_only_restricts_the_categories(self) -> None:
        out = self.run_caches(execute=True, only=["uv-cache"])
        self.assertEqual(list(out["categories"]), ["uv-cache"])  # type: ignore[arg-type]
        self.assertEqual(self.ran, [["uv", "cache", "clean"]])

    def test_reclaim_once_cleans_caches_only_below_target_and_never_blocks_on_failure(self) -> None:
        p = self.wt("cbx-a")
        self.free = 112 * GIB
        cache_kw = {"runner": self.runner, "which": lambda t: f"/bin/{t}"}
        kw = {"busy": lambda: set(), "free": lambda: self.free, "host_caches": True, "cache_kw": cache_kw}
        above = reclaim.reclaim_once(self.repo, self.root, home=self.home, now=100.0, target_bytes=110 * GIB, **kw)
        self.assertEqual((self.ran, "host_caches" in above), ([], False))
        self.free = 90 * GIB
        self.freed = {"brew cleanup": 30 * GIB}
        below = reclaim.reclaim_once(self.repo, self.root, home=self.home, now=100.0 + 1800, target_bytes=110 * GIB, **kw)
        self.assertEqual(below["host_caches"]["freed_measured"], 30 * GIB)
        self.assertEqual(below["stopped"], "target already met")  # the caches alone met the target: the worktree is kept
        self.assertTrue(p.is_dir())

        def boom(argv: list[str], timeout_s: float) -> tuple[int, str]:
            raise RuntimeError("unexpected")

        self.free = 90 * GIB
        bad = {**kw, "cache_kw": {"runner": boom, "which": lambda t: f"/bin/{t}"}}
        failed = reclaim.reclaim_once(self.repo, self.root, home=self.home, now=100.0 + 3600, target_bytes=110 * GIB, **bad)
        self.assertTrue(failed["ran"])
        self.assertEqual(failed["removed"], 1)  # the worktree reclaim still ran
        self.assertFalse(p.exists())

    def test_reclaim_once_without_host_caches_runs_no_cache_command(self) -> None:
        self.free = 90 * GIB
        out = reclaim.reclaim_once(self.repo, self.root, home=self.home, now=1.0, busy=lambda: set(), free=lambda: self.free)
        self.assertNotIn("host_caches", out)

    def test_a_category_timeout_never_exceeds_the_remaining_shared_budget(self) -> None:
        seen: list[float] = []

        def runner(argv: list[str], timeout_s: float) -> tuple[int, str]:
            seen.append(timeout_s)
            self.t += 100.0
            return 0, ""

        self.run_caches(execute=True, runner=runner, budget_s=250.0)
        self.assertEqual(seen, [250.0, 150.0, 50.0])  # brew would get 600 s, docker 300 s: both clamped to what is left

    def test_the_default_runner_uses_a_scrubbed_env_and_an_absolute_executable(self) -> None:
        bindir = Path(self.tmp.name).resolve() / "bin"
        bindir.mkdir()
        tool = bindir / "uv"
        tool.write_text("#!/bin/sh\n")
        tool.chmod(0o755)
        env = {
            "PATH": f"relbin::{bindir}", "HOME": "/h", "TMPDIR": "/t", "LANG": "C", "DOCKER_HOST": "tcp://x", "DOCKER_CONTEXT": "c",
            "DOCKER_CONFIG": "/d", "GOCACHE": "/g", "UV_CACHE_DIR": "/u", "HTTPS_PROXY": "http://p", "http_proxy": "http://p",
        }  # fmt: skip
        calls: list[tuple[list[str], dict[str, str]]] = []

        def fake_run(cmd: list[str], **kw: Any) -> subprocess.CompletedProcess[str]:
            calls.append((cmd, kw["env"]))
            return subprocess.CompletedProcess(cmd, 0, "", "")

        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(reclaim.subprocess, "run", fake_run):
            self.assertEqual(reclaim.run_cache_command(["uv", "cache", "clean"], 5.0), (0, ""))
        self.assertEqual(calls[0][0], [str(tool), "cache", "clean"])
        self.assertEqual(calls[0][1], {"PATH": str(bindir), "HOME": "/h", "TMPDIR": "/t", "LANG": "C"})

    def test_a_tool_found_only_through_a_relative_or_empty_path_entry_is_absent(self) -> None:
        d = Path(self.tmp.name).resolve() / "cwd"
        d.mkdir()
        tool = d / "uv"
        tool.write_text("#!/bin/sh\n")
        tool.chmod(0o755)
        old = os.getcwd()
        os.chdir(d)
        try:
            for path in (".", "", ":", f":{d.parent}"):
                with self.subTest(path=path), mock.patch.dict(os.environ, {"PATH": path}, clear=True):
                    self.assertIsNone(reclaim.safe_which("uv"))
                    with self.assertRaises(FileNotFoundError):
                        reclaim.run_cache_command(["uv", "cache", "clean"], 1.0)
                    out = reclaim.clean_host_caches(
                        execute=True, audit_log=self.audit, runner=self.runner, free=lambda: 0, only=["uv-cache"]
                    )
                    self.assertEqual(out["categories"]["uv-cache"]["status"], "skipped_tool_absent")
        finally:
            os.chdir(old)
        self.assertEqual(self.ran, [])

    def test_main_host_cache_is_a_dry_run_by_default(self) -> None:
        with mock.patch.object(reclaim, "clean_host_caches", return_value={}) as spy, redirect_stdout(StringIO()):
            self.assertEqual(reclaim.main(["host-cache", "--audit-log", str(self.audit)]), 0)
            self.assertIs(spy.call_args.kwargs["execute"], False)
            reclaim.main(["host-cache", "--execute", "--audit-log", str(self.audit)], host_check=host_guard.allow_all)
            self.assertIs(spy.call_args.kwargs["execute"], True)


class Retention(Fixture):
    """CIB-158: idle-based retention. Only clean, remote-contained, unprotected, idle worktrees are candidates."""

    DAY = 86400.0

    def setUp(self) -> None:
        super().setUp()
        self.t = 1_000_000 + 30 * self.DAY

    def retain(self, execute: bool = True, idle_days: float = 7.0) -> dict[str, object]:
        return self.run_apply(execute=execute, target_bytes=reclaim.NO_TARGET_BYTES, min_idle_s=idle_days * self.DAY)

    def test_only_idle_reclaimable_worktrees_are_candidates_and_a_dry_run_removes_nothing(self) -> None:
        old = self.wt("cbx-old", age=0)
        new = self.wt("cbx-new", age=29 * self.DAY)
        dry = self.retain(execute=False)
        self.assertEqual((dry["candidates"], old.is_dir(), new.is_dir()), (1, True, True))
        done = self.retain()
        self.assertEqual((done["removed"], old.exists(), new.is_dir()), (1, False, True))

    def test_every_keep_class_survives_however_old(self) -> None:
        dirty = self.wt("cbx-dirty")
        (dirty / "scratch.txt").write_text("x")
        unpushed = self.wt("cbx-unpushed")
        self.commit_unpushed(unpushed)
        marked = self.wt("cbx-marked")
        (marked / ".lane-keep").write_text("")
        product = self.wt("cbx-v2-product")
        tick_wt = self.wt("cbx-tick")
        active = self.wt("cbx-active")
        self.live = {str(active)}
        out = self.retain()
        self.assertEqual((out["candidates"], out["removed"]), (0, 0))
        self.assertTrue(all(p.is_dir() for p in (dirty, unpushed, marked, product, tick_wt, active)))

    def test_a_worktree_of_a_not_done_lane_job_is_kept(self) -> None:
        p = self.wt("cbx-lane")
        self.lane_home.mkdir(parents=True)
        (self.lane_home / "jobs.json").write_text(json.dumps({"jobs": {"j": {"cwd": str(p), "done": False}}}))
        self.assertEqual(self.retain()["removed"], 0)
        self.assertTrue(p.is_dir())

    def test_reported_saving_is_the_measured_delta_not_the_logical_size(self) -> None:
        p = self.wt("cbx-old", age=0)
        (p / "big.bin").write_bytes(b"x" * 4096)
        git(p, "add", "big.bin")
        git(p, "commit", "-q", "-m", "big")
        git(p, "push", "-q", "origin", "HEAD:refs/heads/big")
        os.utime(p, (1_000_000, 1_000_000))
        git(self.repo, "fetch", "-q", "origin")
        self.free = 200 * GIB  # statvfs shows no change when the worktree goes (hardlinked store): the saving is 0, not the size
        out = self.retain()
        self.assertEqual((out["removed"], out["freed_measured"]), (1, 0))
        rec = [r for r in self.audit_records() if r.get("event") == "removed"][0]
        size = rec["size_estimate"]
        self.assertIsInstance(size, int)
        self.assertGreater(cast(int, size), 0)
        self.assertEqual(rec["measured_delta"], 0)

    def test_main_retention_is_a_dry_run_by_default_with_a_seven_day_idle_filter(self) -> None:
        with mock.patch.object(reclaim, "apply", return_value={}) as spy, redirect_stdout(StringIO()):
            self.assertEqual(reclaim.main(["retention", "--audit-log", str(self.audit)]), 0)
            self.assertIs(spy.call_args.kwargs["execute"], False)
            self.assertEqual(spy.call_args.kwargs["min_idle_s"], 7 * self.DAY)
            reclaim.main(["retention", "--execute", "--audit-log", str(self.audit)], host_check=host_guard.allow_all)
            self.assertIs(spy.call_args.kwargs["execute"], True)

    def test_a_non_positive_or_non_finite_idle_time_is_rejected_by_the_cli_and_by_apply(self) -> None:
        old = self.wt("cbx-old", age=0)
        for bad in ("0", "-1", "nan", "inf", "x"):
            with self.subTest(bad=bad), mock.patch.object(reclaim, "apply") as spy:
                with redirect_stderr(StringIO()), self.assertRaises(SystemExit) as cm:
                    reclaim.main(["retention", "--min-idle-days", bad])
                self.assertEqual(cm.exception.code, 2)
                spy.assert_not_called()
        for bad_s in (0.0, -5.0, float("nan")):
            with self.subTest(bad_s=bad_s), self.assertRaises(ValueError):
                self.retain_s(bad_s)
        self.assertTrue(old.is_dir())

    def retain_s(self, idle_s: float) -> dict[str, object]:
        return self.run_apply(execute=True, target_bytes=reclaim.NO_TARGET_BYTES, min_idle_s=idle_s)


class PreviewBase(Fixture):
    """Helpers: an injected preview root (never the real preview-execution directory) and per-run artifact builders."""

    def setUp(self) -> None:
        super().setUp()
        self.pv = Path(self.tmp.name).resolve() / "preview-execution"
        self.pv.mkdir()
        self.t = 1_000_000.0 + 30 * 86400.0
        self.attached: tuple[set[str], list[str]] = (set(), [])
        self.made: list[Path] = []
        self.tmp_home = Path(self.tmp.name).resolve()
        self.plock = self.tmp_home / "plock" / "housekeeping.lock"

    def procs(self) -> tuple[set[str], list[str]]:
        return self.attached

    def free_fn(self) -> int:
        return self.free + sum(GIB for p in self.made if not p.exists())

    def cpr(self, root: Path, **kw: Any) -> dict[str, Any]:
        """clean_preview_retention with the injected home, lock and keep file (never the real ones)."""
        base: dict[str, Any] = {"home": self.tmp_home, "lock_path": self.plock, "keep_file": self.tmp_home / "no-keep.txt"}
        base |= {"keep_env": {}, "free": self.free_fn}
        return reclaim.clean_preview_retention(root, **{**base, **kw})

    def stamp_tree(self, run_dir: Path, age_h: float) -> None:
        """Age every entry of the run dir except what lives inside an artifact (the scan skips those), the run dir last."""
        for dp, dns, fns in os.walk(run_dir):
            dns[:] = [d for d in dns if d not in ("node_modules", "providers")]
            for n in (*dns, *fns):
                self.stamp(Path(dp) / n, age_h)
            self.stamp(Path(dp), age_h)

    def stamp(self, p: Path, age_h: float) -> None:
        os.utime(p, (self.t - age_h * 3600, self.t - age_h * 3600), follow_symlinks=False)

    def mk(
        self,
        name: str,
        *,
        lock: str | None = "package-lock.json",
        age_h: float = 48.0,
        art: str = "node_modules",
        parent: str | None = None,
    ) -> Path:
        parent = f"grp-{name}" if parent is None else parent  # one parent per run: the parent dir is part of the activity scope
        run_dir = self.pv / parent / name
        a = run_dir / ("node_modules" if art == "node_modules" else ".terraform/providers")
        (a / "pkg").mkdir(parents=True)
        (a / "pkg" / "f.js").write_text("x" * 1000)
        (run_dir / "src").mkdir()
        (run_dir / "src" / "keep.ts").write_text("source")
        if lock:
            (run_dir / lock).write_text("{}")
        self.stamp_tree(run_dir, age_h)
        for c in a.glob("*"):  # the artifact's own top two levels count as activity evidence too
            for g in c.glob("*"):
                self.stamp(g, age_h)
            self.stamp(c, age_h)
        self.stamp(a, age_h)
        for anc in run_dir.parents:
            if anc == self.pv:
                break
            self.stamp(anc, age_h)
        self.made.append(a)
        return a

    def clean(self, **kw: object) -> dict[str, Any]:
        args: dict[str, object] = {
            "execute": True, "audit_log": self.audit, "procs": self.procs, "free": self.free_fn, "clock": self.clock,
        }  # fmt: skip
        return self.cpr(self.pv, **{**args, **kw})


class PreviewRetention(PreviewBase):
    """CIB-158: idle reproducible per-run artifacts."""

    def test_idle_artifact_is_removed_and_everything_else_stays(self) -> None:
        a = self.mk("run1")
        out = self.clean()
        self.assertFalse(a.exists())
        self.assertTrue((a.parent / "src" / "keep.ts").is_file())
        self.assertTrue((a.parent / "package-lock.json").is_file())
        self.assertEqual([r["path"] for r in out["removed"]], ["grp-run1/run1/node_modules"])
        self.assertEqual(out["freed_measured"], GIB)
        rec = [r for r in self.audit_records() if r["event"] == "preview_retention"][0]
        self.assertEqual((rec["path"], rec["measured_delta"], rec["size_estimate"]), ("grp-run1/run1/node_modules", GIB, 1000))
        self.assertFalse(str(self.pv) in json.dumps(rec))  # relative path only

    def test_dry_run_is_the_default_and_removes_nothing(self) -> None:
        a = self.mk("run1")
        out = self.cpr(self.pv, audit_log=self.audit, procs=self.procs, clock=self.clock)
        self.assertTrue(a.is_dir())
        self.assertFalse(out["executed"])
        self.assertEqual(len(out["removed"]), 1)  # reported as would-remove
        self.assertEqual({r["event"] for r in self.audit_records()}, {"preview_retention_would_remove", "preview_retention_summary"})

    def test_recently_touched_run_or_artifact_is_kept(self) -> None:
        young = self.mk("young", age_h=1.0)
        old_art_new_run = self.mk("newrun", age_h=48.0)
        self.stamp(old_art_new_run.parent, 2.0)  # run dir touched 2 h ago
        out = self.clean()
        self.assertTrue(young.is_dir() and old_art_new_run.is_dir())
        self.assertEqual(out["removed"], [])
        self.assertEqual(out["skipped"]["not-idle"], 2)

    def test_idle_threshold_boundary_and_validation(self) -> None:
        a = self.mk("edge", age_h=12.0)
        self.assertTrue(self.clean(execute=False)["removed"])  # exactly 12 h counts as idle
        self.assertTrue(a.is_dir())
        for bad in (0, -1, float("nan")):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.clean(min_idle_hours=bad)

    def test_lockfile_is_required(self) -> None:
        none = self.mk("nolock", lock=None)
        for lock in reclaim.PREVIEW_LOCKFILES:
            with self.subTest(lock=lock):
                a = self.mk("with-" + lock, lock=lock)
                self.clean()
                self.assertFalse(a.exists())
        self.assertTrue(none.is_dir())

    def test_terraform_providers_need_the_terraform_lock_file(self) -> None:
        ok = self.mk("tf-ok", lock=".terraform.lock.hcl", art="tf")
        no = self.mk("tf-nolock", lock="package-lock.json", art="tf")  # a node lockfile does not license a terraform removal
        out = self.clean()
        self.assertFalse(ok.exists())
        self.assertTrue(no.is_dir())
        self.assertTrue(ok.parent.is_dir())  # only providers go, not .terraform itself
        self.assertEqual([r["kind"] for r in out["removed"]], ["terraform-providers"])

    def test_keep_substring_and_the_evidence_directory_are_never_touched(self) -> None:
        active = self.mk("run-active-77")
        evidence = self.mk("r", parent="ridge-foundation-aM3vK8fI")
        evidence2 = self.mk("r", parent="x-ridge-foundation-aM3vK8fI-y")
        other = self.mk("run-other")
        by_artifact = self.mk("run-art", parent=".")
        out = self.clean(keep=["run-active-77", "run-art/node_modules"])  # the second names only the artifact path, not a run dir
        self.assertTrue(active.is_dir() and evidence.is_dir() and evidence2.is_dir() and by_artifact.is_dir())
        self.assertFalse(other.exists())
        self.assertEqual(out["skipped"]["keep-list"], 4)

    def test_symlinks_are_never_followed(self) -> None:
        outside = Path(self.tmp.name).resolve() / "outside"
        (outside / "node_modules" / "pkg").mkdir(parents=True)
        (outside / "package-lock.json").write_text("{}")
        link_run = self.pv / "g" / "linkrun"
        link_run.parent.mkdir(parents=True, exist_ok=True)
        link_run.symlink_to(outside)  # a run dir that is a symlink
        run2 = self.pv / "g" / "run2"
        run2.mkdir()
        (run2 / "package-lock.json").write_text("{}")
        (run2 / "node_modules").symlink_to(outside / "node_modules")  # an artifact that is a symlink
        self.stamp(run2, 48.0)
        out = self.clean()
        self.assertTrue((outside / "node_modules" / "pkg").is_dir())
        self.assertTrue((run2 / "node_modules").is_symlink())
        self.assertEqual(out["removed"], [])
        self.assertEqual(out["skipped"]["symlink"], 1)

    def test_a_candidate_swapped_for_a_symlink_before_removal_is_not_followed(self) -> None:
        a = self.mk("swap")
        outside = Path(self.tmp.name).resolve() / "outside2"
        (outside / "pkg").mkdir(parents=True)

        def swap() -> tuple[set[str], list[str]]:
            shutil.rmtree(a)
            a.symlink_to(outside)
            self.stamp(a, 48.0)
            self.stamp(a.parent, 48.0)  # keep both idle so only the type recheck can catch the swap
            return set(), []

        out = self.clean(procs=swap)
        self.assertTrue((outside / "pkg").is_dir())
        self.assertEqual(out["removed"], [])
        self.assertEqual(out["skipped"]["changed-type"], 1)

    def test_a_symlinked_root_is_resolved_and_contained(self) -> None:
        a = self.mk("run1")
        alias = Path(self.tmp.name).resolve() / "alias"
        alias.symlink_to(self.pv)
        out = self.cpr(alias, execute=True, audit_log=self.audit, procs=self.procs, clock=self.clock)
        self.assertFalse(a.exists())
        self.assertEqual(out["removed"][0]["path"], "grp-run1/run1/node_modules")

    def test_top_level_directories_and_other_content_are_never_candidates(self) -> None:
        for top in ("infra", "browser", "evidence"):
            (self.pv / top / "node_modules" / "pkg").mkdir(parents=True)
            (self.pv / top / ".terraform" / "providers" / "p").mkdir(parents=True)
            (self.pv / top / "package-lock.json").write_text("{}")
            (self.pv / top / ".terraform.lock.hcl").write_text("")
        (self.pv / "node_modules").mkdir()
        (self.pv / "package-lock.json").write_text("{}")
        a = self.mk("run1")
        top = self.mk("pf-top", parent=".")  # a run dir directly under the root is a normal candidate
        nested = a / "pkg" / "node_modules"
        nested.mkdir()
        (a / "pkg" / "package-lock.json").write_text("{}")
        for q in (nested, a / "pkg" / "package-lock.json", a / "pkg", a):
            self.stamp(q, 48.0)
        for p in (self.pv / "node_modules", *(self.pv / d for d in ("infra", "browser", "evidence"))):
            for q in (p, *p.glob("*"), *p.glob(".terraform/providers")):
                self.stamp(q, 500.0)  # idle and lockfile-backed: only the root-level rules keep them
        self.stamp(self.pv, 500.0)
        before = sorted(
            str(p.relative_to(self.pv)) for p in self.pv.rglob("*") if not p.relative_to(self.pv).parts[0].startswith(("grp-", "pf-top"))
        )
        out = self.clean()
        after = sorted(
            str(p.relative_to(self.pv)) for p in self.pv.rglob("*") if not p.relative_to(self.pv).parts[0].startswith(("grp-", "pf-top"))
        )
        self.assertEqual(before, after)
        self.assertEqual(sorted(r["path"] for r in out["removed"]), ["grp-run1/run1/node_modules", "pf-top/node_modules"])
        self.assertFalse(top.exists())  # nested node_modules is part of that one removal

    def test_a_process_using_the_run_blocks_removal(self) -> None:
        a = self.mk("busy")
        for name, att in (
            ("cwd-inside", ({str(a.parent / "src")}, [])),
            ("cwd-is-run", ({str(a.parent)}, [])),
            ("cmd-run", (set(), [f"node {a.parent}/build.js"])),
            ("cmd-artifact", (set(), [f"tsc --project {a}/typescript"])),
        ):
            with self.subTest(name):
                self.attached = att
                out = self.clean()
                self.assertTrue(a.is_dir())
                self.assertEqual(out["skipped"]["process-attached"], 1)
        self.attached = ({str(self.pv / "g" / "other")}, [f"node {self.pv}/g/busy-not"])  # a sibling name sharing a prefix is not it
        self.assertEqual(len(self.clean(execute=False)["removed"]), 1)

    def test_an_unreadable_process_table_removes_nothing(self) -> None:
        a = self.mk("run1")

        def boom() -> tuple[set[str], list[str]]:
            raise OSError("lsof failed")

        out = self.clean(procs=boom)
        self.assertTrue(a.is_dir())
        self.assertEqual(out["stopped"], "process table unreadable")

    def test_target_and_removal_cap_stop_the_run(self) -> None:
        for i in range(3):
            self.mk(f"r{i}", age_h=48.0 + i)
        self.free = 100 * GIB
        out = self.clean(target_bytes=100 * GIB + GIB)
        self.assertEqual((len(out["removed"]), out["stopped"]), (1, "target reached"))
        out = self.clean(max_removals=1)
        self.assertEqual((len(out["removed"]), out["stopped"]), (1, "removal cap"))

    def test_missing_root_is_a_noop(self) -> None:
        out = self.cpr(self.pv / "nope", execute=True, audit_log=self.audit, procs=self.procs)
        self.assertEqual((out["stopped"], out["removed"]), ("root missing", []))

    def hooked(self, hook: Callable[[], None]) -> Callable[[], tuple[set[str], list[str]]]:
        """A process provider that first runs `hook` (the injected change between the walk and the removal)."""

        def procs() -> tuple[set[str], list[str]]:
            hook()
            return set(), []

        return procs

    def test_activity_is_a_bounded_recursive_scan_not_the_direct_child_mtime(self) -> None:
        a = self.mk("deep")
        live = a.parent / "src" / "live.log"
        live.write_text("x")
        self.stamp(live, 1.0)  # a fresh file deeper in the run; the run dir and src keep their old mtimes
        self.stamp(live.parent, 48.0)
        self.stamp(a.parent, 48.0)
        out = self.clean()
        self.assertTrue(a.is_dir())
        self.assertEqual(out["skipped"]["not-idle"], 1)
        self.stamp(live, 48.0)
        self.assertEqual(len(self.clean(execute=False)["removed"]), 1)  # idle again once that file is old

    def test_a_fresh_log_next_to_the_artifact_and_a_fresh_package_lock_marker_count(self) -> None:
        a = self.mk("r1")
        (a.parent / "run.log").write_text("x")
        self.stamp(a.parent / "run.log", 1.0)
        self.stamp(a.parent, 48.0)
        b = self.mk("r2")
        (b / ".package-lock.json").write_text("{}")
        self.stamp(b / ".package-lock.json", 1.0)
        self.stamp(b, 48.0)  # only the marker file is fresh, not the artifact directory itself
        out = self.clean()
        self.assertTrue(a.is_dir() and b.is_dir())
        self.assertEqual(out["skipped"]["not-idle"], 2)

    def test_the_scan_skips_other_node_modules_subtrees_but_not_other_directories(self) -> None:
        a = self.mk("r1")
        deep = a / "pkg" / "sub" / "f.js"
        deep.parent.mkdir()
        deep.write_text("x")
        self.stamp(deep, 0.0)  # fresh content three levels inside the artifact being removed is not activity
        for q in (deep.parent, a / "pkg", a):
            self.stamp(q, 48.0)
        self.assertEqual(len(self.clean(execute=False)["removed"]), 1)

    def test_a_fresh_entry_in_the_artifacts_top_two_levels_counts_as_activity(self) -> None:
        a = self.mk("r1")
        self.stamp(a / "pkg" / "f.js", 1.0)  # level two: node_modules/*/*
        b = self.mk("r2")
        self.stamp(b / "pkg", 1.0)  # level one: node_modules/*
        out = self.clean()
        self.assertTrue(a.is_dir() and b.is_dir())
        self.assertEqual(out["skipped"]["not-idle"], 2)

    def test_a_scan_that_hits_a_bound_is_treated_as_active(self) -> None:
        a = self.mk("r1")
        with mock.patch.object(reclaim, "PREVIEW_SCAN_ENTRIES", 1):
            out = self.clean()
        self.assertTrue(a.is_dir())
        self.assertEqual(out["skipped"]["active-or-unscannable"], 1)
        b = self.mk("r2")
        deep = b.parent / "a" / "b" / "c" / "d" / "e"
        deep.mkdir(parents=True)
        (deep / "f").write_text("x")
        self.stamp_tree(b.parent, 48.0)
        out = self.clean()
        self.assertTrue(b.is_dir())  # unscanned content below the depth bound
        self.assertEqual(out["skipped"]["active-or-unscannable"], 1)

    def test_keep_sources_env_file_and_cli_are_merged(self) -> None:
        envrun = self.mk("run-env")
        filerun = self.mk("run-file")
        clirun = self.mk("run-cli")
        free = self.mk("run-free")
        kf = self.tmp_home / "preview-keep.txt"
        kf.write_text("# comment\n\n  run-file  \n")
        out = self.clean(keep=["run-cli"], keep_env={"CBX_PREVIEW_KEEP": " run-env , ,x-nomatch"}, keep_file=kf)
        self.assertTrue(envrun.is_dir() and filerun.is_dir() and clirun.is_dir())
        self.assertFalse(free.exists())
        self.assertEqual(out["skipped"]["keep-list"], 3)
        self.assertEqual(reclaim.preview_keep_sources({}, self.tmp_home / "missing.txt"), [])
        os.environ.pop("CBX_PREVIEW_KEEP", None)
        self.assertEqual(reclaim.preview_keep_sources(None, kf), ["run-file"])

    def test_the_keep_file_defaults_to_the_lane_home(self) -> None:
        self.lane_home.mkdir(parents=True)
        (self.lane_home / "preview-keep.txt").write_text("run-lane\n")
        a = self.mk("run-lane")
        self.cpr(self.pv, execute=True, audit_log=self.audit, procs=self.procs, clock=self.clock, keep_file=None)
        self.assertTrue(a.is_dir())

    def test_the_root_must_be_strictly_under_home(self) -> None:
        for bad in ("", "  ", "/", str(self.tmp_home), "relative/path", "/private/tmp", str(self.tmp_home.parent)):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.cpr(Path(bad), execute=True, audit_log=self.audit, procs=self.procs)
        self.assertEqual(reclaim.check_preview_root(self.pv, self.tmp_home), str(self.pv))
        for bad in ("", "  ", "sub/dir", "."):  # under the (injected) cwd-home, so only the empty/absolute rule can reject them
            with self.subTest(rel=bad), self.assertRaises(ValueError):
                reclaim.check_preview_root(bad, Path.cwd())
        with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
            reclaim.main(["preview-retention", "--preview-root", ""])
        with redirect_stderr(StringIO()) as err:
            self.assertEqual(reclaim.main(["preview-retention", "--preview-root", "/"]), 2)
        self.assertIn("home", err.getvalue())

    def test_a_node_modules_directly_under_the_root_is_neither_a_candidate_nor_descended_into(self) -> None:
        inner = self.pv / "node_modules" / "inner"
        (inner / "node_modules" / "pkg").mkdir(parents=True)
        (inner / "package-lock.json").write_text("{}")
        (self.pv / "package-lock.json").write_text("{}")
        for p in (
            self.pv / "node_modules",
            inner,
            inner / "node_modules",
            inner / "package-lock.json",
            self.pv,
            self.pv / "package-lock.json",
        ):
            self.stamp(p, 500.0)
        out = self.clean()
        self.assertEqual(out["removed"], [])
        self.assertTrue((inner / "node_modules" / "pkg").is_dir())
        self.assertEqual(out["skipped"]["root-level-artifact"], 1)

    def test_preview_retention_takes_the_housekeeping_lock_and_skips_when_held(self) -> None:
        a = self.mk("r1")
        self.plock.parent.mkdir(parents=True)
        self.plock.write_text(json.dumps({"pid": os.getpid(), "ts": self.t}))
        out = self.clean()
        self.assertEqual((out["stopped"], out["removed"]), ("lock held", []))
        self.assertTrue(a.is_dir())
        self.assertTrue(self.plock.exists())
        self.plock.unlink()
        self.assertEqual(len(self.clean()["removed"]), 1)
        self.assertFalse(self.plock.exists())  # released
        b = self.mk("r2")
        self.plock.write_text(json.dumps({"pid": os.getpid(), "ts": self.t}))
        self.assertEqual(len(self.clean(take_lock=False)["removed"]), 1)  # the housekeeping entry holds it itself
        self.assertFalse(b.exists())

    def test_each_walk_and_recheck_guard_works_alone(self) -> None:
        # walk layer: lockfile, idle, containment
        nolock = self.mk("nolock", lock=None)
        young = self.mk("young", age_h=1.0)
        out = self.clean()
        self.assertEqual((out["skipped"]["no-lockfile"], out["skipped"]["not-idle"]), (1, 1))
        self.assertTrue(nolock.is_dir() and young.is_dir())
        real = os.path.realpath
        outside = self.mk("outside")
        calls: list[str] = []

        def fake(p: str, **kw: Any) -> str:
            if str(p).endswith("outside/node_modules") and not calls:  # only the walk's own check sees the escape, not the recheck
                return str(p) + "-elsewhere"
            return real(p, **kw)

        with mock.patch.object(reclaim.os.path, "realpath", side_effect=fake):
            out = self.clean(procs=self.hooked(lambda: calls.append("walk-done")))
        self.assertTrue(outside.is_dir())
        self.assertEqual(out["skipped"]["outside-root"], 1)

    def nested(self, live_age_h: float | None = None) -> Path:
        """<pv>/run1/web/{node_modules, package-lock.json} aged 48 h next to <pv>/run1/src, optionally with a fresh run1/src/live.log."""
        a = self.mk("web", parent="run1")
        src = a.parent.parent / "src"
        src.mkdir()
        log = src / "live.log"
        log.write_text("x")
        self.stamp(log, live_age_h if live_age_h is not None else 48.0)
        self.stamp(src, 48.0)
        self.stamp(src.parent, 48.0)
        return a

    def test_a_fresh_file_next_to_the_lockfile_dir_keeps_the_candidate(self) -> None:
        a = self.nested(live_age_h=1.0)  # run1/src/live.log is fresh, run1/web is old
        out = self.clean()
        self.assertTrue(a.is_dir())
        self.assertEqual(out["skipped"]["not-idle"], 1)
        run1 = a.parent.parent
        for q in (run1 / "src" / "live.log", run1 / "src", run1):
            self.stamp(q, 48.0)
        b_out = self.clean(execute=False)
        self.assertEqual([r["path"] for r in b_out["removed"]], ["run1/web/node_modules"])  # idle again: a candidate

    def test_the_recheck_also_sees_activity_in_the_parent_directory(self) -> None:
        a = self.nested()

        def touch() -> None:
            (a.parent.parent / "src" / "live.log").write_text("fresh")

        out = self.clean(procs=self.hooked(touch))
        self.assertTrue(a.is_dir())
        self.assertEqual(out["skipped"]["touched-since-walk"], 1)

    def fresh(self, directory: Path, name: str = "live.log") -> Path:
        """A fresh file in `directory` while the directory's own mtime stays old (so only the file counts as activity)."""
        f = directory / name
        f.write_text("x")
        self.stamp(f, 1.0)
        self.stamp(directory, 48.0)
        return f

    def test_activity_covers_the_whole_first_level_directory_at_depth_3_and_5(self) -> None:
        for depth, parent in ((3, "run1/apps"), (5, "run1/a/b/c")):
            a = self.mk("web", parent=parent)
            web = a.parent
            places = {"run-dir": web / "src", "parent": web.parent, "grandparent": web.parent.parent, "first-level": self.pv / "run1"}
            if depth == 5:
                places["great-grandparent"] = web.parent.parent.parent
            control = self.clean(execute=False)  # all aged: a candidate
            self.assertEqual([r["path"] for r in control["removed"]], [f"{parent}/web/node_modules"], depth)
            for where, directory in places.items():
                with self.subTest(depth=depth, where=where):
                    f = self.fresh(directory)
                    self.stamp(self.pv / "run1", 48.0)
                    out = self.clean(execute=False)
                    self.assertEqual(out["removed"], [])
                    self.assertEqual(out["skipped"]["not-idle"], 1)
                    self.stamp(f, 48.0)  # aged again: a candidate again
                    self.assertEqual(len(self.clean(execute=False)["removed"]), 1)
            shutil.rmtree(self.pv / "run1")

    def test_a_first_level_directory_over_the_entry_bound_is_kept(self) -> None:
        a = self.mk("web", parent="run1/apps")
        for i in range(30):
            f = self.pv / "run1" / f"f{i}.txt"
            f.write_text("x")
            self.stamp(f, 48.0)
        self.stamp(self.pv / "run1", 48.0)
        self.assertEqual(len(self.clean(execute=False)["removed"]), 1)  # the bound is not hit by default
        with mock.patch.object(reclaim, "PREVIEW_SCAN_ENTRIES", 20):
            out = self.clean()
        self.assertTrue(a.is_dir())
        self.assertEqual(out["skipped"]["active-or-unscannable"], 1)

    def test_a_fresh_file_in_the_first_level_directory_between_walk_and_removal_is_skipped(self) -> None:
        a = self.mk("web", parent="run1/apps")
        run1 = self.pv / "run1"

        def touch() -> None:
            (run1 / "late.log").write_text("fresh")

        out = self.clean(procs=self.hooked(touch))
        self.assertTrue(a.is_dir())
        self.assertEqual(out["skipped"]["touched-since-walk"], 1)

    def test_a_process_in_any_ancestor_keeps_the_candidate(self) -> None:
        a = self.nested()
        run1 = a.parent.parent
        for name, att in (
            ("cwd-in-ancestor", ({str(run1)}, [])),
            ("cwd-in-ancestor-subdir", ({str(run1 / "src")}, [])),
            ("cmd-names-ancestor", (set(), [f"node {run1}/src/server.js"])),
        ):
            with self.subTest(name):
                self.attached = att
                out = self.clean()
                self.assertTrue(a.is_dir())
                self.assertEqual(out["skipped"]["process-attached"], 1)
        self.attached = ({str(run1.with_name("run1-b"))}, [f"node {run1}-b/x.js"])  # a sibling sharing a name prefix is not an ancestor
        self.assertEqual(len(self.clean(execute=False)["removed"]), 1)

    def test_a_keep_substring_on_an_ancestor_keeps_the_candidate(self) -> None:
        a = self.nested()
        out = self.clean(keep=["run1"])
        self.assertTrue(a.is_dir())
        self.assertEqual(out["skipped"]["keep-list"], 1)
        self.assertEqual(len(self.clean(execute=False)["removed"]), 1)

    def test_deeper_layouts_stay_candidates_and_siblings_count(self) -> None:
        a = self.mk("run-x", parent="pf/dec16")
        b = self.mk("lab", parent="pf/vpc-browser-lab")
        c = self.mk("next-assets", parent="pf/vpc-browser-lab/dir")
        out = self.clean(execute=False)
        self.assertEqual(
            sorted(r["path"] for r in out["removed"]),
            ["pf/dec16/run-x/node_modules", "pf/vpc-browser-lab/dir/next-assets/node_modules", "pf/vpc-browser-lab/lab/node_modules"],
        )
        self.assertTrue(a.is_dir() and b.is_dir() and c.is_dir())
        sib = a.parent / "sibling.log"  # a fresh sibling run file in the parent (pf/dec16) blocks run-x
        sib.write_text("x")
        self.stamp(sib, 1.0)
        out = self.clean(execute=False)
        self.assertNotIn("pf/dec16/run-x/node_modules", [r["path"] for r in out["removed"]])

    def test_a_scandir_error_means_active_never_idle(self) -> None:
        a = self.mk("r1")
        with mock.patch.object(reclaim.os, "scandir", side_effect=PermissionError("denied")):
            self.assertIsNone(reclaim.preview_activity(str(a.parent.parent), str(a.parent), str(a)))
        out = self.clean(procs=self.hooked(lambda: None))
        self.assertEqual(len(out["removed"]), 1)  # sanity: without the error it is a candidate
        c = self.mk("r2")
        real = os.scandir

        def flaky(path: Any) -> Any:
            if str(path).endswith("r2/src"):
                raise PermissionError("denied")
            return real(path)

        with mock.patch.object(reclaim.os, "scandir", side_effect=flaky):
            out = self.clean()
        self.assertTrue(c.is_dir())
        self.assertEqual(out["skipped"]["active-or-unscannable"], 1)

    def test_the_plist_template_is_well_formed_with_placeholders_filled(self) -> None:
        tpl = Path(__file__).resolve().parents[2] / "docs" / "engineering" / "launchd" / "com.codebax.host-housekeeping.plist.template"
        text = tpl.read_text(encoding="utf-8")
        for k, v in (
            ("__HOME__", "/h"),
            ("__PYTHON__", "/p/python3"),
            ("__SCRIPT__", "/s/reclaim.py"),
            ("__KEEP_SUBSTRING__", "run-x"),
            ("__NODE_BIN__", "/n/bin"),
        ):
            self.assertIn(k, text)
            text = text.replace(k, v)
        self.assertNotIn("__", text)
        ET.fromstring(text)  # raises on a malformed document (for example a double hyphen inside the comment)
        info = plistlib.loads(text.encode())
        self.assertEqual(info["ProgramArguments"][2:], ["housekeeping", "--execute", "--keep-substring", "run-x"])
        self.assertTrue(info["EnvironmentVariables"]["PATH"].startswith("/n/bin:"))
        self.assertEqual((info["StartInterval"], info["RunAtLoad"], info["Nice"]), (1800, False, 10))

    def test_recheck_lockfile_alone(self) -> None:
        a = self.mk("r1")
        out = self.clean(procs=self.hooked(lambda: (a.parent / "package-lock.json").unlink()))
        self.assertTrue(a.is_dir())
        self.assertEqual(out["skipped"]["no-lockfile-now"], 1)

    def test_recheck_idle_alone(self) -> None:
        a = self.mk("r1")

        def touch() -> None:
            (a.parent / "src" / "live.log").write_text("x")  # fresh activity after the walk judged the run idle

        out = self.clean(procs=self.hooked(touch))
        self.assertTrue(a.is_dir())
        self.assertEqual(out["skipped"]["touched-since-walk"], 1)

    def test_recheck_type_alone(self) -> None:
        a = self.mk("r1")

        def to_file() -> None:
            shutil.rmtree(a)
            a.write_text("not a dir")
            self.stamp(a, 48.0)
            self.stamp(a.parent, 48.0)

        out = self.clean(procs=self.hooked(to_file))
        self.assertTrue(a.is_file())
        self.assertEqual(out["skipped"]["changed-type"], 1)

    def test_recheck_containment_alone(self) -> None:
        a = self.mk("r1")
        run_dir = a.parent
        moved = run_dir.with_name("r1-moved")

        def swap_parent() -> None:
            run_dir.rename(moved)
            run_dir.symlink_to(moved)  # the artifact path now resolves through a symlinked parent
            self.stamp_tree(moved, 48.0)
            self.stamp(moved, 48.0)

        out = self.clean(procs=self.hooked(swap_parent))
        self.assertTrue((moved / "node_modules").is_dir())
        self.assertEqual(out["skipped"]["outside-root"], 1)

    def test_process_snapshot_fails_closed_except_the_benign_lsof_case(self) -> None:
        ps_line = " 123     1 Mon Dec 17 10:00:00 2026 /bin/sleep 5\n"

        def run(rc: int, out: str) -> Any:
            return lambda *a, **k: subprocess.CompletedProcess(a, rc, stdout=out, stderr="")

        cwds, cmds = reclaim.process_snapshot(run(0, "p1\nn/a/b\n"), lambda: ps_line)
        self.assertEqual((cwds, cmds), ({"/a/b"}, ["/bin/sleep 5"]))
        self.assertEqual(reclaim.process_snapshot(run(1, ""), lambda: ps_line)[0], set())  # the one benign case
        for name, r, ps in (
            ("rc1 empty, no ps rows", run(1, ""), lambda: ""),
            ("rc1 with output", run(1, "n/a\n"), lambda: ps_line),
            ("rc2", run(2, ""), lambda: ps_line),
        ):
            with self.subTest(name), self.assertRaises(OSError):
                reclaim.process_snapshot(r, ps)

        def timeout(*a: Any, **k: Any) -> Any:
            raise subprocess.TimeoutExpired("lsof", 1)

        def ps_boom() -> str:
            raise OSError("ps failed")

        with self.assertRaises(OSError):
            reclaim.process_snapshot(timeout, lambda: ps_line)
        with self.assertRaises(OSError):
            reclaim.process_snapshot(run(0, ""), ps_boom)

    def test_reclaim_once_runs_it_only_when_enabled_and_below_target(self) -> None:
        a = self.mk("run1")
        kw: dict[str, Any] = {"busy": lambda: set(), "free": self.free_fn, "target_bytes": 110 * GIB}
        pkw = {"root": self.pv, "procs": self.procs, "clock": self.clock, "home": self.tmp_home, "keep_env": {}}
        self.free = 90 * GIB
        off = reclaim.reclaim_once(self.repo, self.root, home=self.home, now=1.0, **kw)
        self.assertNotIn("preview_retention", off)  # default off for existing callers
        self.assertTrue(a.is_dir())
        self.free = 120 * GIB
        above = reclaim.reclaim_once(self.repo, self.root, home=self.home, now=1.0 + 1800, preview_retention=True, preview_kw=pkw, **kw)
        self.assertNotIn("preview_retention", above)
        self.assertTrue(a.is_dir())
        self.free = 90 * GIB
        on = reclaim.reclaim_once(self.repo, self.root, home=self.home, now=1.0 + 3600, preview_retention=True, preview_kw=pkw, **kw)
        self.assertEqual(len(on["preview_retention"]["removed"]), 1)
        self.assertFalse(a.exists())

    def test_reclaim_once_runs_preview_after_caches_and_before_worktrees_and_swallows_errors(self) -> None:
        p = self.wt("cbx-a")
        a = self.mk("run1")
        order: list[str] = []
        real = reclaim.clean_preview_retention

        def spy(*args: Any, **kw: Any) -> dict[str, Any]:
            order.append("preview")
            return real(*args, **kw)

        def runner(argv: list[str], timeout_s: float) -> tuple[int, str]:
            order.append("cache")
            return 0, ""

        self.free = 90 * GIB
        pkw = {"root": self.pv, "procs": self.procs, "clock": self.clock, "home": self.tmp_home, "keep_env": {}}
        ckw = {"runner": runner, "which": lambda t: f"/bin/{t}" if t == "uv" else None}
        with mock.patch.object(reclaim, "clean_preview_retention", spy):
            out = reclaim.reclaim_once(
                self.repo, self.root, home=self.home, now=1.0, busy=lambda: set(), free=self.free_fn, host_caches=True, cache_kw=ckw,
                preview_retention=True, preview_kw=pkw, target_bytes=110 * GIB,
            )  # fmt: skip
        self.assertEqual(order, ["cache", "preview"])
        self.assertFalse(a.exists())
        self.assertFalse(p.exists())  # worktree reclaim ran last
        self.free = 90 * GIB

        def boom() -> tuple[set[str], list[str]]:
            raise RuntimeError("unexpected")

        self.mk("run2")
        bad = reclaim.reclaim_once(
            self.repo, self.root, home=self.home, now=1.0 + 3600, busy=lambda: set(), free=self.free_fn, preview_retention=True,
            preview_kw={**pkw, "procs": boom},
        )  # fmt: skip
        self.assertIn("RuntimeError", bad["preview_retention"]["error"])
        self.assertTrue(bad["ran"])
        self.assertIn("preview_retention", out)


class Housekeeping(PreviewBase):
    """CIB-158: the scheduler entry. Gate, order, lock, dry-run default and always-exit-0 CLI."""

    def setUp(self) -> None:
        super().setUp()
        self.lock = self.home / "housekeeping.lock"
        self.cache_runs: list[list[str]] = []

    def runner(self, argv: list[str], timeout_s: float) -> tuple[int, str]:
        self.cache_runs.append(argv)
        return 0, ""

    def hk(self, **kw: Any) -> dict[str, Any]:
        args: dict[str, Any] = {
            "audit_log": self.audit, "lock_path": self.lock, "free": self.free_fn, "clock": self.clock,
            "cache_kw": {"runner": self.runner, "which": lambda t: f"/bin/{t}" if t == "uv" else None},
            "preview_kw": {"root": self.pv, "procs": self.procs, "home": self.tmp_home, "keep_env": {}},
            "worktree_kw": {"busy": lambda: set()},
        }  # fmt: skip
        return reclaim.housekeeping(self.repo, self.root, **{**args, **kw})

    def test_nothing_runs_at_or_above_the_preventive_target(self) -> None:
        a = self.mk("run1")
        self.free = reclaim.PREVENTIVE_TRIGGER_BYTES
        out = self.hk(execute=True)
        self.assertEqual(out["ran"], False)
        self.assertTrue(a.is_dir())
        self.assertEqual(self.cache_runs, [])
        self.assertFalse(self.lock.exists())
        self.assertFalse(self.audit.exists())

    def test_the_default_target_is_the_preventive_trigger(self) -> None:
        self.assertEqual(reclaim.PREVENTIVE_TRIGGER_BYTES, 115 * GIB)
        self.free = 115 * GIB - 1
        a = self.mk("run1")
        self.assertTrue(self.hk()["ran"])  # dry-run
        self.assertTrue(a.is_dir())

    def test_dry_run_is_the_default(self) -> None:
        a = self.mk("run1")
        p = self.wt("cbx-a")
        self.free = 90 * GIB
        out = self.hk()
        self.assertFalse(out["executed"])
        self.assertTrue(a.is_dir() and p.is_dir())
        self.assertEqual(self.cache_runs, [])
        self.assertEqual(out["steps"]["host_caches"]["categories"]["uv-cache"]["status"], "would_run")

    def test_execute_runs_caches_then_preview_then_worktrees_and_audits(self) -> None:
        a = self.mk("run1")
        p = self.wt("cbx-a")
        self.free = 90 * GIB
        out = self.hk(execute=True)
        self.assertEqual(self.cache_runs, [["uv", "cache", "clean"]])
        self.assertFalse(a.exists())
        self.assertFalse(p.exists())
        events = [r["event"] for r in self.audit_records()]
        self.assertLess(events.index("host_cache"), events.index("preview_retention"))
        self.assertLess(events.index("preview_retention"), events.index("removed"))
        self.assertEqual(events[-1], "housekeeping")
        self.assertFalse(self.lock.exists())  # released
        self.assertIn("free_end", out)

    def test_target_reached_skips_the_later_steps(self) -> None:
        a = self.mk("run1")
        self.free = 115 * GIB - 1  # the first preview removal lifts it over the target
        out = self.hk(execute=True, worktree_kw={"busy": lambda: set()})
        self.assertEqual(out["steps"]["worktrees"], {"skipped": "target reached"})
        self.assertFalse(a.exists())

    def test_a_live_lock_makes_a_concurrent_run_do_nothing(self) -> None:
        a = self.mk("run1")
        self.free = 90 * GIB
        self.lock.parent.mkdir(parents=True)
        self.lock.write_text(json.dumps({"pid": os.getpid(), "ts": self.t - 60}))
        out = self.hk(execute=True)
        self.assertFalse(out["ran"])
        self.assertIn("lock", out["reason"])
        self.assertTrue(a.is_dir())
        self.assertEqual(self.cache_runs, [])
        self.assertTrue(self.lock.exists())  # not stolen, not released by the loser

    def test_a_stale_lock_is_taken_over(self) -> None:
        self.free = 90 * GIB
        self.lock.parent.mkdir(parents=True)
        for held in ({"pid": 2**22 + 12345, "ts": self.t - 60}, None):
            with self.subTest(held=held):
                self.lock.write_text(json.dumps(held) if held else "garbage")
                if held is None:
                    self.stamp(self.lock, 4.0)
                self.assertTrue(self.hk()["ran"])
                self.assertFalse(self.lock.exists())

    def test_an_old_lock_of_a_live_reclaim_process_is_not_taken_over(self) -> None:
        self.lock.parent.mkdir(parents=True)
        self.lock.write_text(json.dumps({"pid": 4242, "ts": self.t - 10 * 3600}))
        live = {"alive": lambda p: True, "command": lambda p: "python3 tools/campaign/reclaim.py housekeeping --execute"}
        self.assertFalse(reclaim.acquire_lock(self.lock, now=self.t, pid=1, **live))
        # the same old lock, but the PID now runs something else (PID reuse): replaced
        reuse = {"alive": lambda p: True, "command": lambda p: "/usr/bin/vim notes.txt"}
        self.assertTrue(reclaim.acquire_lock(self.lock, now=self.t, pid=1, **reuse))
        self.lock.write_text(json.dumps({"pid": 4242, "ts": self.t - 100 * 3600}))  # however old, a live reclaim.py keeps blocking
        self.assertFalse(reclaim.acquire_lock(self.lock, now=self.t, pid=1, **live))
        self.lock.write_text(json.dumps({"pid": 4242, "ts": self.t - 10 * 3600}))
        # a live holder younger than 6 h is never replaced, whatever it runs
        self.lock.write_text(json.dumps({"pid": 4242, "ts": self.t - 3600}))
        self.assertFalse(reclaim.acquire_lock(self.lock, now=self.t, pid=1, **reuse))
        # an unreadable command line keeps blocking
        self.lock.write_text(json.dumps({"pid": 4242, "ts": self.t - 10 * 3600}))
        self.assertFalse(reclaim.acquire_lock(self.lock, now=self.t, pid=1, alive=lambda p: True, command=lambda p: None))

    def test_a_garbage_lock_never_blocks_forever(self) -> None:
        self.lock.parent.mkdir(parents=True)
        for garbage in (
            '{"pid": 0, "ts": 1}', '{"pid": -5, "ts": 1}', '{"pid": "12", "ts": 1}', '{"pid": true, "ts": 1}', '{"pid": 1e400, "ts": 1}',
            '{"pid": 12}', '{"pid": 12, "ts": NaN}', '{"pid": 12, "ts": Infinity}', '{"pid": 12, "ts": 9e12}', "[]", "not json", "",
        ):  # fmt: skip
            with self.subTest(garbage=garbage):
                self.lock.write_text(garbage)
                self.stamp(self.lock, 1.0)  # fresh garbage still blocks (it may be a write in progress) ...
                self.assertFalse(reclaim.acquire_lock(self.lock, now=self.t, pid=1, alive=lambda p: True))
                self.stamp(self.lock, 4.0)  # ... but not past the 3 h garbage threshold
                self.assertTrue(reclaim.acquire_lock(self.lock, now=self.t, pid=1, alive=lambda p: True))
                self.lock.unlink()

        def overflow(pid: int) -> bool:
            raise OverflowError("pid too large")

        self.lock.write_text('{"pid": 99999999999999999999999, "ts": 1}')  # a PID no kernel has: os.kill raises OverflowError
        self.stamp(self.lock, 4.0)
        self.assertTrue(reclaim.acquire_lock(self.lock, now=self.t, pid=1))
        self.lock.write_text('{"pid": 77, "ts": 1}')
        self.stamp(self.lock, 4.0)
        self.assertTrue(reclaim.acquire_lock(self.lock, now=self.t, pid=1, alive=overflow))  # alive() raising: garbage rule

    def test_acquire_is_exclusive_and_release_only_by_the_owner(self) -> None:
        self.assertTrue(reclaim.acquire_lock(self.lock, now=self.t, pid=111, alive=lambda p: True))
        self.assertFalse(reclaim.acquire_lock(self.lock, now=self.t + 5, pid=222, alive=lambda p: True))
        reclaim.release_lock(self.lock, pid=222)
        self.assertTrue(self.lock.exists())
        reclaim.release_lock(self.lock, pid=111)
        self.assertFalse(self.lock.exists())

    def test_a_failing_step_is_logged_and_the_next_still_runs(self) -> None:
        a = self.mk("run1")
        self.free = 90 * GIB

        def boom(argv: list[str], timeout_s: float) -> tuple[int, str]:
            raise RuntimeError("x")

        with mock.patch.object(reclaim, "clean_host_caches", side_effect=RuntimeError("cache step broke")):
            out = self.hk(execute=True, cache_kw={})
        self.assertIn("cache step broke", out["steps"]["host_caches"]["error"])
        self.assertFalse(a.exists())
        self.assertIn("housekeeping_error", {r["event"] for r in self.audit_records()})
        self.assertFalse(self.lock.exists())

    def test_the_shared_budget_skips_later_steps(self) -> None:
        self.mk("run1")
        self.free = 90 * GIB
        out = self.hk(execute=True, budget_s=0.0)
        self.assertEqual({v["skipped"] for v in out["steps"].values()}, {"time budget"})

    def test_cli_housekeeping_wiring_and_exit_zero(self) -> None:
        with mock.patch.object(reclaim, "housekeeping", return_value={"ran": False}) as spy, redirect_stdout(StringIO()):
            rc = reclaim.main(["--repo", str(self.repo), "--root", str(self.root), "housekeeping", "--preview-root", str(self.pv),
                               "--keep-substring", "run-a", "--keep-substring", "run-b", "--lock-file", str(self.lock),
                               "--audit-log", str(self.audit)])  # fmt: skip
        self.assertEqual(rc, 0)
        kw = spy.call_args.kwargs
        self.assertFalse(kw["execute"])  # dry-run by default
        self.assertEqual(kw["preview_kw"]["keep"], ["run-a", "run-b"])
        self.assertEqual(kw["preview_kw"]["root"], self.pv)
        self.assertEqual(kw["lock_path"], self.lock)
        with mock.patch.object(reclaim, "housekeeping", side_effect=RuntimeError("x")), redirect_stdout(StringIO()) as buf:
            self.assertEqual(reclaim.main(["housekeeping", "--execute"], host_check=host_guard.allow_all), 0)
        self.assertIn("RuntimeError", buf.getvalue())
        with mock.patch.object(reclaim, "housekeeping", return_value={}) as spy2, redirect_stdout(StringIO()):
            reclaim.main(["housekeeping", "--execute"], host_check=host_guard.allow_all)
        self.assertTrue(spy2.call_args.kwargs["execute"])

    def test_cli_preview_retention_wiring(self) -> None:
        with mock.patch.object(reclaim, "clean_preview_retention", return_value={}) as spy, redirect_stdout(StringIO()):
            self.assertEqual(reclaim.main(["preview-retention", "--preview-root", str(self.pv), "--keep-substring", "k"]), 0)
        self.assertFalse(spy.call_args.kwargs["execute"])
        self.assertEqual(spy.call_args.kwargs["keep"], ["k"])
        self.assertEqual(spy.call_args.kwargs["min_idle_hours"], reclaim.DEFAULT_PREVIEW_IDLE_HOURS)
        for bad in ("0", "-3", "nan"):
            with self.subTest(bad=bad), redirect_stderr(StringIO()), self.assertRaises(SystemExit):
                reclaim.main(["preview-retention", "--min-idle-hours", bad])


class HostGate(HostCaches):
    """CIB-57: host-local actions refuse on a machine that host_guard does not acknowledge (NOT_ACKNOWLEDGED)."""

    DENY = staticmethod(
        lambda kind, resource=None: host_guard.Verdict(False, host_guard.NOT_ACKNOWLEDGED, kind, resource, "unit test refusal")
    )

    def test_docker_categories_are_refused_and_never_run_while_other_caches_still_run(self) -> None:
        asked: list[str] = []

        def only_docker_denied(kind: str, resource: str | None = None) -> host_guard.Verdict:
            asked.append(kind)
            return self.DENY(kind) if kind == "docker" else host_guard.allow_all(kind)

        out = self.run_caches(execute=True, host_check=only_docker_denied)
        cats = cast(dict[str, dict[str, Any]], out["categories"])
        self.assertEqual(cats["docker-dangling-images"]["status"], "NOT_ACKNOWLEDGED")
        self.assertEqual(cats["docker-build-cache"]["status"], "NOT_ACKNOWLEDGED")
        self.assertEqual(cats["uv-cache"]["status"], "ok")
        self.assertFalse([a for a in self.ran if a[0] == "docker"])
        self.assertEqual(set(asked), {"docker"})

    def test_a_dry_run_does_not_ask_the_guard(self) -> None:
        self.run_caches(host_check=lambda k, r=None: self.fail("a dry run must not need an acknowledgement"))

    def test_reclaim_once_refused_runs_nothing_and_does_not_spend_the_rate_limit_slot(self) -> None:
        p = self.wt("cbx-a")
        kw = {"busy": lambda: set(), "free": lambda: self.free, "target_bytes": 110 * GIB}
        out = reclaim.reclaim_once(self.repo, self.root, home=self.home, now=5000.0, host_check=self.DENY, **kw)
        self.assertEqual((out["ran"], out["status"]), (False, "NOT_ACKNOWLEDGED"))
        self.assertTrue(p.is_dir())
        self.assertFalse((self.home / "reclaim-state.json").exists())
        again = reclaim.reclaim_once(self.repo, self.root, home=self.home, now=5001.0, host_check=host_guard.allow_all, **kw)
        self.assertTrue(again["ran"])

    def test_orphans_are_not_signalled_on_an_unacknowledged_host(self) -> None:
        sent: list[tuple[int, int]] = []
        out = reclaim.orphans(
            Path("/nonexistent-root/ldm"), execute=True, ps_rows_fn=lambda: ps_line(10, 1, 48, CHROME), now=NOW, host_check=self.DENY,
            kill=lambda pid, sig: sent.append((pid, sig)),
        )  # fmt: skip
        self.assertEqual([o["pid"] for o in out["orphans"]], [10])
        self.assertEqual(sent, [])
        self.assertEqual(out["host"]["status"], "NOT_ACKNOWLEDGED")
        self.assertEqual(out["results"], {"10": "NOT_ACKNOWLEDGED"})

    def test_main_execute_is_refused_with_exit_3_before_anything_runs_and_dry_run_is_not_gated(self) -> None:
        for argv in (["apply"], ["retention"], ["host-cache"], ["orphans"], ["housekeeping"], ["preview-retention"]):
            with (
                self.subTest(cmd=argv[0]),
                mock.patch.object(reclaim, "apply") as ap,
                mock.patch.object(reclaim, "clean_host_caches") as cc,
                mock.patch.object(reclaim, "orphans") as orp,
                mock.patch.object(reclaim, "housekeeping") as hk,
                mock.patch.object(reclaim, "clean_preview_retention") as pv,
                redirect_stdout(StringIO()) as buf,
            ):
                rc = reclaim.main([*argv, "--execute"], host_check=self.DENY)
                self.assertEqual(rc, 3)
                self.assertEqual(json.loads(buf.getvalue())["status"], "NOT_ACKNOWLEDGED")
                for spy in (ap, cc, orp, hk, pv):
                    spy.assert_not_called()
        with mock.patch.object(reclaim, "clean_host_caches", return_value={}) as cc, redirect_stdout(StringIO()):
            self.assertEqual(reclaim.main(["host-cache"], host_check=self.DENY), 0)
            cc.assert_called_once()


if __name__ == "__main__":
    unittest.main()
