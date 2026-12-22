"""Tests of the campaign tick (CIB-57): injected `gh`, process table, runner spawn and filesystem; a tmp campaign and a tmp lane home.
Nothing here reaches the network, starts a process or touches ~/.cache or ~/lightning-dust-mite."""

import contextlib
import io
import json
import os
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

import host_guard
import lane
import reclaim as reclaim_mod
import stop_gate
import tick
import workload_executor as wx
from dispatch import Paths
from test_dispatch import LDM, NOW, Base, registry_of, workload


def pr(number: int, branch: str, checks: list[dict[str, Any]], draft: bool = False) -> dict[str, Any]:
    return {
        "number": number, "title": f"t{number}", "headRefName": branch, "headRefOid": f"sha{number}", "baseRefName": "mvp-1.1",
        "isDraft": draft, "statusCheckRollup": checks,
    }  # fmt: skip


GREEN = [{"name": "checks", "status": "COMPLETED", "conclusion": "SUCCESS"}]
RED = [
    {"name": "checks", "status": "COMPLETED", "conclusion": "FAILURE"},
    {"name": "build", "status": "COMPLETED", "conclusion": "SUCCESS"},
]
WAIT = [{"name": "checks", "status": "IN_PROGRESS", "conclusion": ""}]


class TickBase(Base):
    def setUp(self) -> None:
        super().setUp()
        self.spawned: list[list[str]] = []
        self.prs: list[dict[str, Any]] = []
        self.alive: set[int] = set()

    def identity(self, pid: int) -> str | None:
        return "S" if pid in self.alive else None

    def go(
        self,
        registry: dict[str, Any],
        *,
        dry: bool = False,
        claim: bool = False,
        gh_fails: bool = False,
        slots: int = 3,
        admit: Any = None,
        reclaim: Any = None,
        free_bytes: Any = None,
        host_check: Any = None,
    ) -> tuple[tick.TickResult, Paths]:
        paths = self.paths(registry)

        def gh() -> list[dict[str, Any]]:
            if gh_fails:
                raise OSError("no network")
            return self.prs

        def spawn(argv: Any, _home: Path, _env: Any) -> int:
            self.spawned.append(list(argv))
            return 4321

        res = tick.tick(
            paths,
            self.env,
            NOW,
            slots=slots,
            dry_run=dry,
            claim=claim,
            gh=gh,
            identity=self.identity,
            spawn=spawn,
            admit=admit,
            reclaim=reclaim,
            free_bytes=free_bytes,
            host_check=host_check,
        )
        return res, paths

    def hold_lock(self, pid: int = 4242) -> None:
        self.alive.add(pid)
        self.lane_home.mkdir(parents=True, exist_ok=True)
        (self.lane_home / "lane.lock").write_text(json.dumps({"pid": pid, "start": "S"}))

    def jobs(self) -> dict[str, Any]:
        return lane.load(self.lane_home)["jobs"]


class DryRunIsReadOnly(TickBase):
    def test_dry_run_reports_what_it_would_do_and_writes_nothing(self) -> None:
        self.write("DISPATCH-QUEUE.json", [{"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"}])
        res, _ = self.go(registry_of(workload("sim")), dry=True)
        self.assertEqual((res.to_register, res.registered), (["sim"], []))
        self.assertEqual(res.runner["action"], "would start")
        self.assertEqual(self.spawned, [])
        self.assertFalse(self.lane_home.exists())
        self.assertFalse((self.camp / ".claude").exists())
        self.assertEqual([a["task"] for a in res.next_actions if a["action"] == "start_worker"], ["T1"])


DISK_ONLY = "REFUSE heavy | pressure=1   reason: disk gate: heavy refused in tier low"
MIXED = "REFUSE heavy | pressure=4   reason: memory pressure is critical   reason: disk gate: heavy refused in tier low"


