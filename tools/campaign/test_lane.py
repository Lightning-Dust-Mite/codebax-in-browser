"""Tests of the lane scheduler with a mock clock, fake jobs and a fake process table. No real heavy work and no real child process."""

import contextlib
import io
import json
import os
import tempfile
import unittest
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any
from unittest import mock

import hermetic
import host_guard
import lane
from lane import EXIT_LOCKED, Job, StopFlag, acquire_lock, pick, registry, run_loop

ME = 4242


class FakeClock:
    def __init__(self) -> None:
        self.t = 1_000_000.0
        self.on_sleep: Callable[[], None] | None = None

    def now(self) -> float:
        return self.t

    def sleep(self, seconds: float) -> None:
        if self.on_sleep is not None:
            self.on_sleep()
        self.t += max(0.0, seconds)


class FakeProcs:
    """pid -> start time of the processes that exist."""

    def __init__(self) -> None:
        self.table: dict[int, str] = {ME: "me-start"}

    def __call__(self, pid: int) -> str | None:
        return self.table.get(pid)


class FakeChild:
    def __init__(self, launcher: "FakeLauncher", pid: int, minutes: float, rc: int, ignores_term: bool) -> None:
        self.launcher, self.pid, self.start = launcher, pid, f"start-{pid}"
        self.left = minutes * 60
        self.rc = rc
        self.ignores_term = ignores_term
        launcher.procs.table[pid] = self.start

    def wait(self, timeout: float) -> int | None:
        step = min(timeout, self.left)
        self.launcher.clock.t += step
        self.left -= step
        for hook in self.launcher.during:
            hook(self)
        if self.left <= 0:
            self.launcher.procs.table.pop(self.pid, None)
            return self.rc
        return None

    def terminate(self) -> bool:
        if self.launcher.procs(self.pid) != self.start:
            return False
        self.launcher.terminated.append(self.pid)
        if not self.ignores_term:
            self.left, self.rc = 0.0, -15
        return True


class FakeLauncher:
    """Each job runs for `minutes[name]` (default: its window) and exits with the next code of `rcs[name]` (default 0)."""

    def __init__(self, clock: FakeClock, procs: FakeProcs) -> None:
        self.clock, self.procs = clock, procs
        self.started: list[str] = []
        self.terminated: list[int] = []
        self.minutes: dict[str, float] = {}
        self.rcs: dict[str, list[int]] = {}
        self.ignores_term: set[str] = set()
        self.during: list[Callable[[FakeChild], None]] = []
        self.next_pid = 1000

    def start(self, argv: Sequence[str], cwd: str, log: Path) -> FakeChild:
        name = log.stem
        self.started.append(name)
        self.next_pid += 1
        codes = self.rcs.get(name, [])
        rc = codes.pop(0) if codes else 0
        minutes = self.minutes.get(name, float(argv[-1]))
        return FakeChild(self, self.next_pid, minutes, rc, name in self.ignores_term)


class LaneCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.home = Path(self._tmp.name) / "lane"
        self.clock = FakeClock()
        self.procs = FakeProcs()
        self.launcher = FakeLauncher(self.clock, self.procs)
        self.admissions: list[str] = []
        self.verdicts: list[str] = []
        self.stop = StopFlag()
        self.admit_fn: Callable[[str], tuple[str, str]] = self.admit
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)

    def add(self, name: str, window_min: float = 30.0, **kw: Any) -> None:
        job = Job(name=name, argv=["job", name, "{minutes}"], cwd="/nonexistent", window_min=window_min, **kw)
        with registry(self.home) as reg:
            reg["jobs"][name] = lane.asdict(job)

    def admit(self, weight: str) -> tuple[str, str]:
        self.admissions.append(weight)
        verdict = self.verdicts.pop(0) if self.verdicts else "ADMIT"
        return verdict, verdict

    def go(
        self,
        max_slices: int | None = None,
        starvation_windows: int = lane.DEFAULT_STARVATION_WINDOWS,
        probe: Callable[[Sequence[str], str], int] = lambda argv, cwd: 1,
    ) -> int:
        return run_loop(
            self.home,
            clock=self.clock,
            launcher=self.launcher,
            admit=self.admit_fn,
            identity=self.procs,
            probe=probe,
            stop=self.stop,
            pid=ME,
            starvation_windows=starvation_windows,
            max_slices=max_slices,
        )

    def job(self, name: str) -> dict[str, object]:
        with registry(self.home) as reg:
            return dict(reg["jobs"][name])


