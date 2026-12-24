"""Version-propagation core (shadow mode, phase 1 of docs: design note "cross-version compatibility CI agent").

What this is: the deterministic, READ-ONLY part of the agent that keeps the downstream version branches (mvp-2.0, mvp-2.1, mvp-3.0) in
step with their source branch: detect what is behind, plan one wave per source tip (dedup key), judge holds and staleness, and keep a
durable append-only journal so a restarted process resumes without repeating an action.

What this is NOT: it never writes to git (no branch, no push, no merge), never comments, labels, merges, calls an API, reads a secret or
touches a workflow. The git adapter allows exactly three read-only commands. A merge is never an action of this module at any phase:
merges belong to the independent merger (Codex through the GitHub connector). `main`, release branches, tags and refs outside the DAG
are refused at planning.

Standard library only. Offline tests: test_propagation.py (real throwaway git repositories under a fresh temp directory).
"""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import re
import subprocess
import time
import uuid
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass

SHA40 = re.compile(r"^[0-9a-f]{40}$")
VERSION_BRANCH = re.compile(r"mvp-\d+\.\d+")  # always used with fullmatch (a trailing newline must not pass)
EXCLUDED_TARGETS = ("main", "master")

# ---- the version DAG -------------------------------------------------------------------------------------------------------------


class DagError(ValueError):
    """The DAG document could not be read exactly. Fail closed: nothing is planned from a document that is not understood."""


def parse_dag(text: str) -> dict[str, dict]:
    """Reads the fenced ```yaml block of docs/engineering/VERSION-DAG.md and returns {branch: {source_branch, branch_exists, kind}} for the
    nodes that are real release branches. A strict line reader (the document is machine-readable by design); anything unexpected raises."""
    if not isinstance(text, str):
        raise DagError("the DAG text is not a string")
    if "\t" in text.split("```yaml", 1)[-1].split("```", 1)[0]:
        raise DagError("a tab in the yaml block")
    blocks = re.findall(r"```yaml\n(.*?)\n```", text, re.S)
    if len(blocks) != 1:
        raise DagError(f"expected exactly one fenced yaml block, found {len(blocks)}")
    lines = blocks[0].split("\n")
    try:
        start = lines.index("nodes:")
    except ValueError as e:
        raise DagError("no `nodes:` section") from e
    nodes: dict[str, dict] = {}
    current: str | None = None
    for raw in lines[start + 1 :]:
        if raw.strip() == "" or raw.lstrip().startswith("#"):
            continue
        indent = len(raw) - len(raw.lstrip(" "))
        if indent == 0:
            if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]*:.*", raw):
                break  # a recognised top-level key ends the nodes section
            raise DagError(f"unexpected unindented line in the nodes block: {raw!r}")
        if indent == 2:
            node = re.fullmatch(r"  ([A-Za-z0-9._-]+):\s*(#.*)?", raw)
            if node is None:
                # a node header that is not well formed (odd characters, for example) must not silently attach its fields to the
                # previous node
                raise DagError(f"malformed node header: {raw!r}")
            current = str(node.group(1))
            if current in nodes:
                raise DagError(f"duplicate node {current!r}")
            nodes[current] = {}
            continue
        if current is None:
            raise DagError(f"unexpected line before the first node: {raw!r}")
        if indent in (1, 3):
            raise DagError(f"odd indentation: {raw!r}")
        stripped = raw.strip()
        read = re.match(r"(source_branch|branch_exists|kind|branch):", stripped)
        if indent == 4:
            if read:
                field = re.fullmatch(r'    (source_branch|branch_exists|kind|branch):\s*"?([A-Za-z0-9._-]+)"?\s*(#.*)?', raw)
                if field is None:
                    raise DagError(f"a field this module reads is malformed: {raw!r}")
                name = field.group(1)
                if name in nodes[current]:
                    raise DagError(f"duplicate field {name!r} in node {current!r}")
                nodes[current][name] = {"true": True, "false": False, "null": None}.get(field.group(2), field.group(2))
            # any other field at this level is not read by this module
        elif read:
            raise DagError(f"a field this module reads is mis-indented: {raw!r}")
        # deeper lines are the continuation of a nested value: not read
    release = {
        name: {
            "source_branch": spec.get("source_branch"),
            "branch_exists": spec.get("branch_exists") is True,
            "kind": spec.get("kind"),
        }
        for name, spec in nodes.items()
        if spec.get("kind") == "release_version" and VERSION_BRANCH.fullmatch(name)
    }
    if not release:
        raise DagError("no release_version node found")
    for name, spec in release.items():
        src = spec["source_branch"]
        if src is not None and src != "main" and src not in release:
            raise DagError(f"{name} names the unknown source branch {src!r}")
    return release


