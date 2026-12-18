"""Scenario fixtures for the CIB-55 / CIB-57 continuation plan.
Evidence note: docs/engineering/evidence/CIB-55-57/continuation-verification-2026-12-18.md.

Every scenario composes the real `tick`, `stop_gate`, `dispatch`, `lane` and `campaign_resume` functions over a tmp campaign directory, a
tmp registry and a tmp lane home, with an injected `gh`, process table, admission checker and clock. These tests prove the DECISION LOGIC
of the continuation chain on today's code. They do not prove live behaviour: a real `claude` session, a real hook timeout, a crash, a
reboot, real GitHub CI or a real admission grant are all out of reach here (the note lists them as NOT_RUN or NOT_VERIFIED).

Defects D1-D3 of the note are asserted by the last three classes (their fixes); D4 stays NOT_VERIFIED. Nothing reaches the network, the real gh, the real memory-admission checker, ~/.cache or the real campaign directory."""

import contextlib
import io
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
from test_campaign_resume import ADMIT_LINE, REFUSE_LINE, Clock, Script
from test_dispatch import NOW, registry_of, workload
from test_stop_gate import StopBase
from test_tick import GREEN, WAIT, pr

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


class OvernightTimeline(Scenario):
    """Behaviours 4 and 6, decision logic only: one fake clock over ten hours. It proves which decision the stop check would return at each
    point of a night, NOT that a real session, a real CI run or a real wake would behave that way. A stalled allow is re-armed by any
    change of facts; a finished lane job releases its successor in the next tick; the daily cap resets with the day."""

    def setUp(self) -> None:
        super().setUp()
        self.reg = registry_of(workload("a", on_done=["b"]), workload("b"))

    def finish(self, job: str) -> None:
        with lane.registry(self.lane_home) as lr:
            lr["jobs"][job].update(done=True, status="done")

    def test_the_decision_sequence_over_a_night(self) -> None:
        hour = 3600
        seq: list[tuple[int, bool, str]] = []

        def look(hours: int, *, day: str = "2026-12-10") -> stop_gate.Decision:
            d = self.chk(NOW + hours * hour, registry=self.reg, counter=True, day=day)
            seq.append((hours, d.allow, d.kind))
            return d

        self.prs = [pr(5, "mvp1.1/CIB-5/feat/x", WAIT)]
        self.assertEqual(self.tk(self.reg).registered, ["a"])  # the lane job is registered and its runner holds the lock
        self.hold_lock(4242)
        for _ in range(3):  # t0: PR CI pending and a lane job running: two blocks, then the stall bound lets the stop through
            look(0)
        self.prs = [pr(5, "mvp1.1/CIB-5/feat/x", GREEN)]
        self.assertEqual(look(2).eligible, ["review_and_merge #5"])  # CI turned green: the changed facts re-arm the gate
        self.prs = []  # merged
        for _ in range(3):
            look(3)
        self.alive.clear()  # t+5h: the runner finished job a and exited
        self.finish("a")
        released = self.tk(self.reg, now=NOW + 5 * hour)
        self.assertEqual((released.consumed, released.registered), (["lane-done:a"], ["b"]))
        self.hold_lock(5555)
        self.assertEqual(look(5).in_flight, ["lane job b"])
        self.alive.clear()
        self.finish("b")
        self.assertEqual(self.tk(self.reg, now=NOW + 8 * hour).consumed, ["lane-done:b"])
        look(8)
        self.queue({"id": "T9", "status": "EXECUTABLE_NOW", "weight": "light"})
        (self.camp / ".claude" / "counter.json").write_text(
            json.dumps({"day": "2026-12-10", "daily": stop_gate.MAX_DAILY, "consecutive": 0, "fingerprint": "x"}), encoding="utf-8"
        )
        look(10)  # the day's budget is spent: allowed
        look(10, day="2026-12-11")  # the next day the budget is back and the same eligible task blocks again
        self.assertEqual(
            seq,
            [
                (0, False, "in_flight"),
                (0, False, "in_flight"),
                (0, True, "stalled"),
                (2, False, "eligible"),
                (3, False, "in_flight"),
                (3, False, "in_flight"),
                (3, True, "stalled"),
                (5, False, "in_flight"),
                (8, True, "nothing_eligible"),
                (10, True, "daily_cap"),
                (10, False, "eligible"),
            ],
        )