class DiskReclaim(TickBase):
    """CIB-153: a refusal by the disk gate alone triggers one bounded reclaim, then admission is asked again; the runner is the old one."""

    def drive(self, answers: list[tuple[str, str]], *, reg: dict[str, Any] | None = None, dry: bool = False, ran: bool = True) -> Any:
        asked: list[str] = []
        reclaimed: list[int] = []
        queue = list(answers)

        def admit(weight: str) -> tuple[str, str]:
            asked.append(weight)
            return queue.pop(0) if len(queue) > 1 else queue[0]

        def reclaim() -> dict[str, Any]:
            reclaimed.append(1)
            return {"ran": ran, "removed": 3}

        res, _ = self.go(reg or registry_of(workload("sim")), dry=dry, admit=admit, reclaim=reclaim)
        return res, asked, reclaimed

    def test_disk_gate_only_refusal_reclaims_once_asks_again_and_still_starts_the_existing_runner(self) -> None:
        res, asked, reclaimed = self.drive([("REFUSE", DISK_ONLY), ("ADMIT", "ADMIT heavy")])
        self.assertEqual((asked, len(reclaimed)), (["heavy", "heavy"], 1))
        self.assertEqual(res.reclaim, {"ran": True, "removed": 3, "admission_after": "ADMIT"})
        self.assertEqual(len(self.spawned), 1)
        self.assertEqual(self.spawned[0][-1], "run")

    def test_a_rate_limited_reclaim_does_not_ask_admission_again(self) -> None:
        res, asked, reclaimed = self.drive([("REFUSE", DISK_ONLY)], ran=False)
        self.assertEqual((asked, len(reclaimed), res.reclaim), (["heavy"], 1, {"ran": False, "removed": 3}))

    def test_other_refusals_and_admits_never_reclaim(self) -> None:
        for verdict, text in [
            ("ADMIT", "ADMIT heavy"),
            ("REFUSE", MIXED),
            ("REFUSE", "REFUSE heavy   reason: memory pressure"),
            ("UNPARSEABLE", "rc=1"),
        ]:
            with self.subTest(verdict=verdict, text=text):
                self.setUp()
                res, asked, reclaimed = self.drive([(verdict, text)])
                self.assertEqual((reclaimed, res.reclaim, asked), ([], {}, ["heavy"]))

    def test_dry_run_and_light_jobs_never_reclaim(self) -> None:
        _, asked, reclaimed = self.drive([("REFUSE", DISK_ONLY)], dry=True)
        self.assertEqual((asked, reclaimed), ([], []))
        self.setUp()
        _, asked, reclaimed = self.drive([("REFUSE", DISK_ONLY)], reg=registry_of(workload("sim", weight="light")))
        self.assertEqual((asked, reclaimed), ([], []))

    def test_without_injected_admission_nothing_runs(self) -> None:
        res, _ = self.go(registry_of(workload("sim")))
        self.assertEqual(res.reclaim, {})


