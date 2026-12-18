"""Scenario fixtures for the CIB-55 / CIB-57 continuation plan.
Evidence note: docs/engineering/evidence/CIB-55-57/continuation-verification-2026-12-18.md.

Every scenario composes the real `tick`, `stop_gate`, `dispatch`, `lane` and `campaign_resume` functions over a tmp campaign directory, a
tmp registry and a tmp lane home, with an injected `gh`, process table, admission checker and clock. These tests prove the DECISION LOGIC
of the continuation chain on today's code. They do not prove live behaviour: a real `claude` session, a real hook timeout, a crash, a
reboot, real GitHub CI or a real admission grant are all out of reach here (the note lists them as NOT_RUN or NOT_VERIFIED).

Known defects D1-D4 of the note are deliberately NOT asserted here (that is a separate fix change); these tests pin only what is true and
green today. Nothing reaches the network, the real gh, the real memory-admission checker, ~/.cache or the real campaign directory."""

import unittest
from typing import Any

import campaign_resume
import dispatch
import hermetic
import stop_gate
import tick
from campaign_resume import write_marker
from test_dispatch import NOW, registry_of
from test_stop_gate import StopBase

EMPTY = registry_of()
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


if __name__ == "__main__":
    unittest.main()
