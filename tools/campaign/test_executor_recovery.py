"""Process-level recovery of the workload executor and its watcher (CIB-57). Evidence: docs/engineering/evidence/CIB-55-57/.

Every test runs the real `workload_executor.py`, `workload_watch.py`, `tick.py` and `campaign_resume.py` as fresh child processes in the
`test_isolated_recovery` sandbox (throwaway HOME, fake `gh`, `ioreg` and `docker` on PATH), with a fake memory-admission checker under the
throwaway HOME and a tiny Python stand-in for the A/B run. No node, no Chrome, no network, nothing outside the temporary directory. The
processes killed are children this test started.

LOCAL_EQUIVALENT_PASS at best: these show the code recovers in a simulated crash, reboot and outage; they do not show a live overnight run,
a real reboot, launchd, or a real Claude session being woken by the marker."""

import errno
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
import unittest
from typing import Any

import lane
import workload_executor as wx
from test_isolated_recovery import HERE, Sandbox

FAKE_ADMISSION = """#!/usr/bin/env python3
import os, sys
from pathlib import Path
home = Path(os.environ["HOME"])
q = home / "adm-queue.txt"
lines = q.read_text().splitlines() if q.exists() else []
verdict = lines.pop(0) if lines else "ADMIT"
if q.exists():
    q.write_text("\\n".join(lines))
with (home / "adm-calls.log").open("a") as f:
    f.write(verdict + "\\n")
if verdict == "ADMIT":
    print("ADMIT heavy | pressure=1")
    sys.exit(0)
print("REFUSE heavy | pressure=1   reason: " + verdict)
sys.exit(77)
"""
FAKE_RUN = """import json, os, sys, time
from pathlib import Path
out = Path(sys.argv[1])
home = Path(os.environ["HOME"])
delay_file = home / "run-delay.txt"
delay = float(delay_file.read_text()) if delay_file.exists() else 0.2
with (home / "runs.log").open("a") as f:
    f.write(f"start {out.name} {time.time()}\\n")
time.sleep(delay)
split = {a: {"total": {}} for a in ("awaited", "deferred", "deferredContended")}
body = {"schema": "cbx-store-quota-run/1", "outcome": "complete", "scenarios": {"s": {"classes": {"small": {"split": split}}}}}
tmp = out.with_name(out.name + ".tmp")
tmp.write_text(json.dumps(body))
os.replace(tmp, out)
with (home / "runs.log").open("a") as f:
    f.write(f"end {out.name} {time.time()}\\n")
"""
WORKLOAD = "cib30-touch-ab"
LEGACY = "sandbox_legacy_launcher_zz.sh"