def downstream_targets(dag: Mapping[str, Mapping], source_branch: str) -> list[str]:
    """Existing release branches whose source is `source_branch`, in a stable order. The source itself and excluded refs never appear."""
    out = [
        name
        for name, spec in sorted(dag.items())
        if spec.get("source_branch") == source_branch
        and spec.get("branch_exists") is True
        and name not in EXCLUDED_TARGETS
        and VERSION_BRANCH.fullmatch(name)
    ]
    return out


# ---- the read-only git adapter ---------------------------------------------------------------------------------------------------


class ReadOnlyGit:
    """Exactly three read-only commands. Anything else is refused before a process is started."""

    ALLOWED = ("rev-parse", "merge-base", "rev-list")

    def __init__(self, repo: str, runner: Callable[..., subprocess.CompletedProcess] | None = None):
        self.repo = repo
        self._run = runner or subprocess.run

    def _git(self, *args: str) -> subprocess.CompletedProcess:
        if not args or args[0] not in self.ALLOWED:
            raise PermissionError(f"git {args[:1]} is not a read-only command of this module")
        return self._run(["git", "-C", self.repo, *args], capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=60)

    def tip(self, ref: str) -> str | None:
        """The 40-hex commit a ref names, or None when it does not exist. Tags and non-branch refs are not resolved here."""
        if not re.match(r"^[A-Za-z0-9._/-]+$", ref) or ref.startswith("refs/tags/"):
            return None
        r = self._git("rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}")
        out = r.stdout.strip()
        return out if r.returncode == 0 and SHA40.match(out) else None

    def is_ancestor(self, ancestor: str, descendant: str) -> bool:
        rc = self._git("merge-base", "--is-ancestor", ancestor, descendant).returncode
        if rc not in (0, 1):  # 1 means "not an ancestor"; anything else is an error and must not be read as "behind"
            raise RuntimeError(f"merge-base --is-ancestor failed with exit {rc}")
        return rc == 0

    def behind(self, target: str, source: str) -> int:
        """Commits reachable from `source` and not from `target`."""
        r = self._git("rev-list", "--count", f"{target}..{source}")
        if r.returncode != 0 or not r.stdout.strip().isdigit():
            raise RuntimeError("rev-list could not count")
        return int(r.stdout.strip())


# ---- plan keys, waves, staleness -------------------------------------------------------------------------------------------------


def plan_key(source_branch: str, source_sha: str, target: str, target_tip: str) -> str:
    """The dedup key of one unit of work: (source branch, source tip, target, target tip). Stable and printable. The target tip is part
    of the key on purpose: a plan made against target tip T1 is void once the target moved to T2 without containing the source, so the
    moved target is a NEW unit of work (fresh plan), never the old key reused as ALREADY_PLANNED."""
    if not SHA40.match(source_sha or ""):
        raise ValueError("source_sha must be 40 lowercase hex characters")
    if not SHA40.match(target_tip or ""):
        raise ValueError("target_tip must be 40 lowercase hex characters")
    if target in EXCLUDED_TARGETS or not VERSION_BRANCH.fullmatch(target):
        raise ValueError(f"target {target!r} is not a plannable version branch")
    return f"{source_branch}@{source_sha}->{target}@{target_tip}"


@dataclass(frozen=True)
class Item:
    key: str
    target: str
    source_branch: str
    source_sha: str
    target_tip: str
    behind: int


def detect(git: ReadOnlyGit, dag: Mapping[str, Mapping], source_branch: str) -> list[Item]:
    """One item per downstream branch that does not yet contain the CURRENT tip of the source. The truth is ancestry, not the ledger.
    A missing ref is skipped with no item (it is reported by `shadow_plan` as a note), never guessed."""
    source_sha = git.tip(f"origin/{source_branch}")
    if source_sha is None:
        raise DagError(f"origin/{source_branch} does not resolve")
    items = []
    for target in downstream_targets(dag, source_branch):
        tip = git.tip(f"origin/{target}")
        if tip is None:
            continue
        if git.is_ancestor(source_sha, tip):
            continue  # already contains the source tip
        items.append(
            Item(plan_key(source_branch, source_sha, target, tip), target, source_branch, source_sha, tip, git.behind(tip, source_sha))
        )
    return items


