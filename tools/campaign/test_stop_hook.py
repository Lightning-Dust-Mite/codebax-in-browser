"""Tests of the project-local Stop hook entry point (CIB-55, CIB-57): a fake `tick` script stands in for tick.py, so nothing here runs the
dispatcher, the lane or the network. The hook is run as a child process with a closed environment of its own."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parent / "campaign-stop-gate.hook.py"
FAKE_TICK = """\
import json, sys
open(sys.argv[0] + ".seen", "w").write(json.dumps({"argv": sys.argv[1:], "stdin": sys.stdin.read()}))
code = int(open(sys.argv[0] + ".code").read())
if code == 2:
    print(json.dumps({"decision": "block"}))
    sys.stderr.write("Campaign stop refused (eligible): fake")
sys.exit(code)
"""


class HookEntryPoint(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name).resolve()
        self.camp = self.root / "camp"
        (self.camp / ".claude").mkdir(parents=True)
        self.tick = self.root / "fake_tick.py"
        self.tick.write_text(FAKE_TICK)

    def run_hook(self, payload: str, code: int = 0) -> subprocess.CompletedProcess[str]:
        Path(str(self.tick) + ".code").write_text(str(code))
        env = {"PATH": os.environ.get("PATH", ""), "CODEBAX_CAMPAIGN_DIR": str(self.camp), "CODEBAX_TICK": str(self.tick),
               "CODEBAX_TOOLS_REPO": str(self.root)}  # fmt: skip
        return subprocess.run([sys.executable, str(HOOK)], input=payload, capture_output=True, text=True, timeout=30, env=env, check=False)

    def seen(self) -> dict[str, object]:
        return json.loads(Path(str(self.tick) + ".seen").read_text())

    def test_the_stop_payload_and_the_hook_input_flag_reach_the_check(self) -> None:
        payload = json.dumps({"session_id": "s1", "cwd": str(self.camp)})
        done = self.run_hook(payload)
        self.assertEqual(done.returncode, 0)
        seen = self.seen()
        self.assertEqual(seen["stdin"], payload)
        self.assertEqual(seen["argv"][-2:], ["--hook-input", "-"])  # type: ignore[index]
        self.assertIn("--stop-check", seen["argv"])  # type: ignore[operator]

    def test_a_refusal_is_relayed_with_exit_code_2_and_its_message(self) -> None:
        done = self.run_hook("{}", code=2)
        self.assertEqual(done.returncode, 2)
        self.assertIn("Campaign stop refused", done.stderr)

    def test_an_exit_2_that_is_not_the_checks_own_refusal_fails_open(self) -> None:
        self.tick.write_text("import sys\nsys.stderr.write('Traceback')\nsys.exit(2)\n")
        done = self.run_hook("{}")
        self.assertEqual((done.returncode, done.stderr), (0, ""))

    def test_the_stop_file_allows_without_running_the_check(self) -> None:
        (self.camp / "STOP").write_text("")
        self.assertEqual(self.run_hook("{}", code=2).returncode, 0)
        self.assertFalse(Path(str(self.tick) + ".seen").exists())

    def test_a_missing_check_script_fails_open(self) -> None:
        self.tick.unlink()
        self.assertEqual(self.run_hook("{}").returncode, 0)
        self.assertIn("ALLOW", (self.camp / ".claude" / "stop-gate.log").read_text())


if __name__ == "__main__":
    unittest.main()
