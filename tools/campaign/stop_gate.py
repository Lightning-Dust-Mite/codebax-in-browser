"""Facts-based answer to "may the coordinator end its turn now?" (CIB-55, CIB-57). Evidence: docs/engineering/evidence/CIB-55-57/.

The campaign Stop hook used to decide from the hand-edited `CAMPAIGN_STATE.json` (`campaign_status`, task statuses READY/RUNNING). The
coordinator rewrote those words itself, so it could end the turn simply by writing `waiting_operator` or by moving every task to a status
the hook did not know. This module decides from facts instead: open PRs and their CI, lane jobs, the task queue judged by the
dispatcher's own rules (dependencies, decisions, versions, claims, quarantine) and a blocker matrix that must classify every open item.

    python3 stop_gate.py [--campaign DIR] [--repo CHECKOUT] [--no-counter]      (same as `tick.py --stop-check`)

Exit codes (Claude Code Stop hook semantics: 2 blocks the stop and feeds stderr back to the model):

    0  the stop is allowed: STOP file; or nothing is eligible and every open item is classified; or only heavy work remains and the
       admission checker refuses it (deferred, not blocking); or the bounded block budget is spent; or this check itself failed (fail open)
    2  the stop is refused: eligible work remains (worker task, PR to review/merge, red PR to fix), or open items are unclassified, or
       work is only in flight (pending CI, running lane job) so the coordinator must arm a wake before stopping

Bounded: consecutive blocks without any change of the fact fingerprint are capped (MAX_STALL for eligible work, MAX_INFLIGHT for
in-flight-only), and blocks per day are capped (MAX_DAILY); a retry-exhausted task is quarantined by the dispatcher and is not eligible.
The check never edits CAMPAIGN_STATE.json, never starts a worker or runner, never signals a process (it runs `tick` as a dry run).
"""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import dispatch
import lane
import tick

MAX_STALL = 8  # consecutive blocks with an unchanged fact fingerprint while eligible work remains
MAX_INFLIGHT = 2  # same, when the only thing left is in flight (the coordinator must have armed a wake by the second block)
MAX_DAILY = 600
MAX_ERRORS = 3  # consecutive failures of the check itself before it refuses one stop and writes an ERROR line
ALLOW, BLOCK = 0, 2
ADMISSION_ADMIT, ADMISSION_REFUSE = 0, 77  # memory-admission.py exit codes (campaign_resume.py documents the same pair)
DEFAULT_ADMISSION = Path.home() / "coding-agent-environment" / "scripts" / "memory-admission.py"
Admission = Callable[[], int | None]  # exit code of `memory-admission.py check --weight heavy`; None = could not be asked


@dataclass
class Decision:
    allow: bool
    # stop_file | eligible | pending_event | unclassified | in_flight | deferred_heavy | nothing_eligible | stalled | daily_cap | error
    kind: str
    reason: str
    eligible: list[str] = field(default_factory=list)
    in_flight: list[str] = field(default_factory=list)
    unclassified: list[str] = field(default_factory=list)
    deferred: list[str] = field(default_factory=list)
    fingerprint: str = ""

    @property
    def exit_code(self) -> int:
        return ALLOW if self.allow else BLOCK


def unclassified_rows(res: tick.TickResult) -> list[str]:
    """Blocker-matrix completeness: every open task is a row with a known owner. `unknown` means its status is not in STATUS_ROUTE
    (the vocabulary drifted again, which is how the old hook went blind); an empty owner or prerequisite list is equally unclassified."""
    out: list[str] = []
    for r in res.matrix:
        if r.owner in ("", "unknown") or (not r.executable and not r.prerequisites):
            out.append(f"{r.kind} {r.id} (status {r.status or '(none)'} from {r.status_source or '?'})")
    return sorted(out)


def _action_label(a: Mapping[str, Any]) -> str:
    if a["action"] == "executor_attention":
        return f"executor_attention {a['workload']} ({a['kind']})"
    if a["action"] == "start_worker":
        return f"start_worker {a['task']}" + (" [heavy]" if a.get("heavy_admission_required") else "")
    return f"{a['action']} #{a['pr']}"


