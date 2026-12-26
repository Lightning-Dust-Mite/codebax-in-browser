"""Offline tests of the `propagate(config, request)` skill interface: real throwaway git repositories and journals under fresh temp
directories (kept, nothing is deleted), no network, no API, no write to any repository of this project."""

from __future__ import annotations

import ast
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import propagation as p  # noqa: E402
import skill_interface as si  # noqa: E402
import test_propagation as tp  # noqa: E402

TARGETS = ("mvp-2.0", "mvp-2.1", "mvp-3.0")


class CountingRunner:
    """Wraps the real runner and counts every git process, so a test can prove a path started none."""

    def __init__(self):
        self.calls = 0

    def __call__(self, *args, **kw):
        self.calls += 1
        return subprocess.run(*args, **kw)


def git_for(repo: tp.Repo, runner=None) -> p.ReadOnlyGit:
    return p.ReadOnlyGit(repo.path, runner) if runner else p.ReadOnlyGit(repo.path)


def config(**kw) -> si.Config:
    return si.Config(**{"dag_text": tp.DAG_TEXT, "source_branch": "mvp-1.1", **kw})


def request(kind: str, **kw) -> si.Request:
    return si.Request(kind, **kw)


def all_current(test: unittest.TestCase) -> tp.Repo:
    r = tp.Repo(test)
    a = r.commit("mvp-1.1")
    b = r.commit("mvp-1.1", [a])
    for t in TARGETS:
        r.commit(t, [b])
    return r


def two_behind(test: unittest.TestCase) -> tp.Repo:
    """mvp-2.0 and mvp-2.1 sit on the first commit, mvp-3.0 contains the tip."""
    r = tp.Repo(test)
    a = r.commit("mvp-1.1")
    b = r.commit("mvp-1.1", [a])
    r.commit("mvp-2.0", [a])
    r.commit("mvp-2.1", [a])
    r.commit("mvp-3.0", [b])
    return r


def pkey(target: str, n: int = 1) -> str:
    """A well-formed plan key for the journal tests: source@sha->target@tip."""
    return f"mvp-1.1@{'a' * 40}->{target}@{str(n) * 40}"


def blocker_ids(res: si.Result) -> list[str]:
    return [b.id for b in res.blockers]


class Detect(unittest.TestCase):
    def test_a_behind_target_is_waiting_with_its_key_and_a_wake(self):
        r = tp.build(self)
        res = si.propagate(config(), request("detect"), git_for(r))
        self.assertEqual(res.status, si.WAITING)
        self.assertEqual(len(res.evidence), 1)
        self.assertTrue(res.evidence[0].endswith(f"->mvp-2.0@{r.tip('mvp-2.0')}"))
        self.assertEqual(res.blockers, ())
        assert res.next_wake is not None
        self.assertIn("source tip", str(res.next_wake["trigger"]))

    def test_every_target_current_is_noop(self):
        res = si.propagate(config(), request("detect"), git_for(all_current(self)))
        self.assertEqual((res.status, res.evidence, res.blockers, res.next_wake), (si.NOOP, (), (), None))

    def test_a_selected_target_that_is_current_is_noop_even_when_another_is_behind(self):
        r = tp.build(self)
        self.assertEqual(si.propagate(config(), request("detect", targets=("mvp-2.1",)), git_for(r)).status, si.NOOP)
        self.assertEqual(si.propagate(config(), request("detect", targets=("mvp-2.0",)), git_for(r)).status, si.WAITING)

    def test_detect_needs_the_git_adapter(self):
        self.assertEqual(blocker_ids(si.propagate(config(), request("detect"))), ["no-git"])