class AdmissionChain(Scenario):
    """Behaviour 11, decision logic only: heavy-only work under a refusing checker is deferred; the enqueued job is granted by the watcher
    only after the checker says ADMIT, exactly one marker results, and then both the stop check and the launcher see it."""

    def test_refusal_then_grant_leads_to_one_marker_the_gate_and_the_launcher_both_act_on(self) -> None:
        self.queue({"id": "H1", "status": "EXECUTABLE_NOW", "weight": "heavy"})
        self.refuse = stop_gate.ADMISSION_REFUSE
        deferred = self.chk()
        self.assertEqual((deferred.allow, deferred.kind, deferred.deferred), (True, "deferred_heavy", ["start_worker H1 [heavy]"]))
        campaign_resume.enqueue_job(self.camp, "heavy", "h1-run", description="run the heavy task H1")
        checker = Script(("REFUSE", REFUSE_LINE), ("REFUSE", REFUSE_LINE), ("ADMIT", ADMIT_LINE))
        clk = Clock()
        code, why = campaign_resume.watch_admission(self.camp, "heavy", check=checker, sleep=clk.sleep, clock=clk.clock)
        self.assertEqual((code, checker.calls), (0, 3), why)  # never granted before the checker said ADMIT
        markers = sorted(p.stem for p in (self.camp / ".claude" / "completions").glob("*.json"))
        self.assertEqual(len(markers), 1)
        self.assertEqual(campaign_resume.pending_jobs(self.camp, "heavy"), [])
        d = self.chk()
        self.assertEqual((d.allow, d.kind, d.eligible), (False, "pending_completion", [f"completion:{markers[0]}"]))
        verdict = campaign_resume.decide(NOW, "active", False, markers, False, campaign_resume.Ledger())
        self.assertEqual((verdict.action, verdict.markers), ("run", tuple(markers)))

    def test_without_an_enqueued_job_a_refusal_defers_the_stop_and_nothing_will_wake_the_campaign(self) -> None:
        # the documented gap: `deferred_heavy` allows the stop without checking that a job is enqueued or a watcher is alive
        self.queue({"id": "H1", "status": "EXECUTABLE_NOW", "weight": "heavy"})
        self.refuse = stop_gate.ADMISSION_REFUSE
        self.assertEqual(self.chk().kind, "deferred_heavy")
        self.assertEqual(campaign_resume.pending_jobs(self.camp, "heavy"), [])
        self.assertFalse((self.camp / ".claude" / "completions").exists())

    def test_an_unparseable_checker_never_grants(self) -> None:
        campaign_resume.enqueue_job(self.camp, "heavy", "h1-run", description="run H1")
        checker = Script(("UNPARSEABLE", "rc=1"))
        clk = Clock()
        code, _ = campaign_resume.watch_admission(self.camp, "heavy", check=checker, sleep=clk.sleep, clock=clk.clock)
        self.assertEqual(code, campaign_resume.EXIT_UNPARSEABLE)
        self.assertEqual(campaign_resume.pending_jobs(self.camp, "heavy"), ["h1-run"])
        self.assertEqual(sorted((self.camp / ".claude" / "completions").glob("*.json")), [])


