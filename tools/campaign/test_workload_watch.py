"""Tests of workload_watch and backoff (CIB-57): fake clock, fake probes, temporary directories. No process, no network."""

import io
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

import backoff
import workload_executor as wx
import workload_watch as ww
from test_workload_executor import ME, Rig, valid_result


class Probes:
    def __init__(self) -> None:
        self.free: float | None = 150.0
        self.prs: int | None = 2
        self.tip: str | None = "aaaa1111"

    def build(self) -> ww.Probes:
        return ww.Probes(disk_free_gib=lambda: self.free, open_prs=lambda: self.prs, base_tip=lambda: self.tip)


class WatchRig(Rig):
    def setUp(self) -> None:
        super().setUp()
        self.p = Probes()
        self.paths.home.mkdir(parents=True)
        self.out.mkdir()

    def poll(self) -> list[ww.Event]:
        return ww.poll_once(self.spec, self.paths, self.camp, self.rt(), self.p.build())

    def kinds(self, events: list[ww.Event]) -> list[str]:
        return sorted(e.kind for e in events)

    def set_state(self, **kw: Any) -> None:
        with wx.locked_state(self.paths) as st:
            for k, v in kw.items():
                setattr(st, k, v)


class OneNotificationPerEvent(WatchRig):
    def test_the_first_poll_is_a_silent_baseline_and_an_unchanged_state_says_nothing(self) -> None:
        self.assertEqual(self.poll(), [])
        for _ in range(3):
            self.assertEqual(self.poll(), [])

    def test_a_dead_launcher_is_one_event_however_often_it_is_observed_and_a_new_incarnation_is_a_new_event(self) -> None:
        self.set_state(state=wx.ST_RUNNING, pid=4242, started=1000.0, updated=self.clock.now(), last_progress=self.clock.now())
        self.assertEqual(self.kinds(self.poll()), ["launcher_dead"])
        self.assertEqual(self.poll(), [])
        self.assertEqual(self.poll(), [])
        self.set_state(pid=4343, started=2000.0)
        self.assertEqual(self.kinds(self.poll()), ["launcher_dead"])

    def test_a_live_executor_is_not_dead(self) -> None:
        self.alive[4242] = "T"
        self.paths.lock.write_text(json.dumps({"pid": 4242, "start": "T", "boot": "BOOT1"}), encoding="utf-8")
        self.set_state(state=wx.ST_RUNNING, pid=4242, started=1000.0, last_progress=self.clock.now())
        self.assertEqual(self.poll(), [])

    def test_deadline_failed_and_blocked_each_notify_once(self) -> None:
        self.set_state(state=wx.ST_DEADLINE, deadline=5000.0)
        self.assertEqual(self.kinds(self.poll()), ["deadline_expired"])
        self.assertEqual(self.poll(), [])
        self.set_state(state=wx.ST_FAILED, detail="run 2 failed 2 times")
        self.assertEqual(self.kinds(self.poll()), ["executor_failed"])
        self.assertEqual(self.poll(), [])

    def test_stalled_progress_is_noticed_once_per_stall(self) -> None:
        self.alive[4242] = "T"
        self.paths.lock.write_text(json.dumps({"pid": 4242, "start": "T", "boot": "BOOT1"}), encoding="utf-8")
        self.set_state(state=wx.ST_ADMITTING, pid=4242, last_progress=self.clock.now() - 29 * 60)
        self.assertEqual(self.poll(), [])  # 29 min < stall_min
        self.set_state(last_progress=self.clock.now() - 31 * 60)
        self.assertEqual(self.kinds(self.poll()), ["stalled"])
        self.assertEqual(self.poll(), [])
        self.set_state(last_progress=self.clock.now() - 1)  # progressed, then stalled again later
        self.assertEqual(self.poll(), [])
        self.clock.t += 40 * 60
        self.assertEqual(self.kinds(self.poll()), ["stalled"])

    def test_valid_and_invalid_artifacts_and_quarantined_files(self) -> None:
        (self.out / "run1.json").write_text(valid_result(), encoding="utf-8")
        (self.out / "run2.json").write_text("{ torn", encoding="utf-8")
        self.assertEqual(self.kinds(self.poll()), ["artifact_invalid", "run_valid"])
        self.assertEqual(self.poll(), [])
        (self.out / "quarantine").mkdir()
        (self.out / "quarantine" / "run2.json.1").write_text("x", encoding="utf-8")
        self.assertIn("artifact_invalid", self.kinds(self.poll()))
        self.assertEqual(self.poll(), [])

    def test_a_file_the_running_child_is_writing_is_not_reported_invalid(self) -> None:
        self.set_state(state=wx.ST_RUNNING, run=1, pid=ME, started=1.0, last_progress=self.clock.now())
        self.alive[ME] = "ME"
        self.paths.lock.write_text(json.dumps({"pid": ME, "start": "ME", "boot": "BOOT1"}), encoding="utf-8")
        (self.out / "run1.json").write_text("{ half written", encoding="utf-8")
        self.assertEqual(self.poll(), [])

    def test_a_finished_executor_whose_artifact_vanished_is_reported(self) -> None:
        self.set_state(state=wx.ST_DONE)
        self.assertEqual(self.kinds(self.poll()), ["artifact_missing"] * 3)

    def test_disk_gate_transitions_each_notify_once_in_either_direction(self) -> None:
        self.poll()
        self.p.free = 91.0
        self.assertEqual(self.kinds(self.poll()), ["disk_gate"])
        self.p.free = 90.0
        self.assertEqual(self.poll(), [])  # still closed: no news
        self.p.free = 101.0
        events = self.poll()
        self.assertEqual((self.kinds(events), "reached" in events[0].text), (["disk_gate"], True))
        self.p.free = 91.0
        self.assertEqual(self.kinds(self.poll()), ["disk_gate"])

    def test_pr_count_and_base_tip_changes_notify_and_an_unreachable_network_changes_nothing(self) -> None:
        self.poll()
        self.p.prs, self.p.tip = None, None  # gh and git down: no event, no lost baseline
        self.assertEqual(self.poll(), [])
        self.p.prs, self.p.tip = 2, "aaaa1111"  # back, unchanged since the baseline: still nothing
        self.assertEqual(self.poll(), [])
        self.p.prs, self.p.tip = 3, "bbbb2222"
        self.assertEqual(self.kinds(self.poll()), ["base_moved", "nondraft_prs"])

    def test_a_restarted_watcher_repeats_no_notification(self) -> None:
        self.set_state(state=wx.ST_DEADLINE, deadline=5000.0)
        (self.out / "run1.json").write_text(valid_result(), encoding="utf-8")
        self.assertEqual(len(self.poll()), 2)
        again = ww.poll_once(self.spec, self.paths, self.camp, self.rt(), Probes().build())  # a brand new process: everything from disk
        self.assertEqual(again, [])

    def test_only_events_that_need_a_session_write_a_wake_marker_and_only_once(self) -> None:
        self.set_state(state=wx.ST_RUNNING, pid=4242, started=1000.0, updated=self.clock.now(), last_progress=self.clock.now())
        (self.out / "run1.json").write_text(valid_result(), encoding="utf-8")
        self.poll()
        self.poll()
        names = self.markers()
        self.assertEqual(len(names), 1)
        self.assertTrue(names[0].startswith("watch-ab-launcher_dead-"))
        rec = json.loads((self.camp / ".claude" / "completions" / f"{names[0]}.json").read_text())
        self.assertNotIn("workload", rec)  # a wake, not a completion or a failure of the workload

    def test_watch_returns_after_the_first_batch_unless_told_to_keep_running(self) -> None:
        self.set_state(state=wx.ST_DEADLINE, deadline=5000.0)
        out = io.StringIO()
        rt = self.rt()
        self.assertEqual(
            ww.watch(self.spec, self.paths, self.camp, rt, self.p.build(), interval_s=1, keep_running=False, max_polls=5, out=out), 0
        )
        self.assertIn("deadline_expired", out.getvalue())
        self.assertEqual(self.clock.now(), 1_000_000.0)  # it did not even sleep: the first poll had news
        self.set_state(state=wx.ST_IDLE, deadline=self.clock.now() + 10_000, updated=self.clock.now())
        (self.out / "run1.json").write_text(valid_result(), encoding="utf-8")
        out2 = io.StringIO()
        ww.watch(self.spec, self.paths, self.camp, rt, self.p.build(), interval_s=10, keep_running=True, max_polls=3, out=out2)
        self.assertEqual(out2.getvalue().count("run_valid"), 1)
        self.assertEqual(self.clock.now(), 1_000_030.0)  # three polls, each followed by its sleep

    def test_a_terminal_state_ends_a_keep_running_watcher_once_its_events_are_flushed(self) -> None:
        self.set_state(state=wx.ST_FAILED, detail="boom")
        out = io.StringIO()
        ww.watch(self.spec, self.paths, self.camp, self.rt(), self.p.build(), interval_s=10, keep_running=True, max_polls=50, out=out)
        self.assertIn("executor_failed", out.getvalue())
        self.assertEqual(self.clock.now(), 1_000_000.0)  # it exited at once instead of polling a finished workload forever

    def test_the_file_of_a_recorded_child_is_not_validated_while_a_survivor_may_still_write_it(self) -> None:
        self.set_state(state=wx.ST_ADMITTING, child={"pid": 777, "start": "C", "run": 2})  # executor died, survivor still running
        (self.out / "run2.json").write_text("{ half", encoding="utf-8")
        self.assertEqual([e for e in self.poll() if e.kind == "artifact_invalid"], [])


