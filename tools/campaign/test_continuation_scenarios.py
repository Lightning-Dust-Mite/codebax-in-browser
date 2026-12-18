"""Scenario fixtures for the CIB-55 / CIB-57 continuation plan.
Evidence note: docs/engineering/evidence/CIB-55-57/continuation-verification-2026-12-18.md.

Every scenario composes the real `tick`, `stop_gate`, `dispatch`, `lane` and `campaign_resume` functions over a tmp campaign directory, a
tmp registry and a tmp lane home, with an injected `gh`, process table, admission checker and clock. These tests prove the DECISION LOGIC
of the continuation chain on today's code. They do not prove live behaviour: a real `claude` session, a real hook timeout, a crash, a
reboot, real GitHub CI or a real admission grant are all out of reach here (the note lists them as NOT_RUN or NOT_VERIFIED).

Known defects D1-D4 of the note are deliberately NOT asserted here (that is a separate fix change); these tests pin only what is true and
green today. Nothing reaches the network, the real gh, the real memory-admission checker, ~/.cache or the real campaign directory."""

import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from typing import Any

import campaign_resume
import dispatch
import hermetic
import lane
import stop_gate
import tick
from campaign_resume import write_marker
from test_dispatch import NOW, registry_of, workload
from test_stop_gate import StopBase
from test_tick import GREEN, pr

EMPTY = registry_of()
HERE = Path(__file__).resolve().parent
LSOF_HEAD = "COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME\n"
_ISOLATION: hermetic.Isolation | None = None


def setUpModule() -> None:
    global _ISOLATION
    _ISOLATION = hermetic.install()


def tearDownModule() -> None:
    if _ISOLATION is not None:
        _ISOLATION.restore()


class Scenario(StopBase):
    """A tmp campaign with a movable clock. Every call passes explicit tmp paths; `day` is always given so the daily cap does not read
    the wall clock."""

    def setUp(self) -> None:
        super().setUp()
        self.started: list[list[str]] = []

    def tk(self, registry: dict[str, Any] | None = None, *, now: float = NOW, claim: bool = False, dry: bool = False) -> tick.TickResult:
        return tick.tick(
            self.paths(registry or EMPTY), self.env, now, dry_run=dry, claim=claim, gh=lambda: self.prs, identity=self.identity,
            spawn=lambda argv, _home, _env: self.started.append(list(argv)) or 4321,
        )  # fmt: skip

    def chk(
        self, now: float = NOW, *, registry: dict[str, Any] | None = None, counter: bool = False, day: str = "2026-12-10"
    ) -> stop_gate.Decision:
        return stop_gate.decide(
            self.paths(registry or EMPTY), self.env, now, gh=lambda: self.prs, identity=self.identity, admission=self.admission,
            counter=(self.camp / ".claude" / "counter.json") if counter else None, day=day,
        )  # fmt: skip

    def state(self) -> dispatch.DispatchState:
        return dispatch.read_state(dispatch.state_path(self.camp))