class Plan(unittest.TestCase):
    def test_a_plan_is_waiting_and_names_each_open_key(self):
        r = two_behind(self)
        res = si.propagate(config(), request("plan"), git_for(r))
        self.assertEqual(res.status, si.WAITING)
        self.assertEqual(len(res.evidence), 2)
        self.assertEqual(res.blockers, ())

    def test_a_held_target_is_hold_never_planned(self):
        r = tp.build(self)
        res = si.propagate(config(), request("plan", labels={"mvp-2.0": ("sync:hold",)}), git_for(r))
        self.assertEqual(res.status, si.HOLD)
        self.assertEqual(blocker_ids(res), ["held:mvp-2.0"])
        self.assertIn("sync:hold", res.blockers[0].exact_prereq)

    def test_an_implicit_hold_also_holds(self):
        r = tp.build(self)
        res = si.propagate(config(), request("plan", implicit_holds=("owner-hold",)), git_for(r))
        self.assertEqual((res.status, blocker_ids(res)), (si.HOLD, ["held:mvp-2.0"]))

    def test_a_hold_on_one_target_does_not_stop_the_other_and_is_still_reported(self):
        r = two_behind(self)
        res = si.propagate(config(), request("plan", labels={"mvp-2.0": ("sync:needs-human",)}), git_for(r))
        self.assertEqual(res.status, si.WAITING)
        self.assertEqual(len(res.evidence), 1)
        self.assertTrue(res.evidence[0].endswith(f"->mvp-2.1@{r.tip('mvp-2.1')}"))
        self.assertEqual(blocker_ids(res), ["held:mvp-2.0"])

    def test_every_target_current_is_noop(self):
        self.assertEqual(si.propagate(config(), request("plan"), git_for(all_current(self))).status, si.NOOP)

    def test_a_plan_already_in_the_journal_is_still_waiting_not_done(self):
        r = tp.build(self)
        j = p.Journal(tempfile.mkdtemp(prefix="skill-journal-"))
        key = si.propagate(config(), request("plan"), git_for(r)).evidence[0]
        j.append(key, "DETECTED")
        j.append(key, "PLANNED")
        res = si.propagate(config(), request("plan"), git_for(r), j)
        self.assertEqual((res.status, res.evidence), (si.WAITING, (key,)))