class ExecutorSandbox(Sandbox):
    def setUp(self) -> None:
        super().setUp()
        scripts = self.home / "coding-agent-environment" / "scripts"
        scripts.mkdir(parents=True)
        (scripts / "memory-admission.py").write_text(FAKE_ADMISSION, encoding="utf-8")
        (self.root / "fake_run.py").write_text(FAKE_RUN, encoding="utf-8")
        (self.root / "repo").mkdir()
        self.out = self.root / "out"
        shutil.copy(HERE / "workloads.json", self.root / "workloads.json")
        self.set_spec()
        self.env["CODEBAX_LANE_HOME"] = str(self.lane)
        self.paths = wx.Paths.of(self.lane, WORKLOAD)

    def set_spec(self, **change: Any) -> None:
        shipped = json.loads((HERE / "executors" / "cib30-touch-ab.json").read_text(encoding="utf-8"))
        spec = {
            **shipped,
            "out_dir": str(self.out),
            "run_argv": [sys.executable, str(self.root / "fake_run.py"), "{out}"],
            "pair_gap_s": 0.05,
            "refuse_retry_s": 0.05,
            "midrun_poll_s": 0.1,
            "runs": 3,
            "legacy_launcher": LEGACY,
            "foreign_markers": ["sandbox_zz_run.mjs"],  # unique names: the real host's process table can never match
            "foreign_profile_prefixes": ["sandbox-zz-profile-"],
            "lane_job": WORKLOAD,
            "env_pass": [],
            **change,
        }
        (self.root / "spec.json").write_text(json.dumps(spec), encoding="utf-8")

    def base(self) -> list[str]:
        return ["--lane-home", str(self.lane), "--campaign", str(self.camp), "--registry", str(self.root / "workloads.json"),
                "--repo", str(self.root / "repo")]  # fmt: skip

    def executor(self, *words: str) -> subprocess.CompletedProcess[str]:
        return self.cli("workload_executor.py", *self.base(), words[0], "--spec", str(self.root / "spec.json"), *words[1:])

    def start_executor(self) -> subprocess.Popen[str]:
        return self.spawn([sys.executable, str(HERE / "workload_executor.py"), *self.base(), "run", "--spec", str(self.root / "spec.json")])

    def queue_admission(self, *lines: str) -> None:
        (self.home / "adm-queue.txt").write_text("\n".join(lines), encoding="utf-8")

    def wait_for(self, what: str, cond: Any, timeout: float = 20.0) -> None:
        end = time.time() + timeout
        while time.time() < end:
            if cond():
                return
            time.sleep(0.05)
        self.fail(f"timed out waiting for {what}")

    def state(self) -> wx.State:  # type: ignore[override]
        st = wx.read_state(self.paths)
        assert st is not None
        return st

    def valid_runs(self) -> list[str]:
        return sorted(p.name for p in self.out.glob("run*.json")) if self.out.exists() else []

    def marker_ids(self) -> list[str]:
        comp = self.camp / ".claude" / "completions"
        return sorted(p.stem for p in comp.glob("*.json")) if comp.is_dir() else []

    def kill_later(self, pid: int) -> None:
        """At cleanup, SIGKILL the process group `pid` leads (a detached watcher or run child is its own session leader) so no orphaned
        grandchild is still writing into the temporary directory when it is removed."""

        def kill() -> None:
            if pid <= 1:
                return  # never signal init or this test's own group
            for send in (os.killpg, os.kill):
                try:
                    send(pid, signal.SIGKILL)
                    break
                except OSError:
                    continue
            end = time.time() + 3
            while lane.process_start(pid) is not None and time.time() < end:
                time.sleep(0.05)
            time.sleep(0.3)

        self.addCleanup(kill)

    def intervals(self) -> list[tuple[str, float, float]]:
        starts: dict[str, float] = {}
        rows: list[tuple[str, float, float]] = []
        for line in (self.home / "runs.log").read_text().splitlines():
            kind, name, t = line.split()
            if kind == "start":
                starts[name] = float(t)
            else:
                rows.append((name, starts[name], float(t)))
        return rows


class FullRun(ExecutorSandbox):
    def test_a_complete_run_through_the_real_cli_ends_done_with_a_normal_completion_marker(self) -> None:
        p = self.executor("run")
        self.assertEqual((p.returncode, p.stderr), (0, ""))
        self.assertEqual(self.valid_runs(), ["run1.json", "run2.json", "run3.json"])
        self.assertEqual(self.state().state, wx.ST_DONE)
        self.assertEqual(self.marker_ids(), [f"executor-{WORKLOAD}-done-all"])
        checks = (self.home / "adm-calls.log").read_text().splitlines()
        self.assertGreaterEqual(len(checks), 6)  # two consecutive admission checks before each of the three runs
        spans = sorted(self.intervals(), key=lambda r: r[1])
        self.assertTrue(all(a[2] <= b[1] for a, b in zip(spans, spans[1:], strict=False)), "runs must never overlap")


