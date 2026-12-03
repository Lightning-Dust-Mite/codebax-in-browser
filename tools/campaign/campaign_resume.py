"""Host-local campaign continuation (CIB-57, founder decision 2026-12-03 item 11).

A background benchmark that finishes while no agent session is alive would otherwise sit unprocessed. This launcher is started by an
event, never by a polling loop: launchd `WatchPaths` fires it when a completion marker appears in `<campaign>/.claude/completions/`.
It then decides, from durable files only, whether to start ONE headless Claude Code session that continues the campaign:

* a marker that nobody has consumed exists (the trigger; no marker, no run);
* no STOP file, and `campaign_status` is `active` or `waiting` (a founder stop or a finished campaign is respected);
* no other Claude session works in the campaign directory (an interactive session sees the marker through the Stop hook instead);
* the launch ledger allows it: at most MAX_PER_DAY runs per 24 h, at least MIN_GAP_S between runs, never a marker twice, and the
  breaker is open after MAX_CONSECUTIVE_FAILURES failed runs until a person resets it by deleting the ledger's `failures` count;
* an exclusive file lock is free (two launchd firings never run two sessions).

It never touches resource admission: the resumed session runs heavy steps through `memory-admission.py` like any session, and this
launcher starts nothing heavy itself. It never kills a process except its direct `claude` child past RUN_TIMEOUT_S
(its own children are orphaned, not killed). Every decision is appended to `completions.log`.
"""

import fcntl
import json
import os
import re
import subprocess
import sys
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

MAX_PER_DAY = 6
MIN_GAP_S = 900
MAX_CONSECUTIVE_FAILURES = 3
RUN_TIMEOUT_S = 6 * 3600
DAY_S = 86400
RESUMABLE = ("active", "waiting")
LSOF_FAILED = "LSOF_FAILED"
SESSION_ID = re.compile(r"[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}")  # a UUID: never starts with "-", so never a flag
SAFE_ID = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*")


@dataclass(frozen=True)
class Decision:
    action: str  # "run" | "skip"
    reason: str
    markers: tuple[str, ...] = ()


@dataclass
class Ledger:
    runs: list[float] = field(default_factory=list)
    consumed: list[str] = field(default_factory=list)
    failures: int = 0

    @staticmethod
    def from_json(raw: object) -> "Ledger":
        if not isinstance(raw, dict):
            return Ledger()
        runs = [float(x) for x in raw.get("runs", []) if isinstance(x, (int, float))]
        consumed = [x for x in raw.get("consumed", []) if isinstance(x, str)]
        failures = raw.get("failures", 0)
        return Ledger(runs, consumed, failures if isinstance(failures, int) and failures >= 0 else 0)

    def to_json(self) -> dict[str, Any]:
        return {"runs": self.runs[-200:], "consumed": self.consumed[-500:], "failures": self.failures}


def decide(
    now: float,
    campaign_status: str | None,
    stop_present: bool,
    markers: Sequence[str],
    session_alive: bool,
    ledger: Ledger,
) -> Decision:
    """Pure launch decision. `markers` are the ids of completion markers currently in the directory."""
    if stop_present:
        return Decision("skip", "STOP file present")
    if campaign_status not in RESUMABLE:
        return Decision("skip", f"campaign_status={campaign_status!r} is not resumable")
    fresh = tuple(m for m in markers if m not in ledger.consumed)
    if not fresh:
        return Decision("skip", "no unconsumed completion marker")
    if ledger.failures >= MAX_CONSECUTIVE_FAILURES:
        return Decision("skip", f"breaker open after {ledger.failures} consecutive failed runs")
    if session_alive:
        return Decision("skip", "a Claude session is already working in the campaign directory")
    recent = [t for t in ledger.runs if now - t < DAY_S]
    if len(recent) >= MAX_PER_DAY:
        return Decision("skip", f"{len(recent)} runs in the last 24 h (limit {MAX_PER_DAY})")
    if ledger.runs and now - max(ledger.runs) < MIN_GAP_S:
        return Decision("skip", f"last run was {int(now - max(ledger.runs))} s ago (minimum {MIN_GAP_S})")
    return Decision("run", "unconsumed marker, no live session, budget available", fresh)