def is_superseded(git: ReadOnlyGit, item: Item) -> bool:
    """A plan is stale once the source moved (a new wave exists) or the target moved (a hand-off at the old tip is void)."""
    return git.tip(f"origin/{item.source_branch}") != item.source_sha or git.tip(f"origin/{item.target}") != item.target_tip


# ---- holds -----------------------------------------------------------------------------------------------------------------------

HOLD_LABELS = ("sync:hold", "sync:needs-human")


def holds_for(labels: Iterable[str], implicit: Iterable[str] = ()) -> list[str]:
    """Every reason that stops all agent action on one item. Labels count only if exactly one of the hold names; implicit holds (an open
    do-not-merge draft on the same paths, a stuck owner item, missing Decision N pins, a resource refusal) are passed in by the caller."""
    found = [lab for lab in labels if lab in HOLD_LABELS]
    return [*found, *[f"implicit:{h}" for h in implicit]]


# ---- the state machine -----------------------------------------------------------------------------------------------------------

STATES = (
    "DETECTED",
    "PLANNED",
    "GENERATED",
    "CI_PENDING",
    "CI_RED",
    "REPAIRING",
    "REVIEW_REQUESTED",
    "REVIEW_PASS",
    "GATE_ELIGIBLE",
    "HANDED_OFF",
    "MERGED",
    "VERIFIED",
    "RECORDED",
    "SUPERSEDED",
    "HELD",
    "BLOCKED",
)
# States a key can be parked from (and resume to): every working stage. A parked key resumes to exactly where it was parked.
PARKABLE = (
    "DETECTED",
    "PLANNED",
    "GENERATED",
    "CI_PENDING",
    "CI_RED",
    "REPAIRING",
    "REVIEW_REQUESTED",
    "REVIEW_PASS",
    "GATE_ELIGIBLE",
    "HANDED_OFF",
)
TRANSITIONS: dict[str, tuple[str, ...]] = {
    "DETECTED": ("PLANNED", "SUPERSEDED", "HELD", "BLOCKED"),
    "PLANNED": ("GENERATED", "SUPERSEDED", "HELD", "BLOCKED"),
    "GENERATED": ("CI_PENDING", "SUPERSEDED", "HELD", "BLOCKED"),
    "CI_PENDING": ("CI_RED", "REVIEW_REQUESTED", "SUPERSEDED", "HELD", "BLOCKED"),
    "CI_RED": ("REPAIRING", "HELD", "BLOCKED", "SUPERSEDED"),
    "REPAIRING": ("CI_PENDING", "HELD", "BLOCKED", "SUPERSEDED"),
    "REVIEW_REQUESTED": ("REVIEW_PASS", "BLOCKED", "SUPERSEDED", "HELD"),
    "REVIEW_PASS": ("GATE_ELIGIBLE", "BLOCKED", "SUPERSEDED", "HELD"),
    "GATE_ELIGIBLE": ("HANDED_OFF", "BLOCKED", "SUPERSEDED", "HELD"),
    # the agent never merges: MERGED is only ever OBSERVED (the merger acted), and only after a hand-off
    "HANDED_OFF": ("MERGED", "BLOCKED", "SUPERSEDED", "HELD"),
    "MERGED": ("VERIFIED",),
    "VERIFIED": ("RECORDED",),
    "RECORDED": (),
    "SUPERSEDED": (),
    "HELD": (*PARKABLE, "SUPERSEDED"),
    "BLOCKED": (*PARKABLE, "SUPERSEDED"),
}
# What this module may ever DO. A state transition is bookkeeping about the world; none of these is a merge, a push or a write.
FORBIDDEN_ACTIONS = ("merge", "push", "force-push", "tag", "release", "publish", "deploy", "approve", "write-main")


class JournalBusy(RuntimeError):
    pass


class TransitionError(ValueError):
    pass