class LauncherKilledMidRun(ExecutorSandbox):
    def test_the_survivor_is_waited_for_never_overlapped_and_the_workload_finishes(self) -> None:
        (self.home / "run-delay.txt").write_text("1.5", encoding="utf-8")
        first = self.start_executor()
        self.wait_for("a child to be recorded", lambda: self.paths.state.exists() and bool(self.state().child))
        child_pid = self.state().child["pid"]
        self.kill_later(child_pid)
        os.kill(first.pid, signal.SIGKILL)
        first.wait(timeout=30)
        self.assertEqual(first.returncode, -signal.SIGKILL)
        self.assertEqual(self.state().state, wx.ST_RUNNING)  # the dead executor left its state behind: a watcher would call it dead
        (self.home / "run-delay.txt").write_text("0.1", encoding="utf-8")
        p = self.executor("run")  # the recovery: lock is stale (dead pid), the surviving child is waited for
        self.assertEqual((p.returncode, p.stderr), (0, ""))
        self.assertEqual(len(self.valid_runs()), 3)
        spans = sorted(self.intervals(), key=lambda r: r[1])
        self.assertEqual(len(spans), 3)  # run 1 was completed by the survivor and not started again
        self.assertTrue(
            all(a[2] <= b[1] for a, b in zip(spans, spans[1:], strict=False)), "the recovered launcher must not overlap the survivor"
        )

    def test_a_second_launcher_refuses_while_the_first_one_is_alive(self) -> None:
        (self.home / "run-delay.txt").write_text("1.0", encoding="utf-8")
        first = self.start_executor()
        self.wait_for("the first executor to run", lambda: self.paths.state.exists() and self.state().state == wx.ST_RUNNING)
        second = self.executor("run")
        self.assertEqual(second.returncode, wx.EXIT_LOCKED)
        self.assertIn("another executor holds the lock", second.stderr)
        first.kill()
        first.wait(timeout=30)
        self.kill_later(self.state().child.get("pid", 0))


class RebootSimulation(ExecutorSandbox):
    def test_a_lock_and_a_child_left_by_the_previous_boot_are_stale_because_their_processes_are_gone(self) -> None:
        gone = self.spawn(["true"])
        gone.wait(timeout=30)
        self.paths.home.mkdir(parents=True)
        self.paths.lock.write_text(json.dumps({"pid": gone.pid, "start": "Sat Dec 19 08:00:00 2026", "boot": "1"}), encoding="utf-8")
        with wx.locked_state(self.paths) as st:
            st.state, st.deadline = wx.ST_RUNNING, time.time() + 3600
            st.child = {"pid": gone.pid, "start": "Sat Dec 19 08:00:00 2026", "boot": "1", "run": 1}
        p = self.executor("run")
        self.assertEqual((p.returncode, p.stderr), (0, ""))
        self.assertEqual(len(self.valid_runs()), 3)

    def test_a_pid_reused_after_the_reboot_by_a_process_with_another_start_time_is_stale(self) -> None:
        other = self.spawn(["sleep", "60"])
        self.paths.home.mkdir(parents=True)
        self.paths.lock.write_text(json.dumps({"pid": other.pid, "start": "Sat Dec 19 08:00:00 2026", "boot": "1"}), encoding="utf-8")
        p = self.executor("run")
        self.assertEqual((p.returncode, p.stderr), (0, ""))

    def test_a_live_pid_with_the_right_start_is_respected_even_when_the_boot_token_differs(self) -> None:
        """A wall-clock step moves kern.boottime: the live executor must not be declared dead and overlapped."""
        holder = self.spawn(["sleep", "60"])
        self.paths.home.mkdir(parents=True)
        self.paths.lock.write_text(
            json.dumps({"pid": holder.pid, "start": lane.process_start(holder.pid), "boot": "a-different-boot-token"}), encoding="utf-8"
        )
        p = self.executor("run")
        self.assertEqual(p.returncode, wx.EXIT_LOCKED)
        self.assertEqual(self.valid_runs(), [])

    def test_the_same_lock_under_the_current_boot_is_respected(self) -> None:
        holder = self.spawn(["sleep", "60"])
        self.paths.home.mkdir(parents=True)
        self.paths.lock.write_text(
            json.dumps({"pid": holder.pid, "start": lane.process_start(holder.pid), "boot": wx.boot_token() or ""}), encoding="utf-8"
        )
        self.assertEqual(self.executor("run").returncode, wx.EXIT_LOCKED)


