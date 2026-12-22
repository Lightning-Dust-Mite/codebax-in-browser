"""Isolated sandbox simulations of the continuation scenarios S1-S4 (CIB-57). Evidence note:
docs/engineering/evidence/CIB-55-57/continuation-verification-2026-12-18.md.

Every test runs the real CLIs (`tick.py`, `dispatch.py`, `campaign_resume.py`) as fresh child processes against a temporary fake campaign
directory, a fake `gh` shim first on PATH and a throwaway HOME. Nothing reaches the real campaign directory, the real GitHub, ~/.claude,
launchd or the real memory-admission checker. The one process killed is a child this test started.

These are LOCAL simulations: the results are LOCAL_EQUIVALENT_PASS at best. They do not show that a live `claude` session continues without
a human message, that the Stop hook meets its timeout, or that anything survives a real overnight run or reboot."""

import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from typing import Any

import campaign_resume
import dispatch

HERE = Path(__file__).resolve().parent
UUID_HERE = "11111111-1111-4111-8111-111111111111"
UUID_ELSEWHERE = "22222222-2222-4222-8222-222222222222"
GH_SHIM = """#!/bin/sh
echo "$@" >> "$FAKE_GH_LOG"
cat "$FAKE_GH_PRS"
"""
IOREG_SHIM = """#!/bin/sh
[ -n "$FAKE_IOREG_FAIL" ] && exit 1
echo "    \\"IOPlatformUUID\\" = \\"${FAKE_IOREG_UUID:-11111111-1111-4111-8111-111111111111}\\""
"""
DOCKER_SHIM = """#!/bin/sh
echo "$@" >> "$HOME/docker.log"  # HOME survives the cache runner's scrubbed environment
case "$1 $2" in
  "context show") echo sandbox;;
  "context inspect") echo unix:///var/run/docker.sock;;
  "--context sandbox") echo SANDBOX-DAEMON;;
esac
"""
CRASH_CHILD = """
import os, sys, time
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import campaign_resume, dispatch
camp = Path(sys.argv[2])
campaign_resume.register_job(camp, "J1", pid=os.getpid(), command="simulated worker")
dispatch.claim(camp, ["T1"], time.time() - dispatch.CLAIM_TTL_S - 10)  # a claim already past its TTL, as after a long-dead worker
with dispatch.locked_state(dispatch.state_path(camp)):  # die while holding the state lock
    print("READY", flush=True)
    time.sleep(300)
"""
CLAIM_CHILD = (
    "import sys, json; from pathlib import Path; sys.path.insert(0, sys.argv[1]); import dispatch\n"
    "print(json.dumps(dispatch.claim(Path(sys.argv[2]), ['T9'], 1.0)))\n"
)


