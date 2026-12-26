"""Run the offline propagation unit tests and say plainly what ran, what did not, and what was skipped.

    python3 -B tools/propagation/run_offline_tests.py < /dev/null

The subset is the fixture-safe, zero-network part of tools/propagation: the release-stage evidence checks, the exact-head label
gates, the fake-transport Claude API adapter and, when they exist in this checkout, the source-read and drift regressions.
Hosted CI (`.github/workflows/ci.yml`) does not run these tests, so this runner is the repo-local entrypoint for them.

Guarantees:
- No network, in process only: while the tests run, Python-level socket connects and name lookups raise, so an audited test that
  tries to reach out fails instead of silently using the network. This is a guard on the `socket` module in this interpreter, not an
  OS sandbox: it does not restrict other I/O, and it does not cover subprocesses (the tests that run local `git` start a child
  process that is not guarded). No test in the audited suites talks to a model or a hosted service.
- No deletion: the runner removes nothing. Some tests build throwaway git repositories under the system temp directory; those are
  left in place by design, as in the test modules themselves.
- Fail-closed accounting: a required module that is missing is an error; an optional module that is absent is reported NOT_RUN and
  is never counted as passed; a skipped test is reported and fails the run unless --allow-skips is given.
- Evidence is real: a selected module that defines no tests (EMPTY) or whose tests were all skipped (ALL_SKIPPED) is never a pass,
  not even with --allow-skips; a module name already loaded from a different file than the selected one is REFUSED before any of
  its tests run, so a stale same-name module from another checkout cannot stand in for the selected file.

Exit status: 0 everything selected ran and passed (RESULT PASS with no skips; RESULT PASS_WITH_SKIPS when --allow-skips accepted some
skipped tests); 1 a test failed or errored (including an import error), a selected module is EMPTY, or a module origin is REFUSED;
2 usage error or a required module is missing; 3 tests were skipped (without --allow-skips) or a module was ALL_SKIPPED; 4 an optional
module is absent and --require-all was given. When several apply, the lowest-numbered failure kind above wins (1, then 2, then 4, then 3).

The RESULT line separates `modules_selected` (files found for this run) from `modules_run` (modules actually handed to the test runner);
a REFUSED module is selected but not run.
"""

from __future__ import annotations

import argparse
import os
import socket
import sys
import unittest
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from typing import TextIO

HERE = os.path.dirname(os.path.abspath(__file__))

# Always run: a missing file here is an error, never a pass.
REQUIRED = ("test_release_stage", "test_exact_head_gate", "test_claude_adapter")
# Run when the file exists in this checkout; an absent file is reported NOT_RUN.
WHEN_PRESENT = (
    "test_orchestrate",
    "test_snapshot",
    "test_orchestrate_drift",
    "test_sync_generate",
    "test_record_stage",
)

OK, FAILED, USAGE, SKIPPED, ABSENT = 0, 1, 2, 3, 4


class NetworkBlocked(RuntimeError):
    """Raised by the offline guard when a test tries to open a connection or resolve a name."""


def _blocked(*_a: object, **_k: object) -> None:
    raise NetworkBlocked("network access is blocked while the offline propagation tests run")


@contextmanager
def no_network() -> Iterator[None]:
    saved: dict[str, Callable[..., object]] = {
        "connect": socket.socket.connect,
        "connect_ex": socket.socket.connect_ex,
        "create_connection": socket.create_connection,
        "getaddrinfo": socket.getaddrinfo,
        "gethostbyname": socket.gethostbyname,
    }
    socket.socket.connect = _blocked  # type: ignore[method-assign,assignment]
    socket.socket.connect_ex = _blocked  # type: ignore[method-assign,assignment]
    socket.create_connection = _blocked  # type: ignore[assignment]
    socket.getaddrinfo = _blocked  # type: ignore[assignment]
    socket.gethostbyname = _blocked  # type: ignore[assignment]
    try:
        yield
    finally:
        socket.socket.connect = saved["connect"]  # type: ignore[method-assign,assignment]
        socket.socket.connect_ex = saved["connect_ex"]  # type: ignore[method-assign,assignment]
        socket.create_connection = saved["create_connection"]  # type: ignore[assignment]
        socket.getaddrinfo = saved["getaddrinfo"]  # type: ignore[assignment]
        socket.gethostbyname = saved["gethostbyname"]  # type: ignore[assignment]


