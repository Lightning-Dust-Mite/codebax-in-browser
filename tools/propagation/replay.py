"""Shadow-versus-human replay over recorded sync history (CIB-158, DESIGN-NOTE section 12 exit criteria; offline, read-only on the
source).

Question answered with real data: for every sync merge a human (or an earlier wave) already made from the source branch into a
downstream branch, would the shadow planner have planned exactly that unit of work (`plan_key(source, source tip at that sync, target,
target tip before it))`, and is the target no longer behind once the merge exists?

How: `replay` makes its OWN throwaway clone of the repository (`git clone --shared --no-checkout`: objects are shared by reference,
nothing is copied or checked out) in a directory that must not exist yet, points the `origin/*` refs of that clone at the historical
states, and runs `propagation.shadow_plan` there. The repository it reads is never written: no ref, no object, no config. The only
writes are inside the fresh clone. Merges whose second parent is not a commit of the source branch, or is already contained in the
first parent, are counted as skipped and never judged. A divergence is listed with its merge commit; zero divergences over N syncs is
the shadow exit-criterion evidence for the planning part only (it says nothing about conflicts, review, CI or the merge itself).
Standard library only; no network."""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import propagation as p  # noqa: E402


def _git(repo: str, *args: str, ok: bool = False) -> tuple[str, int]:
    r = subprocess.run(["git", "-C", repo, *args], capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=120)
    if r.returncode != 0 and not ok:
        raise RuntimeError(f"git {args[0]} failed: {r.stderr.strip()[:200]}")
    return r.stdout.strip(), r.returncode


def replay(repo: str, scratch: str, dag_text: str, source: str = "mvp-1.1") -> dict:
    """Replay every recorded sync of `source` into each downstream target of the DAG. `scratch` must not exist yet."""
    if os.path.exists(scratch):
        raise ValueError("the scratch directory must not exist: a replay never reuses or overwrites a directory")
    dag = p.parse_dag(dag_text)
    targets = p.downstream_targets(dag, source)
    subprocess.run(
        ["git", "clone", "-q", "--shared", "--no-checkout", repo, scratch], check=True, capture_output=True, stdin=subprocess.DEVNULL
    )
    tips: dict[str, str] = {}
    for b in (source, *targets):  # the tips are read from the source repository (read-only); the clone only borrows its objects
        sha, rc = _git(repo, "rev-parse", "--verify", f"refs/remotes/origin/{b}^{{commit}}", ok=True)
        if rc != 0:
            raise ValueError(f"origin/{b} does not resolve in {repo}")
        tips[b] = sha
        _git(scratch, "update-ref", f"refs/remotes/origin/{b}", sha)

    def point(branch: str, sha: str) -> None:
        _git(scratch, "update-ref", f"refs/remotes/origin/{branch}", sha)

    res: dict = {"source": source, "syncs": 0, "same_key": 0, "diverged": [], "clean_after": 0, "skipped": 0}
    for target in targets:
        for line in _git(scratch, "log", "--first-parent", "--merges", "--format=%H %P", tips[target])[0].splitlines():
            parts = line.split()
            if len(parts) != 3:  # not a two-parent merge
                res["skipped"] += 1
                continue
            merge, first, second = parts
            on_source = _git(scratch, "merge-base", "--is-ancestor", second, tips[source], ok=True)[1] == 0
            already_in_first = _git(scratch, "merge-base", "--is-ancestor", second, first, ok=True)[1] == 0
            if not on_source or already_in_first:
                res["skipped"] += 1
                continue
            res["syncs"] += 1
            for b in (source, *targets):
                point(b, second)  # every branch holds the synced commit, so only `target` can be behind
            point(target, first)
            plan = p.shadow_plan(p.ReadOnlyGit(scratch), dag_text, source)
            keys = [i["key"] for i in plan["items"]]
            if keys == [p.plan_key(source, second, target, first)] and plan["items"][0]["status"] == "PLAN":
                res["same_key"] += 1
            else:
                res["diverged"].append({"merge": merge, "target": target, "planned": keys})
            point(target, merge)
            if not any(i["target"] == target for i in p.shadow_plan(p.ReadOnlyGit(scratch), dag_text, source)["items"]):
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
    with open(dag_path, encoding="utf-8") as f:
        dag_text = f.read()
    out = replay(a.repo, a.scratch, dag_text, a.source)
    print(json.dumps(out, indent=2, sort_keys=True))
    return 1 if out["diverged"] or out["same_key"] != out["syncs"] or out["clean_after"] != out["syncs"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
