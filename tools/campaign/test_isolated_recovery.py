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
GH_SHIM = """#!/bin/sh
echo "$@" >> "$FAKE_GH_LOG"
cat "$FAKE_GH_PRS"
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
        shim = self.bin / "gh"
        shim.write_text(GH_SHIM, encoding="utf-8")
        shim.chmod(0o755)
        self.env = {
            **os.environ, "HOME": str(self.home), "PATH": f"{self.bin}{os.pathsep}{os.environ.get('PATH', '')}",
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


if __name__ == "__main__":
    unittest.main()