def run(
    directory: str,
    required: Sequence[str] = REQUIRED,
    when_present: Sequence[str] = WHEN_PRESENT,
    *,
    require_all: bool = False,
    allow_skips: bool = False,
    out: TextIO | None = None,
) -> int:
    """Run the selected test modules found in `directory` and return the exit status described in the module docstring."""
    stream = out if out is not None else sys.stdout
    sys.dont_write_bytecode = True
    selected: list[str] = []
    missing_required: list[str] = []
    absent: list[str] = []
    for name in required:
        (selected if os.path.isfile(os.path.join(directory, name + ".py")) else missing_required).append(name)
    for name in when_present:
        (selected if os.path.isfile(os.path.join(directory, name + ".py")) else absent).append(name)
    for name in missing_required:
        print(f"MISSING required module {name} (not found in {directory})", file=stream)
    for name in absent:
        print(f"NOT_RUN {name} (absent in this checkout; not counted as passed)", file=stream)

    tests = skipped = bad = empty = refused = all_skipped = invoked = 0
    if not sys.path or sys.path[0] != directory:
        sys.path.insert(0, directory)
    with no_network():
        for name in selected:
            loaded = sys.modules.get(name)
            if loaded is not None:
                origin = getattr(loaded, "__file__", None)
                wanted = os.path.realpath(os.path.join(directory, name + ".py"))
                if not isinstance(origin, str) or os.path.realpath(origin) != wanted:
                    refused += 1
                    print(f"REFUSED {name}: already loaded from {origin}, not from {wanted}; its tests did not run", file=stream)
                    continue
            suite = unittest.TestLoader().loadTestsFromName(name)
            invoked += 1
            result = unittest.TextTestRunner(stream=stream, verbosity=1).run(suite)
            tests += result.testsRun
            skipped += len(result.skipped)
            bad += len(result.failures) + len(result.errors) + len(result.unexpectedSuccesses)
            if result.testsRun == 0:
                empty += 1
                print(f"EMPTY {name}: the module defines no tests; an empty selected suite is not a pass", file=stream)
            elif len(result.skipped) == result.testsRun:
                all_skipped += 1
                print(f"ALL_SKIPPED {name}: every test was skipped; no test of this module ran", file=stream)
            for case, why in result.skipped:
                print(f"SKIPPED {case.id()}: {why}", file=stream)
            print(
                f"MODULE {name}: ran={result.testsRun} failed={len(result.failures) + len(result.errors)} skipped={len(result.skipped)}",
                file=stream,
            )

    if bad or empty or refused:
        status = FAILED
    elif missing_required:
        status = USAGE
    elif absent and require_all:
        status = ABSENT
    elif all_skipped or (skipped and not allow_skips):
        status = SKIPPED
    else:
        status = OK
    word = {OK: "PASS", FAILED: "FAIL", USAGE: "FAIL", SKIPPED: "SKIPPED", ABSENT: "FAIL"}[status]
    if status == OK and skipped:
        word = "PASS_WITH_SKIPS"  # only reachable with --allow-skips: success, but some tests did not run
    print(
        f"RESULT {word} exit={status} modules_selected={len(selected)} modules_run={invoked} tests={tests} failed={bad} skipped={skipped} "
        f"not_run={len(absent)} missing_required={len(missing_required)} empty={empty} all_skipped={all_skipped} refused={refused}",
        file=stream,
    )
    return status


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Run the offline propagation unit tests (no network, no deletion).")
    ap.add_argument("--require-all", action="store_true", help="fail (exit 4) when a when-present module is absent")
    ap.add_argument("--allow-skips", action="store_true", help="do not fail (exit 3) because tests were skipped; skips are still reported")
    ap.add_argument("--list", action="store_true", help="print the module plan and exit without running anything")
    try:
        args = ap.parse_args(argv)
    except SystemExit as exc:
        return USAGE if exc.code else OK
    if args.list:
        for name in REQUIRED:
            present = os.path.isfile(os.path.join(HERE, name + ".py"))
            print(f"required     {name} {'present' if present else 'MISSING'}")
        for name in WHEN_PRESENT:
            present = os.path.isfile(os.path.join(HERE, name + ".py"))
            print(f"when-present {name} {'present' if present else 'absent'}")
        return OK
    return run(HERE, require_all=args.require_all, allow_skips=args.allow_skips)


if __name__ == "__main__":
    sys.exit(main())
