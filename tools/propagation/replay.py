"""Shadow-versus-human replay over recorded sync history (CIB-158, DESIGN-NOTE section 12 exit criteria; offline, read-only on the
source).

Question answered with real data: for every sync merge already made from the source branch into a downstream branch, what would the
shadow planner have planned at that moment, and does it equal what was actually merged?

For each recorded sync merge M (first parent F, second parent S, committer time t) the replay reconstructs the source tip as of t (the
newest first-parent commit of the source with a committer time at or before t) and judges S against it:

- at_tip: S was that tip, as far as committer times show. The planner, given the target at F, plans exactly `source@S->target@F`,
  and after M the target is not behind. - stale: S was an OLDER commit than the tip at that time. The planner would have planned the
  tip, not S: a real divergence from the human (the human synced a point the planner would not have chosen). Counted, never hidden.
  - indeterminate: the tip could not be reconstructed or does not contain S (clock skew, odd history). Counted, never judged. -
  skipped: a merge that is not a sync of the source into the target: it brings in no source commit (directly, or through a pull-
  request head that is itself a merge of the source), the target already held it, or the merge commit is part of the source's own
  history (the target branched from the source, so the source's own merges appear in the target's first-parent history).
  `planner_errors` lists any judged sync where the planner itself disagrees with its own definition of the key (must be empty).

Every merge on a target's first-parent line is counted in exactly one SHAPE, by outer-then-inner parent identity (`shapes`, with up
to three exact examples per judged or doubtful shape in `shape_examples`): shared_history, already_held, not_source (skipped, not
syncs of the source into the target); direct (outer parent 2 is a source commit); pr_head (outer parent 2 is a two-parent PR head
whose SECOND parent is the source commit and whose first parent is not, and whose first parent lies on the target's own lineage: the
GitHub pull-request shape); unanchored_pr_head (the same, but the PR head's first parent is not on the target's lineage: not proved
to be a sync into this target); ambiguous (both inner parents are source commits); unknown (an octopus merge). Ambiguous, unanchored
and unknown merges are never judged, are counted apart, and make the replay incomplete (exit 3). `by_shape` splits the judged
results of direct and pr_head; for each, shapes[shape] = at_tip + stale + indeterminate + planner_error, so the denominators
reconcile even when the planner disagrees with itself.

Times are committer timestamps, so the tip reconstruction is approximate: skewed or equal timestamps fail closed to `stale`, but a
source commit dated in the future cannot be seen and would count a stale sync as `at_tip`. Only the PLANNING part of the shadow exit
criterion is measured (not conflicts, review, CI or the merge).

Trust: the source repository must be one you trust (git may run commands named in its configuration while it clones).

Safety: `replay` makes its OWN throwaway clone (`git clone --shared --no-checkout`: objects are shared by reference, nothing is
copied or checked out) in a directory that must not exist yet. Every git command runs with a scrubbed environment (no inherited
`GIT_*` variable such as `GIT_DIR`, no user or system git config, no prompts), path arguments are absolute and may not start with
`-`, and every write is checked to land inside the scratch clone. The source repository is only read: `rev-parse`, `merge-base`,
`log` and `rev-list`. Standard library only; no network."""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from collections.abc import Callable

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import propagation as p  # noqa: E402

SHAPES = ("shared_history", "already_held", "not_source", "direct", "pr_head", "unanchored_pr_head", "ambiguous", "unknown")
SYNC_ENV_KEEP = ("PATH", "HOME", "LANG", "LC_ALL", "TMPDIR")