class PreventiveReclaim(TickBase):
    """CIB-153: free space below the housekeeping trigger runs the same bounded reclaim with no pending heavy job."""

    def drive(
        self, free: int, *, reg: dict[str, Any] | None = None, admit_answers: list[tuple[str, str]] | None = None, ran: bool = True
    ) -> Any:
        calls: list[dict[str, Any]] = []
        asked: list[str] = []
        queue = list(admit_answers or [("ADMIT", "ADMIT heavy")])

        def admit(weight: str) -> tuple[str, str]:
            asked.append(weight)
            return queue.pop(0) if len(queue) > 1 else queue[0]

        def reclaim(**kw: Any) -> dict[str, Any]:
            calls.append(kw)
            return {"ran": ran, "removed": 2}

        paths = self.paths(reg or registry_of(workload("sim", weight="light")))
        res = tick.tick(paths, self.env, NOW, gh=lambda: [], identity=self.identity, spawn=lambda *_: 1, admit=admit, reclaim=reclaim,
                        free_bytes=lambda: free)  # fmt: skip
        return res, calls, asked

    def test_trigger_is_the_floor_plus_fifteen_gib_derived_from_the_named_constants(self) -> None:
        self.assertEqual(reclaim_mod.PREVENTIVE_TRIGGER_BYTES, reclaim_mod.TIER_BOUNDARY_BYTES + 15 * reclaim_mod.GIB)
        self.assertEqual(reclaim_mod.PREVENTIVE_TRIGGER_BYTES, 115 * reclaim_mod.GIB)

    def test_below_the_trigger_reclaims_once_to_the_trigger_with_no_heavy_job_pending(self) -> None:
        res, calls, asked = self.drive(76 * reclaim_mod.GIB)
        self.assertEqual(calls, [{"target_bytes": reclaim_mod.PREVENTIVE_TRIGGER_BYTES}])
        self.assertEqual(asked, [])
        self.assertEqual(res.reclaim, {"ran": True, "removed": 2, "trigger": "preventive", "free_before": 76 * reclaim_mod.GIB})

    def test_at_or_above_the_trigger_does_not_reclaim(self) -> None:
        for free in (reclaim_mod.PREVENTIVE_TRIGGER_BYTES, 200 * reclaim_mod.GIB):
            with self.subTest(free=free):
                res, calls, _ = self.drive(free)
                self.assertEqual((calls, res.reclaim), ([], {}))

    def test_a_rate_limited_call_is_reported_and_not_repeated(self) -> None:
        res, calls, _ = self.drive(90 * reclaim_mod.GIB, ran=False)
        self.assertEqual(len(calls), 1)
        self.assertFalse(res.reclaim["ran"])

    def test_the_reactive_path_runs_once_and_the_preventive_one_does_not_add_a_second_run(self) -> None:
        res, calls, asked = self.drive(
            90 * reclaim_mod.GIB, reg=registry_of(workload("sim")), admit_answers=[("REFUSE", DISK_ONLY), ("ADMIT", "ADMIT heavy")]
        )
        self.assertEqual((calls, asked), ([{}], ["heavy", "heavy"]))
        self.assertEqual(res.reclaim, {"ran": True, "removed": 2, "admission_after": "ADMIT"})

    def test_an_admitted_heavy_job_does_not_prevent_the_preventive_run(self) -> None:
        res, calls, asked = self.drive(90 * reclaim_mod.GIB, reg=registry_of(workload("sim")))
        self.assertEqual((len(calls), asked), (1, ["heavy"]))
        self.assertEqual(res.reclaim["trigger"], "preventive")

    def test_dry_run_unreadable_free_space_and_missing_callables_never_reclaim(self) -> None:
        calls: list[Any] = []
        paths = self.paths(registry_of(workload("sim", weight="light")))
        common: dict[str, Any] = {"gh": lambda: [], "identity": self.identity, "spawn": lambda *_: 1, "admit": lambda w: ("ADMIT", "")}

        def rec(**kw: Any) -> dict[str, Any]:
            calls.append(kw)
            return {"ran": True}

        tick.tick(paths, self.env, NOW, dry_run=True, reclaim=rec, free_bytes=lambda: 0, **common)
        tick.tick(paths, self.env, NOW, reclaim=None, free_bytes=lambda: 0, **common)
        tick.tick(paths, self.env, NOW, reclaim=rec, free_bytes=None, **common)
        self.assertEqual(calls, [])

        def broken() -> int:
            raise OSError("no volume")

        res = tick.tick(paths, self.env, NOW, reclaim=rec, free_bytes=broken, **common)
        self.assertEqual((calls, res.reclaim), ([], {}))
        self.assertTrue(any("free space unreadable" in w for w in res.warnings))


class HostCacheWiring(unittest.TestCase):
    """CIB-158: the reclaim the real tick passes to main() cleans host caches; reclaim_once is spied, nothing runs."""

    def test_the_production_reclaim_turns_host_caches_on_and_forwards_the_rest(self) -> None:
        with mock.patch.object(reclaim_mod, "reclaim_once", return_value={"ran": False}) as spy:
            self.assertEqual(tick.host_cache_reclaim(target_bytes=5), {"ran": False})
        spy.assert_called_once_with(host_caches=True, preview_retention=True, target_bytes=5)


