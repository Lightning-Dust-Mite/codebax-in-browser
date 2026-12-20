"""Unit tests of workload_executor (CIB-57): fake clock, fake admission, fake child processes, a temporary lane home and campaign.
Nothing here starts a real process, reads the real admission checker or touches ~/.cache. Process-level recovery: test_executor_recovery."""

import json
import os
import tempfile
import unittest
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

import dispatch
import host_guard
import lane
import stop_gate
import workload_executor as wx
from campaign_resume import write_marker  # noqa: F401  (a pending marker is what a woken session consumes)

ME = os.getpid()


def valid_result(arms: Sequence[str] = ("awaited", "deferred", "deferredContended")) -> str:
    split = {a: {"total": {}} for a in arms}
    return json.dumps(
        {"schema": "cbx-store-quota-run/1", "outcome": "complete", "scenarios": {"s": {"classes": {"small": {"split": split}}}}}
    )


class Clock:
    def __init__(self, t: float = 1_000_000.0) -> None:
        self.t = t

    def now(self) -> float:
        return self.t

    def sleep(self, s: float) -> None:
        self.t += s


class FakeChild:
    def __init__(self, clock: Clock, pid: int, ends_at: float, rc: int, on_end: Callable[[], None]) -> None:
        self.clock, self.pid, self.ends_at, self.rc, self.on_end = clock, pid, ends_at, rc, on_end
        self.done = False
        self.terminated = self.killed = False

    def poll(self) -> int | None:
        if self.terminated or self.killed:
            return -15
        if self.clock.t >= self.ends_at:
            if not self.done:
                self.done = True
                self.on_end()
            return self.rc
        return None

    def terminate(self) -> None:
        self.terminated = True

    def kill(self) -> None:
        self.killed = True


