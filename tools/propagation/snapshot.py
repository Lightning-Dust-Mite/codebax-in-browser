"""Fail-closed adapter from trusted GitHub and owner-gate READ snapshots to the exact-head decision state (CIB-158, DESIGN-NOTE
sections 5, 6, 10).

What this is: `build_state` takes an injected, read-only `Reader` (five methods that return the JSON the GitHub REST API and the
owner gate already
print) and turns it into the normalised state that `exact_head_gate.decide` evaluates; `evaluate` runs both and returns one
Decision. Everything
that cannot be established from the snapshots becomes a refusal (a BLOCKED Decision), never a guess.

What this is NOT: it has no transport. The only readers in this module are `FakeReader` (recorded JSON for offline tests) and
`RealReader` (a stub
that always refuses). There is no network, subprocess, environment or file access here, and nothing writes: it cannot label,
comment, dispatch,
approve or merge. Standard library only.

Consistency rules (every one tested):
- the PR is read twice, before and after every other read, and head, base and state must be identical both times (a head that moved
  while the
  snapshot was taken is refused);
- the base branch tip is read separately, and the head must contain it (`behind_by == 0`) for the review to count as covering the
  current base;
- check runs count only when produced by the GitHub Actions app, are matched to the exact head SHA, and a name that appears with different
  conclusions is not SUCCESS;
- a review line counts only from a trusted commenter, for the exact head, and the LATEST such comment for the head decides;
- the owner-gate record must describe the same repository, head and base branch, and its own dimensions and denies are taken as printed;
- the label actor is the actor of the latest `labeled` event for that label with no later `unlabeled`; an unknown actor is kept as
  "unknown",
  which no policy trusts.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any, Protocol

import exact_head_gate as gate

REVIEW_LINE = re.compile(
    r"^OWNER-MERGE-REVIEW head=(?P<head>[0-9a-f]{40}) verdict=(?P<verdict>[A-Z]+) blocking=(?P<blocking>\d+) "
    r"reviewer=(?P<reviewer>[A-Za-z0-9._-]+)\s*$",
    re.MULTILINE,
)
TRUSTED_CHECK_APP = "github-actions"
MERGEABLE_MAP = {True: "MERGEABLE", False: "CONFLICTING", None: "UNKNOWN"}


class SnapshotError(RuntimeError):
    """The snapshots do not establish a consistent state: no decision can be made from them."""


class Reader(Protocol):
    """Five read-only calls. A real implementation wraps authenticated API reads; this module never constructs one."""

    def pull(self, repo: str, number: int) -> Mapping[str, Any]: ...  # GET /repos/{repo}/pulls/{number}
    def branch_tip(self, repo: str, branch: str) -> str: ...  # GET /repos/{repo}/git/ref/heads/{branch} -> object.sha
    def behind_by(self, repo: str, base: str, head_sha: str) -> int: ...  # GET /repos/{repo}/compare/{base}...{head} -> behind_by
    def check_runs(self, repo: str, sha: str) -> Mapping[str, Any]: ...  # GET /repos/{repo}/commits/{sha}/check-runs
    def comments(self, repo: str, number: int) -> Iterable[Mapping[str, Any]]: ...  # GET /repos/{repo}/issues/{number}/comments
    def label_events(self, repo: str, number: int) -> Iterable[Mapping[str, Any]]: ...  # GET /repos/{repo}/issues/{number}/events
    def gate(self, repo: str, number: int) -> Mapping[str, Any]: ...  # owner-merge-gate.py check --pr N (JSON as printed)


@dataclass
class FakeReader:
    """Offline reader over recorded JSON. `pulls` may hold several snapshots per PR to simulate a head that moves between reads."""

    pulls: list = field(default_factory=list)
    tips: dict = field(default_factory=dict)
    behind: int = 0
    runs: Mapping[str, Any] = field(default_factory=lambda: {"check_runs": []})
    issue_comments: list = field(default_factory=list)
    events: list = field(default_factory=list)
    gate_record: Mapping[str, Any] = field(default_factory=dict)
    calls: list = field(default_factory=list)

    def pull(self, repo: str, number: int) -> Mapping[str, Any]:
        self.calls.append("pull")
        return self.pulls.pop(0) if len(self.pulls) > 1 else self.pulls[0]

    def branch_tip(self, repo: str, branch: str) -> str:
        self.calls.append("branch_tip")
        return self.tips[branch]

    def behind_by(self, repo: str, base: str, head_sha: str) -> int:
        self.calls.append("behind_by")
        return self.behind

    def check_runs(self, repo: str, sha: str) -> Mapping[str, Any]:
        self.calls.append("check_runs")
        return self.runs

    def comments(self, repo: str, number: int) -> Iterable[Mapping[str, Any]]:
        self.calls.append("comments")
        return self.issue_comments

    def label_events(self, repo: str, number: int) -> Iterable[Mapping[str, Any]]:
        self.calls.append("label_events")
        return self.events

    def gate(self, repo: str, number: int) -> Mapping[str, Any]:
        self.calls.append("gate")
        return self.gate_record


class RealReader:
    """Stub. A real reader needs an owner-authorised, separately reviewed change (credentials, network). Every call refuses."""

    def _no(self, *_a: object, **_k: object) -> Any:
        raise SnapshotError("no real reader is connected: GitHub is not read from this module")

    pull = branch_tip = behind_by = check_runs = comments = label_events = gate = _no


def _str(x: object, what: str) -> str:
    if not isinstance(x, str) or not x:
        raise SnapshotError(f"{what} is missing or not text")
    return x


def _pull_facts(p: object) -> dict:
    if not isinstance(p, Mapping):
        raise SnapshotError("the pull request snapshot is not a mapping")
    head, base = p.get("head"), p.get("base")
    if not isinstance(head, Mapping) or not isinstance(base, Mapping):
        raise SnapshotError("the pull request snapshot has no head or base")
    head_repo = head.get("repo") if isinstance(head.get("repo"), Mapping) else None
    base_repo = base.get("repo") if isinstance(base.get("repo"), Mapping) else None
    user = p.get("user")
    mergeable = p.get("mergeable")
    return {
        "number": p.get("number"),
        "head": head.get("sha"),
        "head_repo": head_repo.get("full_name") if head_repo else None,  # None for a deleted fork: refused downstream
        "repo": base_repo.get("full_name") if base_repo else None,
        "target": base.get("ref"),
        "draft": p.get("draft"),
        "merged": p.get("merged"),
        "state": p.get("state"),
        "author": user.get("login") if isinstance(user, Mapping) else None,
        "mergeable": MERGEABLE_MAP.get(mergeable, "UNKNOWN") if isinstance(mergeable, (bool, type(None))) else "UNKNOWN",
        "labels": [x.get("name") for x in p.get("labels", []) if isinstance(x, Mapping)] if isinstance(p.get("labels"), list) else None,
    }


def _label_actors(events: Iterable[Mapping[str, Any]], names: list[str]) -> list[dict]:
    """Per current label: the actor of its latest `labeled` event; after a later `unlabeled` the actor is unknown (not trusted)."""
    latest: dict[str, str] = {}
    for ev in events:
        if not isinstance(ev, Mapping) or ev.get("event") not in ("labeled", "unlabeled"):
            continue
        label = ev.get("label")
        name = label.get("name") if isinstance(label, Mapping) else None
        if not isinstance(name, str):
            continue
        actor = ev.get("actor")
        login = actor.get("login") if isinstance(actor, Mapping) else None
        latest[name] = login if ev["event"] == "labeled" and isinstance(login, str) and login else "unknown"
    return [{"name": n, "actor": latest.get(n, "unknown")} for n in names if isinstance(n, str)]


def _checks(runs: Mapping[str, Any], head: str) -> dict:
    items = runs.get("check_runs") if isinstance(runs, Mapping) else None
    if not isinstance(items, list):
        raise SnapshotError("the check-runs snapshot has no check_runs list")
    results: dict[str, str] = {}
    for cr in items:
        if not isinstance(cr, Mapping):
            continue
        app = cr.get("app")
        if not isinstance(app, Mapping) or app.get("slug") != TRUSTED_CHECK_APP:
            continue  # a check produced by another app is not evidence
        if cr.get("head_sha") not in (None, head):
            raise SnapshotError("a check run is for another head")
        name = cr.get("name")
        if not isinstance(name, str):
            continue
        value = (
            str(cr.get("conclusion") or cr.get("status") or "UNKNOWN").upper()
            if cr.get("status") == "completed"
            else str(cr.get("status") or "UNKNOWN").upper()
        )
        # one name with two different outcomes is never SUCCESS
        results[name] = value if name not in results or results[name] == value else "CONFLICTING"
    return {"head": head, "results": results}


def _review(comments: Iterable[Mapping[str, Any]], head: str, trusted: frozenset[str], base_tip: str, covers_base: bool) -> dict | None:
    chosen: dict | None = None
    for c in comments:  # comments arrive oldest first; the latest line for this exact head decides
        if not isinstance(c, Mapping) or not isinstance(c.get("body"), str):
            continue
        user = c.get("user")
        if not isinstance(user, Mapping) or user.get("login") not in trusted:
            continue
        for m in REVIEW_LINE.finditer(c["body"]):
            if m.group("head") == head:
                chosen = {
                    "head": head,
                    "base_tip": base_tip if covers_base else "unbound",
                    "verdict": m.group("verdict"),
                    "blocking": int(m.group("blocking")),
                    "reviewer": m.group("reviewer"),
                }
    return chosen


def _gate(raw: Mapping[str, Any], repo: str, head: str, base_branch: str, base_tip: str) -> dict | None:
    if not isinstance(raw, Mapping) or not raw:
        return None
    dec = raw.get("decision")
    dims = dec.get("dimensions") if isinstance(dec, Mapping) else None
    if raw.get("repo") != repo or raw.get("head") != head or raw.get("base") != base_branch or not isinstance(dims, Mapping):
        raise SnapshotError("the owner-gate record is for another repository, head or base branch, or is malformed")
    return {
        "repo": repo,
        "base_policy": raw.get("base_policy"),
        "head": head,
        "base_tip": base_tip,  # the gate names the branch; the tip is the one read in this same snapshot
        "verdict": raw.get("verdict"),
        "merge_eligibility": dims.get("GITHUB_MERGE_ELIGIBILITY"),
        "denies": dec.get("denies"),
    }


def build_state(
    reader: Reader, repo: str, number: int, trusted_commenters: frozenset[str], required_checks: tuple[str, ...] = gate.MINIMUM_CHECKS
) -> dict:
    """The normalised state for `exact_head_gate.decide`, or SnapshotError. Reads the PR before and after everything else."""
    first = _pull_facts(reader.pull(repo, number))
    if first["number"] != number or not gate._sha(first["head"]):
        raise SnapshotError("the pull request snapshot is for another number or has no valid head SHA")
    target, head = _str(first["target"], "base branch"), first["head"]
    base_tip = reader.branch_tip(repo, target)
    if not gate._sha(base_tip):
        raise SnapshotError("the base branch tip is not a full SHA")
    behind = reader.behind_by(repo, target, head)
    if not isinstance(behind, int) or isinstance(behind, bool) or behind < 0:
        raise SnapshotError("behind_by is not a non-negative integer")
    checks = _checks(reader.check_runs(repo, head), head)
    review = _review(reader.comments(repo, number), head, trusted_commenters, base_tip, covers_base=behind == 0)
    labels = _label_actors(reader.label_events(repo, number), first["labels"] if first["labels"] is not None else [])
    gate_rec = _gate(reader.gate(repo, number), repo, head, target, base_tip)
    second = _pull_facts(reader.pull(repo, number))
    if second != first:
        raise SnapshotError("the pull request changed while the snapshot was being read")
    state = dict(first)
    state.update(
        {
            "base_tip": base_tip,
            "labels": labels,
            "required_checks": list(required_checks),
            "checks": checks,
            "review": review,
            "gate": gate_rec,
        }
    )
    return state


def evaluate(
    reader: Reader,
    repo: str,
    number: int,
    policy: gate.Policy,
    trusted_commenters: frozenset[str],
    handed_off: Iterable[str] = (),
    required_checks: tuple[str, ...] = gate.MINIMUM_CHECKS,
) -> gate.Decision:
    """Snapshot, normalise, decide. Any reader failure or inconsistency is a BLOCKED decision carrying the reason; this never raises."""
    try:
        state = build_state(reader, repo, number, trusted_commenters, required_checks)
    except SnapshotError as e:
        return gate.Decision(gate.BLOCKED, (f"no consistent snapshot: {e}"[:200],))
    except Exception as e:  # noqa: BLE001 - any reader failure is a refusal, never a crash of the agent
        return gate.Decision(gate.BLOCKED, (f"the reader failed ({type(e).__name__})",))
    return gate.decide(state, policy, handed_off)