class RegistrationAndRunner(TickBase):
    def test_a_dormant_workload_is_never_registered_or_run_by_a_tick_with_every_prerequisite_met_and_an_empty_queue(self) -> None:
        dormant = workload("cancel-arm", unavailable_reason="DORMANT: reviewed activation pending")
        control = workload("control-arm")  # identical but without the field: the prerequisites really are met
        res, _ = self.go(registry_of(control))
        self.assertEqual(res.registered, ["control-arm"])
        self.assertEqual(list(self.jobs()), ["control-arm"])
        res2, _ = self.go(registry_of(dormant, workload("other", unavailable_reason="x")))
        self.assertEqual(res2.registered, [])
        self.assertNotIn("cancel-arm", self.jobs())
        self.assertNotIn("cancel-arm", res2.to_register)
        self.assertEqual(self.spawned.count(["cancel-arm"]), 0)

    def test_eligible_absent_workloads_are_registered_once_and_the_runner_is_started(self) -> None:
        reg = registry_of(workload("sim"), workload("needs-chrome", requires_env=["CHROME_BIN"]))
        res, _ = self.go(reg)
        self.assertEqual(res.registered, ["sim"])
        self.assertEqual(list(self.jobs()), ["sim"])
        self.assertEqual(len(self.spawned), 1)
        self.assertEqual(self.spawned[0][-1], "run")
        self.assertTrue(res.executable)
        again, _ = self.go(reg)  # idempotent: nothing new is registered
        self.assertEqual(again.registered, [])

    def test_a_held_lane_lock_means_no_second_runner_and_the_running_job_is_untouched(self) -> None:
        reg = registry_of(workload("sim"))
        self.go(reg)
        before = json.dumps(self.jobs(), sort_keys=True)
        self.spawned.clear()
        self.hold_lock()
        res, _ = self.go(reg)
        self.assertEqual((self.spawned, res.runner["busy"]), ([], True))
        self.assertEqual(json.dumps(self.jobs(), sort_keys=True), before)

    def test_a_dead_lock_holder_is_replaced_by_a_new_runner(self) -> None:
        reg = registry_of(workload("sim"))
        self.go(reg)
        self.spawned.clear()
        self.hold_lock()
        self.alive.clear()  # the holder died
        self.go(reg)
        self.assertEqual(len(self.spawned), 1)

    def test_an_unreadable_lock_starts_nothing_and_says_so(self) -> None:
        reg = registry_of(workload("sim"))
        self.go(reg)
        self.spawned.clear()
        (self.lane_home / "lane.lock").write_text("not json")
        res, _ = self.go(reg)
        self.assertEqual(self.spawned, [])
        self.assertTrue(any("lane.lock" in w for w in res.warnings))

    def test_no_runner_when_every_job_is_done_or_paused(self) -> None:
        reg = registry_of(workload("sim"))
        self.go(reg)
        with lane.registry(self.lane_home) as lr:
            lr["jobs"]["sim"].update(done=True, status="done")
        self.spawned.clear()
        res, _ = self.go(reg)
        self.assertEqual(self.spawned, [])
        self.assertFalse(res.runner["busy"])


class ReconcileFromFacts(TickBase):
    def test_a_finished_lane_job_is_consumed_and_releases_its_successor_in_the_same_tick(self) -> None:
        reg = registry_of(workload("a", on_done=["b"]), workload("b"))
        self.go(reg)
        with lane.registry(self.lane_home) as lr:
            lr["jobs"]["a"].update(done=True, status="done")
        res, _ = self.go(reg)
        self.assertIn("lane-done:a", res.consumed)
        self.assertEqual(res.registered, ["b"])

    def test_open_prs_become_actions_and_own_their_ticket(self) -> None:
        self.write("DISPATCH-QUEUE.json", [{"id": f"CIB-{n}", "status": "EXECUTABLE_NOW", "weight": "light"} for n in (1, 2, 3, 4)])
        self.prs = [
            pr(11, "mvp1.1/CIB-1/feat/a", GREEN),
            pr(12, "mvp1.1/CIB-2/fix/b", RED),
            pr(13, "mvp1.1/CIB-3/fix/c", WAIT),
            pr(14, "mvp1.1/CIB-9/fix/d", GREEN, draft=True),
        ]
        res, _ = self.go(registry_of(workload("sim")))
        kinds = {(a["action"], a.get("pr") or a.get("task")) for a in res.next_actions}
        self.assertEqual(kinds, {("review_and_merge", 11), ("fix_pr", 12), ("start_worker", "CIB-4")})
        merge = next(a for a in res.next_actions if a["action"] == "review_and_merge")
        self.assertEqual(merge["head"], "sha11")
        rows = {r.id: r for r in res.matrix}
        self.assertEqual((rows["CIB-1"].owner, rows["CIB-3"].owner), ("in_pr", "in_pr"))
        self.assertIn("CIB-3", rows)

    def test_a_gh_failure_degrades_to_a_warning_and_tasks_still_dispatch(self) -> None:
        self.write("DISPATCH-QUEUE.json", [{"id": "CIB-1", "status": "EXECUTABLE_NOW", "weight": "light"}])
        res, _ = self.go(registry_of(), gh_fails=True)
        self.assertFalse(res.gh["ok"])
        self.assertTrue(res.warnings)
        self.assertEqual([a["task"] for a in res.next_actions], ["CIB-1"])

    def test_claim_hands_a_task_out_once(self) -> None:
        self.write("DISPATCH-QUEUE.json", [{"id": "CIB-1", "status": "EXECUTABLE_NOW", "weight": "light"}])
        first, _ = self.go(registry_of(), claim=True)
        second, _ = self.go(registry_of(), claim=True)
        self.assertEqual(([a["task"] for a in first.next_actions], second.next_actions), (["CIB-1"], []))

    def test_ci_states(self) -> None:
        self.assertEqual(tick.ci_state(GREEN), ("green", []))
        self.assertEqual(tick.ci_state(RED), ("failed", ["checks"]))
        self.assertEqual(tick.ci_state(WAIT), ("pending", []))
        self.assertEqual(tick.ci_state([]), ("none", []))
        self.assertEqual(tick.ci_state([{"context": "x", "state": "SUCCESS"}]), ("green", []))