def resume_prompt(markers: Sequence[str]) -> str:
    ids = ", ".join(markers)
    return (
        "Resume the CIB campaign (host-local continuation, marker(s): "
        f"{ids}). Read CAMPAIGN_STATE.json, HANDOFF.md and .claude/completions/<marker>.json in the campaign directory, process "
        "the completed evidence it names, update Jira and the state file, do the required independent review and merge workflow, then "
        "continue the next actionable task. Respect resource admission, the founder-decision boundaries recorded in "
        "CAMPAIGN_STATE.json and the STOP file. When a marker is fully processed, move it to .claude/completions/processed/. "
        "Do not start a second heavy job while admission refuses."
    )


def session_alive_in(campaign_dir: Path, lsof: Callable[[], str] | None = None) -> bool:
    """True when a `claude` process other than this one has its working directory inside the campaign directory."""
    text = lsof() if lsof is not None else _lsof_claude()
    if text == LSOF_FAILED:
        return True  # cannot tell: fail closed, never start a second session beside a possibly live one
    root = str(campaign_dir.resolve())
    for line in text.splitlines():
        parts = line.split(None, 8)
        if len(parts) < 9 or not parts[0].startswith("claude"):
            continue
        if parts[1] == str(os.getpid()):
            continue
        cwd = parts[8].strip()
        if cwd == root or cwd.startswith(root + "/"):
            return True
    return False


def _lsof_claude() -> str:
    try:
        return subprocess.run(["lsof", "-a", "-d", "cwd", "-c", "claude"], capture_output=True, text=True, timeout=20).stdout
    except (OSError, subprocess.SubprocessError):
        return LSOF_FAILED


def _save(path: Path, ledger: Ledger) -> None:
    tmp = path.with_suffix(".tmp")  # temp file then rename: a crash never leaves a half-written ledger
    tmp.write_text(json.dumps(ledger.to_json()), encoding="utf-8")
    tmp.replace(path)


def _log(campaign_dir: Path, message: str) -> None:
    try:
        with (campaign_dir / ".claude" / "completions.log").open("a", encoding="utf-8") as f:
            f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} {message}\n")
    except OSError:
        pass


def run(
    campaign_dir: Path,
    *,
    now: float | None = None,
    dry_run: bool = False,
    command: Sequence[str] | None = None,
    lsof: Callable[[], str] | None = None,
) -> Decision:
    """One launch attempt. `command` overrides the claude invocation (tests); `lsof` overrides session detection."""
    t = time.time() if now is None else now
    claude_dir = campaign_dir / ".claude"
    comp = claude_dir / "completions"
    comp.mkdir(parents=True, exist_ok=True)
    lock_path = claude_dir / "completions.lock"
    with lock_path.open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            _log(campaign_dir, "skip: another launcher holds the lock")
            return Decision("skip", "lock held")
        ledger_path = claude_dir / "completions-ledger.json"
        try:
            ledger = Ledger.from_json(json.loads(ledger_path.read_text(encoding="utf-8")))
        except FileNotFoundError:
            ledger = Ledger()
        except (OSError, ValueError):
            # An unreadable ledger would silently reset the breaker, the daily cap and the consumed markers: refuse instead.
            _log(campaign_dir, "skip: launch ledger exists but cannot be read")
            return Decision("skip", "ledger unreadable")
        session_id: str | None = None
        try:
            state = json.loads((campaign_dir / "CAMPAIGN_STATE.json").read_text(encoding="utf-8"))
            status = state.get("campaign_status")
            candidate = state.get("resume_session_id")
            session_id = candidate if isinstance(candidate, str) and SESSION_ID.fullmatch(candidate) else None
        except (OSError, ValueError, AttributeError):
            status = None
        markers = sorted(p.stem for p in comp.glob("*.json") if SAFE_ID.fullmatch(p.stem))  # the id goes into the prompt
        decision = decide(t, status, (campaign_dir / "STOP").exists(), markers, session_alive_in(campaign_dir, lsof), ledger)
        _log(campaign_dir, f"{decision.action}: {decision.reason} markers={list(markers)}")
        if decision.action != "run" or dry_run:
            return decision
        ledger.runs.append(t)
        _save(ledger_path, ledger)
        # An explicit session id (CAMPAIGN_STATE.json `resume_session_id`) is exact; `--continue` takes the most recent conversation
        # in the directory, which may not be the campaign session (NOT_VERIFIED, see the continuation doc).
        pick = [f"--resume={session_id}"] if session_id else ["--continue"]
        cmd = list(command) if command is not None else [
            "claude", "-p", resume_prompt(decision.markers), *pick, "--permission-mode", "auto",
        ]  # fmt: skip
        out = claude_dir / "resume-runs"
        out.mkdir(exist_ok=True)
        log_file = out / f"resume-{int(t)}.log"
        try:
            with log_file.open("w", encoding="utf-8") as lf:
                proc = subprocess.run(cmd, cwd=campaign_dir, stdout=lf, stderr=subprocess.STDOUT, timeout=RUN_TIMEOUT_S, check=False)
            ok = proc.returncode == 0
        except (OSError, subprocess.SubprocessError) as e:
            _log(campaign_dir, f"run failed to complete: {type(e).__name__}")
            ok = False
        ledger.failures = 0 if ok else ledger.failures + 1
        if ok:
            ledger.consumed.extend(decision.markers)
        _save(ledger_path, ledger)
        _log(campaign_dir, f"run finished ok={ok} failures={ledger.failures} log={log_file.name}")
        return decision