class Rearm(WatchRig):
    def make_executor(self, name: str, state: str) -> wx.Paths:
        paths = wx.Paths.of(self.lane, name)
        paths.home.mkdir(parents=True, exist_ok=True)
        paths.meta.write_text(
            json.dumps({"spec": "s.json", "registry": "r.json", "campaign": str(self.camp), "repo": "r", "lane_home": str(self.lane)}),
            encoding="utf-8",
        )
        with wx.locked_state(paths) as st:
            st.state = state
        return paths

    def test_a_dead_watcher_is_started_again_a_live_one_and_finished_workloads_are_left_alone(self) -> None:
        self.make_executor("running", wx.ST_RUNNING)
        self.make_executor("done", wx.ST_DONE)
        self.make_executor("expired", wx.ST_DEADLINE)
        watched = self.make_executor("watched", wx.ST_ADMITTING)
        self.alive[555] = "W"
        watched.watch_lock.write_text(json.dumps({"pid": 555, "start": "W", "boot": "BOOT1"}), encoding="utf-8")
        calls: list[list[str]] = []
        armed = ww.rearm_all(self.lane, self.rt(), lambda argv, log, env: calls.append(list(argv)) or 1)
        self.assertEqual(armed, ["running"])
        self.assertIn("--keep-running", calls[0])
        self.assertEqual(calls[0][calls[0].index("--spec") + 1], "s.json")
        self.assertEqual(ww.rearm_all(self.lane, self.rt(), lambda *a: 1), ["running"])  # nothing records it as alive until it locks itself