class Fairness(LaneCase):
    def test_two_equal_jobs_alternate_windows(self) -> None:
        self.add("sim")
        self.add("other")
        self.assertEqual(self.go(max_slices=6), 0)
        self.assertEqual(self.launcher.started, ["other", "sim", "other", "sim", "other", "sim"])

    def test_long_job_gets_time_slices_not_the_lane(self) -> None:
        self.add("sim", window_min=60.0)
        self.add("cold", window_min=15.0)
        self.go(max_slices=10, starvation_windows=10)
        # charged by measured minutes: the 15-minute job gets about four windows per sim window, the sim still runs
        self.assertEqual(self.launcher.started.count("sim"), 2)
        self.assertEqual(self.launcher.started.count("cold"), 8)

    def test_default_starvation_bound_caps_the_long_jobs_share_by_windows(self) -> None:
        # the bound counts windows, not minutes: at 60/15 and K=3 the sim gets 3 of 10 slices (W_sim / (W_sim + K * W_short) of lane time)
        self.add("sim", window_min=60.0)
        self.add("cold", window_min=15.0)
        self.go(max_slices=10)
        self.assertEqual((self.launcher.started.count("sim"), self.launcher.started.count("cold")), (3, 7))

    def test_interactive_runs_first_and_batch_is_never_starved_past_the_bound(self) -> None:
        self.add("golden", priority="interactive", window_min=10.0)
        self.add("sim", window_min=30.0)
        self.go(max_slices=40, starvation_windows=3)
        self.assertEqual(self.launcher.started[0], "golden")
        skips = longest = 0
        for name in self.launcher.started:
            skips = 0 if name == "sim" else skips + 1
            longest = max(longest, skips)
        self.assertEqual(longest, 3)
        self.assertGreaterEqual(self.launcher.started.count("sim"), 10)

    def test_pick_prefers_the_most_starved_job(self) -> None:
        a = Job(name="a", argv=["x"], cwd="/", priority="interactive")
        b = Job(name="b", argv=["x"], cwd="/", waited=3, vruntime=99.0)
        self.assertEqual(pick([a, b], 3), b)
        self.assertEqual(pick([a, b], 4), a)
        self.assertIsNone(pick([], 3))


class Admission(LaneCase):
    def test_refusal_starts_nothing_and_backs_off_exponentially(self) -> None:
        self.add("sim")
        self.verdicts = ["REFUSE", "UNPARSEABLE", "REFUSE", "ADMIT"]
        t0 = self.clock.t
        self.go(max_slices=1)
        self.assertEqual(self.admissions, ["heavy"] * 4)
        self.assertEqual(self.launcher.started, ["sim"])
        # 60 + 120 + 240 s of backoff before the admitted slice
        self.assertGreaterEqual(self.clock.t - t0, 60 + 120 + 240 + 30 * 60)
        with registry(self.home) as reg:
            self.assertNotIn("heavy", reg["backoff"])

    def test_backoff_is_capped(self) -> None:
        self.add("sim")
        self.verdicts = ["REFUSE"] * 8 + ["ADMIT"]
        self.go(max_slices=1)
        with registry(self.home) as reg:
            self.assertEqual(reg["backoff"], {})
        self.assertEqual(self.launcher.started, ["sim"])

    def test_checks_are_spaced_by_the_minimum_interval(self) -> None:
        self.add("a", window_min=0.1)
        self.add("b", window_min=0.1)
        stamps: list[float] = []
        orig = self.admit

        def timed(weight: str) -> tuple[str, str]:
            stamps.append(self.clock.t)
            return orig(weight)

        self.admit_fn = timed
        self.go(max_slices=3)
        self.assertTrue(all(b - a >= lane.ADMISSION_MIN_INTERVAL_S for a, b in zip(stamps, stamps[1:], strict=False)))

    def test_a_job_exit_code_meaning_refused_is_not_a_failure(self) -> None:
        self.add("sim", refused_rcs=[3])
        self.launcher.rcs["sim"] = [3]
        self.go(max_slices=1)
        j = self.job("sim")
        self.assertEqual((j["failures"], j["status"], j["slices"]), (0, "ready", 0))


