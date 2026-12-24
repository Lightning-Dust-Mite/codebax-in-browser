"""Label-triggered, exact-head hand-off decision for the version-propagation agent (CIB-158, DESIGN-NOTE sections 7, 8, 10; offline).

What this is: a pure function from the CURRENT state of one sync PR (labels with who set them, head, base tip, checks, the recorded review,
the recorded owner-gate result) to one decision: ELIGIBLE for the exclusive hand-off, or the exact reason it is not. It performs no I/O: the
caller reads live GitHub state and passes it in, and re-reads before acting (the decision is only as fresh as its input).

What this is NOT: it never merges, labels, comments or calls anything. ELIGIBLE means "emit one hand-off record"; the merge belongs to the
independent merger. Standard library only; nothing here can reach a network.

Fail-closed rules (every one tested):
- a trigger label counts only when set by an allow-listed actor; a hold label stops everything whoever set it;
- the review must PASS with zero blocking findings for EXACTLY the current head, and must have been recorded against the current base tip;
- every required check must be present and SUCCESS on the current head (`sync:skip-optional` never skips one), including real-chrome when
  the caller lists it as required;
- the owner-gate record must be PASS with no denies for the same head and base;
- a merged, draft, wrongly targeted or unknown-state PR is never eligible; a malformed state is BLOCKED, never an exception.
"""

from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Iterable, Mapping
from dataclasses import dataclass

SHA40 = re.compile(r"[0-9a-f]{40}")
TARGET = re.compile(r"mvp-\d+\.\d+")
TRIGGER_LABELS = ("sync:auto", "sync:wave")
HOLD_LABELS = ("sync:hold", "sync:needs-human", "do-not-merge")
# A hold is matched on the label with case, width and every separator removed, so `Do Not Merge`, `do_not_merge`, `DO-NOT-MERGE`,
# `sync hold` and `sync/hold` all count; any label that contains a hold name stops the PR.
_HOLD_KEYS = tuple("".join(c for c in unicodedata.normalize("NFKC", h).casefold() if c.isalnum()) for h in HOLD_LABELS)
APPROVED_BASE_POLICY = "approved version integration branch"  # the owner gate's own wording for a routine version integration target
OPTIONAL_SKIP_LABEL = "sync:skip-optional"

ELIGIBLE = "ELIGIBLE"
HELD = "HELD"
NOT_TRIGGERED = "NOT_TRIGGERED"
STALE_HEAD = "STALE_HEAD"
STALE_BASE = "STALE_BASE"
BLOCKED = "BLOCKED"
NOOP = "NOOP"
STATUSES = (ELIGIBLE, HELD, NOT_TRIGGERED, STALE_HEAD, STALE_BASE, BLOCKED, NOOP)


MINIMUM_CHECKS = ("checks", "real-chrome")  # the standing CIB rule: both on the exact head, whatever the caller lists


@dataclass(frozen=True)
class Policy:
    """What the caller trusts, fixed outside the PR being judged. Nothing in a PR state can widen it."""

    repo: str  # the one repository whose PRs may be handed off, as owner/name
    trigger_actors: frozenset[str]  # whose trigger labels count
    reviewers: frozenset[str]  # whose review counts (never the PR author)
    authors: frozenset[str]  # whose PRs may be handed off at all

    def __post_init__(self) -> None:
        # Reviewers and authors must stay disjoint (compared case-insensitively): a reviewer who may also author is never independent.
        if isinstance(self.reviewers, frozenset) and isinstance(self.authors, frozenset):
            if {x.casefold() for x in self.reviewers if isinstance(x, str)} & {x.casefold() for x in self.authors if isinstance(x, str)}:
                raise TypeError("reviewers and authors must be disjoint")
        # A bare string would silently become a set of single characters (a one-letter login would then be trusted): refuse early.
        if not isinstance(self.repo, str) or not self.repo:
            raise TypeError("repo must be a non-empty string")
        for name in ("trigger_actors", "reviewers", "authors"):
            v = getattr(self, name)
            if not isinstance(v, frozenset) or not all(isinstance(x, str) and x for x in v):
                raise TypeError(f"{name} must be a frozenset of non-empty strings")


@dataclass(frozen=True)
class Decision:
    status: str
    reasons: tuple[str, ...]
    handoff: dict | None = None  # present only when ELIGIBLE: the exact record to emit, once per (pr, head, base tip)


def handoff_key(pr: int, head: str, base_tip: str) -> str:
    """Exactly one hand-off per PR per head and tip: this is its dedup key."""
    return f"pr{pr}@{head}->{base_tip}"