def check_transition(current: str | None, new: str, resume_to: str | None = None) -> None:
    if new not in STATES:
        raise TransitionError(f"unknown state {new!r}")
    if current is None:
        if new != "DETECTED":
            raise TransitionError(f"a key starts at DETECTED, not {new}")
        return
    if current not in STATES:
        raise TransitionError(f"unknown current state {current!r}")
    if new not in TRANSITIONS[current]:
        raise TransitionError(f"{current} -> {new} is not allowed")
    if current in ("HELD", "BLOCKED") and new not in (resume_to, "SUPERSEDED"):
        # a parked key goes back to exactly where it was parked, never forward past review, gate or hand-off
        raise TransitionError(f"{current} may only resume to {resume_to!r}, not {new}")


# ---- the durable journal ---------------------------------------------------------------------------------------------------------


class Journal:
    """Append-only: one NEW file per transition, created exclusively, never edited, never deleted. Replay reads them in name order and
    VALIDATES the whole history (a foreign, forged, reordered or torn file stops everything with ValueError; resuming on a journal that
    cannot be trusted would be a guess). A key parked at HELD or BLOCKED resumes only to the exact state it was parked from."""

    NAME = re.compile(r"(\d{8})-([0-9a-f]{12})\.json")

    def __init__(self, directory: str):
        os.makedirs(directory, exist_ok=True)
        self.dir = directory

    def _names(self) -> list[str]:
        return sorted(n for n in os.listdir(self.dir) if self.NAME.fullmatch(n))

    @staticmethod
    def _digest(key: str) -> str:
        return hashlib.sha256(key.encode()).hexdigest()[:12]

    LOCK_NAME = ".journal.lock"  # not a journal file name, so replay ignores it; never deleted
    LOCK_WAIT_S = 10.0

    def _locked(self):
        """Exclusive writer lock (flock on a lock file in the journal directory; released by the kernel if the process dies, so a crash
        never leaves a stale lock). Every append holds it across replay, sequence assignment and the write, so two writers can never
        assign the same sequence number to different keys. Bounded wait: a writer that cannot get the lock in LOCK_WAIT_S refuses."""
        fd = os.open(os.path.join(self.dir, self.LOCK_NAME), os.O_CREAT | os.O_RDWR, 0o600)
        deadline = time.monotonic() + self.LOCK_WAIT_S
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return fd
            except OSError:
                if time.monotonic() >= deadline:
                    os.close(fd)
                    raise JournalBusy(f"another writer holds the journal lock (waited {self.LOCK_WAIT_S} s)") from None
                time.sleep(0.01)

    def append(self, key: str, state: str, evidence: Mapping | None = None, next_wake: Mapping | None = None) -> str:
        fd = self._locked()
        try:
            return self._append_locked(key, state, evidence, next_wake)
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)

    def _append_locked(self, key: str, state: str, evidence: Mapping | None, next_wake: Mapping | None) -> str:
        latest = self.replay().get(key)  # validates the whole history first
        current = None if latest is None else latest["state"]
        resume_to = None if latest is None else latest["resume_to"]
        check_transition(current, state, resume_to)
        names = self._names()
        seq = len(names) + 1
        path = os.path.join(self.dir, f"{seq:08d}-{self._digest(key)}.json")
        parked_from = current if state in ("HELD", "BLOCKED") else None
        record = {
            "seq": seq,
            "key": key,
            "state": state,
            "from": current,
            # where a parked key may resume: the state it was parked from (parked -> parked is refused)
            "resume_to": parked_from,
            "evidence": dict(evidence or {}),
            "next_wake": dict(next_wake) if next_wake else None,
        }
        payload = json.dumps(record, sort_keys=True, indent=1) + "\n"  # serialize FIRST: a record that cannot be written leaves no file
        # A unique temp name (not a journal name, so a reader never sees a half-written record and a leftover never wedges a later append).
        tmp = os.path.join(self.dir, f".tmp-{seq:08d}-{os.getpid()}-{uuid.uuid4().hex}")
        with open(tmp, "x", encoding="utf-8") as f:
            f.write(payload)
            f.flush()
            os.fsync(f.fileno())
        try:
            os.link(tmp, path)  # atomic and refuses to replace an existing file (never overwritten)
        except FileExistsError:
            raise ValueError(f"journal file {os.path.basename(path)} already exists") from None
        # The unique temp name stays beside the record (a second link to the same bytes): this module has no delete primitive by design,
        # and a leftover `.tmp-*` is ignored by replay and can never collide with a later append.
        dfd = os.open(self.dir, os.O_RDONLY)
        try:
            os.fsync(dfd)  # make the new directory entry durable
        finally:
            os.close(dfd)
        return path

    def replay(self) -> dict[str, dict]:
        """key -> the latest record, after checking every file: name, sequence (contiguous, matching the name), key digest, key type, state
        and the transition against the key's previous state (including the resume-to rule)."""
        latest: dict[str, dict] = {}
        for index, name in enumerate(self._names(), start=1):
            m = self.NAME.fullmatch(name)
            if m is None:  # _names() only lists matching names; this keeps the type checker and a racing rename honest
                raise ValueError(f"journal file {name} has an unexpected name")
            try:
                with open(os.path.join(self.dir, name), encoding="utf-8") as f:
                    rec = json.load(f)
            except (OSError, json.JSONDecodeError, UnicodeDecodeError) as e:
                raise ValueError(f"journal file {name} cannot be read ({type(e).__name__})") from e
            if not isinstance(rec, dict) or not isinstance(rec.get("key"), str) or rec.get("state") not in STATES:
                raise ValueError(f"journal file {name} is not a valid record")
            if int(m.group(1)) != index or rec.get("seq") != index:
                raise ValueError(f"journal file {name} breaks the contiguous sequence at {index}")
            if m.group(2) != self._digest(rec["key"]):
                raise ValueError(f"journal file {name} does not belong to its key")
            prev = latest.get(rec["key"])
            try:
                check_transition(None if prev is None else prev["state"], rec["state"], None if prev is None else prev.get("resume_to"))
            except TransitionError as e:
                raise ValueError(f"journal file {name}: {e}") from e
            if rec.get("from") != (None if prev is None else prev["state"]):
                raise ValueError(f"journal file {name} names the wrong previous state")
            if rec["state"] in ("HELD", "BLOCKED"):
                if rec.get("resume_to") != rec.get("from") or rec.get("from") not in PARKABLE:
                    raise ValueError(f"journal file {name}: a parked key must resume to the state it was parked from")
            elif rec.get("resume_to") is not None:
                raise ValueError(f"journal file {name}: only a parked record names a resume state")
            if not isinstance(rec.get("evidence", {}), dict) or not (
                rec.get("next_wake") is None or isinstance(rec.get("next_wake"), dict)
            ):
                raise ValueError(f"journal file {name}: evidence or next_wake has the wrong type")
            rec.setdefault("resume_to", None)
            latest[rec["key"]] = rec
        return latest

    def state_of(self, key: str) -> str | None:
        rec = self.replay().get(key)
        return None if rec is None else rec["state"]


