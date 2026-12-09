"""Tests of the campaign tick (CIB-57): injected `gh`, process table, runner spawn and filesystem; a tmp campaign and a tmp lane home.
Nothing here reaches the network, starts a process or touches ~/.cache or ~/lightning-dust-mite."""

import json
from pathlib import Path
from typing import Any

import lane
import tick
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
        self, registry: dict[str, Any], *, dry: bool = False, claim: bool = False, gh_fails: bool = False, slots: int = 3
    ) -> tuple[tick.TickResult, Paths]:
        paths = self.paths(registry)

        def gh() -> list[dict[str, Any]]:
            if gh_fails:
                raise OSError("no network")
            return self.prs

        def spawn(argv: Any, _home: Path, _env: Any) -> int:
            self.spawned.append(list(argv))
            return 4321

        res = tick.tick(paths, self.env, NOW, slots=slots, dry_run=dry, claim=claim, gh=gh, identity=self.identity, spawn=spawn)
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


class RegistrationAndRunner(TickBase):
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


if __name__ == "__main__":
    import unittest

    unittest.main()