def _sha(x: object) -> bool:
    return isinstance(x, str) and SHA40.fullmatch(x) is not None


def _hold_key(name: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKC", name).casefold() if c.isalnum())


def _labels(raw: object) -> list[tuple[str, str]] | None:
    """(label, actor) pairs from `[{"name":..,"actor":..}, ...]`; None when the shape is wrong."""
    if not isinstance(raw, (list, tuple)):
        return None
    out = []
    for item in raw:
        if not isinstance(item, Mapping) or not isinstance(item.get("name"), str) or not isinstance(item.get("actor"), str):
            return None
        out.append((item["name"], item["actor"]))
    return out


def decide(state: object, policy: Policy, handed_off: Iterable[str] = ()) -> Decision:
    """The decision for one PR. `state` is a mapping:
    repo, head_repo, mergeable, number, head, base_tip, target, draft, merged, author, labels [{name, actor}], required_checks [name],
    checks {head, results: {name: conclusion}}, review {head, base_tip, verdict, blocking, reviewer} | None,
    gate {repo, base_policy, head, base_tip, verdict, merge_eligibility, denies} | None.
    TRUSTED CALLER CONTRACT: head_repo, mergeable, the labels and their actors, the checks, the review and the gate result must come from
    authenticated GitHub/gate reads taken just before the call (never from PR text), `head_repo` being the repository the head branch
    lives in, `mergeable` GitHub's own verdict and `gate.base_policy` the owner gate's classification of the target. The repo string
    of the PR alone does not prove any of them, which is why each is a separate field the function insists on.
    `policy` is the caller's own trust configuration; `handed_off` the dedup keys already emitted."""
    try:
        if isinstance(handed_off, (str, bytes)) or not isinstance(policy, Policy):
            return Decision(BLOCKED, ("handed_off must be a collection of keys and policy a Policy",))
        # Evaluate a PLAIN-DATA snapshot (a JSON round trip rebuilds dict/list/str/int/bool/None only, so an overridden get() or a stateful
        # mapping cannot survive, and a value that is not JSON is refused): one decision never sees two values for one key.
        d = _decide(json.loads(json.dumps(state)), policy, frozenset(handed_off))
        return Decision(d.status, tuple(r[:200] for r in d.reasons), d.handoff)  # reasons never carry large caller values
    except Exception as e:  # noqa: BLE001 - a malformed state is a block with a reason, never a crash of the agent
        return Decision(BLOCKED, (f"the state could not be evaluated ({type(e).__name__})",))


def _decide(state: object, policy: Policy, handed_off: frozenset[str]) -> Decision:
    if not isinstance(state, Mapping):
        return Decision(BLOCKED, ("the state is not a mapping",))
    s = state
    if s.get("merged") is True:
        return Decision(NOOP, ("already merged",))
    if s.get("merged") is not False or s.get("state") != "open":
        return Decision(BLOCKED, ("the PR must be explicitly open and not merged (merged is false, state is open)",))
    number, head, base_tip, target = s.get("number"), s.get("head"), s.get("base_tip"), s.get("target")
    if not isinstance(number, int) or isinstance(number, bool) or number < 1:
        return Decision(BLOCKED, ("the PR number is not a positive integer",))
    if not _sha(head) or not _sha(base_tip):
        return Decision(BLOCKED, ("head and base tip must be full lowercase 40-hex SHAs",))
    if not isinstance(target, str) or TARGET.fullmatch(target) is None:
        return Decision(BLOCKED, (f"target {target!r} is not a version integration branch (main, release branches and tags are excluded)",))
    if s.get("repo") != policy.repo:
        return Decision(BLOCKED, (f"the PR is in repository {s.get('repo')!r}, not {policy.repo!r}",))
    if s.get("head_repo") != policy.repo:  # a fork's head is never handed off: the head repository must be the policy repository itself
        return Decision(BLOCKED, (f"the PR head is in repository {s.get('head_repo')!r}, not {policy.repo!r}",))
    if s.get("mergeable") != "MERGEABLE":
        return Decision(BLOCKED, (f"GitHub reports the PR as {s.get('mergeable')!r}, not MERGEABLE",))
    author = s.get("author")
    if not isinstance(author, str) or author not in policy.authors:
        return Decision(BLOCKED, (f"the PR author {author!r} is not an authorized author",))
    if s.get("draft") is not False:
        return Decision(BLOCKED, ("the PR is a draft or its draft state is unknown",))
    labels = _labels(s.get("labels"))
    if labels is None:
        return Decision(BLOCKED, ("labels must be a list of {name, actor}",))

    # A hold stops everything, whoever set it, however it is spelled: case and surrounding space are ignored and any label that contains a
    # hold name counts (a label fails open only if it is missed, so the match is deliberately wide).
    holds = [name for name, _ in labels if any(k in _hold_key(name) for k in _HOLD_KEYS)]
    if holds:
        return Decision(HELD, tuple(f"hold label {h}" for h in sorted(set(holds))))
    trusted = [name for name, actor in labels if name in TRIGGER_LABELS and actor in policy.trigger_actors]
    untrusted = [name for name, actor in labels if name in TRIGGER_LABELS and actor not in policy.trigger_actors]
    if not trusted:
        reasons = ["no trigger label set by an allow-listed actor"]
        reasons += [f"trigger label {n} was set by an actor who is not allow-listed: ignored" for n in sorted(set(untrusted))]
        return Decision(NOT_TRIGGERED, tuple(reasons))

    review, gate = s.get("review"), s.get("gate")
    if not isinstance(review, Mapping):
        return Decision(BLOCKED, ("no recorded review",))
    if review.get("head") != head:
        return Decision(STALE_HEAD, (f"the review is for head {review.get('head')!r}, not the current head",))
    if review.get("base_tip") != base_tip:
        return Decision(STALE_BASE, ("the review was recorded against another base tip: update the branch, new head, new review and CI",))
    if review.get("verdict") != "PASS" or type(review.get("blocking")) is not int or review.get("blocking") != 0:
        return Decision(BLOCKED, ("the review is not PASS with zero blocking findings",))
    reviewer = review.get("reviewer")
    if not isinstance(reviewer, str) or reviewer not in policy.reviewers:
        return Decision(BLOCKED, (f"the reviewer {reviewer!r} is not an accepted reviewer identity",))
    if reviewer.casefold() == author.casefold():  # GitHub logins are case-insensitive
        return Decision(BLOCKED, ("the reviewer is the PR author: a self-review is not independent evidence",))

    required = s.get("required_checks")
    record = s.get("checks")
    if not isinstance(required, (list, tuple)) or not all(isinstance(r, str) for r in required):
        return Decision(BLOCKED, ("required_checks must be a list of names",))
    missing_minimum = [m for m in MINIMUM_CHECKS if m not in required]
    if missing_minimum:  # the module's own floor: a caller listing fewer checks cannot make a PR eligible
        return Decision(BLOCKED, (f"required_checks must include {', '.join(MINIMUM_CHECKS)} (missing: {', '.join(missing_minimum)})",))
    if not isinstance(record, Mapping) or not isinstance(record.get("results"), Mapping):
        return Decision(BLOCKED, ("checks must be {head, results: {name: conclusion}}",))
    if record.get("head") != head:
        return Decision(STALE_HEAD, (f"the checks were read for head {record.get('head')!r}, not the current head",))
    results = record["results"]
    problems = [f"required check {r} is {results.get(r, 'missing')}" for r in required if results.get(r) != "SUCCESS"]
    if problems:  # sync:skip-optional is deliberately not consulted here: it can never skip a required check
        return Decision(BLOCKED, tuple(problems))

    if not isinstance(gate, Mapping):
        return Decision(BLOCKED, ("no owner-gate record",))
    if gate.get("head") != head:
        return Decision(STALE_HEAD, ("the gate record is not for the current head",))
    if gate.get("base_tip") != base_tip:
        return Decision(STALE_BASE, ("the gate record is not for the current base tip",))
    if gate.get("repo") != policy.repo:
        return Decision(BLOCKED, (f"the gate record is for repository {gate.get('repo')!r}, not {policy.repo!r}",))
    if (
        gate.get("base_policy") != APPROVED_BASE_POLICY
    ):  # the target must be an approved version integration branch, never main or a release
        return Decision(BLOCKED, (f"the gate classifies the base as {gate.get('base_policy')!r}, not {APPROVED_BASE_POLICY!r}",))
    if gate.get("verdict") != "PASS" or gate.get("merge_eligibility") != "ELIGIBLE" or gate.get("denies") != []:
        return Decision(
            BLOCKED,
            (f"the gate is {gate.get('verdict')!r}/{gate.get('merge_eligibility')!r} with denies {gate.get('denies')!r}",),
        )

    key = handoff_key(number, str(head), str(base_tip))  # both validated as 40-hex above
    if key in handed_off:
        return Decision(NOOP, (f"hand-off {key} was already emitted",))
    return Decision(
        ELIGIBLE,
        ("every condition holds for the current head and base tip",),
        {"key": key, "repo": policy.repo, "pr": number, "head": head, "base_tip": base_tip, "target": target, "reviewer": reviewer},
    )