class DependencyChain(Scenario):
    """Behaviours 1, 8 and (at fixture level) 10: T1 -> T2 -> T3. Each completion marker releases exactly its successor, in order, once.
    The order is deliberate: the tick consumes the event, then `campaign_resume consume` moves the marker. The reverse order is defect
    D3 and is not asserted here."""

    def setUp(self) -> None:
        super().setUp()
        self.queue(
            {"id": "T1", "status": "READY", "weight": "light"},
            {"id": "T2", "status": "WAITING_DEPENDENCY", "weight": "light", "deps": ["T1"]},
            {"id": "T3", "status": "WAITING_DEPENDENCY", "weight": "light", "deps": ["T2"]},
        )

    def test_each_completion_releases_exactly_its_successor_in_order(self) -> None:
        started: list[str] = []
        for i, tid in enumerate(("T1", "T2", "T3")):
            d = self.chk()
            self.assertEqual((d.allow, d.kind, d.eligible), (False, "eligible", [f"start_worker {tid}"]))
            started += [a["task"] for a in self.tk(claim=True).next_actions]
            d = self.chk()  # the worker is running: only a wake or a marker resumes it
            self.assertEqual((d.allow, d.kind), (False, "in_flight"))
            self.assertEqual(d.in_flight, [next(f"task {tid} ({r.status})" for r in self.tk(dry=True).matrix if r.id == tid)])
            write_marker(self.camp, tid, 0, now=NOW + 10 + i)
            d = self.chk()
            self.assertEqual((d.allow, d.kind, d.eligible), (False, "pending_completion", [f"completion:{tid}"]))
            self.assertTrue(any(e.startswith(f"marker:{tid}:") for e in self.tk().consumed))
            self.assertTrue(campaign_resume.consume(self.camp, tid))
        self.assertEqual(started, ["T1", "T2", "T3"])
        self.assertEqual(self.state().done, ["T1", "T2", "T3"])
        final = self.chk()
        self.assertEqual((final.allow, final.kind), (True, "nothing_eligible"))

    def test_only_the_first_task_is_handed_out_and_a_second_claim_hands_out_nothing(self) -> None:
        self.assertEqual([a["task"] for a in self.tk(claim=True).next_actions], ["T1"])
        self.assertEqual(self.tk(claim=True).next_actions, [])
        self.assertEqual(set(self.state().claims), {"T1"})

    def test_a_dependent_task_is_never_eligible_before_its_dependency_is_done(self) -> None:
        rows = {r.id: (r.owner, r.executable, r.prerequisites) for r in self.tk(dry=True).matrix}
        self.assertEqual(rows["T2"], ("dependency", False, ["dependency T1 not done"]))
        self.assertEqual(rows["T3"], ("dependency", False, ["dependency T2 not done"]))


class CrashedWorker(Scenario):
    """Behaviours 2 and 8: a worker that dies without a marker. Today the claim is the only thing that frees its task."""

    def setUp(self) -> None:
        super().setUp()
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})

    def test_a_silent_crash_blocks_twice_then_allows_the_stop_as_stalled(self) -> None:
        self.assertEqual([a["task"] for a in self.tk(claim=True).next_actions], ["T1"])
        later = NOW + 3600
        seen = [self.chk(later, counter=True) for _ in range(3)]
        # the documented, bounded gap: nothing observes the dead worker, so the third stop goes through
        self.assertEqual([(d.allow, d.kind) for d in seen], [(False, "in_flight"), (False, "in_flight"), (True, "stalled")])

    def test_the_claim_expires_after_its_ttl_and_the_task_is_offered_again(self) -> None:
        self.tk(claim=True)
        just_before = NOW + dispatch.CLAIM_TTL_S - 1
        self.assertEqual(self.tk(now=just_before, dry=True).next_actions, [])
        after = NOW + dispatch.CLAIM_TTL_S + 1
        self.assertEqual([a["task"] for a in self.tk(now=after, dry=True).next_actions], ["T1"])
        d = self.chk(after)
        self.assertEqual((d.allow, d.kind, d.eligible), (False, "eligible", ["start_worker T1"]))

    def test_a_stalled_allow_is_rearmed_when_the_claim_expires(self) -> None:
        self.tk(claim=True)
        for _ in range(3):
            self.chk(NOW + 60, counter=True)
        self.assertTrue(self.chk(NOW + 120, counter=True).allow)
        d = self.chk(NOW + dispatch.CLAIM_TTL_S + 1, counter=True)  # the facts changed: in_flight -> eligible
        self.assertEqual((d.allow, d.kind), (False, "eligible"))

    def test_a_failed_marker_frees_the_claim_at_once_and_the_task_is_offered_again(self) -> None:
        self.tk(claim=True)
        write_marker(self.camp, "T1", 1, now=NOW + 5)
        self.assertTrue(any(e.startswith("marker:T1:") for e in self.tk(now=NOW + 6).consumed))
        st = self.state()
        self.assertEqual((st.claims, st.failures, st.done), ({}, {"T1": 1}, []))
        self.assertEqual([a["task"] for a in self.tk(now=NOW + 7, dry=True).next_actions], ["T1"])


