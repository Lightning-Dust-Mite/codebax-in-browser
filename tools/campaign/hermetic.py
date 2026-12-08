"""Test support: keep the campaign tests away from the real machine-wide memory-admission checker and its state.

`install()` (called from `setUpModule`) does two things for the whole test module: HOME points at a throwaway directory, so
`Path.home() / "coding-agent-environment" / ...` and the checker's `~/.cache/.../state.json` resolve to nothing real; and
`subprocess.Popen` (hence `subprocess.run`) refuses, with an AssertionError, any argv that names `memory-admission.py`. Every other
command passes through unchanged. A test that needs a checker injects a fake one."""

import os
import subprocess
import tempfile
from collections.abc import Callable
from typing import Any

REAL_CHECKER_NAME = "memory-admission.py"


def _guarded(real_popen: Callable[..., Any]) -> Callable[..., Any]:
    def popen(args: Any, *a: Any, **kw: Any) -> Any:
        argv = [args] if isinstance(args, (str, bytes, os.PathLike)) else list(args)
        if any(REAL_CHECKER_NAME in os.fsdecode(x) for x in argv):
            raise AssertionError(f"a test tried to run the real admission checker: {argv!r}")
        return real_popen(args, *a, **kw)

    return popen


class Isolation:
    def __init__(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._home = os.environ.get("HOME")
        self._popen = subprocess.Popen
        os.environ["HOME"] = self._tmp.name
        subprocess.Popen = _guarded(self._popen)  # type: ignore[misc,assignment]

    def restore(self) -> None:
        subprocess.Popen = self._popen  # type: ignore[misc]
        if self._home is None:
            os.environ.pop("HOME", None)
        else:
            os.environ["HOME"] = self._home
        self._tmp.cleanup()


def install() -> Isolation:
    return Isolation()