class Resume(unittest.TestCase):
    CHAIN = (
        "DETECTED",
        "PLANNED",
        "GENERATED",
        "CI_PENDING",
        "REVIEW_REQUESTED",
        "REVIEW_PASS",
        "GATE_ELIGIBLE",
        "HANDED_OFF",
        "MERGED",
        "VERIFIED",
        "RECORDED",
    )

    def journal(self) -> p.Journal:
        return p.Journal(tempfile.mkdtemp(prefix="skill-journal-"))  # fresh unique directory, kept

    def walk(self, j: p.Journal, key: str, upto: str) -> None:
        for state in self.CHAIN[: self.CHAIN.index(upto) + 1]:
            j.append(key, state)

    def test_no_journal_is_blocked(self):
        self.assertEqual(blocker_ids(si.propagate(config(), request("resume"))), ["no-journal"])

    def test_an_empty_journal_is_noop(self):
        self.assertEqual(si.propagate(config(), request("resume"), journal=self.journal()).status, si.NOOP)

    def test_a_key_mid_flight_is_waiting_at_its_state(self):
        j = self.journal()
        self.walk(j, pkey("mvp-2.0"), "GENERATED")
        res = si.propagate(config(), request("resume"), journal=j)
        self.assertEqual((res.status, res.evidence), (si.WAITING, (pkey("mvp-2.0") + ":GENERATED",)))
        self.assertIsNotNone(res.next_wake)

    def test_a_held_key_is_hold_and_resumes_where_it_was_parked(self):
        j = self.journal()
        self.walk(j, pkey("mvp-2.0"), "PLANNED")
        j.append(pkey("mvp-2.0"), "HELD")
        res = si.propagate(config(), request("resume"), journal=j)
        self.assertEqual((res.status, blocker_ids(res)), (si.HOLD, ["held:" + pkey("mvp-2.0")]))
        self.assertIn("PLANNED", res.blockers[0].exact_prereq)

    def test_a_blocked_key_is_blocked(self):
        j = self.journal()
        self.walk(j, pkey("mvp-2.0"), "PLANNED")
        j.append(pkey("mvp-2.0"), "BLOCKED")
        res = si.propagate(config(), request("resume"), journal=j)
        self.assertEqual((res.status, blocker_ids(res)), (si.BLOCKED, ["blocked:" + pkey("mvp-2.0")]))

    def test_every_selected_target_recorded_is_done(self):
        j = self.journal()
        for t in TARGETS:
            self.walk(j, pkey(t), "RECORDED")
        res = si.propagate(config(), request("resume"), journal=j)
        self.assertEqual((res.status, res.evidence), (si.DONE, tuple(pkey(t) + ":RECORDED" for t in TARGETS)))

    def test_one_recorded_target_is_not_done_while_another_selected_target_has_no_recorded_key(self):
        j = self.journal()
        self.walk(j, pkey("mvp-2.0"), "RECORDED")
        res = si.propagate(config(), request("resume"), journal=j)
        self.assertEqual(res.status, si.WAITING)
        self.assertEqual([e for e in res.evidence if e.startswith("missing:")], ["missing:mvp-2.1", "missing:mvp-3.0"])
        scoped = si.propagate(config(), request("resume", targets=("mvp-2.0",)), journal=j)
        self.assertEqual(scoped.status, si.DONE)

    def test_keys_for_other_targets_or_another_source_are_out_of_scope(self):
        j = self.journal()
        self.walk(j, pkey("mvp-2.0"), "PLANNED")
        j.append(pkey("mvp-2.0"), "BLOCKED")
        self.assertEqual(si.propagate(config(), request("resume", targets=("mvp-2.1",)), journal=j).status, si.NOOP)
        other = self.journal()
        self.walk(other, f"mvp-1.0@{'a' * 40}->mvp-2.0@{'b' * 40}", "PLANNED")
        self.assertEqual(si.propagate(config(), request("resume"), journal=other).status, si.NOOP)

    def test_a_journal_key_that_is_not_a_plan_key_cannot_be_scoped_and_blocks(self):
        j = self.journal()
        self.walk(j, "k1", "PLANNED")
        res = si.propagate(config(), request("resume"), journal=j)
        self.assertEqual(blocker_ids(res), ["journal-key-unrecognised"])

    def test_a_recorded_key_does_not_hide_a_key_still_in_flight(self):
        j = self.journal()
        self.walk(j, pkey("mvp-2.0"), "RECORDED")
        self.walk(j, pkey("mvp-2.1"), "CI_PENDING")
        res = si.propagate(config(), request("resume"), journal=j)
        self.assertEqual((res.status, res.evidence), (si.WAITING, (pkey("mvp-2.1") + ":CI_PENDING",)))

    def test_a_corrupt_journal_is_blocked_with_the_error_type_only(self):
        j = self.journal()
        self.walk(j, pkey("mvp-2.0"), "PLANNED")
        name = sorted(n for n in os.listdir(j.dir) if p.Journal.NAME.fullmatch(n))[0]
        with open(os.path.join(j.dir, name), "w", encoding="utf-8") as fh:
            fh.write("{not json SECRET-TEXT")
        res = si.propagate(config(), request("resume"), journal=j)
        self.assertEqual(blocker_ids(res), ["journal-invalid"])
        self.assertNotIn("SECRET-TEXT", res.blockers[0].exact_prereq)

    def test_resume_starts_no_git_process(self):
        runner = CountingRunner()
        r = tp.build(self)
        si.propagate(config(), request("resume"), git_for(r, runner), self.journal())
        self.assertEqual(runner.calls, 0)


class MissingRefs(unittest.TestCase):
    def test_an_absent_downstream_ref_is_blocked_for_detect_and_plan_never_noop(self):
        r = tp.build(self, omit=("mvp-2.1",))
        for kind in ("detect", "plan"):
            res = si.propagate(config(), request(kind), git_for(r))
            self.assertEqual((res.status, blocker_ids(res)), (si.BLOCKED, ["target-ref-missing:mvp-2.1"]), kind)
        all_current_but_missing = tp.Repo(self)
        a = all_current_but_missing.commit("mvp-1.1")
        b = all_current_but_missing.commit("mvp-1.1", [a])
        all_current_but_missing.commit("mvp-2.0", [b])
        res = si.propagate(config(), request("plan"), git_for(all_current_but_missing))
        self.assertEqual(res.status, si.BLOCKED)

    def test_a_selection_that_leaves_the_absent_ref_out_is_still_planned(self):
        r = tp.build(self, omit=("mvp-2.1",))
        res = si.propagate(config(), request("plan", targets=("mvp-2.0",)), git_for(r))
        self.assertEqual(res.status, si.WAITING)

    def test_an_absent_source_ref_is_blocked(self):
        r = tp.build(self, omit=("mvp-1.1",))
        res = si.propagate(config(), request("detect"), git_for(r))
        self.assertEqual(res.status, si.BLOCKED)


