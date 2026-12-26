"""Tests of the owner-session gate of the campaign Stop hook (CIB-55, CIB-57): only the enrolled campaign owner, working inside the campaign
directory, is ever refused or counted. Injected `gh`, process table, admission checker and clock; a tmp campaign and a tmp lane home.
Nothing reaches the network, starts a process or touches ~/.cache, ~/.claude or ~/lightning-dust-mite."""

import argparse
import contextlib
import io
import json
import os
import sys
from pathlib import Path
from typing import Any
from unittest import mock

import stop_gate
from test_dispatch import NOW
from test_stop_gate import EMPTY, StopBase
from test_tick import GREEN, pr

OWNER = "owner-session-0001"
CLOUD = "cloud-session-0002"


class OwnerBase(StopBase):
    def setUp(self) -> None:
        super().setUp()
        self.paths(EMPTY)
        self.queue({"id": "T1", "status": "EXECUTABLE_NOW", "weight": "light"})
        self.n = 0
        self.ts = self.root / "transcript.jsonl"
        self.ts.write_text("one\n")
        self.gh_calls = 0

    def gh(self) -> list[dict[str, Any]]:
        self.gh_calls += 1
        return self.prs

    def payload(self, session: str, cwd: Path | str | None = None, *, active: bool = False, raw: str | None = None) -> str:
        self.n += 1
        path = self.root / f"hook-{self.n}.json"
        body = raw if raw is not None else json.dumps(
            {"session_id": session, "cwd": str(cwd or self.camp), "transcript_path": str(self.ts), "stop_hook_active": active}
        )  # fmt: skip
        path.write_text(body, encoding="utf-8")
        return str(path)

    def hook(self, session: str, cwd: Path | str | None = None, *, now: float = NOW, raw: str | None = None, active: bool = False,
             extra: tuple[str, ...] = ()) -> tuple[int, str, str]:  # fmt: skip
        parser = argparse.ArgumentParser()
        stop_gate.add_arguments(parser)
        args = parser.parse_args(
            [
                "--campaign",
                str(self.camp),
                "--registry",
                str(self.root / "reg.json"),
                "--lane-home",
                str(self.lane_home),
                "--hook-input",
                self.payload(session, cwd, raw=raw, active=active),
                *extra,
            ]  # fmt: skip
        )
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = stop_gate.run(args, env=self.env, now=now, gh=self.gh, identity=self.identity, admission=self.admission)
        return code, out.getvalue(), err.getvalue()

    def enroll(self, session: str = OWNER, hours: float = 24, replace: bool = False, now: float = NOW) -> tuple[int, str]:
        return stop_gate.enroll(self.camp, session, now, hours, replace)

    def claude(self) -> Path:
        return self.camp / ".claude"

    def files(self, prefix: str) -> list[str]:
        return sorted(p.name for p in self.claude().iterdir() if p.name.startswith(prefix)) if self.claude().exists() else []

    def counter(self, session: str) -> dict[str, Any]:
        return json.loads((self.claude() / f"stop-check-counter-{stop_gate.session_tag(session)}.json").read_text())


class OwnerIsRefusedAndCounted(OwnerBase):
    def test_the_enrolled_owner_in_the_campaign_directory_is_refused_and_only_its_own_counter_moves(self) -> None:
        self.assertEqual(self.enroll()[0], 0)
        code, out, err = self.hook(OWNER)
        self.assertEqual(code, 2)
        self.assertIn('"kind": "eligible"', out)
        self.assertIn("Campaign stop refused (eligible)", err)
        self.assertEqual(self.counter(OWNER)["daily"], 1)
        self.assertEqual(self.files("stop-check-counter"), [f"stop-check-counter-{stop_gate.session_tag(OWNER)}.json"])

    def test_a_subdirectory_of_the_campaign_counts_as_inside(self) -> None:
        self.enroll()
        sub = self.camp / "deeper" / "dir"
        sub.mkdir(parents=True)
        self.assertEqual(self.hook(OWNER, sub)[0], 2)

    def test_a_manual_stop_file_still_ends_it_for_the_owner(self) -> None:
        self.enroll()
        (self.camp / "STOP").write_text("")
        code, out, _ = self.hook(OWNER)
        self.assertEqual(code, 0)
        self.assertIn("stop_file", out)
        self.assertEqual(self.files("stop-check-counter"), [])