class Backoff(unittest.TestCase):
    def test_retries_with_doubling_waits_then_returns_the_first_success(self) -> None:
        waits: list[float] = []
        calls = {"n": 0}

        def flaky() -> str:
            calls["n"] += 1
            if calls["n"] < 3:
                raise OSError("down")
            return "ok"

        self.assertEqual(backoff.retry_backoff(flaky, attempts=5, base_s=2.0, sleep=waits.append), "ok")
        self.assertEqual(waits, [2.0, 4.0])

    def test_a_persistent_outage_re_raises_the_last_error_after_bounded_attempts_and_caps_the_wait(self) -> None:
        waits: list[float] = []

        def down() -> None:
            raise OSError("still down")

        with self.assertRaises(OSError):
            backoff.retry_backoff(down, attempts=5, base_s=10.0, cap_s=25.0, sleep=waits.append)
        self.assertEqual(waits, [10.0, 20.0, 25.0, 25.0])

    def test_an_error_that_is_not_retriable_is_not_retried(self) -> None:
        with self.assertRaises(ValueError):
            backoff.retry_backoff(lambda: (_ for _ in ()).throw(ValueError("bad")), sleep=lambda s: self.fail("slept"))
        with self.assertRaises(ValueError):
            backoff.retry_backoff(lambda: None, attempts=0)


class GhProbes(unittest.TestCase):
    def test_gh_and_git_failures_are_retried_then_become_none_without_raising(self) -> None:
        waits: list[float] = []
        probes = ww.gh_probes("o/r", Path(tempfile.gettempdir()), "mvp-1.1", sleep=waits.append)
        down = subprocess.CompletedProcess([], 1, "", "no network")
        with mock.patch.object(ww.subprocess, "run", return_value=down):
            self.assertEqual((probes.open_prs(), probes.base_tip()), (None, None))
        self.assertEqual(waits, [2.0, 4.0, 2.0, 4.0])

    def test_a_recovered_network_answers_after_a_failure(self) -> None:
        probes = ww.gh_probes("o/r", Path(tempfile.gettempdir()), "mvp-1.1", sleep=lambda s: None)
        answers = [
            OSError("timeout"),
            subprocess.CompletedProcess([], 0, json.dumps([{"number": 1, "isDraft": False}, {"number": 2, "isDraft": True}]), ""),
        ]

        def run(*a: Any, **k: Any) -> Any:
            r = answers.pop(0)
            if isinstance(r, Exception):
                raise r
            return r

        with mock.patch.object(ww.subprocess, "run", side_effect=run):
            self.assertEqual(probes.open_prs(), 1)  # the draft does not count


if __name__ == "__main__":
    unittest.main()