def in_flight_items(res: tick.TickResult) -> list[str]:
    items = [f"lane job {j}" for j in res.runner.get("pending_jobs", [])] if res.runner.get("busy") else []
    items += [f"PR {r.id} ({r.status})" for r in res.matrix if r.kind == "pull_request"]
    items += [f"task {r.id} ({r.status})" for r in res.matrix if r.kind == "task" and r.owner in ("in_flight", "in_pr")]
    items += [f"executor {r.id} ({r.status})" for r in res.matrix if r.kind == "executor"]
    return sorted(items)


def fingerprint(res: tick.TickResult, ctx_done: Sequence[str]) -> str:
    """Changes exactly when the campaign changed observable state: which actions are open, PR heads and CI, lane jobs, done ids."""
    material = {
        "actions": sorted(json.dumps(a, sort_keys=True, default=str) for a in res.next_actions),
        "matrix": sorted(f"{r.kind}|{r.id}|{r.status}|{r.owner}" for r in res.matrix),
        "runner": res.runner.get("pending_jobs", []),
        "done": sorted(ctx_done),
    }
    return hashlib.sha256(json.dumps(material, sort_keys=True).encode()).hexdigest()[:16]


def pending_completions(campaign: Path) -> list[str]:
    """Completion markers a finished background job left unprocessed (`.claude/completions/*.json`; `consume` moves them to processed/).
    The old hook counted these as work; a selftest marker is not work."""
    folder = campaign / ".claude" / "completions"
    try:
        return sorted(p.stem for p in folder.glob("*.json") if not p.name.startswith("selftest"))
    except OSError:
        return []


def classify(res: tick.TickResult, admission: Admission | None, pending: Sequence[str] = ()) -> Decision:
    """The stop decision from one tick result, before the bounded-budget rule."""
    if pending:
        why = "unprocessed completion marker(s): " + ", ".join(pending[:6]) + "; process it, then `campaign_resume.py consume`"
        return Decision(False, "pending_completion", why, eligible=[f"completion:{m}" for m in pending])
    if res.pending_events:  # `campaign_resume consume` already moved the marker, so only a real tick applies the event to the state
        why = "completion event(s) not yet applied: " + ", ".join(res.pending_events[:6]) + "; run `python3 tools/campaign/tick.py --claim`"
        return Decision(False, "pending_event", why, eligible=[f"event:{e}" for e in res.pending_events])
    unclassified = unclassified_rows(res)
    if unclassified:
        return Decision(False, "unclassified", f"{len(unclassified)} open item(s) have no known owner: " + "; ".join(unclassified[:6]),
                        unclassified=unclassified)  # fmt: skip
    actions = res.next_actions
    heavy_only = bool(actions) and all(a["action"] == "start_worker" and a.get("heavy_admission_required") for a in actions)
    if actions and heavy_only and admission is not None:
        code = admission()
        if code == ADMISSION_REFUSE:
            labels = [_action_label(a) for a in actions]
            return Decision(True, "deferred_heavy", "only heavy work remains and heavy admission is refused: deferred",
                            deferred=labels)  # fmt: skip
    if actions:
        labels = [_action_label(a) for a in actions]
        return Decision(False, "eligible", "eligible work remains: " + ", ".join(labels[:8]), eligible=labels)
    flight = in_flight_items(res)
    if flight:
        return Decision(False, "in_flight", "nothing is startable, work is in flight, only a wake resumes it: " + "; ".join(flight[:6]),
                        in_flight=flight)  # fmt: skip
    return Decision(
        True, "nothing_eligible", "nothing is eligible, nothing is in flight, and every open item is classified with its prerequisite"
    )