class NothingExecutable(TickBase):
    def test_exit_3_names_each_prerequisite_and_the_matrix_is_written(self) -> None:
        self.write("DISPATCH-QUEUE.json", [
            {"id": "CIB-1", "status": "BLOCKED_BY_DECISION", "blocked_by": ["C4"], "version": "1.0"},
            {"id": "CIB-2", "status": "WAITING_DEPENDENCY", "deps": ["CIB-1"], "version": "1.0"},
            {"id": "CIB-3", "status": "DEFERRED", "version": "1.0"},
        ])  # fmt: skip
        reg = self.paths(registry_of(workload("needs-chrome", requires_env=["CHROME_BIN"]))).registry
        base = ["--campaign", str(self.camp), "--registry", str(reg), "--lane-home", str(self.lane_home)]
        rc = tick.main(base, env=self.env, now=NOW, gh=lambda: [], identity=self.identity, spawn=lambda *_: 1)
        self.assertEqual(rc, tick.EXIT_NOTHING)
        md = (self.camp / ".claude" / "dispatch" / "blocker-matrix.md").read_text()
        self.assertIn("decision 'C4'", md)
        self.assertIn("dependency CIB-1 not done", md)
        self.assertIn("environment variable CHROME_BIN is unset", md)
        rows = json.loads((self.camp / ".claude" / "dispatch" / "blocker-matrix.json").read_text())
        self.assertEqual(
            {r["id"]: r["owner"] for r in rows if r["kind"] == "task"}, {"CIB-1": "founder", "CIB-2": "dependency", "CIB-3": "deferred"}
        )
        self.assertEqual(json.loads((self.camp / ".claude" / "dispatch" / "next-actions.json").read_text()), [])

    def test_the_cli_exits_zero_when_something_is_executable(self) -> None:
        self.write("DISPATCH-QUEUE.json", [{"id": "CIB-1", "status": "EXECUTABLE_NOW", "version": "1.0"}])
        reg = self.paths(registry_of()).registry
        rc = tick.main(
            ["--campaign", str(self.camp), "--registry", str(reg), "--lane-home", str(self.lane_home)],
            env=self.env, now=NOW, gh=lambda: [], identity=self.identity, spawn=lambda *_: 1,
        )  # fmt: skip
        self.assertEqual(rc, 0)
        self.assertEqual(LDM, "/srv/ldm")  # the injected host, not the real one


DENY = lambda kind, resource=None: host_guard.Verdict(  # noqa: E731
    False, host_guard.NOT_ACKNOWLEDGED, kind, resource, "unit test refusal"
)