class DeadlineAndRenewal(ExecutorSandbox):
    def test_expiry_wakes_the_stop_gate_and_tick_until_a_session_renews_then_the_workload_finishes(self) -> None:
        self.set_spec(deadline_h=0.0004)  # about 1.4 s
        self.queue_admission(*["memory pressure high"] * 200)  # refused throughout: nothing may start
        p = self.executor("run")
        self.assertEqual((p.returncode, self.valid_runs()), (wx.EXIT_DEADLINE, []))
        st = self.state()
        self.assertEqual((st.state, (st.attention or {}).get("kind")), (wx.ST_DEADLINE, "deadline"))
        marker = f"executor-{WORKLOAD}-deadline-{int(st.deadline)}"
        self.assertEqual(self.marker_ids(), [marker])
        self.assertEqual(self.executor("run").returncode, wx.EXIT_DEADLINE)  # quiet on relaunch
        self.assertEqual(self.marker_ids(), [marker])
        rc, body = self.stop_check()
        self.assertEqual((rc, body["kind"]), (2, "pending_completion"))  # the stop is refused until the session handles the wake
        self.assertEqual(self.cli("campaign_resume.py", "consume", str(self.camp), marker).returncode, 0)
        rc, body = self.stop_check()
        self.assertEqual((rc, body["kind"]), (2, "pending_event"))  # the marker moved, the tick has not applied it yet
        rc, out = self.tick()
        self.assertTrue(any(e.startswith("marker:executor-") for e in out["consumed_events"]))
        rc, body = self.stop_check()
        self.assertEqual((rc, body["kind"], body["eligible"]), (2, "eligible", [f"executor_attention {WORKLOAD} (deadline)"]))
        self.assertEqual([a["action"] for a in out["next_actions"]], ["executor_attention"])
        self.queue_admission()
        renewed = self.executor("renew", "--hours", "1")
        self.assertEqual(renewed.returncode, 0, renewed.stderr)
        self.assertEqual(self.executor("run").returncode, 0)
        self.assertEqual(self.state().state, wx.ST_DONE)
        self.assertEqual(len(self.valid_runs()), 3)
        rc, body = self.stop_check()
        self.assertNotIn("executor_attention", " ".join(body.get("eligible", [])))


class WatcherLoss(ExecutorSandbox):
    def watcher_pid(self) -> int | None:
        try:
            return int(json.loads(self.paths.watch_lock.read_text())["pid"])
        except (OSError, ValueError, KeyError):
            return None

    def test_a_killed_watcher_is_re_armed_by_the_next_tick_and_a_live_one_is_left_alone(self) -> None:
        self.paths.home.mkdir(parents=True)
        with wx.locked_state(self.paths) as st:
            st.state, st.deadline = wx.ST_IDLE, time.time() + 3600
        self.paths.meta.write_text(
            json.dumps({"spec": str(self.root / "spec.json"), "registry": str(self.root / "workloads.json"), "campaign": str(self.camp),
                        "repo": str(self.root / "repo"), "lane_home": str(self.lane)}),
            encoding="utf-8",
        )  # fmt: skip
        rc, out = self.tick()
        self.assertEqual(out["watchers_rearmed"], [WORKLOAD])
        self.wait_for("the watcher to take its lock", lambda: self.watcher_pid() is not None)
        first = self.watcher_pid()
        assert first is not None
        self.kill_later(first)
        self.assertEqual(self.tick()[1]["watchers_rearmed"], [])  # alive: left alone
        os.kill(first, signal.SIGKILL)
        self.wait_for("the watcher to be gone", lambda: lane.process_start(first) is None)
        self.assertEqual(self.tick()[1]["watchers_rearmed"], [WORKLOAD])
        self.wait_for("a new watcher", lambda: self.watcher_pid() not in (None, first))
        second = self.watcher_pid()
        assert second is not None
        self.kill_later(second)
        self.assertNotEqual(first, second)