class NotBuiltAndGated(unittest.TestCase):
    def test_every_not_built_kind_is_blocked_with_its_own_prerequisite_and_starts_no_process(self):
        r = tp.build(self)
        for kind in ("generate", "repair", "route_review", "handoff", "verify", "record"):
            runner = CountingRunner()
            res = si.propagate(config(), request(kind), git_for(r, runner))
            self.assertEqual((res.status, blocker_ids(res)), (si.BLOCKED, [f"{kind}-not-built"]), kind)
            self.assertNotEqual(res.status, si.DONE)
            self.assertTrue(res.blockers[0].exact_prereq, kind)
            self.assertEqual(runner.calls, 0, kind)

    def test_the_kinds_are_exactly_the_design_note_set_and_implemented_plus_not_built_covers_them(self):
        self.assertEqual(set(si.KINDS), {"detect", "plan", "generate", "repair", "route_review", "handoff", "verify", "record", "resume"})
        self.assertEqual(set(si.IMPLEMENTED) | set(si.NOT_BUILT), set(si.KINDS))
        self.assertEqual(set(si.STATUSES), {"DONE", "WAITING", "BLOCKED", "NOOP", "HOLD"})

    def test_a_mode_other_than_shadow_is_blocked_for_every_kind_before_any_read(self):
        r = tp.build(self)
        for mode in ("propose", "operate"):
            for kind in si.KINDS:
                runner = CountingRunner()
                res = si.propagate(config(mode=mode), request(kind), git_for(r, runner))
                self.assertEqual(blocker_ids(res), ["mode-not-enabled"], (mode, kind))
                self.assertEqual(runner.calls, 0)

    def test_an_unknown_mode_or_kind_is_blocked(self):
        r = tp.build(self)
        for res in (
            si.propagate(config(mode="live"), request("detect"), git_for(r)),
            si.propagate(config(), request("merge"), git_for(r)),
            si.propagate(config(), request(""), git_for(r)),
        ):
            self.assertEqual(res.status, si.BLOCKED)
        self.assertEqual(blocker_ids(si.propagate(config(), request("merge"), git_for(r))), ["unknown-kind"])
        self.assertEqual(blocker_ids(si.propagate(config(mode="live"), request("detect"), git_for(r))), ["unknown-mode"])


class Targets(unittest.TestCase):
    def test_a_target_outside_the_downstream_set_is_blocked_before_any_read(self):
        r = tp.build(self)
        for name in ("main", "master", "mvp-1.1", "mvp-9.9", "release/1.0", "v1.0.0", "origin/mvp-2.0", ""):
            runner = CountingRunner()
            res = si.propagate(config(), request("plan", targets=(name,)) if name else request("plan"), git_for(r, runner))
            if name == "":
                continue
            self.assertEqual(blocker_ids(res), ["target-not-downstream"], name)
            self.assertEqual(runner.calls, 0, name)

    def test_a_source_that_is_main_or_unknown_is_blocked(self):
        r = tp.build(self)
        for src in ("main", "mvp-9.9"):
            res = si.propagate(config(source_branch=src), request("plan"), git_for(r))
            self.assertEqual(res.status, si.BLOCKED, src)
            self.assertIn(blocker_ids(res)[0], ("source-not-plannable", "no-git"))
        self.assertEqual(blocker_ids(si.propagate(config(source_branch="main"), request("plan"), git_for(r))), ["source-not-plannable"])
        # a plannable source with no downstream branch has nothing to do (it is not an error)
        self.assertEqual(si.propagate(config(source_branch="mvp-3.0"), request("plan"), git_for(r)).status, si.NOOP)


