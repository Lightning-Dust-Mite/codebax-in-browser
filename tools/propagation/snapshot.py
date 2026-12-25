"""Fail-closed adapter from trusted GitHub and owner-gate READ snapshots to the exact-head decision state (CIB-158, DESIGN-NOTE
sections 5, 6, 10).

What this is: `build_state` takes an injected, read-only `Reader` (calls that return the JSON the GitHub REST API and the owner
gate already
print) and turns it into the normalised state that `exact_head_gate.decide` evaluates; `evaluate` runs both and returns one Decision.
Everything that cannot be established from the snapshots becomes a refusal (a BLOCKED Decision), never a guess.

What this is NOT: it has no transport. The only readers here are `FakeReader` (recorded JSON for offline tests) and `RealReader`
(a stub that
always refuses). There is no network, subprocess, environment or file access, and nothing writes: it cannot label, comment,
dispatch, approve
or merge. Standard library only.

Reader contract (a future real reader must satisfy it before it can be enabled): every list-valued call returns `{"items": [...],
"complete": True}` after FULL pagination (a page limit or an error is `complete: False`, never a short list); items carry unique
integer `id`s
(the adapter orders by `id`, never by list position); check runs carry `total_count`; every call is an authenticated read of the
repository
named in the call.

BASE ATTESTATION (one mode, no weaker option). The exact reviewed BASE SHA must be proven, or the decision is never ELIGIBLE: the
review line must
carry `base=<sha>` and the owner-gate record `base_sha`, both equal to the pinned base tip. The ordinary `OWNER-MERGE-REVIEW` line
and the gate
JSON of today name the head and the base BRANCH only, so against real data this adapter reports STALE_BASE / BLOCKED until those
schemas carry
the base SHA: that missing contract is documented here instead of being guessed from ancestry. (`behind_by` against the pinned SHA
is still read
and must be 0, as a necessary condition, never as proof of what was reviewed.)

Consistency rules (every one tested):
- the PR is read before and after every other read and must be identical; the base tip is read first and again at the end and must
  not move;
  label events are re-read at the end and must give the same actors;
- check runs count only from the GitHub Actions app, must carry the exact head SHA, count only when `completed` with a known
  conclusion, are
  matched against `total_count`, and a REQUIRED check additionally needs workflow provenance (its run belongs to this repository
  and to the
  expected workflow file for this exact head), else it is UNATTESTED; a name with different outcomes is never SUCCESS;
- a review line counts only from a trusted commenter (a frozenset, never a string) who is not the PR author; comments are ordered
  by `id`; the
  latest trusted comment decides; an unparseable `OWNER-MERGE-REVIEW` line, or one comment holding different verdicts for the
  head, is a non-PASS
  record;
- labels must be present and well formed (an incomplete list is refused, but a recognisable hold in it still HOLDS the PR); a
  label's actor is
  the actor of its latest `labeled` event (by event `id`) with no later `unlabeled`; an unknown actor is "unknown", which no
  policy trusts;
- `mergeable` is MERGEABLE only when GitHub says so and `mergeable_state` is clean (or has_hooks).
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from types import MappingProxyType
from typing import Any, Protocol

import exact_head_gate as gate

REVIEW_LOOSE = re.compile(r"^\s*>?\s*OWNER-MERGE-REVIEW\b", re.MULTILINE)
REVIEW_LINE = re.compile(
    r"^OWNER-MERGE-REVIEW head=(?P<head>[0-9a-f]{40}) verdict=(?P<verdict>[A-Z]+) blocking=(?P<blocking>\d{1,6}) "
    r"reviewer=(?P<reviewer>[A-Za-z0-9._-]+)(?: base=(?P<base>[0-9a-f]{40}))?\s*$",
    re.MULTILINE,
)
TRUSTED_CHECK_APP = "github-actions"
CONCLUSIONS = ("success", "failure", "neutral", "cancelled", "skipped", "timed_out", "action_required", "stale")
REQUIRED_WORKFLOWS: Mapping[str, str] = MappingProxyType(
    {"checks": ".github/workflows/ci.yml", "real-chrome": ".github/workflows/chrome-e2e.yml"}
)
RUN_URL = re.compile(r"^https://github\.com/(?P<repo>[^/]+/[^/]+)/actions/runs/(?P<run>\d+)(?:/|$)")
CLEAN_STATES = ("clean", "has_hooks")
EVENT_PR = "pull_request"
EVENT_DISPATCH = "workflow_dispatch"  # accepted only from a caller-named dispatch actor on the PR's own head branch (see _provenance)
# Per required check: the files and trees whose content decides its verdict. Each must be byte-identical at the pinned base tip and at the
# head, or the check is UNATTESTED (a PR that edits its own harness, workflow or lockfile is not evidence about itself).
REQUIRED_PATHS: Mapping[str, tuple[str, ...]] = MappingProxyType(
    {
        # Everything ci.yml runs as the verifier outside the PR's own product code: the workflow, the install and lint configuration, the
        # workspace manifests and build config, and every tools/ tree it invokes (tools/scorer, tools/panel-driver, tools/campaign, ...).
        # A path ABSENT at both refs is identical (readers return ABSENT); present at one only is a difference.
        "checks": (
            ".github/workflows/ci.yml",
            "package.json",
            "pnpm-lock.yaml",
            "pnpm-workspace.yaml",
            ".npmrc",
            ".pnpmfile.cjs",
            "biome.json",
            "biome.jsonc",
            ".pnpmfile.mjs",
            "pyproject.toml",
            "ruff.toml",
            ".ruff.toml",
            "pyrightconfig.json",
            "apps/extension/package.json",
            "apps/extension/wxt.config.ts",
            "apps/extension/tsconfig.json",
            "apps/extension/py-engine.lock.json",
            "apps/extension/scripts",
            "apps/extension/src/gates",
            "apps/extension/src/defShard.ts",
            "apps/extension/src/indexer/py/pyWorkerFiles.ts",
            "apps/extension/src/indexer/ts/host.ts",
            "apps/extension/src/indexer/ts/libCodec.ts",
            "apps/extension/src/indexer/ts/libSet.ts",
            "apps/extension/src/indexer/ts/projects.ts",
            "apps/extension/vitest.config.ts",
            "apps/extension/vitest.config.mts",
            "apps/extension/vitest.config.cts",
            "apps/extension/vitest.config.js",
            "apps/extension/vitest.config.mjs",
            "apps/extension/vitest.config.cjs",
            "apps/extension/vite.config.ts",
            "apps/extension/vite.config.mts",
            "apps/extension/vite.config.cts",
            "apps/extension/vite.config.js",
            "apps/extension/vite.config.mjs",
            "apps/extension/vite.config.cjs",
            "apps/extension/vitest.workspace.ts",
            "apps/extension/vitest.workspace.js",
            "vitest.config.ts",
            "vitest.workspace.ts",
            "tools/bench",
            "tools/pyright-browser",
            "tools/quality-gates",
            "tools/tooling-checks",
            "tools/scorer",
            "tools/panel-driver",
            "tools/campaign",
        ),
        "real-chrome": (
            ".github/workflows/chrome-e2e.yml",
            "tools/chrome-e2e",
            "package.json",
            "pnpm-lock.yaml",
            "pnpm-workspace.yaml",
            ".npmrc",
            ".pnpmfile.cjs",
            ".pnpmfile.mjs",
            # the build it runs chains wxt build, copyPyEngine, thirdPartyNotices and the manifest/size/offscreen gates in scripts/
            "apps/extension/package.json",
            "apps/extension/wxt.config.ts",
            "apps/extension/tsconfig.json",
            "apps/extension/py-engine.lock.json",
            "apps/extension/scripts",
            "apps/extension/src/gates",
            "apps/extension/src/defShard.ts",
            "apps/extension/src/indexer/py/pyWorkerFiles.ts",
            "apps/extension/src/indexer/ts/host.ts",
            "apps/extension/src/indexer/ts/libCodec.ts",
            "apps/extension/src/indexer/ts/libSet.ts",
            "apps/extension/src/indexer/ts/projects.ts",
        ),
    }
)


ABSENT = "absent"  # what a reader returns from file_sha for a path that does not exist at that ref
UTC_STAMP = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ")  # GitHub's own form: compared as text only when BOTH sides have it
BASE_CHANGE_EVENTS = frozenset({"base_ref_changed", "automatic_base_change_succeeded"})


class SnapshotError(RuntimeError):
    """The snapshots do not establish a consistent state: no decision can be made from them."""


class HoldSeen(SnapshotError):
    """The snapshot is incomplete, but it already shows a hold: the PR is held whatever else is missing."""

    def __init__(self, holds: list[str]):
        super().__init__("an incomplete snapshot that already shows a hold")
        self.holds = holds


class Reader(Protocol):
    """Read-only calls. A real implementation wraps authenticated API reads with full pagination; this module never constructs one."""

    def pull(self, repo: str, number: int) -> Mapping[str, Any]: ...  # GET /repos/{repo}/pulls/{number}
    def branch_tip(self, repo: str, branch: str) -> str: ...  # GET /repos/{repo}/git/ref/heads/{branch} -> object.sha
    def behind_by(self, repo: str, base_sha: str, head_sha: str) -> int: ...  # GET /repos/{repo}/compare/{base_sha}...{head_sha}
    def check_runs(self, repo: str, sha: str) -> Mapping[str, Any]: ...  # GET /repos/{repo}/commits/{sha}/check-runs (total_count)
    def workflow_run(self, repo: str, run_id: int) -> Mapping[str, Any]: ...  # GET /repos/{repo}/actions/runs/{run_id}
    def file_sha(self, repo: str, ref: str, path: str) -> str: ...  # blob or tree sha of `path` at `ref` (git trees API); ABSENT if none
    def run_base(self, repo: str, run_id: int) -> Mapping[str, Any]: ...  # authenticated run-bound {head_sha, base_sha, base_ref}
    def comments(self, repo: str, number: int) -> Mapping[str, Any]: ...  # {"items": issue comments, "complete": bool}
    def label_events(self, repo: str, number: int) -> Mapping[str, Any]: ...  # {"items": issue events, "complete": bool}
    def gate(self, repo: str, number: int) -> Mapping[str, Any]: ...  # owner-merge-gate.py check --pr N (JSON as printed)


@dataclass
class FakeReader:
    """Offline reader over recorded JSON. `pulls` may hold several snapshots to simulate a PR that moves between reads; a branch in `tips`
    may
    be a list to simulate a base branch that moves; `events` may be a list of pages to simulate events that change between reads."""

    pulls: list = field(default_factory=list)
    tips: dict = field(default_factory=dict)
    behind: int = 0
    runs: Mapping[str, Any] = field(default_factory=lambda: {"total_count": 0, "check_runs": []})
    workflows: dict = field(default_factory=dict)
    file_shas: dict = field(default_factory=dict)
    run_bases: dict = field(default_factory=dict)
    issue_comments: Mapping[str, Any] = field(default_factory=lambda: {"items": [], "complete": True})
    events: Any = field(default_factory=lambda: {"items": [], "complete": True})
    gate_record: Mapping[str, Any] = field(default_factory=dict)
    calls: list = field(default_factory=list)

    def pull(self, repo: str, number: int) -> Mapping[str, Any]:
        self.calls.append("pull")
        return self.pulls.pop(0) if len(self.pulls) > 1 else self.pulls[0]

    def branch_tip(self, repo: str, branch: str) -> str:
        self.calls.append("branch_tip")
        tip = self.tips[branch]
        if isinstance(tip, list):
            return tip.pop(0) if len(tip) > 1 else tip[0]
        return tip

    def behind_by(self, repo: str, base_sha: str, head_sha: str) -> int:
        self.calls.append("behind_by")
        return self.behind

    def check_runs(self, repo: str, sha: str) -> Mapping[str, Any]:
        self.calls.append("check_runs")
        return self._next(self.runs)

    @staticmethod
    def _next(value: Any) -> Any:
        """A list is a sequence of snapshots (each call returns the next, the last repeats); anything else is returned as is."""
        if isinstance(value, list):
            return value.pop(0) if len(value) > 1 else value[0]
        return value

    def workflow_run(self, repo: str, run_id: int) -> Mapping[str, Any]:
        self.calls.append("workflow_run")
        return self.workflows.get(run_id, {})

    def file_sha(self, repo: str, ref: str, path: str) -> str:
        self.calls.append("file_sha")
        return self.file_shas[(ref, path)]  # an unconfigured path raises: a test that forgets to set it proves nothing

    def run_base(self, repo: str, run_id: int) -> Mapping[str, Any]:
        self.calls.append("run_base")
        return self.run_bases[run_id]  # an unconfigured run raises: a test that forgets to set it proves nothing

    def comments(self, repo: str, number: int) -> Mapping[str, Any]:
        self.calls.append("comments")
        return self._next(self.issue_comments)

    def label_events(self, repo: str, number: int) -> Mapping[str, Any]:
        self.calls.append("label_events")
        return self._next(self.events)

    def gate(self, repo: str, number: int) -> Mapping[str, Any]:
        self.calls.append("gate")
        return self._next(self.gate_record)


class RealReader:
    """Stub. A real reader needs an owner-authorised, separately reviewed change (credentials, network). Every call refuses."""

    def _no(self, *_a: object, **_k: object) -> Any:
        raise SnapshotError("no real reader is connected: GitHub is not read from this module")

    pull = branch_tip = behind_by = check_runs = workflow_run = file_sha = run_base = comments = label_events = gate = _no


def _str(x: object, what: str) -> str:
    if not isinstance(x, str) or not x:
        raise SnapshotError(f"{what} is missing or not text")
    return x


def _ordered(page: object, what: str) -> list[Mapping[str, Any]]:
    """The items of a fully paginated list, ordered by their integer `id`. Missing, non-integer or duplicate ids are refused: list order is
    never trusted to mean time."""
    if not isinstance(page, Mapping) or page.get("complete") is not True or not isinstance(page.get("items"), list):
        raise SnapshotError(f"the {what} snapshot is incomplete (not fully paginated) or malformed")
    items = page["items"]
    ids = []
    for it in items:
        i = it.get("id") if isinstance(it, Mapping) else None
        if not isinstance(i, int) or isinstance(i, bool):
            raise SnapshotError(f"an item of the {what} snapshot has no integer id")
        ids.append(i)
    if len(set(ids)) != len(ids):
        raise SnapshotError(f"the {what} snapshot has duplicate ids")
    return sorted(items, key=lambda it: it["id"])


def _label_names(raw: object) -> list[str]:
    """The label names of the PR snapshot. A missing or malformed list cannot show that no hold exists, so it is refused; a hold that is
    recognisable in what IS readable still holds the PR."""
    entries = raw if isinstance(raw, list) else []
    names = [e.get("name") for e in entries if isinstance(e, Mapping) and isinstance(e.get("name"), str) and e.get("name")]
    if isinstance(raw, list) and len(names) == len(entries):
        return names
    visible = [str(e.get("name")) if isinstance(e, Mapping) else str(e) for e in entries]
    holds = [n for n in visible if any(k in gate._hold_key(n) for k in gate._HOLD_KEYS)]
    if holds:
        raise HoldSeen(holds)
    raise SnapshotError("the label list is missing or malformed: the absence of a hold cannot be established")


def _mergeable(p: Mapping[str, Any]) -> str:
    m, state = p.get("mergeable"), p.get("mergeable_state")
    if m is True and state in CLEAN_STATES:
        return "MERGEABLE"
    if m is False or state == "dirty":
        return "CONFLICTING"
    return "UNKNOWN"


def _pull_facts(p: object) -> dict:
    if not isinstance(p, Mapping):
        raise SnapshotError("the pull request snapshot is not a mapping")
    head, base = p.get("head"), p.get("base")
    if not isinstance(head, Mapping) or not isinstance(base, Mapping):
        raise SnapshotError("the pull request snapshot has no head or base")
    head_repo = head.get("repo") if isinstance(head.get("repo"), Mapping) else None
    base_repo = base.get("repo") if isinstance(base.get("repo"), Mapping) else None
    user = p.get("user")
    return {
        "number": p.get("number"),
        "head": head.get("sha"),
        "head_repo": head_repo.get("full_name") if head_repo else None,  # None for a deleted fork: refused downstream
        "repo": base_repo.get("full_name") if base_repo else None,
        "target": base.get("ref"),
        "head_ref": head.get("ref"),
        "draft": p.get("draft"),
        "merged": p.get("merged"),
        "state": p.get("state"),
        "author": user.get("login") if isinstance(user, Mapping) else None,
        "mergeable": _mergeable(p),
        "label_names": _label_names(p.get("labels")),
    }


def _base_changed_at(page: object) -> str | None:
    """created_at of the latest `base_ref_changed` event; one without a timestamp is refused (run order cannot be proved)."""
    latest: str | None = None
    for ev in _ordered(page, "label events"):
        if ev.get("event") not in BASE_CHANGE_EVENTS:
            continue
        created = ev.get("created_at")
        if not isinstance(created, str) or UTC_STAMP.fullmatch(created) is None:
            raise SnapshotError("a base-change event has no UTC timestamp")
        latest = created if latest is None or created > latest else latest
    return latest


def _label_actors(page: object, names: list[str]) -> list[dict]:
    """Per current label: the actor of its latest `labeled` event (by id); after a later `unlabeled` the actor is unknown (not trusted)."""
    applied: dict[str, bool] = {}  # per label: is the LATEST event a `labeled`? (independent of whether the actor is known)
    actors: dict[str, str] = {}
    for ev in _ordered(page, "label events"):
        if ev.get("event") not in ("labeled", "unlabeled"):
            continue
        label = ev.get("label")
        name = label.get("name") if isinstance(label, Mapping) else None
        if not isinstance(name, str):
            continue
        actor = ev.get("actor")
        login = actor.get("login") if isinstance(actor, Mapping) else None
        applied[name] = ev["event"] == "labeled"
        actors[name] = login if applied[name] and isinstance(login, str) and login else "unknown"
    if {n for n, on in applied.items() if on} - set(names):  # an applied label (attributed or not) that the snapshot lacks: inconsistent
        raise SnapshotError("the label events show an applied label that the pull request snapshot does not list")
    return [{"name": n, "actor": actors.get(n, "unknown")} for n in names]


@dataclass(frozen=True)
class _Ctx:
    reader: Reader
    repo: str
    head: str
    tip: str
    head_ref: str
    author: str
    dispatch_actors: frozenset[str]
    workflows: Mapping[str, str]
    number: int
    target: str
    base_changed_at: str | None = (
        None  # created_at of the latest `base_ref_changed` event on the PR; a run older than it tested another base
    )


def _checks(ctx: _Ctx, runs: Mapping[str, Any], required: tuple[str, ...]) -> dict:
    head = ctx.head
    items = runs.get("check_runs") if isinstance(runs, Mapping) else None
    total = runs.get("total_count") if isinstance(runs, Mapping) else None
    if not isinstance(items, list) or isinstance(total, bool) or not isinstance(total, int) or total != len(items):
        raise SnapshotError("the check-runs snapshot is malformed or truncated (total_count does not equal the runs listed)")
    results: dict[str, str] = {}
    for cr in items:
        if not isinstance(cr, Mapping):
            raise SnapshotError("a check run is not a mapping")
        app = cr.get("app")
        if not isinstance(app, Mapping) or app.get("slug") != TRUSTED_CHECK_APP:
            continue  # a check produced by another app is not evidence
        if cr.get("head_sha") != head:
            raise SnapshotError("a check run does not carry the exact head SHA")
        name = cr.get("name")
        if not isinstance(name, str) or not name:
            raise SnapshotError("a check run has no name")
        if cr.get("status") != "completed":
            value = "NOT_COMPLETED"
        elif cr.get("conclusion") in CONCLUSIONS:
            value = str(cr["conclusion"]).upper()
        else:
            value = "UNKNOWN_CONCLUSION"
        if value == "SUCCESS" and name in required:
            value = _provenance(ctx, cr, name)
        # one name with two different outcomes is never SUCCESS
        results[name] = value if name not in results or results[name] == value else "CONFLICTING"
    return {"head": head, "results": results}


def _provenance(ctx: _Ctx, cr: Mapping[str, Any], name: str) -> str:
    """A required check is SUCCESS only if its run belongs to this repository, to the expected workflow file, for this exact head, was
    triggered by a pull request (or, only when the caller names the dispatch actors, by one of them on the PR's own head branch and never by
    the PR author), and every file that decides the check's verdict is identical at the pinned base tip and at the head."""
    workflow = ctx.workflows.get(name)
    url = cr.get("details_url")
    m = RUN_URL.match(url) if isinstance(url, str) else None
    if workflow is None or m is None or m.group("repo") != ctx.repo:
        return "UNATTESTED"
    run = ctx.reader.workflow_run(ctx.repo, int(m.group("run")))
    repository = run.get("repository") if isinstance(run, Mapping) else None
    if (
        not isinstance(run, Mapping)
        or str(run.get("path")).split("@")[0] != workflow  # the API appends the ref: ".github/workflows/ci.yml@refs/pull/7/merge"
        or run.get("head_sha") != ctx.head
        or not isinstance(repository, Mapping)
        or repository.get("full_name") != ctx.repo
        or run.get("status") != "completed"
        or run.get("conclusion") != "success"
    ):
        return "UNATTESTED"
    # Every accepted run, whatever its trigger, must have STARTED after the PR's latest base change and must carry run-bound evidence of the
    # exact head and the exact pinned base tip it tested (the run API alone cannot say which base a run saw: that comes from the run's own
    # authenticated provenance, via reader.run_base; a reader that cannot supply it makes the evidence UNATTESTED).
    created = run.get("created_at")
    if (
        not isinstance(created, str)
        or UTC_STAMP.fullmatch(created) is None
        or (ctx.base_changed_at is not None and created <= ctx.base_changed_at)
    ):
        return "UNATTESTED"
    event = run.get("event")
    if event == EVENT_DISPATCH:
        # Both the dispatching identity and the run's actor must be a caller-named dispatcher, never the PR author, on the PR's own branch.
        for who in (run.get("triggering_actor"), run.get("actor")):
            login = who.get("login") if isinstance(who, Mapping) else None
            if not isinstance(login, str) or login not in ctx.dispatch_actors or login.casefold() == ctx.author.casefold():
                return "UNATTESTED"
        if run.get("head_branch") != ctx.head_ref:
            return "UNATTESTED"
    elif event == EVENT_PR:
        prs = run.get("pull_requests")  # exactly this PR, by number
        if (
            not isinstance(prs, list)
            or len(prs) != 1
            or not isinstance(prs[0], Mapping)
            or prs[0].get("number") != ctx.number
            or isinstance(prs[0].get("number"), bool)
            or not isinstance(prs[0].get("base"), Mapping)
            or prs[0]["base"].get("ref") != ctx.target
        ):
            return "UNATTESTED"
    else:
        return "UNATTESTED"
    bound = ctx.reader.run_base(ctx.repo, int(m.group("run")))
    if (
        not isinstance(bound, Mapping)
        or bound.get("head_sha") != ctx.head
        or bound.get("base_sha") != ctx.tip
        or (event == EVENT_DISPATCH and bound.get("base_ref") != ctx.target)
    ):
        return "UNATTESTED"
    for path in REQUIRED_PATHS.get(name, (workflow,)):
        at_tip, at_head = ctx.reader.file_sha(ctx.repo, ctx.tip, path), ctx.reader.file_sha(ctx.repo, ctx.head, path)
        if not isinstance(at_tip, str) or not at_tip or at_tip != at_head:
            return "UNATTESTED"
    return "SUCCESS"


