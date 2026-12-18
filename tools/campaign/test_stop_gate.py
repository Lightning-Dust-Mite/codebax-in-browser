"""Tests of the facts-based stop decision (CIB-55, CIB-57): injected `gh`, process table, admission checker and clock; a tmp campaign and a
tmp lane home. Nothing reaches the network, starts a process or touches ~/.cache, ~/.claude or ~/lightning-dust-mite."""

import json
from pathlib import Path
from typing import Any

import dispatch
import stop_gate
import tick
from test_dispatch import NOW, registry_of
from test_tick import GREEN, RED, WAIT, TickBase, pr

EMPTY = registry_of()


class StopBase(TickBase):
    refuse: int | None = None  # exit code the fake admission checker answers

    def admission(self) -> int | None:
        return self.refuse

    def stop(self, registry: dict[str, Any] | None = None, *, counter: bool = False, day: str = "2026-12-10") -> stop_gate.Decision:
        paths = self.paths(registry or EMPTY)
        return stop_gate.decide(
            paths, self.env, NOW, gh=lambda: self.prs, identity=self.identity, admission=self.admission,
            counter=(self.camp / ".claude" / "counter.json") if counter else None, day=day,
        )  # fmt: skip

    def queue(self, *tasks: dict[str, Any]) -> None:
        self.write("DISPATCH-QUEUE.json", list(tasks))


class EligibleWorkBlocksTheStop(StopBase):
    def test_an_eligible_task_refuses_the_stop(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        d = self.stop()
        self.assertFalse(d.allow)
        self.assertEqual((d.kind, d.exit_code), ("eligible", 2))
        self.assertEqual(d.eligible, ["start_worker T1"])

    def test_a_status_the_old_hook_did_not_know_still_refuses_the_stop(self) -> None:
        # the live regression: no task was READY/RUNNING, every task was RESIDUAL_SLICES, and the hook allowed 400 stops
        self.write("CAMPAIGN_STATE.json", {"campaign_status": "waiting_operator", "tasks": [{"id": "T1", "status": "RESIDUAL_SLICES"}]})
        self.assertEqual(self.stop().kind, "eligible")

    def test_a_green_pr_and_a_red_pr_refuse_the_stop_with_an_empty_task_queue(self) -> None:
        self.prs = [pr(1, "mvp1.1/CIB-1/feat/a", GREEN), pr(2, "mvp1.1/CIB-2/fix/b", RED)]
        d = self.stop()
        self.assertEqual((d.allow, d.kind), (False, "eligible"))
        self.assertEqual(d.eligible, ["review_and_merge #1", "fix_pr #2"])

    def test_a_hand_edited_waiting_status_cannot_end_the_campaign(self) -> None:
        self.write("CAMPAIGN_STATE.json", {"campaign_status": "complete", "tasks": []})
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "medium"})
        self.assertFalse(self.stop().allow)