def decide(
    paths: dispatch.Paths,
    env: dispatch.Env,
    now: float,
    *,
    gh: tick.GhList | None = None,
    identity: Callable[[int], str | None] = lane.process_start,
    admission: Admission | None = None,
    counter: Path | None = None,
    slots: int = 3,
    day: str | None = None,
) -> Decision:
    if (paths.campaign / "STOP").exists():
        return Decision(True, "stop_file", "STOP file present: the founder's stop is honoured")
    res = tick.tick(paths, env, now, slots=slots, dry_run=True, gh=gh, identity=identity)
    ld = dispatch.load_all(paths, env, now, dispatch.FileLane(paths.lane_home))
    if not res.gh.get("ok", True):  # PRs and CI are unknown: a decision on partial facts would be a false `nothing_eligible`
        raise RuntimeError(f"gh failed, open PRs and CI unknown ({res.gh.get('error', 'no detail')})")
    pending = pending_completions(paths.campaign)
    d = classify(res, admission, pending)
    d.fingerprint = fingerprint(res, [*sorted(ld.ctx.done), *(f"completion:{m}" for m in pending)])
    if d.allow or counter is None:
        return d
    state = _read_counter(counter, day or time.strftime("%Y-%m-%d"))
    if state["fingerprint"] != d.fingerprint:
        state["consecutive"], state["fingerprint"] = 0, d.fingerprint
    limit = MAX_INFLIGHT if d.kind == "in_flight" else MAX_STALL
    if state["daily"] >= MAX_DAILY:
        _write_counter(counter, state)
        return Decision(
            True, "daily_cap", f"block budget of the day spent ({state['daily']}/{MAX_DAILY}); was: {d.reason}", fingerprint=d.fingerprint
        )
    if state["consecutive"] >= limit:
        _write_counter(counter, state)
        return Decision(True, "stalled", f"{state['consecutive']} blocks with no change of facts (limit {limit}); was: {d.reason}",
                        fingerprint=d.fingerprint)  # fmt: skip
    state["consecutive"] += 1
    state["daily"] += 1
    _write_counter(counter, state)
    return d


def _read_counter(path: Path, day: str) -> dict[str, Any]:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if raw.get("day") == day:
            return {"day": day, "daily": int(raw["daily"]), "consecutive": int(raw["consecutive"]), "fingerprint": str(raw["fingerprint"])}
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return {"day": day, "daily": 0, "consecutive": 0, "fingerprint": ""}


def _write_counter(path: Path, state: Mapping[str, Any]) -> None:
    dispatch.atomic_write(path, json.dumps(state, sort_keys=True) + "\n")


def subprocess_admission(script: Path = DEFAULT_ADMISSION) -> Admission:
    def ask() -> int | None:
        if not script.is_file():
            return None
        try:
            return subprocess.run(
                [sys.executable, str(script), "check", "--weight", "heavy"], capture_output=True, timeout=30, check=False
            ).returncode
        except (OSError, subprocess.SubprocessError):
            return None

    return ask


def _bump_errors(path: Path) -> int:
    try:
        n = int(json.loads(path.read_text(encoding="utf-8"))["consecutive"])
    except (OSError, ValueError, KeyError, TypeError):
        n = 0
    try:
        dispatch.atomic_write(path, json.dumps({"consecutive": n + 1}) + "\n")
    except OSError:
        pass
    return n + 1


def _reset_errors(path: Path) -> None:
    if path.exists():
        try:
            dispatch.atomic_write(path, json.dumps({"consecutive": 0}) + "\n")
        except OSError:
            pass


def _log_raw(campaign: Path, text: str) -> None:
    try:
        path = campaign / ".claude" / "stop-check.log"
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as f:
            f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} {text}\n")
    except OSError:
        pass


def log_line(campaign: Path, d: Decision, now: float) -> None:
    try:
        path = campaign / ".claude" / "stop-check.log"
        path.parent.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime(now))
        with path.open("a", encoding="utf-8") as f:
            f.write(f"{stamp} {'ALLOW' if d.allow else 'BLOCK'} {d.kind} fp={d.fingerprint} {d.reason[:300]}\n")
    except OSError:
        pass