def write_marker(
    campaign_dir: Path, marker_id: str, rc: int, results: Sequence[str] = (), note: str = "", now: float | None = None
) -> Path:
    """Record that a background job finished. Atomic (temp file then rename) so the launcher never reads half a marker."""
    if not SAFE_ID.fullmatch(marker_id):
        raise ValueError(f"unsafe marker id {marker_id!r}")
    comp = campaign_dir / ".claude" / "completions"
    comp.mkdir(parents=True, exist_ok=True)
    final = comp / f"{marker_id}.json"
    tmp = comp / f".{marker_id}.tmp"
    body = {"id": marker_id, "finished_at": time.time() if now is None else now, "rc": rc, "results": list(results), "note": note}
    tmp.write_text(json.dumps(body), encoding="utf-8")
    tmp.replace(final)
    return final


def main(argv: Sequence[str]) -> int:
    args = list(argv[1:])
    if args[:1] == ["run-marked"]:
        rest = args[1:]
        if "--" not in rest or rest.index("--") != 2 or len(rest) < 4:
            print("usage: campaign_resume.py run-marked <campaign dir> <id> -- <command ...>", file=sys.stderr)
            return 2
        cmd = rest[3:]
        if not SAFE_ID.fullmatch(rest[1]):
            print(f"run-marked: unsafe marker id {rest[1]!r}", file=sys.stderr)
            return 2
        try:
            rc = subprocess.run(cmd, check=False).returncode
        except OSError as e:
            print(f"run-marked: cannot start {cmd[0]!r}: {e}", file=sys.stderr)
            rc = 127
        write_marker(Path(rest[0]), rest[1], rc, note=f"run-marked: {' '.join(cmd)[:200]}")
        return rc
    if args[:1] == ["mark-done"]:
        rest = args[1:]
        if len(rest) < 3:
            print("usage: campaign_resume.py mark-done <campaign dir> <id> <rc> [result path ...]", file=sys.stderr)
            return 2
        if not re.fullmatch(r"-?\d{1,4}", rest[2]):
            print("mark-done: rc must be an integer", file=sys.stderr)
            return 2
        if not SAFE_ID.fullmatch(rest[1]):
            print(f"mark-done: unsafe marker id {rest[1]!r}", file=sys.stderr)
            return 2
        print(write_marker(Path(rest[0]), rest[1], int(rest[2]), rest[3:]))
        return 0
    dry = "--dry-run" in args
    dirs = [a for a in args if not a.startswith("--")]
    if len(dirs) != 1:
        print("usage: campaign_resume.py [--dry-run] <campaign dir>", file=sys.stderr)
        return 2
    decision = run(Path(dirs[0]), dry_run=dry)
    print(json.dumps({"action": decision.action, "reason": decision.reason, "markers": list(decision.markers)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