class HostGate(TickBase):
    """CIB-57: an unacknowledged host reads and reconciles but never registers jobs, reclaims disk, asks admission or starts the runner."""

    def reclaim_spy(self) -> tuple[list[Any], Any]:
        calls: list[Any] = []

        def rec(**kw: Any) -> dict[str, Any]:
            calls.append(kw)
            return {"ran": True}

        return calls, rec

    def test_registration_runner_reclaim_and_admission_are_all_refused_and_reported(self) -> None:
        reg = registry_of(workload("sim"), workload("later"))
        calls, rec = self.reclaim_spy()
        asked: list[str] = []

        def admit(weight: str) -> tuple[str, str]:
            asked.append(weight)
            return "REFUSE", DISK_ONLY

        self.go(registry_of(workload("sim")), host_check=host_guard.allow_all)  # an earlier, acknowledged tick left a job behind
        self.spawned.clear()
        res, _ = self.go(
            reg, host_check=DENY, admit=admit, reclaim=rec, free_bytes=lambda: 10 * reclaim_mod.GIB
        )  # a second tick on the wrong machine
        self.assertEqual((res.registered, self.spawned, calls, asked, res.reclaim), ([], [], [], [], {}))
        self.assertEqual(list(self.jobs()), ["sim"])  # "later" was not registered
        self.assertEqual(set(res.host), {"launcher_registry", "disk", "process"})
        self.assertEqual(sum("NOT_ACKNOWLEDGED" in w for w in res.warnings), 4)  # registration, disk, process (runner, claim recovery)
        self.assertIn("NOT_ACKNOWLEDGED", res.runner["action"])

    def test_claim_recovery_judges_local_pids_so_an_unacknowledged_host_leaves_claims_and_failures_untouched(self) -> None:
        import campaign_resume
        import dispatch

        dispatch.claim(self.camp, ["T1"], NOW)
        campaign_resume.register_job(self.camp, "T1", pid=os.getpid(), command="worker")
        job = self.camp / ".claude" / "jobs" / "T1.json"
        rec = json.loads(job.read_text(encoding="utf-8"))
        rec["pid"], rec["started"] = os.getpid() + 7_000_000, NOW + 1  # a pid no process on THIS host has, started after the claim
        job.write_text(json.dumps(rec), encoding="utf-8")
        reg = registry_of(workload("sim", weight="light"))
        res, _ = self.go(reg, host_check=DENY)
        st = dispatch.read_state(dispatch.state_path(self.camp))
        self.assertEqual((res.recovered_claims, sorted(st.claims), st.failures, st.flagged), ([], ["T1"], {}, {}))
        self.assertTrue(any("claim recovery skipped" in w for w in res.warnings))
        res, _ = self.go(reg, dry=True, host_check=lambda k, r=None: self.fail("a dry run recovers nothing and needs no acknowledgement"))
        self.assertEqual(res.recovered_claims, [])
        res, _ = self.go(reg, host_check=host_guard.allow_all)  # the acknowledged machine does recover it
        self.assertEqual([r["verdict"] for r in res.recovered_claims], ["LOST_MARKER"])

    def test_the_read_only_reconcile_still_runs(self) -> None:
        self.write("DISPATCH-QUEUE.json", [{"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"}])
        res, _ = self.go(registry_of(workload("sim")), host_check=DENY)
        self.assertEqual([a["task"] for a in res.next_actions], ["T1"])  # the coordinator still learns what is open

    def test_an_acknowledged_host_changes_nothing_and_forwards_the_check_to_reclaim(self) -> None:
        calls, rec = self.reclaim_spy()
        res, _ = self.go(
            registry_of(workload("sim")), host_check=host_guard.allow_all, reclaim=rec, free_bytes=lambda: 10 * reclaim_mod.GIB,
            admit=lambda w: ("ADMIT", ""),
        )  # fmt: skip
        self.assertEqual((res.registered, len(self.spawned), len(calls)), (["sim"], 1, 1))
        self.assertIs(calls[0]["host_check"], host_guard.allow_all)

    def test_a_dry_run_never_asks_the_guard(self) -> None:
        self.go(registry_of(workload("sim")), dry=True, host_check=lambda k, r=None: self.fail("dry run needs no acknowledgement"))

    def test_main_builds_the_real_guard_only_when_enabled_and_prints_the_verdicts(self) -> None:
        paths = self.paths(registry_of(workload("sim")))
        argv = ["--campaign", str(self.camp), "--registry", str(paths.registry), "--lane-home", str(self.lane_home)]
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            tick.main(argv, env=self.env, now=NOW, gh=lambda: [], identity=self.identity, spawn=lambda *_: 1, host_check=DENY)
        shown = json.loads(out.getvalue())
        self.assertEqual(shown["registered"], [])
        self.assertEqual(shown["host"]["launcher_registry"]["status"], "NOT_ACKNOWLEDGED")