class Crashes(LaneCase):
    def test_crash_marks_retry_then_failed_after_the_cap_and_keeps_job_state(self) -> None:
        own_state = Path(self._tmp.name) / "job-state.json"
        own_state.write_text('{"done": 7}')
        self.add("sim", max_failures=3)
        self.launcher.rcs["sim"] = [1, 1, 1]
        self.assertEqual(self.go(max_slices=10), 0)
        self.assertEqual(self.launcher.started, ["sim"] * 3)
        j = self.job("sim")
        self.assertEqual((j["status"], j["failures"], j["last_rc"]), ("failed", 3, 1))
        self.assertEqual(own_state.read_text(), '{"done": 7}')
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(lane.main(["--home", str(self.home), "resume", "sim"]), 0)
        self.assertEqual((self.job("sim")["status"], self.job("sim")["failures"]), ("ready", 0))

    def test_a_retry_waits_and_a_success_resets_the_count(self) -> None:
        self.add("sim")
        self.add("other")
        self.launcher.rcs["sim"] = [1]
        self.go(max_slices=4)
        self.assertEqual(self.launcher.started, ["other", "sim", "other", "sim"])
        self.assertEqual(self.job("sim")["failures"], 0)


class Locking(LaneCase):
    def write_lock(self, pid: int, start: str) -> None:
        self.home.mkdir(parents=True, exist_ok=True)
        (self.home / "lane.lock").write_text(json.dumps({"pid": pid, "start": start}))

    def test_live_holder_refuses(self) -> None:
        self.procs.table[77] = "s77"
        self.write_lock(77, "s77")
        self.add("sim")
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(self.go(max_slices=1), EXIT_LOCKED)
        self.assertEqual(self.launcher.started, [])

    def test_dead_holder_and_reused_pid_are_stale(self) -> None:
        self.write_lock(77, "s77")  # process gone
        self.assertTrue(acquire_lock(self.home, self.procs, ME)[0])
        self.procs.table[78] = "new-process"
        self.write_lock(78, "old-process")  # pid reused by an unrelated process
        self.assertTrue(acquire_lock(self.home, self.procs, ME)[0])

    def test_lock_released_after_run(self) -> None:
        self.add("sim")
        self.go(max_slices=1)
        self.assertFalse((self.home / "lane.lock").exists())