class RestartReconcile(Scenario):
    """Behaviours 3, 8 and 9: after a restart every pid is dead and eight hours have passed. One runner is spawned, a second tick spawns
    none, re-reading the consumed marker changes nothing byte for byte, and the launcher runs once for the unconsumed marker."""

    def setUp(self) -> None:
        super().setUp()
        self.reg = registry_of(workload("sim"))
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        self.restart = NOW + 8 * 3600

    def state_bytes(self) -> bytes:
        return dispatch.state_path(self.camp).read_bytes()

    def test_a_restart_spawns_exactly_one_runner_and_never_a_second(self) -> None:
        first = self.tk(self.reg, claim=True)
        self.assertEqual((first.registered, len(self.started)), (["sim"], 1))
        self.hold_lock(4242)  # the first runner is alive and holds the lane lock
        self.started.clear()
        self.assertEqual((self.tk(self.reg, now=NOW + 60).runner["busy"], self.started), (True, []))
        jobs_before = json.dumps(self.jobs(), sort_keys=True)
        self.alive.clear()  # restart: the runner, like every other process, is gone
        again = self.tk(self.reg, now=self.restart)
        self.assertEqual((len(self.started), self.started[0][-1]), (1, "run"))
        self.assertEqual(again.runner["action"], "started")
        self.hold_lock(5555)  # the new runner took the lock
        self.started.clear()
        self.assertEqual((self.tk(self.reg, now=self.restart + 60).runner["busy"], self.started), (True, []))
        self.assertEqual(json.dumps(self.jobs(), sort_keys=True), jobs_before)  # the registered job was never reset or duplicated

    def test_rereading_a_consumed_marker_changes_nothing(self) -> None:
        self.tk(self.reg, claim=True)
        write_marker(self.camp, "T1", 0, now=NOW + 60)
        applied = self.tk(self.reg, now=self.restart)
        self.assertTrue(any(e.startswith("marker:T1:") for e in applied.consumed))
        before = self.state_bytes()
        for _ in range(2):
            self.assertEqual(self.tk(self.reg, now=self.restart + 30).consumed, [])
            self.assertEqual(self.state_bytes(), before)
        self.assertTrue(campaign_resume.consume(self.camp, "T1"))
        self.assertFalse(campaign_resume.consume(self.camp, "T1"))
        self.assertEqual(self.tk(self.reg, now=self.restart + 60).consumed, [])
        self.assertEqual(self.state_bytes(), before)
        st = self.state()
        self.assertEqual((st.done, st.claims), (["T1"], {}))

    def test_the_stop_check_and_the_launcher_both_see_the_unconsumed_marker_once(self) -> None:
        self.tk(self.reg, claim=True)
        write_marker(self.camp, "T1", 0, now=NOW + 60)
        d = self.chk(self.restart, registry=self.reg)
        self.assertEqual((d.allow, d.kind, d.eligible), (False, "pending_completion", ["completion:T1"]))
        (self.camp / "CAMPAIGN_STATE.json").write_text(json.dumps({"campaign_status": "active"}), encoding="utf-8")
        cmd = [sys.executable, "-c", "pass"]
        first = campaign_resume.run(self.camp, now=self.restart, command=cmd, lsof=lambda: LSOF_HEAD)
        self.assertEqual((first.action, first.markers), ("run", ("T1",)))
        second = campaign_resume.run(self.camp, now=self.restart + 10, command=cmd, lsof=lambda: LSOF_HEAD)
        self.assertEqual(second.action, "skip")
        write_marker(self.camp, "T2", 0, now=self.restart + 20)  # a new marker is still held back by the minimum gap
        third = campaign_resume.run(self.camp, now=self.restart + 30, command=cmd, lsof=lambda: LSOF_HEAD)
        self.assertEqual(third.action, "skip")
        self.assertIn("last run was", third.reason)
        ledger = campaign_resume.Ledger.from_json(json.loads((self.camp / ".claude" / "completions-ledger.json").read_text()))
        self.assertEqual((ledger.consumed, ledger.runs), (["T1"], [self.restart]))

    def test_a_dead_lock_holder_with_no_pending_job_starts_no_runner(self) -> None:
        self.tk(self.reg)
        with lane.registry(self.lane_home) as lr:
            lr["jobs"]["sim"].update(done=True, status="done")
        self.hold_lock(4242)
        self.alive.clear()
        self.started.clear()
        self.tk(self.reg, now=self.restart)
        self.assertEqual(self.started, [])