class ExecutorWiring(TickBase):
    """CIB-57: a workload executor's attention state, in-flight state and watcher re-arm are visible to (and acted on by) the tick."""

    def executor(self, name: str, state: str, attention: dict[str, Any] | None = None) -> wx.Paths:
        paths = wx.Paths.of(self.lane_home, name)
        paths.home.mkdir(parents=True, exist_ok=True)
        paths.meta.write_text(
            json.dumps(
                {"spec": f"/specs/{name}.json", "registry": "r", "campaign": str(self.camp), "repo": "r", "lane_home": str(self.lane_home)}
            ),
            encoding="utf-8",
        )
        with wx.locked_state(paths) as st:
            st.state, st.attention = state, attention
        return paths

    def test_an_expired_deadline_is_a_next_action_naming_the_renew_command_until_it_is_renewed(self) -> None:
        paths = self.executor("ab", wx.ST_DEADLINE, {"kind": "deadline", "note": "3/6 runs", "marker": "m"})
        res, _ = self.go(registry_of(workload("sim", weight="light")), dry=True)
        [act] = [a for a in res.next_actions if a["action"] == "executor_attention"]
        self.assertEqual((act["workload"], act["kind"]), ("ab", "deadline"))
        self.assertIn("workload_executor.py renew --spec /specs/ab.json", act["steps"])
        self.assertTrue(res.executable)
        with wx.locked_state(paths) as st:
            st.attention, st.state = None, wx.ST_IDLE
        res, _ = self.go(registry_of(workload("sim", weight="light")), dry=True)
        self.assertEqual([a for a in res.next_actions if a["action"] == "executor_attention"], [])

    def test_the_stop_gate_refuses_with_a_readable_label_for_the_attention_action(self) -> None:
        self.executor("ab", wx.ST_DEADLINE, {"kind": "deadline", "note": "n", "marker": "m"})
        res, _ = self.go(registry_of(workload("sim", weight="light")), dry=True)
        d = stop_gate.classify(res, None)
        self.assertEqual((d.allow, d.kind, d.eligible), (False, "eligible", ["executor_attention ab (deadline)"]))

    def test_a_running_executor_is_in_flight_with_a_classified_row(self) -> None:
        self.executor("ab", wx.ST_RUNNING)
        res, _ = self.go(registry_of(), dry=True)
        row = next(r for r in res.matrix if r.kind == "executor")
        self.assertEqual((row.owner, row.executable, bool(row.prerequisites)), ("in_flight", False, True))
        d = stop_gate.classify(res, None)
        self.assertEqual((d.allow, d.kind, d.in_flight), (False, "in_flight", ["executor ab (RUNNING)"]))

    def test_an_unreadable_state_file_is_an_attention_action_not_a_silent_skip(self) -> None:
        paths = self.executor("ab", wx.ST_RUNNING)
        paths.state.write_text("{ not json", encoding="utf-8")
        res, _ = self.go(registry_of(), dry=True)
        [act] = [a for a in res.next_actions if a["action"] == "executor_attention"]
        self.assertEqual((act["workload"], act["kind"]), ("ab", "unreadable_state"))
        self.assertEqual(stop_gate.classify(res, None).kind, "eligible")

    def test_a_finished_executor_adds_no_row_and_no_action(self) -> None:
        self.executor("ab", wx.ST_DONE)
        res, _ = self.go(registry_of(), dry=True)
        self.assertEqual([r for r in res.matrix if r.kind == "executor"], [])
        self.assertEqual(stop_gate.classify(res, None).kind, "nothing_eligible")

    def test_a_lost_watcher_is_started_again_by_a_real_tick_but_not_by_a_dry_run_or_on_the_wrong_host(self) -> None:
        self.executor("ab", wx.ST_RUNNING)
        reg = registry_of(workload("sim", weight="light"))
        self.go(reg, dry=True)
        self.assertEqual(self.spawned, [])
        res, _ = self.go(reg, host_check=DENY)
        self.assertEqual((res.watchers_rearmed, self.spawned), ([], []))
        res, _ = self.go(reg)
        self.assertEqual(res.watchers_rearmed, ["ab"])
        self.assertEqual(self.spawned[-1][-3:], ["--spec", "/specs/ab.json", "--keep-running"])


if __name__ == "__main__":
    import unittest

    unittest.main()