class OtherSessionsAreSilent(OwnerBase):
    def assert_silent(self, result: tuple[int, str, str]) -> None:
        self.assertEqual(result, (0, "", ""))

    def test_a_cloud_session_in_the_same_directory_is_allowed_in_silence_and_spends_nothing(self) -> None:
        self.enroll()
        self.assertEqual(self.hook(OWNER)[0], 2)
        before = self.counter(OWNER)
        self.gh_calls = 0
        for _ in range(12):  # far more stops than any budget
            self.assert_silent(self.hook(CLOUD))
        self.assertEqual(self.gh_calls, 0, "a foreign session never causes a facts check")
        self.assertEqual(self.counter(OWNER), before)
        self.assertEqual(self.files("stop-check-counter"), [f"stop-check-counter-{stop_gate.session_tag(OWNER)}.json"])
        self.assertEqual(self.files("stop-check-event"), [f"stop-check-event-{stop_gate.session_tag(OWNER)}.json"])

    def test_the_owner_session_id_in_another_repository_is_allowed_in_silence(self) -> None:
        self.enroll()
        elsewhere = self.root / "other-repo"
        elsewhere.mkdir()
        self.assert_silent(self.hook(OWNER, elsewhere))
        self.assert_silent(self.hook(OWNER, self.root))  # the parent of the campaign is not inside it
        sibling = self.root / (self.camp.name + "-cloud")
        sibling.mkdir()
        self.assert_silent(self.hook(OWNER, sibling))  # a name that merely starts like the campaign directory
        self.assertEqual(self.files("stop-check-counter"), [])

    def test_a_link_cannot_move_a_foreign_directory_inside(self) -> None:
        self.enroll()
        elsewhere = self.root / "other-repo"
        elsewhere.mkdir()
        (self.camp / "link").symlink_to(elsewhere)
        self.assert_silent(self.hook(OWNER, self.camp / "link"))
        self.assert_silent(self.hook(OWNER, self.camp / ".." / "other-repo"))

    def test_a_missing_enrollment_allows_in_silence(self) -> None:
        self.assert_silent(self.hook(OWNER))
        self.assertEqual(self.gh_calls, 0)

    def test_an_untrusted_or_malformed_enrollment_allows_in_silence(self) -> None:
        self.enroll()
        path = self.claude() / stop_gate.OWNER_FILE
        good = path.read_text()
        path.chmod(0o666)  # another user could have written it
        self.assert_silent(self.hook(OWNER))
        path.chmod(0o600)
        self.assertEqual(self.hook(OWNER)[0], 2, "the same file is trusted again with its private mode")
        for body in ("not json", "[]", "{}",
                     json.dumps({**json.loads(good), "version": 2}), json.dumps({**json.loads(good), "session_id": ""}),
                     json.dumps({**json.loads(good), "campaign": "/elsewhere"}), json.dumps({**json.loads(good), "expires_at": True}),
                     json.dumps({**json.loads(good), "expires_at": json.loads(good)["enrolled_at"] + 30 * 86400}),
                     json.dumps({**json.loads(good), "enrolled_at": NOW + 10_000, "expires_at": NOW + 20_000})):  # fmt: skip
            path.write_text(body)
            path.chmod(0o600)
            self.assert_silent(self.hook(OWNER))
        path.unlink()
        path.symlink_to(self.root / "real-owner.json")
        (self.root / "real-owner.json").write_text(good)
        (self.root / "real-owner.json").chmod(0o600)  # the target alone is a valid private file: only the link itself is refused
        self.assert_silent(self.hook(OWNER))

    def test_an_expired_enrollment_allows_in_silence_and_the_last_second_before_it_still_refuses(self) -> None:
        self.enroll(hours=1)
        expires = NOW + 3600
        self.assertEqual(self.hook(OWNER, now=expires - 1)[0], 2)
        self.assert_silent(self.hook(OWNER, now=expires))
        self.assert_silent(self.hook(OWNER, now=expires + 86400))

    def test_an_enrollment_with_an_enormous_number_allows_in_silence_without_a_traceback(self) -> None:
        self.enroll()
        path = self.claude() / stop_gate.OWNER_FILE
        raw = json.loads(path.read_text())
        path.write_text(json.dumps({**raw, "expires_at": 10**400}).replace("1" + "0" * 399, "1" + "0" * 399))
        path.chmod(0o600)
        self.assert_silent(self.hook(OWNER))

    def test_a_deeply_nested_payload_or_enrollment_or_event_file_is_unusable_not_a_traceback(self) -> None:
        self.enroll()
        deep = "[" * 200_000
        self.assert_silent(self.hook(OWNER, raw=deep))
        self.assert_silent(self.hook(CLOUD, raw=deep))
        path = self.claude() / stop_gate.OWNER_FILE
        good = path.read_text()
        path.write_text(deep)
        path.chmod(0o600)
        self.assert_silent(self.hook(OWNER))
        path.write_text(good)
        path.chmod(0o600)
        self.assertEqual(self.hook(OWNER)[0], 2)
        event = self.claude() / f"stop-check-event-{stop_gate.session_tag(OWNER)}.json"
        stored = json.loads(event.read_text())
        event.write_text(json.dumps({**stored, "at": 10**400}))
        self.assertEqual(self.hook(OWNER)[0], 2, "an unusable stored event is re-evaluated, not trusted and not a crash")

    def test_a_flood_of_distinct_foreign_sessions_logs_a_bounded_number_of_lines(self) -> None:
        self.enroll()
        for i in range(stop_gate.MAX_SILENT_KEYS + 100):
            self.assert_silent(self.hook(f"foreign-{i}"))
        lines = [ln for ln in (self.claude() / "stop-check.log").read_text().splitlines() if "silent" in ln]
        self.assertEqual(len(lines), stop_gate.MAX_SILENT_KEYS)

    def test_a_bad_or_incomplete_payload_allows_in_silence(self) -> None:
        self.enroll()
        for raw in ("", "{", "[]", "null", json.dumps({"cwd": str(self.camp)}), json.dumps({"session_id": OWNER}),
                    json.dumps({"session_id": OWNER, "cwd": "relative/path"}), json.dumps({"session_id": 7, "cwd": str(self.camp)}),
                    json.dumps({"session_id": "x" * 500, "cwd": str(self.camp)}),
                    json.dumps({"session_id": "a\nb", "cwd": str(self.camp)})):  # fmt: skip
            self.assert_silent(self.hook(OWNER, raw=raw))
        self.assertEqual(self.gh_calls, 0)

    def test_a_missing_payload_file_allows_in_silence(self) -> None:
        self.enroll()
        parser = argparse.ArgumentParser()
        stop_gate.add_arguments(parser)
        args = parser.parse_args(
            ["--campaign", str(self.camp), "--registry", str(self.root / "reg.json"), "--hook-input", str(self.root / "gone")]
        )
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            self.assertEqual(stop_gate.run(args, env=self.env, now=NOW, gh=self.gh), 0)
        self.assertEqual((out.getvalue(), err.getvalue()), ("", ""))

    def test_stdin_is_read_when_the_input_is_a_dash(self) -> None:
        self.enroll()
        parser = argparse.ArgumentParser()
        stop_gate.add_arguments(parser)
        args = parser.parse_args(
            [
                "--campaign",
                str(self.camp),
                "--registry",
                str(self.root / "reg.json"),
                "--lane-home",
                str(self.lane_home),
                "--hook-input",
                "-",
            ]
        )
        body = json.dumps({"session_id": OWNER, "cwd": str(self.camp)})
        with (
            mock.patch.object(sys, "stdin", io.StringIO(body)),
            contextlib.redirect_stdout(io.StringIO()),
            contextlib.redirect_stderr(io.StringIO()),
        ):
            self.assertEqual(stop_gate.run(args, env=self.env, now=NOW, gh=self.gh, identity=self.identity, admission=self.admission), 2)

    def test_silent_allows_are_logged_once_per_reason_and_session_per_day(self) -> None:
        self.enroll()
        for _ in range(5):
            self.hook(CLOUD)
        log = (self.claude() / "stop-check.log").read_text()
        self.assertEqual(log.count("ALLOW silent foreign_session"), 1)
        self.assertNotIn(CLOUD, log, "the log names a hashed tag, never the raw session id")


