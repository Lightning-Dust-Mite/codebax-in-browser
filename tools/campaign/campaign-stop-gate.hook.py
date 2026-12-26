#!/usr/bin/env python3
"""Campaign Stop hook (CIB-55/CIB-57), the project-local entry point. Install by copying this file to
<campaign>/.claude/hooks/campaign-stop-gate.py (a host step; the repository does not do it).

It passes the Stop payload that Claude Code sends on stdin to `tick.py --stop-check --hook-input -`, so that stop_gate.py can refuse and
count only the ENROLLED OWNER session working inside the campaign directory (enroll once with
`python3 tools/campaign/stop_gate.py --enroll-session <session id>`). Any other session sharing the directory, a missing, untrusted or
expired enrollment and an unusable payload are allowed in silence. A STOP file in the campaign directory always allows. The hook fails
open: its own malfunction allows the stop and is logged."""

import json
import os
import subprocess
import sys
import time

ROOT = os.environ.get("CODEBAX_CAMPAIGN_DIR") or os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
HOME = os.path.dirname(ROOT)
TICK = os.environ.get("CODEBAX_TICK", os.path.join(HOME, "cbx-tick", "tools", "campaign", "tick.py"))
REPO = os.environ.get("CODEBAX_TOOLS_REPO", os.path.join(HOME, "cbx-v2-product"))
LOG = os.path.join(ROOT, ".claude", "stop-gate.log")


def log(decision: str, why: str) -> None:
    try:
        with open(LOG, "a") as f:
            f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} {decision} {why}\n")
    except OSError:
        pass


try:
    payload = sys.stdin.read()
    if os.path.exists(os.path.join(ROOT, "STOP")):
        log("ALLOW", "stop-gate: STOP file present")
        sys.exit(0)
    p = subprocess.run(
        [sys.executable, TICK, "--stop-check", "--campaign", ROOT, "--repo", REPO, "--hook-input", "-"],
        input=payload, capture_output=True, text=True, timeout=60, cwd=os.path.dirname(TICK),
    )  # fmt: skip
    refused = False
    if p.returncode == 2:  # exit 2 is also what the interpreter returns for a missing script: only the check's own verdict blocks
        try:
            refused = json.loads(p.stdout).get("decision") == "block"
        except (ValueError, AttributeError):
            refused = False
    if refused:
        log("BLOCK", "stop-check refused")
        sys.stderr.write(p.stderr)
        sys.exit(2)
    log("ALLOW", f"stop-check rc={p.returncode}")
    sys.exit(0)
except SystemExit:
    raise
except Exception as e:  # fail open
    log("ALLOW", f"stop-gate: error {e!r}")
    sys.exit(0)