def _review(page: object, head: str, trusted: frozenset[str], author: object, tip: str) -> dict | None:
    chosen: dict | None = None
    for c in _ordered(page, "comments"):  # by id: the latest trusted comment decides
        if not isinstance(c.get("body"), str):
            continue
        user = c.get("user")
        login = user.get("login") if isinstance(user, Mapping) else None
        if not isinstance(login, str) or login not in trusted:
            continue
        loose = len(REVIEW_LOOSE.findall(c["body"]))
        # ANY edited or untimestamped comment from a trusted commenter is a non-PASS record, marker or not: an edit could have removed the
        # marker of an older FAIL. A newer, unedited review comment supersedes it.
        edited = not isinstance(c.get("created_at"), str) or c.get("updated_at") != c.get("created_at")
        lines = [m for m in REVIEW_LINE.finditer(c["body"])]
        mine = [m for m in lines if m.group("head") == head]
        if edited:  # an edited (or untimestamped) review comment is not the record that was written: never PASS
            chosen = {"head": head, "base_tip": "unattested", "verdict": "EDITED", "blocking": None, "reviewer": None, "commenter": login}
            continue
        if loose > len(lines):  # an unparseable review line from a trusted commenter supersedes an older PASS
            chosen = {
                "head": head,
                "base_tip": "unattested",
                "verdict": "UNPARSEABLE",
                "blocking": None,
                "reviewer": None,
                "commenter": login,
            }
            continue  # terminal for this comment: a valid line beside a malformed one can never turn it back into PASS
        if not mine:
            continue
        verdicts = {(m.group("verdict"), m.group("blocking"), m.group("reviewer"), m.group("base")) for m in mine}
        m = mine[-1]
        self_review = isinstance(author, str) and login.casefold() == author.casefold()
        chosen = {
            "head": head,
            "base_tip": tip if m.group("base") == tip else "unattested",  # the reviewed base SHA must be stated, not inferred
            "verdict": "SELF_REVIEW" if self_review else ("CONFLICTING" if len(verdicts) > 1 else m.group("verdict")),
            "blocking": int(m.group("blocking")),
            "reviewer": m.group("reviewer"),
            "commenter": login,
        }
    return chosen