def _env() -> dict[str, str]:
    """A clean environment: nothing inherited that can redirect git (GIT_DIR, GIT_WORK_TREE, GIT_OBJECT_DIRECTORY, GIT_CONFIG_*...)."""
    env = {k: v for k, v in os.environ.items() if k in SYNC_ENV_KEEP}
    env.update({"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull, "GIT_TERMINAL_PROMPT": "0"})
    return env


def _git(repo: str, *args: str, ok: bool = False) -> tuple[str, int]:
    r = subprocess.run(["git", "-C", repo, *args], capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=120, env=_env())
    if r.returncode != 0 and not ok:
        raise RuntimeError(f"git {args[0]} failed: {r.stderr.strip()[:200]}")
    return r.stdout.strip(), r.returncode


def _ancestor(repo: str, ancestor: str, descendant: str) -> bool:
    """`merge-base --is-ancestor` with errors kept apart from "not an ancestor": exit 1 is no, anything but 0 and 1 is a failure."""
    rc = _git(repo, "merge-base", "--is-ancestor", ancestor, descendant, ok=True)[1]
    if rc not in (0, 1):
        raise RuntimeError(f"merge-base --is-ancestor failed with exit {rc}")
    return rc == 0


def _path(value: str, what: str) -> str:
    if not isinstance(value, str) or not value or value.startswith("-") or "\x00" in value:
        raise ValueError(f"{what} must be a plain path that does not start with '-'")
    return os.path.abspath(value)


def _classify(repo: str, merge: str, parents: list[str], source_tip: str) -> dict:
    """The exact shape of one merge on a target's first-parent line, by outer-then-inner parent identity.
    shape: shared_history (the merge is in the source's own history) | already_held (the target held the commit) | direct (outer parent 2
    is a source commit) | pr_head (outer parent 2 is a two-parent PR head whose SECOND parent is the source commit and whose first parent
    is not) | ambiguous (both inner parents are source commits: which one was synced cannot be told) | unknown (an octopus merge or an
    inner octopus: not understood, never judged) | not_source (a merge of something that is not the source). `synced` is set only for
    direct and pr_head."""
    if len(parents) != 2:
        return {"shape": "unknown", "outer": parents}
    first, second = parents
    if _ancestor(repo, merge, source_tip):
        return {"shape": "shared_history"}
    if _ancestor(repo, second, source_tip):
        if _ancestor(repo, second, first):
            return {"shape": "already_held", "synced": second}
        return {"shape": "direct", "synced": second, "outer": parents}
    inner = _git(repo, "log", "-1", "--format=%P", second)[0].split()
    if len(inner) > 2:
        return {"shape": "unknown", "outer": parents, "inner": inner}
    if len(inner) != 2:
        return {"shape": "not_source", "outer": parents, "inner": inner}
    on0, on1 = _ancestor(repo, inner[0], source_tip), _ancestor(repo, inner[1], source_tip)
    if on0 and on1:
        return {"shape": "ambiguous", "outer": parents, "inner": inner}
    if not on1:
        return {"shape": "not_source", "outer": parents, "inner": inner}
    if _ancestor(repo, inner[1], first):
        return {"shape": "already_held", "synced": inner[1]}
    if not _ancestor(repo, inner[0], first):
        # The PR head's first parent is not on this target's own lineage (equality is covered by ancestry): the PR head was built on an
        # unrelated branch, so it is not proved to be a sync INTO this target. Counted apart, never judged.
        return {"shape": "unanchored_pr_head", "outer": parents, "inner": inner}
    return {"shape": "pr_head", "synced": inner[1], "outer": parents, "inner": inner}


def replay(
    repo: str, scratch: str, dag_text: str, source: str = "mvp-1.1", runner: Callable[..., subprocess.CompletedProcess] | None = None
) -> dict:
    """Replay every recorded sync of `source` into each downstream target of the DAG. `scratch` must not exist yet and its parent must."""
    repo, scratch = _path(repo, "repo"), _path(scratch, "scratch")
    if os.path.exists(scratch):
        raise ValueError("the scratch directory must not exist: a replay never reuses or overwrites a directory")
    if not os.path.isdir(os.path.dirname(scratch)):
        raise ValueError("the parent of the scratch directory must exist")
    dag = p.parse_dag(dag_text)
    targets = p.downstream_targets(dag, source)
    subprocess.run(
        ["git", "clone", "-q", "--shared", "--no-checkout", "--", repo, scratch],
        check=True,
        capture_output=True,
        stdin=subprocess.DEVNULL,
        timeout=300,
        env=_env(),
    )
    if _git(scratch, "rev-parse", "--absolute-git-dir")[0] != os.path.join(os.path.realpath(scratch), ".git"):
        raise RuntimeError("the scratch clone is not where it must be: nothing is written")
    tips: dict[str, str] = {}
    for b in (source, *targets):  # the tips are read from the source repository (read-only); the clone only borrows its objects
        sha, rc = _git(repo, "rev-parse", "--verify", f"refs/remotes/origin/{b}^{{commit}}", ok=True)
        if rc != 0:
            raise ValueError(f"origin/{b} does not resolve in {repo}")
        tips[b] = sha

    inner = runner or subprocess.run

    def scrubbed(*args, **kwargs):
        """The planner's own reads run with the same scrubbed environment as every other git call here (never an inherited GIT_*)."""
        kwargs["env"] = _env()
        return inner(*args, **kwargs)

    def planner() -> p.ReadOnlyGit:
        return p.ReadOnlyGit(scratch, runner=scrubbed)

    def point(branch: str, sha: str) -> None:
        _git(scratch, "update-ref", f"refs/remotes/origin/{branch}", sha)

    res: dict = {
        "source": source,
        "syncs": 0,
        "at_tip": 0,
        "same_key": 0,
        "clean_after": 0,
        "stale": 0,
        "stale_examples": [],
        "indeterminate": 0,
        "skipped": 0,
        "shapes": {k: 0 for k in SHAPES},
        "by_shape": {k: {"at_tip": 0, "stale": 0, "indeterminate": 0, "planner_error": 0} for k in ("direct", "pr_head")},
        "shape_examples": {k: [] for k in ("direct", "pr_head", "unanchored_pr_head", "ambiguous", "unknown")},
        "planner_errors": [],
    }
    for b in (source, *targets):
        point(b, tips[b])
    for target in targets:
        for line in _git(repo, "log", "--first-parent", "--merges", "--format=%H %P %ct", tips[target])[0].splitlines():
            parts = line.split()
            merge, parents, when = parts[0], parts[1:-1], parts[-1]
            info = _classify(repo, merge, parents, tips[source])
            shape = info["shape"]
            res["shapes"][shape] += 1
            if shape in res["shape_examples"] and len(res["shape_examples"][shape]) < 3:
                res["shape_examples"][shape].append(
                    {"target": target, "merge": merge, "outer": info.get("outer"), "inner": info.get("inner"), "synced": info.get("synced")}
                )
            if shape not in ("direct", "pr_head"):
                if shape in ("shared_history", "already_held", "not_source"):
                    res["skipped"] += 1  # not a sync of the source into this target
                continue  # ambiguous and unknown are counted in `shapes`, never judged, and make the replay incomplete
            first, second = parents[0], info["synced"]
            res["syncs"] += 1
            then_tip = _git(repo, "rev-list", "-1", "--first-parent", f"--before={when}", tips[source])[
                0
            ]  # empty: no source commit that early
            if not then_tip or not _ancestor(repo, second, then_tip):
                res["indeterminate"] += 1
                res["by_shape"][shape]["indeterminate"] += 1
                continue
            for b in (source, *targets):
                point(b, then_tip)  # every branch holds the then-tip, so only `target` can be behind
            point(target, first)
            plan = p.shadow_plan(planner(), dag_text, source)
            if [i["key"] for i in plan["items"]] != [p.plan_key(source, then_tip, target, first)] or plan["items"][0]["status"] != "PLAN":
                res["planner_errors"].append({"merge": merge, "target": target})
                res["by_shape"][shape]["planner_error"] += 1
                continue
            if then_tip != second:
                res["stale"] += 1
                res["by_shape"][shape]["stale"] += 1
                if len(res["stale_examples"]) < 5:
                    res["stale_examples"].append({"merge": merge[:12], "target": target, "synced": second[:12], "tip_then": then_tip[:12]})
                continue
            res["at_tip"] += 1
            res["by_shape"][shape]["at_tip"] += 1
            res["same_key"] += 1
            point(target, merge)
            if not any(i["target"] == target for i in p.shadow_plan(planner(), dag_text, source)["items"]):
                res["clean_after"] += 1
    return res


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--repo", required=True)
    ap.add_argument("--scratch", required=True, help="a directory that does not exist yet; a throwaway shared clone is made there")
    ap.add_argument("--dag", default=None, help="VERSION-DAG.md (default: docs/engineering/VERSION-DAG.md of --repo)")
    ap.add_argument("--source", default="mvp-1.1")
    a = ap.parse_args(argv)
    dag_path = a.dag or os.path.join(a.repo, "docs", "engineering", "VERSION-DAG.md")
    try:
        with open(dag_path, encoding="utf-8") as f:
            dag_text = f.read()
        out = replay(a.repo, a.scratch, dag_text, a.source)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as e:
        print(json.dumps({"error": f"{type(e).__name__}: {e}"[:300]}))
        return 2  # a failed replay is not a result
    print(json.dumps(out, indent=2, sort_keys=True))
    if out["stale"] or out["planner_errors"] or out["clean_after"] != out["at_tip"]:
        return 1  # a divergence
    if (
        out["syncs"] == 0
        or out["at_tip"] == 0
        or out["indeterminate"]
        or out["shapes"]["ambiguous"]
        or out["shapes"]["unknown"]
        or out["shapes"]["unanchored_pr_head"]
    ):
        return 3  # nothing (or not everything) was judged: not a pass
    return 0  # every sync was judged and none diverged


if __name__ == "__main__":
    raise SystemExit(main())