class WatcherDetectionOnly(Scenario):
    """Behaviour 7: the watchdog reports an expired watcher whose process is gone, and nothing else changes. Neither the tick nor the stop
    check re-arms a watcher, so the CI-wake gap stays a gap (recorded as FAIL by reading in the note)."""

    SPEC = {
        "id": "ci-wake", "pid": 999999, "start": "recorded-start", "started_at": NOW - 7200, "expires_at": NOW - 60,
        "command": ["sleep", "3600"],
    }  # fmt: skip

    def setUp(self) -> None:
        super().setUp()
        self.prs = [pr(5, "mvp1.1/CIB-5/feat/x", WAIT)]
        self.watchers = self.camp / ".claude" / "dispatch" / "watchers.json"

    def watchdog(self, *, mark: bool) -> list[dispatch.WatcherReport]:
        return dispatch.run_watchdog(self.paths(EMPTY), self.env, NOW, lambda _pid: None, mark=mark)

    def test_an_expired_dead_watcher_is_reported_obsolete(self) -> None:
        self.watchers.parent.mkdir(parents=True)
        self.watchers.write_text(json.dumps([self.SPEC]), encoding="utf-8")
        [report] = self.watchdog(mark=False)
        self.assertEqual((report.id, report.verdict), ("ci-wake", "OBSOLETE"))
        self.assertTrue({"expired", "target_dead"} <= {f.code for f in report.findings})

    def test_detection_changes_neither_the_stop_decision_nor_the_fingerprint_nor_the_actions(self) -> None:
        before = self.chk()
        actions = self.tk(dry=True).next_actions
        self.watchers.parent.mkdir(parents=True)
        self.watchers.write_text(json.dumps([self.SPEC]), encoding="utf-8")
        for mark in (False, True):
            self.assertEqual(self.watchdog(mark=mark)[0].verdict, "OBSOLETE")
            after = self.chk()
            self.assertEqual(
                (after.allow, after.kind, after.reason, after.fingerprint), (before.allow, before.kind, before.reason, before.fingerprint)
            )
            self.assertEqual(self.tk(dry=True).next_actions, actions)
        self.assertEqual((before.kind, self.started), ("in_flight", []))  # the pending PR is in flight and nothing was started or re-armed
        self.assertEqual(self.state().flagged["ci-wake"]["verdict"], "OBSOLETE")  # --mark records the finding and nothing more


if __name__ == "__main__":
    unittest.main()


def run_in_process(sc: "Scenario", gh: Any) -> tuple[int, dict[str, Any]]:
    """Run `stop_gate.run` (the hook's entry point, with counters and log) in process; return (exit code, printed JSON body)."""
    args = stop_gate.argparse.Namespace(
        campaign=str(sc.camp), registry=str(sc.paths(EMPTY).registry), lane_home=str(sc.lane_home), repo=None, slots=3, no_counter=False
    )
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(io.StringIO()):
        code = stop_gate.run(args, env=sc.env, now=NOW, gh=gh, identity=sc.identity, admission=sc.admission)
    return code, json.loads(buf.getvalue())


class DraftPrDoesNotOwnATask(Scenario):
    """Defect D1: a draft PR (do-not-merge, WIP) is not in flight work. The task it names keeps its own prerequisite."""

    def setUp(self) -> None:
        super().setUp()
        self.queue({"id": "CIB-25", "status": "WAITING_DEPENDENCY", "weight": "light", "deps": ["X"]})
        self.prs = [pr(227, "mvp1.1/CIB-25/feat/a", GREEN, draft=True)]

    def test_a_task_held_only_by_a_draft_keeps_its_dependency_and_is_not_in_flight(self) -> None:
        rows = {r.id: (r.owner, r.executable, r.prerequisites) for r in self.tk(dry=True).matrix}
        self.assertEqual(rows["CIB-25"], ("dependency", False, ["dependency X not done"]))
        d = self.chk()
        self.assertEqual((d.allow, d.kind, d.in_flight), (True, "nothing_eligible", []))
        self.assertEqual(self.tk(claim=True).next_actions, [])
        self.assertEqual(self.state().claims, {})  # a draft does not claim the task

    def test_a_non_draft_pr_still_owns_its_task(self) -> None:
        self.prs = [pr(227, "mvp1.1/CIB-25/feat/a", GREEN, draft=False)]
        rows = {r.id: r.owner for r in self.tk(dry=True).matrix}
        self.assertEqual(rows["CIB-25"], "in_pr")

    def test_one_draft_and_one_open_pr_on_the_same_ticket_is_still_owned_by_the_open_pr(self) -> None:
        self.prs = [pr(227, "mvp1.1/CIB-25/feat/a", GREEN, draft=True), pr(228, "mvp1.1/CIB-25/fix/b", WAIT)]
        rows = {r.id: (r.owner, r.prerequisites) for r in self.tk(dry=True).matrix}
        self.assertEqual(rows["CIB-25"], ("in_pr", ["open PR #228 (CI pending) owns this ticket"]))