# A run child that depends on a network service. The "service" is a loopback port this test keeps BOUND but never listens on until
# cleanup, so no other process can take the port mid-test. A connect() to a bound, non-listening loopback port never succeeds and never
# leaves the machine: Linux refuses it (ECONNREFUSED); this macOS host drops it so it times out (ETIMEDOUT), which the child cuts short
# at 0.5 s and records as "timeout". Both are real kernel outcomes of an unreachable service, not a mock.
# While `net-down` exists in the throwaway HOME the child cannot finish: it half-writes its result (a partial artifact) and exits 1,
# as a run whose connection dropped would. Otherwise it delegates to FAKE_RUN.
# Every attempt, failed or not, logs one unique `start`/`end` pair (keyed by its own pid) to net-intervals.log, including the failure path.
FAKE_NET_RUN = """import os, runpy, socket, sys, time
from pathlib import Path
home = Path(os.environ["HOME"])
out = Path(sys.argv[1])
tag = f"{out.name}:{os.getpid()}"


def mark(kind):
    with (home / "net-intervals.log").open("a") as f:
        f.write(f"{kind} {tag} {time.time()}\\n")


mark("start")
with (home / "net-attempts.log").open("a") as f:
    f.write(f"attempt {out.name}\\n")
try:
    if (home / "net-down").exists():
        s = socket.socket()
        s.settimeout(0.5)
        try:
            s.connect(("127.0.0.1", int((home / "net-port.txt").read_text())))
        except OSError as e:
            with (home / "net-errors.log").open("a") as f:
                f.write(f"{out.name} {e.errno or 'timeout'}\\n")
            out.write_text('{"schema": "cbx-store-quota-run/1", "outcome": "comp')
            sys.exit(1)
        finally:
            s.close()
    runpy.run_path("@FAKE_RUN@", run_name="__main__")
finally:
    mark("end")
"""