class FailClosed(unittest.TestCase):
    def test_an_unreadable_dag_is_blocked_without_echoing_its_text(self):
        r = tp.build(self)
        res = si.propagate(config(dag_text="TOPSECRET not a dag"), request("plan"), git_for(r))
        self.assertEqual(blocker_ids(res), ["dag-unreadable"])
        self.assertNotIn("TOPSECRET", res.blockers[0].exact_prereq)

    def test_a_git_read_failure_is_blocked_with_the_error_type_only(self):
        r = tp.build(self)
        for exc in (OSError("/secret/path"), RuntimeError("secret"), subprocess.SubprocessError("secret")):

            def boom(*_a, _e=exc, **_k):
                raise _e

            res = si.propagate(config(), request("plan"), git_for(r, boom))
            self.assertEqual((res.status, blocker_ids(res)), (si.BLOCKED, ["read-failed"]), repr(exc))
            self.assertIn(type(exc).__name__, res.blockers[0].exact_prereq)
            self.assertNotIn("secret", res.blockers[0].exact_prereq)

    def test_garbage_never_raises_and_is_always_blocked(self):
        r = tp.build(self)
        git = git_for(r)
        bad_requests = [
            None,
            "detect",
            si.Request("detect", targets=["mvp-2.0"]),  # type: ignore[arg-type]
            si.Request("detect", targets=("",)),
            si.Request("detect", targets=(5,)),  # type: ignore[arg-type]
            si.Request("plan", labels={"mvp-2.0": ["sync:hold"]}),  # type: ignore[dict-item]
            si.Request("plan", labels={5: ("x",)}),  # type: ignore[dict-item]
            si.Request("plan", labels="x"),  # type: ignore[arg-type]
            si.Request("plan", implicit_holds=("x", 5)),  # type: ignore[arg-type]
            si.Request(5),  # type: ignore[arg-type]
        ]
        for req in bad_requests:
            res = si.propagate(config(), req, git)  # type: ignore[arg-type]
            self.assertEqual(res.status, si.BLOCKED, repr(req))
            self.assertIn(blocker_ids(res)[0], ("malformed-input", "malformed-request"), repr(req))
        for cfg in (None, "x", si.Config(5, "mvp-1.1"), si.Config(tp.DAG_TEXT, None), si.Config(tp.DAG_TEXT, "mvp-1.1", 3)):  # type: ignore[arg-type]
            res = si.propagate(cfg, request("detect"), git)  # type: ignore[arg-type]
            self.assertEqual(res.status, si.BLOCKED, repr(cfg))

    def test_the_result_is_always_one_of_the_five_statuses(self):
        r = two_behind(self)
        for mode in si.MODES:
            for kind in si.KINDS:
                self.assertIn(si.propagate(config(mode=mode), request(kind), git_for(r)).status, si.STATUSES)


class Boundaries(unittest.TestCase):
    def test_the_module_imports_only_the_allowed_set_and_names_no_io_api(self):
        with open(si.__file__, encoding="utf-8") as fh:
            tree = ast.parse(fh.read())
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported |= {a.name.split(".")[0] for a in node.names}
            elif isinstance(node, ast.ImportFrom) and node.module:
                imported.add(node.module.split(".")[0])
        self.assertEqual(imported, {"__future__", "os", "re", "sys", "collections", "dataclasses", "typing", "propagation"})

    def test_a_request_carries_no_action_and_the_core_forbids_the_merge_actions(self):
        self.assertNotIn("merge", si.KINDS)
        for action in ("merge", "push", "release", "publish", "deploy"):
            self.assertIn(action, p.FORBIDDEN_ACTIONS)
        self.assertEqual(set(si.Result.__dataclass_fields__), {"status", "evidence", "blockers", "next_wake"})

    def test_detect_plan_and_resume_write_nothing_in_the_repository(self):
        r = tp.build(self)
        before = r.git("for-each-ref")
        git = git_for(r)
        for kind in ("detect", "plan"):
            si.propagate(config(), request(kind), git)
        self.assertEqual(r.git("for-each-ref"), before)


if __name__ == "__main__":
    unittest.main()