class Signals(LaneCase):
    def test_overrun_sigterms_only_the_own_child(self) -> None:
        self.procs.table[555] = "foreign"
        self.add("sim", window_min=10.0, grace_min=5.0)
        self.add("waits", blocked_by=[{"pid": 555, "start": "foreign"}])
        self.launcher.minutes["sim"] = 60.0
        self.go(max_slices=1)
        self.assertEqual(self.launcher.terminated, [1001])
        self.assertIn(555, self.procs.table)
        self.assertEqual(self.job("sim")["status"], "retry")

    def test_popen_child_never_signals_a_different_process(self) -> None:
        proc = mock.Mock(pid=31337)
        proc.poll.return_value = None
        child = lane.PopenChild(proc, "original", lambda pid: "someone-else")
        with mock.patch("os.kill") as kill:
            self.assertFalse(child.terminate())
            kill.assert_not_called()
        child = lane.PopenChild(proc, "original", lambda pid: "original")
        with mock.patch("os.kill") as kill:
            self.assertTrue(child.terminate())
            kill.assert_called_once_with(31337, lane.signal.SIGTERM)

    def test_first_stop_finishes_the_window_second_stop_terminates(self) -> None:
        self.add("sim")
        self.launcher.during.append(lambda c: setattr(self.stop, "count", max(self.stop.count, 1)))
        self.go()
        self.assertEqual((self.launcher.started, self.launcher.terminated), (["sim"], []))
        self.assertEqual(self.job("sim")["last_rc"], 0)
        self.stop.count = 0
        self.launcher.during = [lambda c: setattr(self.stop, "count", 2)]
        self.go()
        self.assertEqual(self.launcher.terminated, [1002])

    def test_a_survivor_of_an_earlier_runner_is_waited_for_not_signalled(self) -> None:
        self.add("sim")
        self.procs.table[900] = "old"
        with registry(self.home) as reg:
            reg["running"] = {"job": "sim", "pid": 900, "start": "old", "started_at": self.clock.t}
        sleeps = {"n": 0}

        def survivor_exits_on_third_sleep() -> None:
            sleeps["n"] += 1
            if sleeps["n"] == 3:
                self.procs.table.pop(900, None)

        self.clock.on_sleep = survivor_exits_on_third_sleep
        with mock.patch("os.kill") as kill:
            self.go(max_slices=1)
            kill.assert_not_called()
        self.assertEqual(self.launcher.started, ["sim"])
        self.assertEqual(self.launcher.terminated, [])


class Registry(LaneCase):
    def test_blocked_job_waits_for_the_foreign_process(self) -> None:
        self.procs.table[42] = "sim-elsewhere"
        self.add("sim", blocked_by=[{"pid": 42, "start": "sim-elsewhere"}])
        self.add("cold", window_min=15.0)
        self.go(max_slices=2)
        self.assertEqual(self.launcher.started, ["cold", "cold"])
        self.procs.table[42] = "a-new-process-same-pid"
        self.go(max_slices=1)
        self.assertEqual(self.launcher.started[-1], "sim")

    def test_cli_edit_between_rounds_survives_the_runner_save(self) -> None:
        self.add("a")
        self.add("b")

        def pause_b(child: FakeChild) -> None:
            if not self.job("b")["paused"]:
                with contextlib.redirect_stdout(io.StringIO()):
                    lane.main(["--home", str(self.home), "pause", "b"])

        self.launcher.during.append(pause_b)
        self.go(max_slices=3)
        self.assertNotIn("b", self.launcher.started[1:])
        self.assertTrue(self.job("b")["paused"])

    def test_cli_add_list_status_and_placeholders(self) -> None:
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = lane.main(
                ["--home", str(self.home), "add", "cold", "--cwd", ".", "--units", "12", "--", "node", "r.mjs", "--stop-after", "{units}"]
            )
            self.assertEqual(rc, 0)
            self.assertEqual(
                lane.main(["--home", str(self.home), "add", "sim", "--cwd", ".", "--window-min", "45", "--paused", "--", "s", "{minutes}"]),
                0,
            )
            self.assertEqual(lane.main(["--home", str(self.home), "list"]), 0)
            self.assertEqual(lane.main(["--home", str(self.home), "status", "--json"]), 0)
        text = out.getvalue()
        self.assertIn("--stop-after 12", text)
        self.assertIn("s 45", text)
        self.assertIn("paused", text)
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(lane.main(["--home", str(self.home), "pause", "nope"]), 2)

    def test_nothing_to_run_exits_and_done_check_finishes_a_job(self) -> None:
        self.add("golden", done_check=["true"])
        self.assertEqual(self.go(probe=lambda argv, cwd: 0), 0)
        self.assertEqual(self.launcher.started, ["golden"])
        self.assertEqual(self.job("golden")["status"], "done")

    def test_real_process_start_identifies_this_process(self) -> None:
        self.assertIsNotNone(lane.process_start(os.getpid()))
        self.assertIsNone(lane.process_start(0))