class DuplicateEventsAndProgress(OwnerBase):
    def test_an_identical_event_gets_the_same_answer_and_is_counted_once(self) -> None:
        self.enroll()
        first = self.hook(OWNER)
        again = self.hook(OWNER)
        self.assertEqual(first[0], 2)
        self.assertEqual(again[:2], first[:2])
        self.assertEqual(self.counter(OWNER)["daily"], 1)
        self.assertEqual(self.counter(OWNER)["consecutive"], 1)
        self.assertEqual(self.gh_calls, 1, "the repeat did not run the facts check again")

    def test_a_new_transcript_state_is_a_new_event_and_is_counted(self) -> None:
        self.enroll()
        self.hook(OWNER)
        self.ts.write_text("one\ntwo\n")
        self.hook(OWNER)
        self.assertEqual(self.counter(OWNER)["daily"], 2)
        self.hook(OWNER, active=True)  # the same transcript but the hook-active flag differs: a different event
        self.assertEqual(self.counter(OWNER)["daily"], 3)

    def test_unchanged_facts_still_stall_the_owner_after_the_limit_and_genuine_progress_resets_it(self) -> None:
        self.enroll()
        codes = []
        for i in range(stop_gate.MAX_STALL + 2):
            self.ts.write_text("x" * (i + 1))
            codes.append(self.hook(OWNER)[0])
        self.assertEqual(codes, [2] * stop_gate.MAX_STALL + [0, 0])
        self.prs = [pr(1, "mvp1.1/CIB-1/feat/a", GREEN)]  # a real change of facts
        self.ts.write_text("progress")
        code, out, _ = self.hook(OWNER)
        self.assertEqual(code, 2)
        self.assertIn("review_and_merge #1", out)
        self.assertEqual(self.counter(OWNER)["consecutive"], 1)

    def test_a_remembered_block_is_not_replayed_past_the_window_and_unchanged_facts_still_stall(self) -> None:
        self.enroll(hours=48)
        gone = self.root / "no-such-transcript"  # the transcript state never changes, the case that used to repeat forever
        raw = json.dumps({"session_id": OWNER, "cwd": str(self.camp), "transcript_path": str(gone), "stop_hook_active": True})
        self.assertEqual(self.hook(OWNER, raw=raw)[0], 2)
        self.queue()  # the work is gone: a fresh check would allow
        self.assertEqual(
            self.hook(OWNER, raw=raw, now=NOW + stop_gate.REPLAY_WINDOW_S)[0], 2, "inside the window the answer is still replayed"
        )
        self.assertEqual(self.gh_calls, 1)
        code, out, _ = self.hook(OWNER, raw=raw, now=NOW + stop_gate.REPLAY_WINDOW_S + 1)
        self.assertEqual(code, 0, "past the window the facts are read again")
        self.assertIn("nothing_eligible", out)
        self.assertEqual(self.gh_calls, 2)

    def test_repeated_identical_events_beyond_the_window_spend_the_budget_and_end_in_a_stall_allow(self) -> None:
        self.enroll(hours=48)
        raw = json.dumps({"session_id": OWNER, "cwd": str(self.camp), "transcript_path": str(self.root / "nope")})
        step = stop_gate.REPLAY_WINDOW_S + 1
        codes = [self.hook(OWNER, raw=raw, now=NOW + step * i)[0] for i in range(stop_gate.MAX_STALL + 2)]
        self.assertEqual(codes, [2] * stop_gate.MAX_STALL + [0, 0])
        self.assertEqual(self.counter(OWNER)["daily"], stop_gate.MAX_STALL)

    def test_unusual_owner_payloads_never_raise(self) -> None:
        self.enroll()
        nul = json.dumps({"session_id": OWNER, "cwd": str(self.camp), "transcript_path": "a\u0000b"})
        self.assertEqual(self.hook(OWNER, raw=nul)[0], 2)
        for tp in (7, None, ["x"], "", "x" * 5000):
            body = json.dumps({"session_id": OWNER, "cwd": str(self.camp), "transcript_path": tp})
            self.assertIn(self.hook(OWNER, raw=body)[0], (0, 2), repr(tp))

    def test_a_failed_check_is_not_remembered_as_an_answer(self) -> None:
        self.enroll()
        calls: list[int] = []

        def flaky() -> list[dict[str, Any]]:
            calls.append(1)
            if len(calls) == 1:
                raise OSError("no network")
            return self.prs

        self.gh = flaky  # type: ignore[method-assign]
        self.assertEqual(self.hook(OWNER)[0], 0, "the first, failed check allows (fail open)")
        self.assertEqual(self.hook(OWNER)[0], 2, "the identical event is checked again and now refuses")
        self.assertEqual(len(calls), 2)