class NetworkOutage(ExecutorSandbox):
    """CIB-57 real child-process network interruption. The outage exists only inside the test's own run child: no interface, route,
    DNS, firewall or proxy is touched and no external host is contacted. LOCAL_EQUIVALENT_PASS at best: it is not a real uplink drop."""

    def setUp(self) -> None:
        super().setUp()
        guard = socket.socket()
        self.addCleanup(guard.close)  # held until cleanup: no other process can take the port, and it never listens
        guard.bind(("127.0.0.1", 0))
        port = guard.getsockname()[1]
        (self.home / "net-port.txt").write_text(str(port), encoding="utf-8")
        script = self.root / "fake_net_run.py"
        script.write_text(FAKE_NET_RUN.replace("@FAKE_RUN@", str(self.root / "fake_run.py")), encoding="utf-8")
        self.net_argv = [sys.executable, str(script), "{out}"]

    def down(self, on: bool) -> None:
        flag = self.home / "net-down"
        if on:
            flag.write_text("1", encoding="utf-8")
        else:
            flag.unlink(missing_ok=True)

    def attempts(self) -> list[str]:
        f = self.home / "net-attempts.log"
        return f.read_text().splitlines() if f.exists() else []

    def attempt_intervals(self) -> list[tuple[str, float, float]]:
        """One (tag, start, end) per attempt, failed ones included. Fails when any attempt lacks its start or its end."""
        starts: dict[str, float] = {}
        ends: dict[str, float] = {}
        for line in (self.home / "net-intervals.log").read_text().splitlines():
            kind, tag, t = line.split()
            book = starts if kind == "start" else ends
            self.assertNotIn(tag, book, f"duplicate {kind} for {tag}")
            book[tag] = float(t)
        self.assertEqual(sorted(starts), sorted(ends), "every attempt has exactly one start and one end")
        self.assertEqual(len(starts), len(self.attempts()), "every attempt is recorded, including the refused ones")
        spans = sorted(((tag, starts[tag], ends[tag]) for tag in starts), key=lambda r: r[1])
        self.assertTrue(all(a[1] <= a[2] for a in spans))
        return spans

    def assert_no_overlap(self, spans: list[tuple[str, float, float]]) -> None:
        for a, b in zip(spans, spans[1:], strict=False):
            self.assertLessEqual(a[2], b[1], f"attempt {b[0]} started before {a[0]} ended")

    def test_a_dropped_connection_in_a_run_child_is_quarantined_and_the_run_repeated_without_overlap(self) -> None:
        self.set_spec(run_argv=self.net_argv, max_failures=50)
        self.down(True)
        proc = self.start_executor()
        self.wait_for("the first refused attempt", lambda: (self.home / "net-errors.log").exists())
        self.down(False)  # the network comes back while the executor is retrying
        out, err = proc.communicate(timeout=60)
        self.assertEqual((proc.returncode, err), (0, ""), out)
        self.assertEqual(self.valid_runs(), ["run1.json", "run2.json", "run3.json"])
        st = self.state()
        self.assertEqual(st.state, wx.ST_DONE)
        self.assertGreaterEqual(st.failures.get("1", 0), 1)  # the interrupted attempt was counted, not hidden
        quarantined = sorted((self.out / "quarantine").glob("run1.*"))
        self.assertTrue(quarantined, "the half-written artifact is moved aside, never deleted")
        self.assertIn('"outcome": "comp', quarantined[0].read_text(encoding="utf-8"))
        refused = (self.home / "net-errors.log").read_text().split()
        self.assertIn(refused[1], {str(errno.ECONNREFUSED), str(errno.ETIMEDOUT), "timeout"})  # a real kernel outcome, not a mock
        spans = self.attempt_intervals()
        self.assertEqual(len(spans), st.failures.get("1", 0) + 3)  # the failed attempts plus the three valid runs, each paired
        self.assertGreaterEqual(sum(1 for t in spans if t[0].startswith("run1.json")), 2)  # the refused attempt and its retry
        self.assert_no_overlap(spans)  # a retry never overlaps the failed attempt before it or any later run
        self.assertEqual(self.marker_ids(), [f"executor-{WORKLOAD}-done-all"])

    def test_an_outage_that_outlasts_the_failure_budget_stops_loudly_and_a_renewal_after_recovery_finishes(self) -> None:
        self.set_spec(run_argv=self.net_argv, max_failures=2)
        self.down(True)
        p = self.executor("run")
        self.assertEqual(p.returncode, wx.EXIT_FAILED, p.stderr)
        st = self.state()
        self.assertEqual((st.state, (st.attention or {}).get("kind")), (wx.ST_FAILED, "failed"))
        self.assertEqual(self.attempts(), ["attempt run1.json"] * 2)  # bounded: no retry storm during the outage
        self.assertEqual(self.valid_runs(), [])  # nothing half-written is counted as a result
        self.assertEqual(len(list((self.out / "quarantine").glob("run1.*"))), 2)
        self.assertEqual(len(self.marker_ids()), 1)  # one wake event, not one per attempt
        self.assertEqual(self.executor("run").returncode, wx.EXIT_FAILED)  # a relaunch during the outage stays stopped and quiet
        self.assertEqual(len(self.marker_ids()), 1)
        self.assertEqual(len(self.attempts()), 2)
        outage_spans = self.attempt_intervals()
        self.assertEqual(len(outage_spans), 2)  # both refused attempts are paired
        self.assert_no_overlap(outage_spans)
        self.down(False)
        renewed = self.executor("renew", "--hours", "1")
        self.assertEqual(renewed.returncode, 0, renewed.stderr)
        self.assertEqual(self.executor("run").returncode, 0)
        self.assertEqual(self.state().state, wx.ST_DONE)
        self.assertEqual(self.valid_runs(), ["run1.json", "run2.json", "run3.json"])
        all_spans = self.attempt_intervals()
        self.assertEqual(len(all_spans), 5)  # two refused attempts, then three valid runs, all paired
        self.assert_no_overlap(all_spans)


if __name__ == "__main__":
    unittest.main()