class Rig(unittest.TestCase):
    """One executor world. `plans` is the list of what each successive child does: duration, rc and what it leaves in its output file."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name).resolve()
        self.lane, self.camp, self.out = self.root / "lane", self.root / "camp", self.root / "out"
        self.clock = Clock()
        self.alive: dict[int, str] = {ME: "ME"}
        self.verdicts: list[tuple[str, str]] = []
        self.plans: list[dict[str, Any]] = []
        self.spawned: list[tuple[float, list[str]]] = []
        self.children: list[FakeChild] = []
        self.processes: list[tuple[int, str]] = []
        self.boot_value: str | None = "BOOT1"
        self.admit_calls: list[float] = []
        self.spec = self.make_spec()
        self.paths = wx.Paths.of(self.lane, self.spec.workload)

    def make_spec(self, **kw: Any) -> wx.Spec:
        base: dict[str, Any] = {
            "workload": "ab", "out_dir": self.out, "cwd": self.root, "runs": 3, "run_argv": ("fake", "{out}"),
            "required_arm_keys": ("awaited", "deferred", "deferredContended"), "deadline_h": 1.0,
            "pair_gap_s": 30.0, "refuse_retry_s": 120.0, "midrun_poll_s": 60.0, "max_failures": 2, "stall_min": 30.0,
            "relaunch_grace_s": 900.0, "lane_job": None, "legacy_launcher": None,
        }  # fmt: skip
        return wx.Spec(**{**base, **kw})

    def admit(self, weight: str) -> tuple[str, str]:
        self.admit_calls.append(self.clock.t)
        return self.verdicts.pop(0) if self.verdicts else ("ADMIT", "ADMIT heavy")

    def spawn(self, argv: Sequence[str], cwd: Path, env: Mapping[str, str], log: Path) -> FakeChild:
        plan = self.plans.pop(0) if self.plans else {}
        out = Path(argv[-1])
        content = plan.get("write", valid_result())
        pid = 90000 + len(self.children)
        self.alive[pid] = f"C{pid}"
        child = FakeChild(
            self.clock, pid, self.clock.t + plan.get("duration", 100.0), plan.get("rc", 0), lambda: self.finish(pid, out, content)
        )
        if plan.get("partial_at_start"):
            out.write_text("{ partial", encoding="utf-8")
        self.spawned.append((self.clock.t, list(argv)))
        self.children.append(child)
        return child

    def finish(self, pid: int, out: Path, content: str | None) -> None:
        self.alive.pop(pid, None)
        if content is not None:
            out.write_text(content, encoding="utf-8")

    def rt(self, **kw: Any) -> wx.Runtime:
        base: dict[str, Any] = {
            "clock": self.clock.now, "sleep": self.clock.sleep, "admit": self.admit, "spawn": self.spawn,
            "identity": lambda pid: self.alive.get(pid), "boot": lambda: self.boot_value, "processes": lambda: list(self.processes),
            "parents": dict,
            "host_check": host_guard.allow_all, "environ": {"PATH": "/usr/bin", "HOME": str(self.root)},
        }  # fmt: skip
        return wx.Runtime(**{**base, **kw})

    def go(self, spec: wx.Spec | None = None, **kw: Any) -> int:
        rt = self.rt(**kw)
        ok, why = wx.acquire(self.paths, rt)
        self.assertTrue(ok, why)
        try:
            return wx.Executor(spec or self.spec, self.paths, self.camp, rt, {"spec": "s.json"}).run()
        finally:
            wx.release(self.paths)

    def state(self) -> wx.State:
        st = wx.read_state(self.paths)
        assert st is not None
        return st

    def markers(self) -> list[str]:
        comp = self.camp / ".claude" / "completions"
        return sorted(p.stem for p in comp.glob("*.json")) if comp.is_dir() else []


class Completion(Rig):
    def test_every_run_starts_after_two_consecutive_admits_and_the_workload_finishes(self) -> None:
        rc = self.go()
        self.assertEqual(rc, 0)
        st = self.state()
        self.assertEqual((st.state, st.valid_runs), (wx.ST_DONE, [1, 2, 3]))
        self.assertEqual(len(self.spawned), 3)
        for i, (t, argv) in enumerate(self.spawned, 1):
            self.assertTrue(argv[-1].endswith(f"run{i}.json"))
            before = [c for c in self.admit_calls if c <= t]
            self.assertGreaterEqual(len(before), 2 * i)  # two admission checks precede every start
            self.assertEqual(before[-1] - before[-2], 30.0)  # the pair is pair_gap_s apart
        lines = self.paths.admission_log.read_text(encoding="utf-8").splitlines()
        self.assertTrue(lines[0].endswith("ADMIT ADMIT heavy"))

    def test_a_finished_workload_is_a_normal_completion_for_dispatch_and_repeats_nothing(self) -> None:
        self.go()
        self.assertEqual(self.markers(), ["executor-ab-done-all"])
        rec = json.loads((self.camp / ".claude" / "completions" / "executor-ab-done-all.json").read_text())
        self.assertEqual((rec["workload"], rec["rc"]), ("ab", 0))
        self.assertEqual(self.go(), 0)  # a relaunch finds everything valid and writes nothing new
        self.assertEqual(self.markers(), ["executor-ab-done-all"])
        self.assertEqual(len(self.spawned), 3)

    def test_an_admission_that_regresses_between_the_pair_starts_no_run(self) -> None:
        self.verdicts = [("ADMIT", "a"), ("REFUSE", "memory pressure"), ("ADMIT", "b"), ("ADMIT", "c")]
        self.go(self.make_spec(runs=1))
        self.assertEqual(len(self.spawned), 1)
        self.assertEqual(len([c for c in self.admit_calls if c <= self.spawned[0][0]]), 4)  # the first pair was discarded, a fresh pair ran


class Resume(Rig):
    def test_only_complete_runs_with_every_arm_count_and_the_rest_is_quarantined_not_deleted(self) -> None:
        self.out.mkdir()
        bad = {
            "run1.json": valid_result(),
            "run2.json": '{"schema": "cbx-store-quota-run/1", "outcome": "compl',  # truncated
            "run3.json": json.dumps({"schema": "cbx-store-quota-run/1", "outcome": "incomplete"}),
            "run4.json": valid_result(("awaited", "deferred")),  # an arm missing
        }
        for name, text in bad.items():
            (self.out / name).write_text(text, encoding="utf-8")
        spec = self.make_spec(runs=4)
        self.assertEqual(self.go(spec), 0)
        self.assertEqual([argv[-1][-9:] for _, argv in self.spawned], ["run2.json", "run3.json", "run4.json"])  # resumed after run 1
        kept = sorted(p.name.split(".json")[0] for p in (self.out / "quarantine").iterdir())
        self.assertEqual(kept, ["run2", "run3", "run4"])
        contents = {p.name.split(".json")[0]: p.read_text(encoding="utf-8") for p in (self.out / "quarantine").iterdir()}
        self.assertEqual(contents["run2"], bad["run2.json"])  # byte-identical: moved, never rewritten or deleted

    def test_a_child_that_exits_zero_with_an_invalid_file_is_quarantined_and_repeated(self) -> None:
        self.plans = [{"write": '{"schema": "cbx-store-quota-run/1"}'}]
        self.assertEqual(self.go(self.make_spec(runs=1)), 0)
        self.assertEqual(len(self.spawned), 2)
        self.assertEqual(self.state().failures, {"1": 1})
        self.assertEqual(len(list((self.out / "quarantine").iterdir())), 1)

    def test_repeated_failure_stops_loudly_with_a_marker_and_stays_stopped_until_renewed(self) -> None:
        self.plans = [{"rc": 1, "write": None}, {"rc": 1, "write": None}]
        self.assertEqual(self.go(self.make_spec(runs=1)), wx.EXIT_FAILED)
        st = self.state()
        self.assertEqual((st.state, (st.attention or {}).get("kind")), (wx.ST_FAILED, "failed"))
        self.assertEqual(self.markers(), ["executor-ab-failed-run1-2"])
        self.assertEqual(self.go(self.make_spec(runs=1)), wx.EXIT_FAILED)  # a relaunch does not retry by itself
        self.assertEqual(len(self.spawned), 2)
        wx.renew(self.spec, self.paths, self.clock.now(), 2.0)
        self.assertEqual(self.go(self.make_spec(runs=1)), 0)


class Deadline(Rig):
    def setUp(self) -> None:
        super().setUp()
        self.verdicts = [("REFUSE", "REFUSE heavy | reason: memory pressure high")] * 100

    def test_expiry_is_recorded_durably_wakes_a_session_and_is_never_silent(self) -> None:
        self.assertEqual(self.go(), wx.EXIT_DEADLINE)
        st = self.state()
        self.assertEqual(st.state, wx.ST_DEADLINE)
        assert st.attention is not None
        self.assertEqual(st.attention["kind"], "deadline")
        marker = f"executor-ab-deadline-{int(st.deadline)}"
        self.assertEqual(self.markers(), [marker])
        rec = json.loads((self.camp / ".claude" / "completions" / f"{marker}.json").read_text())
        self.assertNotIn("workload", rec)  # not a completion of the workload: dispatch must not count a failure against it
        self.assertEqual(self.spawned, [])

    def test_a_relaunch_while_still_expired_writes_no_second_event(self) -> None:
        self.go()
        for _ in range(3):
            self.assertEqual(self.go(), wx.EXIT_DEADLINE)
        self.assertEqual(len(self.markers()), 1)

    def test_renewal_clears_the_stop_and_the_workload_resumes_and_finishes(self) -> None:
        self.go()
        self.verdicts = []
        st = wx.renew(self.spec, self.paths, self.clock.now(), 5.0)
        self.assertEqual((st.state, st.attention), (wx.ST_IDLE, None))
        self.assertEqual(self.go(), 0)
        self.assertEqual(self.state().state, wx.ST_DONE)

    def test_a_second_expiry_after_a_renewal_is_a_new_event(self) -> None:
        self.go()
        wx.renew(self.spec, self.paths, self.clock.now(), 1.0)
        self.assertEqual(self.go(), wx.EXIT_DEADLINE)
        self.assertEqual(len(self.markers()), 2)

    def test_the_marker_blocks_the_stop_and_dispatch_neither_fails_nor_completes_anything(self) -> None:
        self.go()
        self.assertEqual(len(stop_gate.pending_completions(self.camp)), 1)
        reg = {"schema_version": 1, "workloads": [{"id": "ab", "on_done": ["after"]}]}
        res = dispatch.consume(self.camp, reg, [], {})
        self.assertEqual((res.done, res.failed, res.released), ([], [], []))
        self.assertEqual(dispatch.read_state(dispatch.state_path(self.camp)).failures, {})

    def test_a_deadline_during_the_pair_gap_expires_instead_of_starting_a_run(self) -> None:
        self.verdicts = []
        spec = self.make_spec(deadline_h=10 / 3600, pair_gap_s=30.0)
        self.assertEqual(self.go(spec), wx.EXIT_DEADLINE)
        self.assertEqual(self.spawned, [])


class MidRun(Rig):
    def test_a_disk_gate_refusal_mid_run_aborts_quarantines_and_restarts_after_two_fresh_admits(self) -> None:
        disk = ("REFUSE", "REFUSE heavy | pressure=1   reason: disk gate: heavy refused in tier low")
        self.plans = [{"duration": 500.0, "partial_at_start": True}, {"duration": 50.0}]
        self.verdicts = [("ADMIT", "a"), ("ADMIT", "b"), disk]  # the pair, then the first mid-run poll refuses
        self.assertEqual(self.go(self.make_spec(runs=1)), 0)
        self.assertTrue(self.children[0].terminated)
        st = self.state()
        self.assertEqual((st.aborts, st.valid_runs), (1, [1]))
        self.assertEqual(len(list((self.out / "quarantine").iterdir())), 1)  # the partial file of the aborted run
        self.assertEqual(len(self.spawned), 2)
        self.assertEqual(
            len([c for c in self.admit_calls if self.spawned[0][0] < c <= self.spawned[1][0]]), 3
        )  # the poll, then a fresh pair

    def test_a_memory_pressure_refusal_mid_run_is_recorded_and_the_run_continues(self) -> None:
        self.plans = [{"duration": 500.0}]
        self.verdicts = [("ADMIT", "a"), ("ADMIT", "b"), ("REFUSE", "REFUSE heavy | reason: memory pressure high")]
        self.assertEqual(self.go(self.make_spec(runs=1)), 0)
        st = self.state()
        self.assertEqual((len(self.spawned), st.aborts, st.valid_runs), (1, 0, [1]))
        self.assertTrue(any("recorded, run continued" in n for n in st.midrun_notes))


class SingleOwner(Rig):
    def lock(self, pid: int, start: str, boot: str) -> None:
        self.paths.home.mkdir(parents=True, exist_ok=True)
        self.paths.lock.write_text(json.dumps({"pid": pid, "start": start, "boot": boot}), encoding="utf-8")

    def lane_job(self, paused: bool) -> None:
        with lane.registry(self.lane) as reg:
            reg["jobs"]["ab"] = lane.asdict(lane.Job(name="ab", argv=["x"], cwd="/", paused=paused))

    def second(self) -> tuple[bool, str]:
        return wx.acquire(self.paths, self.rt(), me=ME)

    def test_a_live_holder_makes_a_second_launcher_refuse(self) -> None:
        self.alive[4242] = "T1"
        self.lock(4242, "T1", "BOOT1")
        ok, why = self.second()
        self.assertFalse(ok)
        self.assertIn("4242", why)

    def test_a_dead_holder_and_a_reused_pid_are_stale(self) -> None:
        self.lock(4242, "T1", "BOOT1")  # the holder is gone
        self.assertTrue(self.second()[0])
        self.alive[4242] = "OTHER"  # its pid now belongs to a different process
        self.lock(4242, "T1", "BOOT1")
        self.assertTrue(self.second()[0])

    def test_an_unreadable_lock_is_replaced_and_an_unreadable_boot_falls_back_to_pid_and_start(self) -> None:
        self.paths.home.mkdir(parents=True)
        self.paths.lock.write_text("not json")
        self.assertTrue(self.second()[0])
        self.boot_value = None
        self.alive[4242] = "T1"
        self.lock(4242, "T1", "BOOT0")
        self.assertFalse(self.second()[0])

    def test_a_live_pid_and_start_is_respected_whatever_the_boot_token_says(self) -> None:
        """kern.boottime moves with the wall clock: it must never make a live executor look dead (a second run would overlap)."""
        self.alive[4242] = "T1"
        self.lock(4242, "T1", "BOOT0")
        self.boot_value = "BOOT-AFTER-A-CLOCK-STEP"
        ok, why = self.second()
        self.assertFalse(ok)
        self.assertIn("4242", why)
        self.assertTrue(wx.lock_alive(self.paths, lambda p: self.alive.get(p), "BOOT-AFTER-A-CLOCK-STEP"))
        self.assertTrue(wx.lock_alive(self.paths, lambda p: self.alive.get(p), "BOOT1"))
        del self.alive[4242]  # only a dead pid (or another start time) makes it stale, boot token or not
        self.assertFalse(wx.lock_alive(self.paths, lambda p: self.alive.get(p), "BOOT0"))
        self.assertTrue(self.second()[0])

    def test_the_legacy_launcher_or_an_unpaused_lane_job_blocks_with_one_marker_and_clears_itself(self) -> None:
        spec = self.make_spec(legacy_launcher="ab_launcher.sh", lane_job="ab")
        self.processes = [(38422, "bash /somewhere/cache/ab_launcher.sh")]
        self.assertEqual(self.go(spec), wx.EXIT_BLOCKED)
        self.assertEqual(self.go(spec), wx.EXIT_BLOCKED)
        self.assertEqual((self.state().state, len(self.markers()), self.spawned), (wx.ST_BLOCKED, 1, []))
        self.processes = []
        self.lane_job(paused=False)
        self.assertEqual(self.go(spec), wx.EXIT_BLOCKED)
        self.assertEqual(len(self.markers()), 2)  # a different reason is a different event
        self.lane_job(paused=True)
        self.assertEqual(self.go(spec), 0)
        self.assertIsNone(self.state().attention)

    def test_a_surviving_child_is_waited_for_even_if_the_boot_token_changed(self) -> None:
        self.alive[777] = "CHILD"
        self.out.mkdir()
        self.paths.home.mkdir(parents=True)
        with wx.locked_state(self.paths) as st:
            st.deadline = self.clock.now() + 10_000
            st.child = {"pid": 777, "start": "CHILD", "boot": "OLD", "run": 1}
        sleeps: list[float] = []

        def sleep(s: float) -> None:
            sleeps.append(s)
            self.clock.sleep(s)
            if len(sleeps) == 2:
                self.alive.pop(777)

        ex = wx.Executor(self.make_spec(runs=1), self.paths, self.camp, self.rt(sleep=sleep), {})
        self.assertEqual(ex.wait_survivor(), "ended")
        self.assertGreaterEqual(len(sleeps), 2)

    FOREIGN = {"foreign_markers": ("storeQuotaRun.mjs",), "foreign_profile_prefixes": ("cbx-quota-profile-",)}
    HARNESS_CHROME = (
        "/apps/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing "
        "--user-data-dir=/var/folders/xx/T/cbx-quota-profile-AbC123 --remote-debugging-port=0 --no-first-run about:blank"
    )

    def blocked_by(self, table: list[tuple[int, str]]) -> int:
        self.processes = table
        return self.go(self.make_spec(runs=1, **self.FOREIGN))

    def test_an_orphan_node_run_of_the_benchmark_script_blocks(self) -> None:
        rc = self.blocked_by([(555, "node tools/chrome-e2e/storeQuotaRun.mjs --arm all --out /x/run3.json")])
        self.assertEqual((rc, self.spawned), (wx.EXIT_BLOCKED, []))
        self.assertIn("pid 555", self.state().detail)
        self.assertEqual(self.blocked_by([(556, "/usr/local/bin/node /abs/tools/chrome-e2e/storeQuotaRun.mjs")]), wx.EXIT_BLOCKED)

    def test_chrome_carrying_the_harness_profile_and_a_debug_port_blocks(self) -> None:
        self.assertEqual(self.blocked_by([(557, self.HARNESS_CHROME)]), wx.EXIT_BLOCKED)

    def test_an_idle_chrome_with_a_default_profile_does_not_block(self) -> None:
        idle = "/apps/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
        helper = idle + " Helper (Renderer) --type=renderer --user-data-dir=/Users/x/Library/Application Support/Google/Chrome"
        self.assertEqual(self.blocked_by([(966, idle), (967, helper)]), 0)

    def test_a_chrome_with_a_foreign_profile_or_without_a_debug_port_does_not_block(self) -> None:
        other = self.HARNESS_CHROME.replace("cbx-quota-profile-AbC123", "someone-elses-profile")
        no_port = self.HARNESS_CHROME.replace("--remote-debugging-port=0", "")
        outside_tmp = self.HARNESS_CHROME.replace("/var/folders/xx/T/", "/home/x/")
        self.assertEqual(self.blocked_by([(1, other), (2, no_port), (3, outside_tmp)]), 0)

    def test_an_editor_or_grep_that_merely_mentions_the_script_does_not_block(self) -> None:
        table = [
            (10, "vim tools/chrome-e2e/storeQuotaRun.mjs"),
            (11, "grep -rn storeQuotaRun.mjs tools"),
            (12, "claude --prompt check storeQuotaRun.mjs runs"),
            (13, "node other.mjs --note=storeQuotaRun.mjs"),
            (14, "bash -c vim ab_launcher.sh"),
            (15, "less /somewhere/ab_launcher.sh"),
        ]
        self.assertEqual(self.blocked_by(table), 0)
        spec = self.make_spec(runs=1, legacy_launcher="ab_launcher.sh", **self.FOREIGN)
        self.processes = table
        self.paths.home.parent.mkdir(parents=True, exist_ok=True)
        self.assertEqual(self.go(spec), 0)

    def test_a_process_of_the_workload_blocks_every_run_not_only_the_first(self) -> None:
        spec = self.make_spec(runs=2, **self.FOREIGN)
        appears: list[int] = []

        def late_orphan() -> list[tuple[int, str]]:
            return [(557, "node storeQuotaRun.mjs")] if appears else []

        orig = self.finish

        def finish(pid: int, out: Path, content: str | None) -> None:
            orig(pid, out, content)
            appears.append(pid)

        self.finish = finish  # type: ignore[method-assign]
        self.assertEqual(self.go(spec, processes=late_orphan), wx.EXIT_BLOCKED)
        self.assertEqual(len(self.spawned), 1)  # run 1 started, the orphan appeared meanwhile, run 2 was refused: re-checked per run

    def test_the_executors_own_child_tree_is_not_foreign(self) -> None:
        spec = self.make_spec(runs=1, **self.FOREIGN)
        self.out.mkdir()
        self.paths.home.mkdir(parents=True)
        with wx.locked_state(self.paths) as st:
            st.child = {"pid": 800, "start": "C", "run": 1}
        self.processes = [(800, "node storeQuotaRun.mjs"), (801, self.HARNESS_CHROME)]
        rt = self.rt(parents=lambda: {801: 800, 5: 1})
        self.assertIsNone(wx.Executor(spec, self.paths, self.camp, rt, {}).foreign())
        rt2 = self.rt(parents=lambda: {5: 1})
        self.assertIn("pid 801", wx.Executor(spec, self.paths, self.camp, rt2, {}).foreign() or "")

    def test_no_test_reads_the_real_process_table(self) -> None:
        for name in ("processes", "parents"):
            self.assertIsNot(getattr(self.rt(), name), getattr(wx.Runtime(), name))

    def test_a_valid_run_with_a_mid_run_pressure_note_gets_a_notes_sidecar(self) -> None:
        self.plans = [{"duration": 500.0}]
        self.verdicts = [("ADMIT", "a"), ("ADMIT", "b"), ("REFUSE", "REFUSE heavy | reason: memory pressure high")]
        self.assertEqual(self.go(self.make_spec(runs=2)), 0)
        notes = (self.out / "run1.notes").read_text(encoding="utf-8")
        self.assertIn("memory pressure", notes)
        self.assertFalse((self.out / "run2.notes").exists())  # the clean run has none

    def test_a_valid_run_with_failing_assertions_still_counts(self) -> None:
        self.plans = [{"write": valid_result().replace('"complete"', '"complete", "verdict": "FAIL", "failed": 2')}]
        self.assertEqual(self.go(self.make_spec(runs=1)), 0)
        self.assertEqual(self.state().valid_runs, [1])

    def test_a_surviving_child_of_a_killed_executor_is_waited_for_never_overlapped(self) -> None:
        self.alive[777] = "CHILD"
        self.out.mkdir()
        self.paths.home.mkdir(parents=True)
        with wx.locked_state(self.paths) as st:
            st.deadline = self.clock.now() + 10_000
            st.child = {"pid": 777, "start": "CHILD", "boot": "BOOT1", "run": 1}
        sleeps: list[float] = []

        def sleep(s: float) -> None:
            sleeps.append(s)
            self.clock.sleep(s)
            if len(sleeps) == 3:  # the survivor finishes and leaves a valid result
                self.alive.pop(777)
                (self.out / "run1.json").write_text(valid_result(), encoding="utf-8")

        self.assertEqual(self.go(self.make_spec(runs=1), sleep=sleep), 0)
        self.assertEqual(self.spawned, [])  # its output was valid, so no new run was needed or started on top of it


class Validation(unittest.TestCase):
    def check(self, text: str | None, **kw: Any) -> str | None:
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "run1.json"
            if text is not None:
                f.write_text(text, encoding="utf-8")
            spec = wx.Spec(
                "ab",
                Path(d),
                Path(d),
                1,
                ("x", "{out}"),
                kw.get("arms", ("awaited", "deferred", "deferredContended")),
                schema_prefix="cbx-store-quota-run/",
            )
            return wx.validate_run(f, spec)

    def test_cases(self) -> None:
        self.assertIsNone(self.check(valid_result()))
        for text, word in (
            (None, "unreadable"), ("", "empty"), ("   \n", "empty"), ("{", "not valid JSON"), ("[]", "not a JSON object"),
            (json.dumps({"schema": "other/1", "outcome": "complete"}), "schema"),
            (json.dumps({"schema": "cbx-store-quota-run/1", "outcome": "incomplete"}), "outcome"),
            (json.dumps({"schema": "cbx-store-quota-run/1", "outcome": "complete"}), "no per-arm"),
            (valid_result(("awaited",)), "missing"),
        ):  # fmt: skip
            with self.subTest(word=word):
                self.assertIn(word, self.check(text) or "")


class HostMarker(Rig):
    def test_a_host_guard_refusal_under_launchd_writes_one_marker_per_distinct_reason(self) -> None:
        here = Path(__file__).resolve().parent
        spec = self.root / "spec.json"
        shipped = json.loads((here / "executors" / "cib30-touch-ab.json").read_text(encoding="utf-8"))
        spec.write_text(json.dumps({**shipped, "out_dir": str(self.out)}), encoding="utf-8")

        def deny(kind: str, resource: str | None = None) -> host_guard.Verdict:
            return host_guard.Verdict(False, host_guard.NOT_ACKNOWLEDGED, kind, resource, "wrong machine")

        env = dispatch.Env(ldm=self.root, repo=self.root, home=self.root, environ={})
        argv = ["--lane-home", str(self.lane), "--campaign", str(self.camp), "--registry", str(here / "workloads.json")]
        for _ in range(3):
            self.assertEqual(wx.main([*argv, "run", "--spec", str(spec)], rt=self.rt(host_check=deny), env=env), wx.EXIT_NOT_ACKNOWLEDGED)
        self.assertEqual(len(self.markers()), 1)
        self.assertTrue(self.markers()[0].startswith("executor-cib30-touch-ab-host-"))


class HostGate(Rig):
    def test_an_unacknowledged_host_refuses_before_any_state_is_written(self) -> None:
        here = Path(__file__).resolve().parent
        spec = self.root / "spec.json"
        shipped = json.loads((here / "executors" / "cib30-touch-ab.json").read_text(encoding="utf-8"))
        spec.write_text(json.dumps({**shipped, "workload": "cib30-touch-ab", "out_dir": str(self.out)}), encoding="utf-8")

        def deny(kind: str, resource: str | None = None) -> host_guard.Verdict:
            return host_guard.Verdict(False, host_guard.NOT_ACKNOWLEDGED, kind, resource, "wrong machine")

        env = dispatch.Env(ldm=self.root, repo=self.root, home=self.root, environ={})
        argv = ["--lane-home", str(self.lane), "--campaign", str(self.camp), "--registry", str(here / "workloads.json")]
        rc = wx.main([*argv, "run", "--spec", str(spec)], rt=self.rt(host_check=deny), env=env)
        self.assertEqual(rc, wx.EXIT_NOT_ACKNOWLEDGED)
        self.assertFalse((self.lane / "executors").exists())


class SpecFile(unittest.TestCase):
    def test_the_shipped_spec_loads_against_the_real_registry(self) -> None:
        here = Path(__file__).resolve().parent
        env = dispatch.Env(ldm=Path("/ldm"), repo=Path("/repo"), home=Path("/hm"), environ={})
        spec = wx.load_spec(here / "executors" / "cib30-touch-ab.json", env, here / "workloads.json")
        self.assertEqual((spec.workload, spec.runs, spec.cwd, spec.lane_job), ("cib30-touch-ab", 6, Path("/repo"), "cib30-touch-ab"))
        self.assertEqual(spec.required_arm_keys, ("awaited", "deferred", "deferredContended"))
        self.assertEqual(spec.env_pass, ("CHROME_BIN",))
        self.assertEqual(spec.out_dir, Path("/hm/.cache/codebax-dispatch/cib30-touch-ab/out"))

    def test_unusable_specs_are_refused(self) -> None:
        here = Path(__file__).resolve().parent
        env = dispatch.Env(ldm=Path("/l"), repo=Path("/r"), home=Path("/h"), environ={})
        good = json.loads((here / "executors" / "cib30-touch-ab.json").read_text())
        with tempfile.TemporaryDirectory() as d:
            for name, change in {
                "unknown workload": {"workload": "nope"}, "unsafe id": {"workload": "../x"},
                "no out placeholder": {"run_argv": ["node", "x"]}, "no arms": {"required_arm_keys": []},
                "bad runs": {"runs": 0},
                "unset variable": {"out_dir": "{ENV:NOPE}/x"},
            }.items():  # fmt: skip
                with self.subTest(name):
                    f = Path(d) / "s.json"
                    f.write_text(json.dumps({**good, **change}), encoding="utf-8")
                    with self.assertRaises(ValueError):
                        wx.load_spec(f, env, here / "workloads.json")


if __name__ == "__main__":
    unittest.main()