class AccountingPerSession(OwnerBase):
    def test_a_replaced_owner_has_its_own_counter_and_the_old_session_goes_silent(self) -> None:
        self.enroll(OWNER)
        self.hook(OWNER)
        self.ts.write_text("later")
        self.hook(OWNER)
        self.assertEqual(self.counter(OWNER)["daily"], 2)
        code, message = self.enroll("second-owner")
        self.assertEqual(code, 1, message)
        self.assertEqual(self.enroll("second-owner", replace=True)[0], 0)
        self.assertEqual(self.hook(OWNER), (0, "", ""))
        self.assertEqual(self.hook("second-owner")[0], 2)
        self.assertEqual(self.counter("second-owner")["daily"], 1)
        self.assertEqual(self.counter(OWNER)["daily"], 2, "the former owner's counter is neither read nor changed")

    def test_the_legacy_call_without_a_payload_keeps_the_shared_counter(self) -> None:
        parser = argparse.ArgumentParser()
        stop_gate.add_arguments(parser)
        args = parser.parse_args(
            ["--campaign", str(self.camp), "--registry", str(self.root / "reg.json"), "--lane-home", str(self.lane_home)]
        )
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            code = stop_gate.run(args, env=self.env, now=NOW, gh=self.gh, identity=self.identity, admission=self.admission)
        self.assertEqual(code, 2)
        self.assertEqual(self.files("stop-check-counter"), ["stop-check-counter.json"])


