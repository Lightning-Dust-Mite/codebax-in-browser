"""Read-only per-version route resolution for the release skill (CIB-158, docs/engineering/VERSION-DAG.md; offline, pure).

What this is: given the text of VERSION-DAG.md, which source branch a version branch may be synced from, and which kind of route that is.
`allowed_versions` derives the allow-list of release versions a source branch may sync into, so a caller no longer has to assume it, and
`resolve_route` judges one (target branch, source branch) pair against the registered DAG:
- SYNC: an existing registered release branch whose registered `source_branch` is exactly the named source (mvp-1.1 from mvp-1.0;
  mvp-2.0, mvp-2.1 and mvp-3.0 from mvp-1.1). A merge route.
- BASELINE: mvp-1.0, whose registered source is `main`. It is the baseline checkpoint, not a merge route: it carries an evidence
  prerequisite instead and `merge_route` is False, so nothing can sync into it or from `main`.
Everything else is a Refused with the reason: a wrong source for a registered branch, the candidate mvp-1.2 (no branch, not in the
policy file), a branch the DAG does not register, `main`/`master`, a tag, a release branch, a remote-prefixed or malformed name, or an
unreadable DAG.

What this is NOT: a write. It reads text and returns data; it never touches git, a ref, a label, a skill file or a policy, and a Route is
no permission to act (the owner gate and the independent merger stay the only authority to merge). Standard library plus `propagation`.
"""

from __future__ import annotations

import os
import re
import sys
from dataclasses import dataclass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import propagation as p  # noqa: E402

SYNC, BASELINE = "SYNC", "BASELINE"
BASELINE_SOURCE = "main"
# The one historical source whose branch exists in the repository although its DAG node omits `branch_exists` (VERSION-DAG.md: it is the
# baseline checkpoint created from main). It stays a valid source of mvp-1.1 and read-only evidence; no other node gets this exception.
HISTORICAL_EXISTING_SOURCE = "mvp-1.0"
VERSION_BRANCH = re.compile(r"mvp-(\d+\.\d+)")
BASELINE_PREREQUISITE = (
    "the baseline needs its own acceptance evidence on a mvp-1.0 head (VERSION-DAG.md, CIB-158); it is the main checkpoint and "
    "is never synced into or from"
)


@dataclass(frozen=True)
class Route:
    version: str
    branch: str
    source_branch: str
    kind: str
    merge_route: bool
    prerequisite: str = ""


@dataclass(frozen=True)
class Refused:
    reason: str


def _dag(dag_text: object) -> dict[str, dict] | Refused:
    try:
        return p.parse_dag(dag_text)  # type: ignore[arg-type]
    except (p.DagError, ValueError) as e:
        return Refused(f"the DAG cannot be read ({type(e).__name__})")


def _existing_source(dag: dict[str, dict], source: str) -> bool:
    """A source must be a registered release branch that exists: a present candidate (no branch yet) is never a source."""
    node = dag.get(source)
    return node is not None and (node["branch_exists"] or source == HISTORICAL_EXISTING_SOURCE)


def _self_edged(dag: dict[str, dict], source: str) -> bool:
    """True when the source lists itself among its own downstream targets (a malformed DAG)."""
    return source in p.downstream_targets(dag, source)


def allowed_versions(dag_text: object, source_branch: object) -> tuple[str, ...] | Refused:
    """The release versions registered to sync from exactly this source branch (existing branches only), in DAG order."""
    dag = _dag(dag_text)
    if isinstance(dag, Refused):
        return dag
    if type(source_branch) is not str or p.VERSION_BRANCH.fullmatch(source_branch) is None:
        return Refused("the source branch must be a registered version branch name such as mvp-1.1")
    if source_branch not in dag:
        return Refused(f"{source_branch} is not a registered release branch")
    if not _existing_source(dag, source_branch):
        return Refused(f"{source_branch} has no branch yet (a candidate is never a source)")
    if _self_edged(dag, source_branch):
        return Refused(f"{source_branch} is registered as its own source (a self-edge)")
    return tuple(t[len("mvp-") :] for t in p.downstream_targets(dag, source_branch))


def resolve_route(dag_text: object, target_branch: object, source_branch: object) -> Route | Refused:
    """Judge one (target, source) pair against the registered DAG. Never raises."""
    if type(target_branch) is not str or type(source_branch) is not str:
        return Refused("the target and source branches must be exact strings")
    m = VERSION_BRANCH.fullmatch(target_branch)
    if m is None:
        return Refused("the target is not a version branch name (main, tags, release branches and remote-prefixed names are never targets)")
    dag = _dag(dag_text)
    if isinstance(dag, Refused):
        return dag
    node = dag.get(target_branch)
    if node is None:
        return Refused(f"{target_branch} is not a registered release branch")
    registered = node["source_branch"]
    if target_branch == source_branch or target_branch == registered:
        return Refused(f"{target_branch} cannot be its own source (a self-edge)")
    if registered != source_branch:
        return Refused(f"{target_branch} is registered to sync from {registered}, not from {source_branch}")
    version = m.group(1)
    if registered == BASELINE_SOURCE:
        return Route(version, target_branch, registered, BASELINE, False, BASELINE_PREREQUISITE)
    if not node["branch_exists"]:
        return Refused(f"{target_branch} has no branch yet (a candidate, not a sync target)")
    if not _existing_source(dag, registered):
        return Refused(f"{registered} is not an existing registered release branch (a candidate is never a source)")
    if _self_edged(dag, registered):
        return Refused(f"{registered} is registered as its own source (a self-edge), so it is not a source")
    return Route(version, target_branch, registered, SYNC, True)