class StopFileAndCompletion(StopBase):
    def test_the_stop_file_allows_the_stop_even_with_eligible_work(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        (self.camp / "STOP").write_text("")
        d = self.stop()
        self.assertEqual((d.allow, d.kind, d.exit_code), (True, "stop_file", 0))

    def test_nothing_eligible_and_every_item_classified_allows_the_stop(self) -> None:
        self.queue(
            {"id": "T1", "status": "BLOCKED_EXTERNAL", "weight": "light", "external_blocker": "vendor"},
            {"id": "T2", "status": "WAITING_OPERATOR", "weight": "light"},
            {"id": "T3", "status": "DONE"},
        )
        d = self.stop()
        self.assertEqual((d.allow, d.kind), (True, "nothing_eligible"))

    def test_an_unknown_status_is_unclassified_and_refuses_the_stop(self) -> None:
        self.queue({"id": "T1", "status": "SOMETHING_NEW", "weight": "light"}, {"id": "T2", "status": "BLOCKED_EXTERNAL"})
        d = self.stop()
        self.assertEqual((d.allow, d.kind), (False, "unclassified"))
        self.assertEqual(len(d.unclassified), 1)
        self.assertIn("T1", d.unclassified[0])


class RetriesAndAdmission(StopBase):
    def test_a_task_with_exhausted_retries_is_quarantined_not_eligible(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        self.assertFalse(self.stop().allow)
        state = dispatch.state_path(self.camp)
        state.parent.mkdir(parents=True, exist_ok=True)
        state.write_text(json.dumps({"failures": {"T1": dispatch.MAX_TASK_FAILURES}}))
        d = self.stop()
        self.assertEqual((d.allow, d.kind), (True, "nothing_eligible"))

    def test_refused_heavy_admission_defers_heavy_work_and_allows_the_stop(self) -> None:
        self.queue({"id": "H1", "status": "EXECUTABLE_NOW", "weight": "heavy"})
        self.refuse = stop_gate.ADMISSION_REFUSE
        d = self.stop()
        self.assertEqual((d.allow, d.kind, d.deferred), (True, "deferred_heavy", ["start_worker H1 [heavy]"]))

    def test_heavy_work_with_admission_granted_still_refuses_the_stop(self) -> None:
        self.queue({"id": "H1", "status": "EXECUTABLE_NOW", "weight": "heavy"})
        self.refuse = stop_gate.ADMISSION_ADMIT
        self.assertFalse(self.stop().allow)

    def test_refused_admission_does_not_hide_light_work(self) -> None:
        self.queue({"id": "H1", "status": "EXECUTABLE_NOW", "weight": "heavy"}, {"id": "L1", "status": "EXECUTABLE_NOW", "weight": "light"})
        self.refuse = stop_gate.ADMISSION_REFUSE
        d = self.stop()
        self.assertEqual((d.allow, d.kind), (False, "eligible"))
        self.assertIn("start_worker L1", d.eligible)

    def test_an_unreachable_admission_checker_does_not_defer(self) -> None:
        self.queue({"id": "H1", "status": "EXECUTABLE_NOW", "weight": "heavy"})
        self.refuse = None
        self.assertFalse(self.stop().allow)


class InFlightWork(StopBase):
    def test_pending_ci_alone_refuses_the_stop_until_a_wake_is_armed(self) -> None:
        self.prs = [pr(7, "mvp1.1/CIB-7/feat/x", WAIT)]
        d = self.stop()
        self.assertEqual((d.allow, d.kind), (False, "in_flight"))
        self.assertIn("PR #7", d.in_flight[0])


class BoundedBlocks(StopBase):
    def test_blocks_without_any_change_of_facts_are_capped_then_allowed(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        results = [self.stop(counter=True) for _ in range(stop_gate.MAX_STALL + 1)]
        self.assertEqual([r.allow for r in results], [False] * stop_gate.MAX_STALL + [True])
        self.assertEqual(results[-1].kind, "stalled")

    def test_a_change_of_facts_resets_the_stall_counter(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        for _ in range(stop_gate.MAX_STALL):
            self.assertFalse(self.stop(counter=True).allow)
        self.prs = [pr(3, "mvp1.1/CIB-9/feat/z", GREEN)]  # a new PR appeared: progress
        self.assertFalse(self.stop(counter=True).allow)

    def test_in_flight_only_gets_a_smaller_budget(self) -> None:
        self.prs = [pr(7, "mvp1.1/CIB-7/feat/x", WAIT)]
        results = [self.stop(counter=True).allow for _ in range(stop_gate.MAX_INFLIGHT + 1)]
        self.assertEqual(results, [False] * stop_gate.MAX_INFLIGHT + [True])

    def test_the_daily_cap_allows_the_stop_and_a_new_day_resets_it(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        counter = self.camp / ".claude" / "counter.json"
        counter.parent.mkdir(parents=True)
        counter.write_text(json.dumps({"day": "2026-12-10", "daily": stop_gate.MAX_DAILY, "consecutive": 0, "fingerprint": ""}))
        self.assertEqual(self.stop(counter=True).kind, "daily_cap")
        self.assertEqual(self.stop(counter=True, day="2026-12-11").kind, "eligible")


class CommandLine(StopBase):
    def run_cli(self, *extra: str) -> int:
        self.paths(EMPTY)
        argv = [
            "--stop-check",
            "--campaign",
            str(self.camp),
            "--registry",
            str(self.root / "reg.json"),
            "--lane-home",
            str(self.lane_home),
            *extra,
        ]
        return tick.main(argv, env=self.env, now=NOW, gh=lambda: self.prs, identity=self.identity)

    def test_tick_stop_check_exit_codes(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        self.assertEqual(self.run_cli("--no-counter"), 2)
        (self.camp / "STOP").write_text("")
        self.assertEqual(self.run_cli("--no-counter"), 0)

    def test_stop_check_writes_nothing_but_its_own_log_and_counter(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        self.run_cli()
        self.assertEqual(sorted(p.name for p in (self.camp / ".claude").iterdir()), ["stop-check-counter.json", "stop-check.log"])
        self.assertFalse(self.lane_home.exists())
        self.assertFalse((self.camp / ".claude" / "dispatch").exists())

    def test_a_broken_check_fails_open(self) -> None:
        def boom() -> list[dict[str, Any]]:
            raise RuntimeError("boom")

        self.paths(EMPTY)
        argv = [
            "--stop-check",
            "--campaign",
            str(self.camp),
            "--registry",
            str(self.root / "missing.json"),
            "--lane-home",
            str(self.lane_home),
        ]
        self.assertEqual(tick.main(argv, env=self.env, now=NOW, gh=boom, identity=self.identity), 0)
        self.assertIn("error", Path(self.camp / ".claude" / "stop-check.log").read_text())


class CompletionsAndErrors(StopBase):
    def completions(self, *names: str) -> None:
        d = self.camp / ".claude" / "completions"
        d.mkdir(parents=True, exist_ok=True)
        for n in names:
            (d / n).write_text("{}")

    def cli(self, registry: str = "reg.json", *extra: str) -> int:
        self.paths(EMPTY)
        argv = [
            "--stop-check",
            "--campaign",
            str(self.camp),
            "--registry",
            str(self.root / registry),
            "--lane-home",
            str(self.lane_home),
            *extra,
        ]
        return tick.main(argv, env=self.env, now=NOW, gh=lambda: self.prs, identity=self.identity)

    def test_a_pending_completion_marker_refuses_the_stop(self) -> None:
        self.completions("bench-1.json")
        d = self.stop()
        self.assertEqual((d.allow, d.kind), (False, "pending_completion"))
        self.assertEqual(d.eligible, ["completion:bench-1"])

    def test_selftest_markers_and_processed_markers_are_not_work(self) -> None:
        self.completions("selftest-1.json")
        (self.camp / ".claude" / "completions" / "processed").mkdir()
        (self.camp / ".claude" / "completions" / "processed" / "old.json").write_text("{}")
        # a processed marker is work until a real tick has applied its event (defect D3); afterwards it is not
        tick.tick(self.paths(EMPTY), self.env, NOW, gh=lambda: self.prs, identity=self.identity)
        self.assertTrue(self.stop().allow)

    def test_the_stop_file_beats_a_pending_completion(self) -> None:
        self.completions("bench-1.json")
        (self.camp / "STOP").write_text("")
        self.assertEqual(self.cli(), 0)

    def test_no_counter_writes_nothing_at_all(self) -> None:
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        self.assertEqual(self.cli("reg.json", "--no-counter"), 2)
        self.assertEqual(self.cli("missing.json", "--no-counter"), 0)  # an error path writes nothing either
        self.assertFalse((self.camp / ".claude").exists())

    def test_three_consecutive_errors_refuse_one_stop_loudly_then_count_again(self) -> None:
        codes = [self.cli("missing.json") for _ in range(5)]
        self.assertEqual(codes, [0, 0, 2, 0, 0])
        log = (self.camp / ".claude" / "stop-check.log").read_text()
        self.assertEqual(log.count("ERROR stop-check failed 3 consecutive times"), 1)
        self.assertEqual(self.cli("missing.json"), 2)  # the sixth: third of the new run

    def test_a_good_check_resets_the_error_count(self) -> None:
        self.assertEqual([self.cli("missing.json"), self.cli("missing.json"), self.cli("reg.json"), self.cli("missing.json")], [0, 0, 0, 0])

    def test_the_stop_file_is_allowed_even_when_the_check_would_fail(self) -> None:
        (self.camp / "STOP").write_text("")
        self.assertEqual([self.cli("missing.json") for _ in range(4)], [0, 0, 0, 0])