class Sandbox(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name).resolve()
        self.camp, self.lane, self.home, self.bin = (self.root / n for n in ("camp", "lane", "home", "bin"))
        for d in (self.camp, self.lane, self.home, self.bin):
            d.mkdir()
        self.reg = self.root / "registry.json"
        self.reg.write_text(json.dumps({"schema_version": 1, "workloads": []}), encoding="utf-8")
        self.prs_file = self.root / "prs.json"
        self.gh_log = self.root / "gh.log"
        self.set_prs([])
        for name, text in (("gh", GH_SHIM), ("ioreg", IOREG_SHIM), ("docker", DOCKER_SHIM)):
            shim = self.bin / name
            shim.write_text(text, encoding="utf-8")
            shim.chmod(0o755)
        self.docker_log = self.home / "docker.log"
        self.env = {
            **os.environ, "HOME": str(self.home), "PATH": f"{self.bin}{os.pathsep}/usr/bin{os.pathsep}/bin",  # no real docker, brew or npm
            "FAKE_IOREG_UUID": UUID_HERE,
            "CODEBAX_CAMPAIGN_DIR": str(self.camp), "CODEBAX_REPO": str(self.root / "repo"), "FAKE_GH_PRS": str(self.prs_file),
            "FAKE_GH_LOG": str(self.gh_log), "PYTHONDONTWRITEBYTECODE": "1",
        }  # fmt: skip
        self.children: list[subprocess.Popen[str]] = []
        self.addCleanup(self._reap)

    def _reap(self) -> None:
        for c in self.children:
            if c.poll() is None:
                c.kill()
            c.wait()
            for f in (c.stdout, c.stderr):
                if f:
                    f.close()

    def set_prs(self, prs: list[dict[str, Any]]) -> None:
        self.prs_file.write_text(json.dumps(prs), encoding="utf-8")

    def queue(self, *tasks: dict[str, Any]) -> None:
        (self.camp / "DISPATCH-QUEUE.json").write_text(json.dumps(list(tasks)), encoding="utf-8")

    def args(self) -> list[str]:
        return [
            "--campaign", str(self.camp), "--registry", str(self.reg), "--lane-home", str(self.lane), "--repo", str(self.root / "repo"),
        ]  # fmt: skip

    def cli(self, script: str, *argv: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(HERE / script), *argv], env=self.env, capture_output=True, text=True, timeout=120, check=False
        )

    def stop_check(self) -> tuple[int, dict[str, Any]]:
        p = self.cli("tick.py", *self.args(), "--stop-check", "--no-counter")
        return p.returncode, json.loads(p.stdout)

    def tick(self, *flags: str) -> tuple[int, dict[str, Any]]:
        p = self.cli("tick.py", *self.args(), *flags)
        return p.returncode, json.loads(p.stdout)

    def state(self) -> dispatch.DispatchState:
        return dispatch.read_state(dispatch.state_path(self.camp))

    def spawn(self, argv: list[str]) -> subprocess.Popen[str]:
        p = subprocess.Popen(argv, env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.children.append(p)
        return p

    def assert_only_read_only_gh(self) -> None:
        calls = self.gh_log.read_text(encoding="utf-8").splitlines() if self.gh_log.exists() else []
        self.assertTrue(calls, "the fake gh shim was never used: the run was not isolated")
        self.assertTrue(all(c.startswith("pr list ") for c in calls), calls)


class S1StopGateRefusesWithPendingWork(Sandbox):
    def test_refuses_eligible_work_then_in_flight_work_with_an_armed_wake(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        rc, out = self.stop_check()
        self.assertEqual((rc, out["decision"], out["kind"], out["eligible"]), (2, "block", "eligible", ["start_worker T1"]))
        rc, out = self.tick("--claim")
        self.assertEqual((rc, [a["task"] for a in out["next_actions"]]), (0, ["T1"]))
        wake = self.spawn(["sleep", "120"])  # the armed wake: a registered, live job whose completion marker will resume the campaign
        campaign_resume.register_job(self.camp, "T1", pid=wake.pid, command="simulated worker")
        self.assertEqual(campaign_resume.job_status(self.camp, "T1"), "RUNNING")
        rc, out = self.stop_check()
        self.assertEqual((rc, out["decision"], out["kind"]), (2, "block", "in_flight"))
        self.assertEqual(out["in_flight"], ["task T1 (EXECUTABLE_NOW)"])
        self.assert_only_read_only_gh()


class S2CrashRecovery(Sandbox):
    def test_kill_9_of_a_claim_holder_leaves_no_wedged_lock_and_the_stale_claim_is_handed_out_again(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        child = self.spawn([sys.executable, "-c", CRASH_CHILD, str(HERE), str(self.camp)])
        assert child.stdout is not None
        self.assertEqual(child.stdout.readline().strip(), "READY")
        os.kill(child.pid, signal.SIGKILL)
        child.wait(timeout=30)
        self.assertEqual(child.returncode, -signal.SIGKILL)
        self.assertEqual(campaign_resume.job_status(self.camp, "J1"), "ORPHANED_PRODUCER")  # no marker, producer gone
        again = subprocess.run(
            [sys.executable, "-c", CLAIM_CHILD, str(HERE), str(self.camp)], env=self.env, capture_output=True, text=True, timeout=60
        )
        self.assertEqual(json.loads(again.stdout), ["T9"])  # the dead holder's flock was released by the kernel: no wedge, no corruption
        self.assertIn("T1", self.state().claims)
        rc, out = self.tick("--claim")  # recovery: the stale claim no longer hides the task
        self.assertEqual((rc, [a["task"] for a in out["next_actions"]]), (0, ["T1"]))
        rc, out = self.tick("--claim")  # and it is handed out once
        self.assertEqual(out["next_actions"], [])

    def test_a_young_claim_of_a_dead_worker_is_not_reclaimed_early(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        self.tick("--claim")
        rc, out = self.tick("--claim")
        self.assertEqual(out["next_actions"], [])
        self.assertEqual(self.stop_check()[1]["kind"], "in_flight")


class S3RestartRecovery(Sandbox):
    def test_every_step_is_a_fresh_process_reading_only_persisted_state(self) -> None:
        self.queue(
            {"id": "T1", "status": "READY", "weight": "light"},
            {"id": "T2", "status": "WAITING_DEPENDENCY", "weight": "light", "deps": ["T1"]},
        )
        for tid in ("T1", "T2"):
            rc, out = self.tick("--claim")
            self.assertEqual([a["task"] for a in out["next_actions"]], [tid])
            self.assertEqual(self.stop_check()[1]["kind"], "in_flight")  # a restarted process still knows the task is in flight
            self.assertEqual(self.cli("campaign_resume.py", "mark-done", str(self.camp), tid, "0").returncode, 0)
            self.assertEqual(self.stop_check()[1]["kind"], "pending_completion")
            rc, out = self.tick()
            self.assertTrue(any(e.startswith(f"marker:{tid}:") for e in out["consumed_events"]))
            self.assertTrue(campaign_resume.consume(self.camp, tid))
        self.assertEqual(self.state().done, ["T1", "T2"])
        rc, out = self.stop_check()
        self.assertEqual((rc, out["decision"], out["kind"]), (0, "allow", "nothing_eligible"))
        self.assert_only_read_only_gh()


class S4LostWatcher(Sandbox):
    def test_an_expired_watcher_with_a_dead_process_is_detected_and_flagged_and_the_gate_keeps_refusing(self) -> None:
        self.set_prs([{
            "number": 5, "title": "t", "headRefName": "mvp1.1/CIB-5/feat/x", "headRefOid": "sha5", "baseRefName": "mvp-1.1",
            "isDraft": False, "statusCheckRollup": [{"name": "checks", "status": "IN_PROGRESS", "conclusion": ""}],
        }])  # fmt: skip
        dead = subprocess.Popen(["true"])
        dead.wait()
        spec = {
            "id": "ci-wake", "pid": dead.pid, "start": "recorded-start", "started_at": time.time() - 7200,
            "expires_at": time.time() - 60, "command": ["sleep", "3600"],
        }  # fmt: skip
        watchers = self.camp / ".claude" / "dispatch" / "watchers.json"
        watchers.parent.mkdir(parents=True)
        watchers.write_text(json.dumps([spec]), encoding="utf-8")
        p = self.cli("dispatch.py", *self.args(), "watchdog", "--mark")
        [report] = json.loads(p.stdout)
        self.assertEqual((report["id"], report["verdict"]), ("ci-wake", "OBSOLETE"))
        self.assertTrue({"expired", "target_dead"} <= {f["code"] for f in report["findings"]})
        self.assertEqual(self.state().flagged["ci-wake"]["verdict"], "OBSOLETE")  # escalation record for the coordinator
        rc, out = self.stop_check()  # the lost wake does not make the pending PR disappear: the stop stays refused
        self.assertEqual((rc, out["kind"], out["in_flight"]), (2, "in_flight", ["PR #5 (ci pending)"]))
        self.assert_only_read_only_gh()


class S5HostGuard(Sandbox):
    """CIB-57: the real entry points, run as child processes with a fake `ioreg` and `docker` on PATH, act only on the pinned machine."""

    def lane_log(self) -> list[dict[str, Any]]:
        path = self.lane / "host-guard.jsonl"
        return [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines()] if path.exists() else []

    def set_registry(self, *ids: str) -> None:
        wl = [
            {"id": i, "description": "d", "version": "MVP1.1", "argv": ["true"], "cwd": "{REPO}", "weight": "light", "priority": "batch",
             "window_min": 5, "grace_min": 1, "refused_rcs": [], "max_failures": 2, "paused": True, "done_check": ["true"],
             "requires_decisions": [], "requires_files": [], "requires_env": [], "on_done": []}
            for i in ids
        ]  # fmt: skip
        self.reg.write_text(json.dumps({"schema_version": 1, "workloads": wl}), encoding="utf-8")

    def test_tick_pins_this_machine_then_refuses_host_local_acts_on_another_and_records_it_once(self) -> None:
        self.set_registry("w1")
        rc, out = self.tick()
        self.assertEqual((out["registered"], out["host"]["launcher_registry"]["status"]), (["w1"], "ACKNOWLEDGED"))
        self.assertEqual(json.loads((self.lane / "host-binding.json").read_text())["uuid"], UUID_HERE)
        self.set_registry("w1", "w2")
        self.env["FAKE_IOREG_UUID"] = UUID_ELSEWHERE  # the same state directory is now seen from a different physical machine
        for _ in range(2):
            rc, out = self.tick()
            self.assertEqual(out["registered"], [])
            self.assertTrue(any("NOT_ACKNOWLEDGED" in w for w in out["warnings"]), out["warnings"])
        self.assertNotIn("w2", json.loads((self.lane / "jobs.json").read_text())["jobs"])
        refused = [r for r in self.lane_log() if r["status"] == "NOT_ACKNOWLEDGED" and r["kind"] == "launcher_registry"]
        self.assertEqual(len(refused), 1)  # one record per distinct reason, not one per tick
        self.assertIn("host mismatch", refused[0]["reason"])

    def test_an_unreadable_host_identity_refuses_instead_of_assuming_and_recovers_when_readable(self) -> None:
        self.set_registry("w1")
        self.env["FAKE_IOREG_FAIL"] = "1"
        rc, out = self.tick()
        self.assertEqual(out["registered"], [])
        self.assertIn("unverified", out["host"]["launcher_registry"]["reason"])
        self.assertFalse((self.lane / "host-binding.json").exists())
        del self.env["FAKE_IOREG_FAIL"]
        self.assertEqual(self.tick()[1]["registered"], ["w1"])

    def test_reclaim_and_lane_run_and_dispatch_sync_refuse_with_distinct_exit_codes_on_another_machine(self) -> None:
        self.set_registry("w1")
        self.tick()  # pins UUID_HERE in the lane home
        self.env["FAKE_IOREG_UUID"] = UUID_ELSEWHERE
        self.env["CODEBAX_LANE_HOME"] = str(self.lane)
        p = self.cli("reclaim.py", "host-cache", "--execute", "--audit-log", str(self.root / "audit.jsonl"))
        self.assertEqual((p.returncode, json.loads(p.stdout)["status"]), (3, "NOT_ACKNOWLEDGED"))
        p = self.cli("lane.py", "--home", str(self.lane), "run", "--max-slices", "0")
        self.assertEqual((p.returncode, "NOT_ACKNOWLEDGED" in p.stderr), (74, True))
        p = self.cli("dispatch.py", *self.args(), "sync", "--apply")
        self.assertEqual((p.returncode, json.loads(p.stdout)["status"]), (3, "NOT_ACKNOWLEDGED"))
        self.assertFalse(self.docker_log.exists())  # nothing reached docker

    def test_host_caches_run_on_the_pinned_machine_but_docker_needs_a_pinned_local_daemon(self) -> None:
        self.set_registry("w1")
        self.tick()
        (self.home / "lightning-dust-mite").mkdir()  # the default root whose free space the cache pass reads
        self.env["CODEBAX_LANE_HOME"] = str(self.lane)
        p = self.cli(
            "reclaim.py",
            "--root",
            str(self.root),
            "host-cache",
            "--execute",
            "--only",
            "docker-dangling-images",
            "--audit-log",
            str(self.root / "a.jsonl"),
        )
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(json.loads(p.stdout)["categories"]["docker-dangling-images"]["status"], "ok")
        self.assertIn("image prune -f", self.docker_log.read_text())
        pin = json.loads((self.lane / "host-binding.json").read_text())
        self.assertEqual(pin["resources"], {"docker": "SANDBOX-DAEMON"})


class S6ClaimRecovery(Sandbox):
    """CIB-57 (g): the real tick frees a claim whose worker died without a marker, and one that outlived its TTL, and says so."""

    def test_a_worker_killed_without_a_marker_is_recovered_by_the_next_tick_and_a_live_worker_is_not_touched(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"}, {"id": "T2", "status": "EXECUTABLE_NOW", "weight": "light"})
        rc, out = self.tick("--claim")
        self.assertEqual(sorted(a["task"] for a in out["next_actions"]), ["T1", "T2"])
        doomed, healthy = self.spawn(["sleep", "120"]), self.spawn(["sleep", "120"])
        campaign_resume.register_job(self.camp, "T1", pid=doomed.pid, command="simulated worker")
        campaign_resume.register_job(self.camp, "T2", pid=healthy.pid, command="simulated worker")
        os.kill(doomed.pid, signal.SIGKILL)
        doomed.wait(timeout=30)
        self.assertEqual(campaign_resume.job_status(self.camp, "T1"), "ORPHANED_PRODUCER")
        self.assertEqual(self.stop_check()[1]["kind"], "in_flight")  # before recovery the stale claim hides the dead worker
        rc, out = self.tick("--claim")
        self.assertEqual([(r["task"], r["verdict"]) for r in out["recovered_claims"]], [("T1", "LOST_MARKER")])
        self.assertEqual([a["task"] for a in out["next_actions"]], ["T1"])  # handed out again at once, T2 stays claimed
        st = self.state()
        self.assertEqual((st.failures, sorted(st.claims), st.flagged["claim:T1"]["verdict"]), ({"T1": 1}, ["T1", "T2"], "LOST_MARKER"))
        self.assertEqual(self.tick("--claim")[1]["recovered_claims"], [])  # recorded once

    def test_a_worker_that_finished_and_wrote_its_marker_is_consumed_not_recovered(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        self.tick("--claim")
        worker = self.spawn(["sleep", "120"])
        campaign_resume.register_job(self.camp, "T1", pid=worker.pid, command="simulated worker")
        self.assertEqual(self.cli("campaign_resume.py", "mark-done", str(self.camp), "T1", "0").returncode, 0)
        os.kill(worker.pid, signal.SIGKILL)
        worker.wait(timeout=30)
        rc, out = self.tick("--claim")
        self.assertEqual(out["recovered_claims"], [])
        self.assertEqual(self.state().done, ["T1"])
        self.assertEqual(self.state().failures, {})

    def test_an_expired_claim_is_recorded_freed_and_offered_exactly_once(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        dispatch.claim(self.camp, ["T1"], time.time() - dispatch.CLAIM_TTL_S - 60)
        rc, out = self.tick("--claim")
        self.assertEqual([(r["task"], r["verdict"]) for r in out["recovered_claims"]], [("T1", "CLAIM_EXPIRED")])
        self.assertEqual([a["task"] for a in out["next_actions"]], ["T1"])
        self.assertEqual(self.state().failures, {})
        rc, out = self.tick("--claim")
        self.assertEqual((out["recovered_claims"], out["next_actions"]), ([], []))  # the fresh claim now holds it


if __name__ == "__main__":
    unittest.main()
