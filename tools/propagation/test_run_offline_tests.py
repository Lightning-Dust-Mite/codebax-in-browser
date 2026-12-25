"""Tests for run_offline_tests.py: success and every fail-closed outcome, using throwaway test modules (nothing is deleted)."""

from __future__ import annotations

import contextlib
import io
import os
import socket
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import run_offline_tests as r  # noqa: E402

PASSING = "import unittest\nclass T(unittest.TestCase):\n    def test_ok(self):\n        self.assertTrue(True)\n"
FAILING = "import unittest\nclass T(unittest.TestCase):\n    def test_bad(self):\n        self.assertTrue(False)\n"
SKIPPING = "import unittest\nclass T(unittest.TestCase):\n    @unittest.skip('why')\n    def test_s(self):\n        pass\n"
BROKEN = "import module_that_does_not_exist_anywhere\n"
NETWORK = (
    "import socket, unittest\nclass T(unittest.TestCase):\n    def test_net(self):\n        socket.create_connection(('127.0.0.1', 9))\n"
)

_counter = 0


def fixture(**modules: str) -> str:
    """A fresh directory holding the given modules; names are made unique so sys.modules never replays an earlier body."""
    global _counter
    _counter += 1
    d = tempfile.mkdtemp(prefix="run-offline-test-")  # kept (no cleanup by design)
    for name, body in modules.items():
        with open(os.path.join(d, f"{name}_{_counter}.py"), "w", encoding="utf-8") as fh:
            fh.write(body)
    return d


def names(*stems: str) -> tuple[str, ...]:
    return tuple(f"{s}_{_counter}" for s in stems)


def go(d: str, required: tuple[str, ...], optional: tuple[str, ...] = (), **kw: bool) -> tuple[int, str]:
    buf = io.StringIO()
    return r.run(d, required, optional, out=buf, **kw), buf.getvalue()


class Runner(unittest.TestCase):
    def test_passing_modules_exit_zero_and_are_counted(self):
        d = fixture(a=PASSING, b=PASSING)
        status, text = go(d, names("a", "b"))
        self.assertEqual(status, r.OK)
        self.assertIn("RESULT PASS exit=0 modules_run=2 tests=2 failed=0 skipped=0 not_run=0 missing_required=0", text)

    def test_a_failing_test_exits_one(self):
        d = fixture(a=PASSING, b=FAILING)
        status, text = go(d, names("a", "b"))
        self.assertEqual(status, r.FAILED)
        self.assertIn("RESULT FAIL exit=1", text)
        self.assertIn("failed=1", text)

    def test_an_import_error_is_a_failure_not_a_pass(self):
        d = fixture(a=BROKEN)
        status, text = go(d, names("a"))
        self.assertEqual(status, r.FAILED)
        self.assertIn("failed=1", text)

    def test_a_missing_required_module_is_an_error_and_named(self):
        d = fixture(a=PASSING)
        status, text = go(d, names("a") + ("test_never_written_zzz",))
        self.assertEqual(status, r.USAGE)
        self.assertIn("MISSING required module test_never_written_zzz", text)
        self.assertIn("missing_required=1", text)
        self.assertNotIn("RESULT PASS", text)

    def test_an_absent_optional_module_is_reported_not_run_and_not_counted(self):
        d = fixture(a=PASSING)
        status, text = go(d, names("a"), ("test_absent_optional_zzz",))
        self.assertEqual(status, r.OK)
        self.assertIn("NOT_RUN test_absent_optional_zzz", text)
        self.assertIn("modules_run=1 tests=1", text)
        self.assertIn("not_run=1", text)

    def test_require_all_fails_when_an_optional_module_is_absent(self):
        d = fixture(a=PASSING)
        status, text = go(d, names("a"), ("test_absent_optional_zzz",), require_all=True)
        self.assertEqual(status, r.ABSENT)
        self.assertIn("RESULT FAIL exit=4", text)

    def test_skips_are_reported_and_fail_unless_allowed(self):
        d = fixture(a=SKIPPING)
        status, text = go(d, names("a"))
        self.assertEqual(status, r.SKIPPED)
        self.assertIn("SKIPPED ", text)
        self.assertIn("RESULT SKIPPED exit=3", text)
        status, text = go(d, names("a"), allow_skips=True)
        self.assertEqual(status, r.OK)
        self.assertIn("skipped=1", text)

    def test_a_failure_outranks_a_missing_module_and_skips(self):
        d = fixture(a=FAILING, b=SKIPPING)
        status, _ = go(d, names("a", "b") + ("test_never_written_zzz",))
        self.assertEqual(status, r.FAILED)

    def test_network_use_inside_a_test_fails_and_the_guard_is_lifted_afterwards(self):
        d = fixture(a=NETWORK)
        real_connect = socket.create_connection
        status, text = go(d, names("a"))
        self.assertEqual(status, r.FAILED)
        self.assertIn("network access is blocked", text)
        self.assertIs(socket.create_connection, real_connect)

    def test_the_guard_blocks_name_lookup_and_connect(self):
        with r.no_network():
            with self.assertRaises(r.NetworkBlocked):
                socket.getaddrinfo("example.invalid", 80)
            with socket.socket() as sock, self.assertRaises(r.NetworkBlocked):
                sock.connect(("127.0.0.1", 9))
        self.assertNotEqual(socket.getaddrinfo, r._blocked)

    def test_the_default_plan_names_the_requested_coverage(self):
        self.assertEqual(set(r.REQUIRED), {"test_release_stage", "test_exact_head_gate", "test_claude_adapter"})
        self.assertTrue({"test_orchestrate", "test_orchestrate_drift"} <= set(r.WHEN_PRESENT))
        here = os.path.dirname(os.path.abspath(__file__))
        for name in r.REQUIRED:
            self.assertTrue(os.path.isfile(os.path.join(here, name + ".py")), name)

    def test_main_rejects_an_unknown_option_with_the_usage_status(self):
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(r.main(["--no-such-option"]), r.USAGE)

    def test_main_list_runs_nothing_and_exits_zero(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.assertEqual(r.main(["--list"]), r.OK)
        self.assertIn("required     test_release_stage present", buf.getvalue())


if __name__ == "__main__":
    unittest.main()
