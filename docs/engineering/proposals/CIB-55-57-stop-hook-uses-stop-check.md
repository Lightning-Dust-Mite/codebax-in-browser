# Proposal: make the campaign Stop hook call the facts-based stop check (CIB-55, CIB-57)

The hook lives outside the repository (`~/lightning-dust-mite/codebax-in-browser/.claude/hooks/campaign-stop-gate.py`, registered in that
directory's `.claude/settings.json`), so this change does not edit it. Root cause and evidence:
`docs/engineering/evidence/CIB-55-57/premature-stop-root-cause-2026-12-10.md`. Apply after this change is merged and the campaign checkout of
the repository has `tools/campaign/stop_gate.py`.

## Replacement for `campaign-stop-gate.py`

The hook keeps the STOP file and the fail-open rule and delegates "is there work" to `tick.py --stop-check` (exit 0 allow, 2 refuse; the
check keeps its own bounded counter in `.claude/stop-check-counter.json` and its own log in `.claude/stop-check.log`). On a refusal it forwards
the reason to the model (exit code 2, stderr). If the tool is missing or crashes, it falls back to allow, never to a trap.

```python
#!/usr/bin/env python3
"""Campaign Stop hook: refuse a stop while the dispatcher has eligible work (facts, not CAMPAIGN_STATE.json words)."""
import os, subprocess, sys, time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
REPO = os.environ.get("CODEBAX_TOOLS_REPO", os.path.join(os.path.dirname(ROOT), "codebax-in-browser-repo"))
TICK = os.path.join(REPO, "tools", "campaign", "tick.py")
LOG = os.path.join(ROOT, ".claude", "stop-gate.log")


def log(decision, why):
    try:
        with open(LOG, "a") as f:
            f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} {decision} {why}\n")
    except OSError:
        pass


try:
    sys.stdin.read()
    if os.path.exists(os.path.join(ROOT, "STOP")):
        log("ALLOW", "stop-gate: STOP file present")
        sys.exit(0)
    p = subprocess.run([sys.executable, TICK, "--stop-check", "--campaign", ROOT, "--repo", REPO],
                       capture_output=True, text=True, timeout=60, cwd=os.path.dirname(TICK))
    if p.returncode == 2:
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
```

Pending completion markers (`.claude/completions/*.json`, not `selftest*`): the old hook counted them as work; `stop_gate.py` now does too
(kind `pending_completion`, refused until `campaign_resume.py consume` moves them), so the hook body above needs no extra handling.
`stop_gate.py` checks the STOP file first and allows unconditionally. `--no-counter` writes nothing (no counter, error counter or log); a
normal check appends one line to `.claude/stop-check.log` and updates `.claude/stop-check-counter.json` and `.claude/stop-check-errors.json`.
After 3 consecutive failures of the check itself it refuses one stop (exit 2) and writes an `ERROR stop-check failed 3 consecutive times` line
to `.claude/stop-check.log`, then counts again. The hook above also fails open if `tick.py` cannot run at all; to make that loud too, add the
same counter there (a missing or crashing `tick.py` currently logs `ALLOW stop-gate: error ...` in `stop-gate.log`, which should be read for
repeats).

Notes: `timeout` in `.claude/settings.json` must rise from 10 to 90 (the check reads `gh pr list`, up to 90 s worst case; typically a few
seconds); lower `gh` timeout is a possible follow-up. The tick used by the check never writes the dispatch state, never starts a runner and
never signals a process. `CAMPAIGN_STATE.json` is no longer read by the gate, so `campaign_status` can no longer end the campaign;
a genuinely finished or externally blocked campaign passes because every open item is classified with a prerequisite (exit 0), and the
founder's `STOP` file always ends it.

## Verification after applying (owner or coordinator)

1. `python3 tools/campaign/tick.py --stop-check --no-counter --campaign <C> --repo <repo>; echo $?` prints `2` while `next-actions` is non-empty.
2. `touch <C>/STOP` makes the hook allow (remove it afterwards).
3. In a real session end a turn with eligible work: `stop-gate.log` shows `BLOCK stop-check refused`, `stop-check.log` shows the reason; record
   this on CIB-55 (until then the claim is NOT_VERIFIED).