class GhFailureIsNotNothingEligible(Scenario):
    """Defect D2: when `gh` fails the open PRs and their CI are unknown, so the check cannot answer "nothing is eligible". It takes the
    existing fail-open error path: counted by MAX_ERRORS, allowed, and refused once, loudly, on the Nth consecutive failure."""

    def setUp(self) -> None:
        super().setUp()
        self.queue()

    def failing_gh(self) -> list[dict[str, Any]]:
        raise OSError("no network")

    def run_check(self, *, gh_fails: bool = True) -> tuple[int, dict[str, Any]]:
        return run_in_process(self, self.failing_gh if gh_fails else (lambda: self.prs))

    def test_decide_does_not_report_nothing_eligible_when_gh_failed(self) -> None:
        with self.assertRaises(RuntimeError) as ctx:
            stop_gate.decide(
                self.paths(EMPTY), self.env, NOW, gh=self.failing_gh, identity=self.identity, admission=self.admission, day="2026-12-10"
            )
        self.assertIn("gh failed", str(ctx.exception))
        self.assertIn("no network", str(ctx.exception))

    def test_repeated_gh_failures_are_counted_and_refuse_loudly_on_the_third(self) -> None:
        seen = [self.run_check()[1] for _ in range(stop_gate.MAX_ERRORS)]
        self.assertEqual([(b["decision"], b["kind"]) for b in seen], [("allow", "error")] * 2 + [("block", "error")])
        self.assertIn("failed 3 times in a row", seen[-1]["reason"])
        log = (self.camp / ".claude" / "stop-check.log").read_text(encoding="utf-8")
        self.assertNotIn("nothing_eligible", log)

    def test_a_recovered_gh_resets_the_error_count(self) -> None:
        self.run_check()
        self.run_check()
        self.assertEqual(self.run_check(gh_fails=False)[1]["kind"], "nothing_eligible")
        self.assertEqual(self.run_check()[1]["decision"], "allow")  # the count started again


class MarkerConsumedBeforeTheTick(Scenario):
    """Defect D3: `campaign_resume consume` moved the marker, but the next real tick has not applied the event yet. The state still
    says the task is claimed or ready, so any answer from it is stale. The stop check refuses with `pending_event` until a tick runs."""

    def setUp(self) -> None:
        super().setUp()
        self.queue(
            {"id": "T1", "status": "READY", "weight": "light"},
            {"id": "T2", "status": "WAITING_DEPENDENCY", "weight": "light", "deps": ["T1"]},
        )

    def test_c1_an_unclaimed_finished_task_is_not_offered_again(self) -> None:
        write_marker(self.camp, "T1", 0, now=NOW + 10)
        self.assertTrue(campaign_resume.consume(self.camp, "T1"))  # the marker is gone, the tick has not run
        d = self.chk()
        self.assertEqual((d.allow, d.kind), (False, "pending_event"))
        self.assertNotIn("start_worker T1", d.eligible)
        self.assertTrue(any(e.startswith("marker:T1:") for e in self.tk().consumed))
        d = self.chk()
        self.assertEqual((d.kind, d.eligible), ("eligible", ["start_worker T2"]))

    def test_c2_a_claimed_task_does_not_hide_its_released_successor(self) -> None:
        self.tk(claim=True)
        write_marker(self.camp, "T1", 0, now=NOW + 10)
        self.assertTrue(campaign_resume.consume(self.camp, "T1"))
        d = self.chk()
        self.assertEqual((d.allow, d.kind), (False, "pending_event"))
        self.assertIn("tick.py --claim", d.reason)
        self.assertEqual([a["task"] for a in self.tk(claim=True).next_actions], ["T2"])
        self.assertEqual(self.chk().in_flight, ["task T2 (WAITING_DEPENDENCY)"])

    def test_the_hook_message_points_at_the_tick(self) -> None:
        write_marker(self.camp, "T1", 0, now=NOW + 10)
        campaign_resume.consume(self.camp, "T1")
        code, body = run_in_process(self, lambda: self.prs)
        self.assertEqual((code, body["kind"]), (2, "pending_event"))
        self.assertTrue(body["eligible"][0].startswith("event:marker:T1:"))

    def test_the_stalled_bound_still_applies_to_an_unapplied_event(self) -> None:
        write_marker(self.camp, "T1", 0, now=NOW + 10)
        campaign_resume.consume(self.camp, "T1")
        seen = [self.chk(counter=True) for _ in range(stop_gate.MAX_STALL + 1)]
        self.assertEqual([d.kind for d in seen], ["pending_event"] * stop_gate.MAX_STALL + ["stalled"])