# ---- the shadow plan -------------------------------------------------------------------------------------------------------------


def shadow_plan(
    git: ReadOnlyGit,
    dag_text: str,
    source_branch: str,
    labels: Mapping[str, Iterable[str]] | None = None,
    implicit_holds: Iterable[str] = (),
    journal: Journal | None = None,
) -> dict:
    """What the agent WOULD do for the current wave. Pure of side effects except the optional journal (a fresh directory the caller chose);
    returns the wave, per-item status (PLAN / HELD / ALREADY_DONE) and notes. Never an action on a repository."""
    dag = parse_dag(dag_text)
    if source_branch in EXCLUDED_TARGETS or source_branch not in dag:
        raise DagError(f"{source_branch!r} is not a plannable source branch")
    items = detect(git, dag, source_branch)
    done = journal.replay() if journal is not None else {}
    plan = []
    for it in items:
        held = holds_for((labels or {}).get(it.target, ()), implicit_holds)
        prior = done.get(it.key)
        status = "HELD" if held else ("ALREADY_PLANNED" if prior is not None else "PLAN")
        # Older plans for the same (source, source tip, target) made against ANOTHER target tip are void (the target moved): reported,
        # never reused, never ALREADY_PLANNED. This item is a fresh plan against the target's current tip.
        stem = it.key.rsplit("@", 1)[0] + "@"
        voided = sorted(k for k in done if k.startswith(stem) and k != it.key)
        plan.append(
            {
                **it.__dict__,
                "status": status,
                "holds": held,
                "journal_state": None if prior is None else prior["state"],
                "voided_keys": [{"key": k, "state": done[k]["state"]} for k in voided],
            }
        )
    notes = [f"origin/{t} is absent: not planned" for t in downstream_targets(dag, source_branch) if git.tip(f"origin/{t}") is None]
    return {"source_branch": source_branch, "wave_tip": git.tip(f"origin/{source_branch}"), "items": plan, "notes": notes, "writes": []}