class Enrollment(OwnerBase):
    def test_enrollment_is_private_bound_to_the_campaign_and_bounded(self) -> None:
        self.assertEqual(self.enroll(hours=2)[0], 0)
        path = self.claude() / stop_gate.OWNER_FILE
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        raw = json.loads(path.read_text())
        self.assertEqual(
            (raw["session_id"], raw["campaign"], raw["expires_at"] - raw["enrolled_at"]), (OWNER, os.path.realpath(self.camp), 7200)
        )
        for hours in (0, -1, 169, float("nan"), float("inf")):
            self.assertEqual(self.enroll(hours=hours, replace=True)[0], 1, hours)
        for bad in ("", "a\nb", "x" * 201):
            self.assertEqual(self.enroll(bad, replace=True)[0], 1, repr(bad))
        self.assertEqual(json.loads(path.read_text())["session_id"], OWNER, "a refused enrollment changes nothing")

    def test_an_expired_enrollment_can_be_replaced_without_the_flag_and_the_same_session_can_renew(self) -> None:
        self.enroll(hours=1)
        self.assertEqual(self.enroll("second-owner", now=NOW + 7200)[0], 0)
        self.assertEqual(self.enroll("second-owner", now=NOW + 7300)[0], 0)

    def test_enrollment_and_a_payload_cannot_be_combined(self) -> None:
        parser = argparse.ArgumentParser()
        stop_gate.add_arguments(parser)
        args = parser.parse_args(["--campaign", str(self.camp), "--enroll-session", OWNER, "--hook-input", "-"])
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(stop_gate.run(args, env=self.env, now=NOW), 1)
        self.assertFalse((self.claude() / stop_gate.OWNER_FILE).exists())