def _gate(raw: Mapping[str, Any], repo: str, head: str, base_branch: str, tip: str) -> dict | None:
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
        "base_tip": tip if raw.get("base_sha") == tip else "unattested",  # the gate must state the base SHA it evaluated
        "verdict": raw.get("verdict"),
        "merge_eligibility": dims.get("GITHUB_MERGE_ELIGIBILITY"),
        "denies": dec.get("denies"),
    }


def _check_commenters(trusted: object) -> frozenset[str]:
    if not isinstance(trusted, frozenset) or not trusted or not all(isinstance(x, str) and x for x in trusted):
        raise SnapshotError("trusted_commenters must be a non-empty frozenset of non-empty strings")
    return trusted


def _check_dispatch(actors: object, trusted: frozenset[str]) -> frozenset[str]:
    if not isinstance(actors, frozenset) or not all(isinstance(x, str) and x for x in actors):
        raise SnapshotError("dispatch_actors must be a frozenset of non-empty strings (empty: no dispatch run counts)")
    if {x.casefold() for x in actors} & {x.casefold() for x in trusted}:
        raise SnapshotError("dispatch actors overlap the trusted review commenters: the one who runs the check must not also review")
    return actors


def build_state(
    reader: Reader,
    repo: str,
    number: int,
    trusted_commenters: frozenset[str],
    required_checks: tuple[str, ...] = gate.MINIMUM_CHECKS,
    required_workflows: Mapping[str, str] = REQUIRED_WORKFLOWS,
    dispatch_actors: frozenset[str] = frozenset(),
) -> dict:
    """The normalised state for `exact_head_gate.decide`, or SnapshotError. Reads the PR, the base tip and the label events before and after
    everything else."""
    trusted = _check_commenters(trusted_commenters)
    first = _pull_facts(reader.pull(repo, number))
    if first["number"] != number or not gate._sha(first["head"]):
        raise SnapshotError("the pull request snapshot is for another number or has no valid head SHA")
    target, head, author = _str(first["target"], "base branch"), first["head"], first["author"]
    if isinstance(author, str) and author.casefold() in {t.casefold() for t in trusted}:
        raise SnapshotError("the PR author is among the trusted review commenters: a self-review is not independent evidence")
    tip = reader.branch_tip(repo, target)
    if not gate._sha(tip):
        raise SnapshotError("the base branch tip is not a full SHA")
    behind = reader.behind_by(repo, tip, head)  # against the pinned SHA, never the branch name
    if not isinstance(behind, int) or isinstance(behind, bool) or behind < 0:
        raise SnapshotError("behind_by is not a non-negative integer")

    ctx = _Ctx(
        reader,
        repo,
        head,
        tip,
        str(first.get("head_ref")),
        str(author),
        _check_dispatch(dispatch_actors, trusted),
        required_workflows,
        number,
        target,
    )

    def evidence() -> tuple[dict, dict | None, list, dict | None]:
        events = reader.label_events(repo, number)  # one page serves both the labels and the base-change time of this pass
        checks_ = _checks(replace(ctx, base_changed_at=_base_changed_at(events)), reader.check_runs(repo, head), tuple(required_checks))
        review_ = _review(reader.comments(repo, number), head, trusted, author, tip)
        labels_ = _label_actors(events, first["label_names"])
        gate_ = _gate(reader.gate(repo, number), repo, head, target, tip)
        if behind != 0:  # necessary, not sufficient: a head that does not contain the pinned tip cannot have been reviewed against it
            for rec in (review_, gate_):
                if rec is not None:
                    rec["base_tip"] = "unattested"
        return checks_, review_, labels_, gate_

    checks, review, labels, gate_rec = evidence()
    # The last reads are the PR facts (holds included) and the base tip: everything else is read again BEFORE them.
    if evidence() != (checks, review, labels, gate_rec):  # every sibling is read again: checks, review comments, label events, gate record
        raise SnapshotError("the checks, review, labels or gate record changed while the snapshot was being read")
    second = _pull_facts(reader.pull(repo, number))
    if second != first:
        raise SnapshotError("the pull request changed while the snapshot was being read")
    if reader.branch_tip(repo, target) != tip:
        raise SnapshotError("the base branch tip moved while the snapshot was being read")
    state = {k: v for k, v in first.items() if k != "label_names"}
    state.update(
        {
            "base_tip": tip,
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
    handed_off: Any = (),
    required_checks: tuple[str, ...] = gate.MINIMUM_CHECKS,
    required_workflows: Mapping[str, str] = REQUIRED_WORKFLOWS,
    dispatch_actors: frozenset[str] = frozenset(),
) -> gate.Decision:
    """Snapshot, normalise, decide. Any reader failure or inconsistency is a BLOCKED decision with the reason; this never raises. ELIGIBLE
    is only possible with a proven exact base SHA (see the module docstring); there is no weaker mode."""
    try:
        trusted = _check_commenters(trusted_commenters)
        if {x.casefold() for x in trusted} & {x.casefold() for x in policy.authors}:
            return gate.Decision(
                gate.BLOCKED, ("trusted commenters overlap the policy's authors: a self-review is not independent evidence",)
            )
        if isinstance(dispatch_actors, frozenset) and {str(x).casefold() for x in dispatch_actors} & {
            x.casefold() for x in policy.reviewers
        }:
            return gate.Decision(
                gate.BLOCKED, ("dispatch actors overlap the policy's reviewers: the one who runs the check must not review",)
            )
        state = build_state(reader, repo, number, trusted, required_checks, required_workflows, dispatch_actors)
    except HoldSeen as e:
        return gate.Decision(gate.HELD, tuple(f"hold label {h}"[:200] for h in e.holds))
    except SnapshotError as e:
        return gate.Decision(gate.BLOCKED, (f"no consistent snapshot: {e}"[:200],))
    except Exception as e:  # noqa: BLE001 - any reader failure is a refusal, never a crash of the agent
        return gate.Decision(gate.BLOCKED, (f"the reader failed ({type(e).__name__})",))
    return gate.decide(state, policy, handed_off)