class Names(LaneCase):
    def cli(self, *words: str) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = lane.main(["--home", str(self.home), *words])
        return rc, out.getvalue(), err.getvalue()

    def test_add_refuses_unsafe_names(self) -> None:
        for bad in ("../x", "../../../escape", "/abs/path", "", "a" * 65, "caf\u00e9", ".hidden", "a/b"):
            with self.subTest(name=bad):
                rc, _, err = self.cli("add", bad, "--cwd", ".", "--", "true")
                self.assertEqual(rc, 2)
                self.assertIn("unsafe job name", err)
        self.assertEqual(self.cli("add", "a" * 64, "--cwd", ".", "--", "true")[0], 0)
        self.assertEqual(self.cli("pause", "../x")[0], 2)
        with registry(self.home) as reg:
            self.assertEqual(list(reg["jobs"]), ["a" * 64])

    def test_a_poisoned_registry_entry_is_never_run_nor_used_as_a_path(self) -> None:
        self.add("good")
        with registry(self.home) as reg:
            evil = dict(reg["jobs"]["good"], name="../../escape")
            reg["jobs"]["../../escape"] = evil
            reg["jobs"]["/tmp/abs"] = dict(evil, name="/tmp/abs")
            reg["jobs"]["mismatch"] = dict(evil, name="good")
        self.go(max_slices=3)
        self.assertEqual(self.launcher.started, ["good", "good", "good"])
        self.assertEqual(sorted(p.name for p in self.home.rglob("*") if "escape" in p.name), [])
        info = lane.describe(self.home, self.procs)
        self.assertEqual(sorted(info["refused_entries"]), ["'../../escape'", "'/tmp/abs'", "'mismatch'"])
        with self.assertRaises(ValueError):
            lane.job_log(self.home, "../x")

    def test_add_warns_without_a_done_check_and_redacts_assignments(self) -> None:
        rc, out, err = self.cli("add", "cold", "--cwd", ".", "--", "env", "API_TOKEN=s3cret", "node", "r.mjs")
        self.assertEqual(rc, 0)
        self.assertIn("API_TOKEN=***", out)
        self.assertNotIn("s3cret", out + err)
        self.assertIn("no --done-check", err)
        rc, out, _ = self.cli("status", "--json")
        self.assertNotIn("s3cret", out)
        self.assertEqual(json.loads(out)["jobs"]["cold"]["argv"], ["env", "API_TOKEN=***", "node", "r.mjs"])
        self.assertNotIn("no --done-check", self.cli("add", "g", "--cwd", ".", "--done-check", "true", "--", "x")[2])


class Policy(unittest.TestCase):
    def test_equal_vruntime_goes_to_the_job_that_ended_earlier_not_the_first_name(self) -> None:
        a = Job(name="a", argv=["x"], cwd="/", vruntime=10.0, last_end=200.0)
        b = Job(name="b", argv=["x"], cwd="/", vruntime=10.0, last_end=100.0)
        self.assertEqual(pick([a, b], 3), b)

    def test_class_beats_name_and_virtual_time(self) -> None:
        batch = Job(name="a-batch", argv=["x"], cwd="/", vruntime=0.0)
        inter = Job(name="z-interactive", argv=["x"], cwd="/", priority="interactive", vruntime=50.0, last_end=999.0)
        self.assertEqual(pick([batch, inter], 3), inter)


