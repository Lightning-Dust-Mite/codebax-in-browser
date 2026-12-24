"""Shadow-mode command line: print what the propagation agent WOULD do for the current wave. Read-only (three git commands), no network,
no API, no write to any repository. With --out DIR the plan is also written as one new JSON file in a fresh directory (never overwritten).

usage: python3 tools/propagation/shadow.py --repo <path> [--source mvp-1.1] [--dag docs/engineering/VERSION-DAG.md] [--out <new dir>]
       [--hold mvp-2.0=sync:hold]... [--implicit-hold "reason"]...
Exit 0 always for a plan (even an empty one); exit 2 for a refused input (unknown source, unreadable DAG)."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import propagation as p  # noqa: E402


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    ap.add_argument("--repo", required=True)
    ap.add_argument("--source", default="mvp-1.1")
    ap.add_argument("--dag", default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--hold", action="append", default=[], metavar="TARGET=LABEL")
    ap.add_argument("--implicit-hold", action="append", default=[])
    a = ap.parse_args(argv)
    dag_path = a.dag or os.path.join(a.repo, "docs", "engineering", "VERSION-DAG.md")
    labels: dict[str, list[str]] = {}
    for h in a.hold:
        target, _, label = h.partition("=")
        labels.setdefault(target, []).append(label)
    try:
        with open(dag_path, encoding="utf-8") as f:
            plan = p.shadow_plan(p.ReadOnlyGit(a.repo), f.read(), a.source, labels, a.implicit_hold)
    except (p.DagError, OSError) as e:
        print(f"refused: {e}", file=sys.stderr)
        return 2
    text = json.dumps(plan, indent=1, sort_keys=True)
    print(text)
    if a.out:
        os.makedirs(a.out, exist_ok=True)
        path = os.path.join(a.out, f"plan-{time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())}-{plan['wave_tip'][:8]}.json")
        with open(path, "x", encoding="utf-8") as f:
            f.write(text + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