def add_arguments(p: argparse.ArgumentParser) -> None:
    p.add_argument("--campaign", default=os.environ.get("CODEBAX_CAMPAIGN_DIR", str(dispatch.DEFAULT_CAMPAIGN)))
    p.add_argument("--registry", default=str(dispatch.DEFAULT_REGISTRY))
    p.add_argument("--lane-home")
    p.add_argument("--repo", help="checkout whose paths register as job cwd (default: the one this file is in)")
    p.add_argument("--slots", type=int, default=3)
    p.add_argument(
        "--no-counter", action="store_true", help="diagnostics: write nothing at all (no counter, no error counter, no log line)"
    )


def run(
    args: argparse.Namespace,
    *,
    env: dispatch.Env | None = None,
    now: float | None = None,
    gh: tick.GhList | None = None,
    identity: Callable[[int], str | None] = lane.process_start,
    admission: Admission | None = None,
) -> int:
    t = time.time() if now is None else now
    campaign = Path(args.campaign).expanduser()
    write = not args.no_counter  # --no-counter writes nothing at all: no counter, no error counter, no log
    errors = campaign / ".claude" / "stop-check-errors.json"
    if (campaign / "STOP").exists():  # unconditional, before anything that could fail
        d = Decision(True, "stop_file", "STOP file present: the founder's stop is honoured")
        if write:
            log_line(campaign, d, t)
        print(json.dumps({"decision": "allow", "kind": d.kind, "reason": d.reason}))
        return ALLOW
    try:
        e = env or dispatch.default_env(Path(args.repo) if args.repo else None)
        paths = dispatch.Paths(campaign=campaign, registry=Path(args.registry), lane_home=lane.lane_home(args.lane_home))
        d = decide(
            paths, e, t, gh=gh, identity=identity, admission=admission or subprocess_admission(), slots=args.slots,
            counter=None if args.no_counter else campaign / ".claude" / "stop-check-counter.json",
        )  # fmt: skip
    except Exception as ex:  # fail open: a broken check must never trap the session; the error is logged and printed
        d = Decision(True, "error", f"stop check failed ({type(ex).__name__}: {ex}); allowing the stop")
        n = _bump_errors(errors) if write else 0
        if n >= MAX_ERRORS:  # loud, bounded: refuse once, then start counting again
            _reset_errors(errors)
            why = f"ERROR: the stop check failed {n} times in a row ({type(ex).__name__}: {ex}); refusing this stop once. "
            d = Decision(False, "error", why + "Fix the check (stop_gate.py --no-counter) or touch the STOP file")
            if write:
                _log_raw(campaign, f"ERROR stop-check failed {n} consecutive times: {type(ex).__name__}: {ex}")
    else:
        if write:
            _reset_errors(errors)
    if write:
        log_line(campaign, d, t)
    print(
        json.dumps(
            {
                "decision": "allow" if d.allow else "block",
                "kind": d.kind,
                "reason": d.reason,
                "eligible": d.eligible,
                "in_flight": d.in_flight,
                "unclassified": d.unclassified,
                "deferred": d.deferred,
            },
            indent=1,
            sort_keys=True,
        )
    )
    if not d.allow:
        print(
            f"Campaign stop refused ({d.kind}): {d.reason}. Act on the eligible item (start the worker, review and merge, fix the "
            "red PR), or classify the open item with its exact prerequisite, or arm a wake for in-flight work. Run "
            "`python3 tools/campaign/tick.py --claim` for the next actions. A STOP file in the campaign directory ends this.",
            file=sys.stderr,
        )
    return d.exit_code


def main(argv: Sequence[str] | None = None, **kw: Any) -> int:
    p = argparse.ArgumentParser(prog="stop_gate.py", description="Exit 0: the coordinator may stop. Exit 2: eligible work remains.")
    add_arguments(p)
    return run(p.parse_args(argv), **kw)


if __name__ == "__main__":
    raise SystemExit(main())