class UnknownIdentity(LaneCase):
    def test_a_survivor_whose_start_was_never_read_counts_as_alive(self) -> None:
        self.add("sim")
        self.procs.table[900] = "real-start"
        with registry(self.home) as reg:
            reg["running"] = {"job": "sim", "pid": 900, "start": lane.UNKNOWN_START, "started_at": self.clock.t}
        sleeps = {"n": 0}

        def exits_on_third_sleep() -> None:
            sleeps["n"] += 1
            if sleeps["n"] == 3:
                self.procs.table.pop(900, None)

        self.clock.on_sleep = exits_on_third_sleep
        survivor_alive_during_slice: list[bool] = []
        self.launcher.during.append(lambda c: survivor_alive_during_slice.append(900 in self.procs.table))
        self.go(max_slices=1)
        self.assertGreaterEqual(sleeps["n"], 3)
        self.assertFalse(any(survivor_alive_during_slice))
        self.assertEqual(self.launcher.started, ["sim"])

    def test_ps_failure_now_counts_as_alive_and_never_permits_a_signal(self) -> None:
        self.assertTrue(lane.same_process(lambda pid: lane.UNKNOWN_START, 5, "s"))
        self.assertFalse(lane.same_process(lambda pid: None, 5, "s"))
        self.assertFalse(lane.same_process(lambda pid: "other", 5, "s"))
        proc = mock.Mock(pid=31337)
        proc.poll.return_value = None
        child = lane.PopenChild(proc, lane.UNKNOWN_START, lambda pid: lane.UNKNOWN_START)
        with mock.patch("os.kill") as kill:
            self.assertFalse(child.terminate())
            kill.assert_not_called()

    def test_failed_ps_at_launch_is_recorded_as_unknown(self) -> None:
        proc = mock.Mock(pid=31337)
        with mock.patch("subprocess.Popen", return_value=proc):
            child = lane.PopenLauncher(identity=lambda pid: None).start(["x"], ".", Path(self._tmp.name) / "l" / "x.log")
        self.assertEqual(child.start, lane.UNKNOWN_START)


_ISOLATION: hermetic.Isolation | None = None
_REAL_HOME = Path.home()


def setUpModule() -> None:
    global _ISOLATION
    _ISOLATION = hermetic.install()


def tearDownModule() -> None:
    if _ISOLATION is not None:
        _ISOLATION.restore()


class Hermetic(unittest.TestCase):
    """CIB-153: the lane's production admission function cannot reach the real checker from a test."""

    def test_system_admission_cannot_run_the_real_checker(self) -> None:
        self.assertNotEqual(Path.home(), _REAL_HOME)
        with self.assertRaises(AssertionError):
            lane.system_admission("heavy")


class HostGate(LaneCase):
    """CIB-57: `lane.py run` refuses on an unacknowledged host, and the admission wrapper never lets one through."""

    def test_run_exits_74_and_starts_nothing_when_the_host_is_not_acknowledged(self) -> None:
        self.add("a")
        deny = lambda kind, resource=None: host_guard.Verdict(False, host_guard.NOT_ACKNOWLEDGED, kind, resource, "wrong machine")  # noqa: E731
        err = io.StringIO()
        with contextlib.redirect_stderr(err), mock.patch.object(lane, "run_loop") as loop:
            rc = lane.main(["--home", str(self.home), "run"], host_check=deny)
        self.assertEqual(rc, lane.EXIT_NOT_ACKNOWLEDGED)
        loop.assert_not_called()
        self.assertIn("NOT_ACKNOWLEDGED", err.getvalue())

    def test_run_passes_a_guarded_admission_to_the_loop(self) -> None:
        seen: dict[str, Any] = {}
        with (
            mock.patch.object(lane, "system_admission", return_value=("ADMIT", "ok")) as inner,
            mock.patch.object(lane, "run_loop", side_effect=lambda home, **kw: seen.update(kw) or 0),
        ):
            self.assertEqual(lane.main(["--home", str(self.home), "run"], host_check=host_guard.allow_all), 0)
            self.assertEqual(seen["admit"]("heavy"), ("ADMIT", "ok"))
            inner.assert_called_once_with("heavy")


if __name__ == "__main__":
    unittest.main()