class HookContract(Scenario):
    """Behaviour 5: the exact command the Stop hook runs, as a real subprocess with explicit tmp paths. `gh` is a fake script found first
    on PATH, HOME holds a fake admission checker whose exit code comes from a file, and nothing else is reachable."""

    def setUp(self) -> None:
        super().setUp()
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.fake_home = self.root / "home"
        script_dir = self.fake_home / "coding-agent-environment" / "scripts"
        script_dir.mkdir(parents=True)
        self.gh_json = self.root / "gh.json"
        self.gh_json.write_text("[]", encoding="utf-8")
        self.rc_file = self.root / "admission-rc"
        self.rc_file.write_text("0", encoding="utf-8")
        gh = self.bin / "gh"
        gh.write_text(f"#!{sys.executable}\nimport sys\nsys.stdout.write(open({str(self.gh_json)!r}).read())\n", encoding="utf-8")
        gh.chmod(0o755)
        checker = script_dir / "memory-admission.py"
        checker.write_text(f"import sys\nsys.exit(int(open({str(self.rc_file)!r}).read()))\n", encoding="utf-8")
        self.registry_file = self.paths(EMPTY).registry

    def hook(self) -> subprocess.CompletedProcess[str]:
        env = {
            "PATH": f"{self.bin}{os.pathsep}{os.environ.get('PATH', '')}",
            "HOME": str(self.fake_home),
            "CODEBAX_LANE_HOME": str(self.lane_home),
            "CODEBAX_CAMPAIGN_DIR": str(self.camp),
            "CODEBAX_GH_REPO": "example/fixture",
            "PYTHONDONTWRITEBYTECODE": "1",
        }
        argv = [sys.executable, str(HERE / "tick.py"), "--stop-check", "--campaign", str(self.camp), "--registry", str(self.registry_file)]
        argv += ["--lane-home", str(self.lane_home), "--repo", str(self.root / "repo")]
        return subprocess.run(argv, capture_output=True, text=True, env=env, cwd=self.root, timeout=120, check=False)

    def test_an_eligible_task_refuses_the_stop_with_an_actionable_message(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        out = self.hook()
        self.assertEqual(out.returncode, 2, out.stderr)
        self.assertIn("Campaign stop refused (eligible)", out.stderr)
        self.assertIn("tick.py --claim", out.stderr)
        body = json.loads(out.stdout)
        self.assertEqual((body["decision"], body["kind"], body["eligible"]), ("block", "eligible", ["start_worker T1"]))
        log = (self.camp / ".claude" / "stop-check.log").read_text(encoding="utf-8")
        self.assertIn("BLOCK eligible", log)

    def test_a_stop_file_allows_the_stop(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        (self.camp / "STOP").write_text("", encoding="utf-8")
        out = self.hook()
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(json.loads(out.stdout)["kind"], "stop_file")

    def test_heavy_only_work_with_a_refusing_admission_checker_is_deferred_not_blocking(self) -> None:
        self.queue({"id": "H1", "status": "EXECUTABLE_NOW", "weight": "heavy"})
        self.rc_file.write_text(str(stop_gate.ADMISSION_REFUSE), encoding="utf-8")
        out = self.hook()
        self.assertEqual(out.returncode, 0, out.stderr)
        body = json.loads(out.stdout)
        self.assertEqual((body["decision"], body["kind"], body["deferred"]), ("allow", "deferred_heavy", ["start_worker H1 [heavy]"]))
        self.rc_file.write_text(str(stop_gate.ADMISSION_ADMIT), encoding="utf-8")
        self.assertEqual(self.hook().returncode, 2)  # the same work is blocking once admission admits it

    def test_a_green_open_pr_refuses_the_stop_with_review_and_merge(self) -> None:
        self.gh_json.write_text(json.dumps([pr(11, "mvp1.1/CIB-1/feat/a", GREEN)]), encoding="utf-8")
        out = self.hook()
        self.assertEqual(out.returncode, 2, out.stderr)
        self.assertEqual(json.loads(out.stdout)["eligible"], ["review_and_merge #11"])

    def test_nothing_to_do_allows_the_stop_and_writes_only_under_the_tmp_campaign(self) -> None:
        out = self.hook()
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(json.loads(out.stdout)["kind"], "nothing_eligible")
        self.assertTrue((self.camp / ".claude" / "stop-check.log").is_file())


if __name__ == "__main__":
    unittest.main()
